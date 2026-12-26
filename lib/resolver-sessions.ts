import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Qualifications } from './qualification';
import type { Context } from 'hydrooj';
import type { ResolverConfig, ResolverOverview, ResolverPayload } from './resolver-types';
import { buildResolverGame, ResolverError, resolverAssetBase, savedRenderer } from './resolver-data';
import { juryReleasePending, type JuryPublication } from './jury';
import { actionIndicesFor, startIndexFor } from '../resolver/public/js/playback-model.js';

export interface ResolverScope {
    domainId: string;
    contestId: string;
    ownerId: number;
}

export interface ResolverSession extends ResolverScope {
    qualificationRevision?: number;
    jury?: JuryPublication;
    _id: string;
    ready: boolean;
    deleting?: boolean;
    controlToken: string;
    createdAt: Date;
    updatedAt: Date;
    config: ResolverConfig;
    overview: ResolverOverview;
    label?: string;
    index: number;
    revision: number;
    actions: number[];
    chunks: number;
    chunkKey?: string;
    /** v1.0.0 stores an action count in place of the step indices. */
    actionCount?: number;
    previousIndex?: number;
}

interface ResolverChunk {
    _id: string;
    sessionId: string;
    parentSessionId?: string;
    sequence: number;
    data: string;
}

declare module 'hydrooj' {
    interface Collections {
        'xcpcio.resolver.sessions': ResolverSession;
        'xcpcio.resolver.chunks': ResolverChunk;
    }
}

// Base64 encodes 3 MiB of UTF-8 bytes into a block of at most 4 MiB.
export const resolverChunkBytes = 3 * 1024 * 1024;

export class ResolverRecreateRequired extends ResolverError {
    constructor() { super('该会话由新版样式创建，请重新创建滚榜会话', 409); }
}

function savedConfig(config: ResolverConfig) {
    return { ...config, renderer: savedRenderer(config?.renderer) };
}

function juryChanged(session: ResolverSession, jury?: JuryPublication) {
    return juryReleasePending(session.jury, jury);
}

export class ResolverSessions {
    private sessions;
    private chunks;
    private screens;
    // Immutable game only. Every public request still rechecks the link, binding and session.
    private games = new Map<string, Promise<ResolverPayload['game']>>();
    private game(session: ResolverSession) {
        let game = this.games.get(session._id);
        if (game) return game;
        game = this.read(session).then((payload) => payload.game);
        if (session.chunks <= 4) {
            this.games.set(session._id, game);
            while (this.games.size > 4) this.games.delete(this.games.keys().next().value!);
            game.catch(() => { if (this.games.get(session._id) === game) this.games.delete(session._id); });
        }
        return game;
    }

    constructor(db: Context['db'], private qualification?: Qualifications) {
        this.sessions = db.collection('xcpcio.resolver.sessions');
        this.chunks = db.collection('xcpcio.resolver.chunks');
        this.screens = db.collection('xcpcio.screens');
    }

    async ensureIndexes() {
        await this.sessions.createIndex({ domainId: 1, contestId: 1, ownerId: 1, createdAt: -1 });
        await this.sessions.createIndex({ updatedAt: 1 });
        await this.chunks.createIndex({ sessionId: 1, sequence: 1 }, { unique: true });
        await this.chunks.createIndex({ parentSessionId: 1 });
    }

    private async writeChunks(sessionId: string, buffer: Buffer, parentSessionId?: string) {
        for (let offset = 0, sequence = 0; offset < buffer.length; offset += resolverChunkBytes, sequence++) {
            const data = buffer.subarray(offset, offset + resolverChunkBytes).toString('base64');
            await this.chunks.insertOne({ _id: `${sessionId}/${sequence}`, sessionId, sequence, data, parentSessionId });
        }
    }

    async create(scope: ResolverScope, payload: ResolverPayload, qualificationRevision = 0,
        publication?: { captured?: JuryPublication; verify?: () => Promise<void> }) {
        const id = randomUUID();
        const game = { ...payload.game, id };
        const buffer = Buffer.from(JSON.stringify({ ...payload, game }));
        const session: ResolverSession = {
            ...scope, _id: id, qualificationRevision, ...(publication?.captured ? { jury: publication.captured } : {}),
            ready: false, controlToken: randomBytes(32).toString('hex'),
            createdAt: new Date(), updatedAt: new Date(), config: payload.config, overview: payload.overview,
            index: startIndexFor(game), revision: 0, actions: actionIndicesFor(game.steps),
            chunks: Math.ceil(buffer.length / resolverChunkBytes),
        };
        await this.sessions.insertOne(session);
        try {
            await this.writeChunks(id, buffer);
            await publication?.verify?.();
            const published = await this.sessions.updateOne({ _id: id, ready: false, deleting: { $ne: true } }, { $set: { ready: true } });
            if (!published.matchedCount) throw new ResolverError('滚榜会话正在删除', 404);
            return { ...session, ready: true };
        } catch (error) {
            await this.chunks.deleteMany({ sessionId: id });
            await this.sessions.deleteOne({ _id: id });
            throw error;
        }
    }

    /** Delete sessions (and their snapshots) nobody has opened or advanced for `maxAgeMs`, plus abandoned incomplete writes. */
    async prune(maxAgeMs: number, now = Date.now()) {
        const ttlEnabled = Number.isFinite(maxAgeMs) && maxAgeMs > 0;
        const staleIncompleteCutoff = new Date(now - 3600_000);
        const query = ttlEnabled
            ? { $or: [{ updatedAt: { $lt: new Date(now - maxAgeMs) } }, { ready: false, deleting: { $ne: true }, createdAt: { $lt: staleIncompleteCutoff } }] }
            : { ready: false, deleting: { $ne: true }, createdAt: { $lt: staleIncompleteCutoff } };
        const rows = await this.sessions.find(query).toArray();
        let deleted = 0;
        for (const row of rows) {
            const abandonedIncomplete = !row.ready && !row.deleting && new Date(row.createdAt).getTime() < staleIncompleteCutoff.getTime();
            if (!row.ready && !row.deleting && !abandonedIncomplete) continue;
            // Claim only the version scanned. A concurrent open/move refreshes updatedAt.
            const claim = abandonedIncomplete
                ? await this.sessions.updateOne({ _id: row._id, ready: false, deleting: { $ne: true } }, { $set: { deleting: true } })
                : await this.sessions.updateOne({ _id: row._id, ready: row.ready, updatedAt: row.updatedAt }, { $set: { ready: false, deleting: true } });
            if (!claim.matchedCount) continue;
            await this.remove(row);
            deleted++;
        }
        return deleted;
    }

    async removeByScope(filter: { domainId: string; contestId?: string }) {
        const rows = await this.sessions.find(filter, { projection: { _id: 1 } }).toArray();
        for (const row of rows) await this.remove(row as ResolverSession);
    }

    async list(scope: ResolverScope, jury?: JuryPublication, audience = false) {
        const [rows, ruling] = await Promise.all([
            this.sessions.find(scope, {
                projection: { _id: 1, ready: 1, deleting: 1, createdAt: 1, label: 1, config: 1, overview: 1, index: 1, revision: 1, qualificationRevision: 1, jury: 1 },
            }).sort({ createdAt: -1 }).toArray(),
            this.qualification?.({ domainId: scope.domainId, docId: scope.contestId }),
        ]);
        return rows.filter((row) => row.ready || row.deleting).map((row) => {
            const staleReason = ruling && (row.qualificationRevision ?? 0) !== ruling.revision
                ? '参赛资格已变更，请新建会话'
                : (audience || !row.config?.rehearsal) && juryChanged(row, jury) ? '裁判暂缓状态已变更，请新建会话' : '';
            return {
                id: row._id, createdAt: row.createdAt, ...(row.label ? { label: row.label } : {}), config: savedConfig(row.config), overview: row.overview,
                index: row.index, revision: row.revision, deleting: !!row.deleting, stale: !!staleReason, staleReason,
            };
        });
    }

    private async current(session: ResolverSession) {
        return !this.qualification || (session.qualificationRevision ?? 0) ===
            (await this.qualification({ domainId: session.domainId, docId: session.contestId })).revision;
    }

    async header(scope: ResolverScope, id: string, forDeletion = false, jury?: JuryPublication) {
        const session = await this.sessions.findOne({ domainId: scope.domainId, contestId: scope.contestId, ownerId: scope.ownerId, _id: id });
        if (session && !forDeletion && !await this.current(session))
            throw new ResolverError('参赛资格已调整，请重新预览并创建滚榜会话', 410);
        if (session && !forDeletion && !session.config?.rehearsal && juryChanged(session, jury))
            throw new ResolverError('裁判暂缓状态已变化，请重新预览并创建滚榜会话', 410);
        // Opening a session counts as use, so one being presented without moves is not pruned.
        // (At most hourly: the player polls this every two seconds.)
        if (session?.ready && Date.now() - new Date(session.updatedAt).getTime() > 3600_000) {
            const updatedAt = new Date();
            const result = await this.sessions.updateOne({ _id: id, ready: true }, { $set: { updatedAt } });
            if (!result.matchedCount) throw new ResolverError('滚榜会话正在删除', 404);
            session.updatedAt = updatedAt;
        }
        if (session && !session.ready && !(forDeletion && session.deleting)) throw new ResolverError('滚榜会话正在写入或删除', 404);
        if (!session) throw new ResolverError('滚榜会话不存在或不属于当前账号', 404);
        return session;
    }

    async get(scope: ResolverScope, id: string, forDeletion = false, jury?: JuryPublication) {
        const session = await this.header(scope, id, forDeletion, jury);
        return forDeletion ? session : this.ensureSteps(session);
    }

    checkToken(session: ResolverSession, token: unknown) {
        if (typeof token !== 'string' || !/^[a-f\d]{64}$/.test(token)
            || !timingSafeEqual(Buffer.from(session.controlToken, 'hex'), Buffer.from(token, 'hex'))) {
            throw new ResolverError('滚榜控制令牌无效，请返回配置页重新打开会话', 403);
        }
    }

    private async readChunks(session: ResolverSession): Promise<ResolverPayload> {
        const blocks = await this.chunks.find({ sessionId: session.chunkKey ?? session._id }).sort({ sequence: 1 }).toArray();
        if (blocks.length !== session.chunks || blocks.some((block, index) => block.sequence !== index)) {
            throw new ResolverError('滚榜数据已删除或不完整，请重新开启滚榜', 404);
        }
        return JSON.parse(Buffer.concat(blocks.map((block) => Buffer.from(block.data, 'base64'))).toString('utf8'));
    }

    private async ensureSteps(session: ResolverSession): Promise<ResolverSession> {
        if (Array.isArray(session.actions) && session.actionCount === undefined) return session;
        let raw: ResolverPayload;
        try {
            raw = await this.readChunks(session);
        } catch (error) {
            // Another reader can publish the replacement and retire the old chunks during this read.
            const current = await this.sessions.findOne({ _id: session._id, ready: true });
            if (current && current.chunkKey !== session.chunkKey) return this.ensureSteps(current);
            throw error;
        }
        if (!Array.isArray((raw.game as { script?: unknown })?.script) || !raw.snapshot || !raw.config) {
            throw new ResolverRecreateRequired();
        }
        const config = savedConfig(raw.config);
        const snapshot = raw.snapshot;
        const marks = `${resolverAssetBase}/assets/img/`;
        if (snapshot.logo === marks + 'resolver-contest.svg') snapshot.logo = marks + 'id.png';
        for (const team of snapshot.teams) {
            if (team.logo === marks + 'resolver-school.svg') team.logo = marks + 'icpc-logo.png';
        }
        const game = buildResolverGame(snapshot, config, session._id);
        const overview = raw.overview ?? session.overview;
        const buffer = Buffer.from(JSON.stringify({ snapshot, config, game, overview }));
        const chunkKey = randomUUID();
        const fields = { config, overview, chunkKey, chunks: Math.ceil(buffer.length / resolverChunkBytes),
            actions: actionIndicesFor(game.steps), index: startIndexFor(game), updatedAt: new Date() };
        try {
            await this.writeChunks(chunkKey, buffer, session._id);
        } catch (error) {
            await this.chunks.deleteMany({ sessionId: chunkKey });
            throw error;
        }
        // Publish only a complete generation, preserving the session ID, controller and screen bindings.
        const result = await this.sessions.updateOne({ _id: session._id, ready: true, revision: session.revision },
            { $set: fields, $unset: { previousIndex: '', actionCount: '' }, $inc: { revision: 1 } });
        if (!result.matchedCount) {
            await this.chunks.deleteMany({ sessionId: chunkKey });
            return this.get(session, session._id);
        }
        await this.chunks.deleteMany({ sessionId: session.chunkKey ?? session._id });
        const { previousIndex: _previous, actionCount: _count, ...header } = session;
        return { ...header, ...fields, revision: session.revision + 1 };
    }

    async read(session: ResolverSession) {
        return this.readChunks(await this.ensureSteps(session));
    }

    playback(session: ResolverSession) {
        return {
            index: session.index, revision: session.revision,
            currentAction: session.actions.indexOf(session.index) + 1, totalActions: session.actions.length,
        };
    }

    async move(session: ResolverSession, index: number, revision: number) {
        if (!Number.isInteger(index) || !session.actions.includes(index) || !Number.isSafeInteger(revision) || revision < 0) {
            throw new ResolverError('无效的滚榜步骤或版本号');
        }
        const result = await this.sessions.updateOne(
            { _id: session._id, ready: true, revision },
            { $set: { index, previousIndex: session.index, updatedAt: new Date() }, $inc: { revision: 1 } },
        );
        if (result.matchedCount) return { status: 200, playback: this.playback({ ...session, index, revision: revision + 1 }) };
        const current = await this.get(session, session._id);
        return { status: 409, playback: this.playback(current), error: '进度已在另一个页面更新，已暂停并同步' };
    }

    /** A session of this contest, whichever administrator created it (read-only audience view). */
    async find(domainId: string, contestId: string, id: string, jury?: JuryPublication) {
        const session = await this.sessions.findOne({ domainId, contestId, _id: id });
        return session?.ready && !juryChanged(session, jury) && await this.current(session) ? session : null;
    }

    /**
     * What an audience may see: the steps up to the current one, with no future steps and no award
     * recipients beyond the team being shown. Follows Resolver-Web server/lib/sessions.js snapshot().
     */
    private revealed(game: ResolverPayload['game'], start: number, end: number) {
        return game.steps.slice(start, end + 1).map((step) => {
            if (!step.teamId || !Array.isArray(step.awards)) return step;
            return { ...step, awards: (step.awards as { teamIds: string[] }[]).map((award) => ({
                ...award, teamIds: award.teamIds.filter((teamId) => teamId === step.teamId),
            })) };
        });
    }

    async spectator(session: ResolverSession) {
        session = await this.ensureSteps(session);
        const game = await this.game(session);
        const { autoStopTeamId: _hidden, ...meta } = game.meta;
        return {
            game: { ...game, meta, contest: { ...game.contest, awards: [] }, steps: this.revealed(game, 0, session.index) },
            playback: this.playback(session),
        };
    }

    async audience(session: ResolverSession, known?: string, revision?: number, index?: number) {
        try {
            session = await this.ensureSteps(session);
        } catch (error) {
            if (error instanceof ResolverRecreateRequired) return { session: null, notice: error.message };
            throw error;
        }
        const playback = this.playback(session);
        if (known === session._id && revision === session.revision && (index === undefined || index === session.index)) return { playback };
        if (known === session._id && revision === session.revision - 1 && index !== undefined
            && index === session.previousIndex && index >= 0 && index < session.index) {
            const steps = this.revealed(await this.game(session), index + 1, session.index);
            return { playback, delta: { from: index, steps } };
        }
        return this.spectator(session);
    }

    async unbind(domainId: string, contestId: string, id: string) {
        // A different workstation may have switched to a new show during deletion.
        await this.screens.updateOne({ _id: domainId + '/' + contestId, 'config.items.resolver.sessionId': id },
            { $set: { 'config.items.resolver.sessionId': '', updatedAt: new Date() } });
    }

    async rename(session: ResolverSession, revision: number, label: string) {
        if (typeof label !== 'string' || label.trim().length > 80 || /[\x00-\x1f]/.test(label)) throw new ResolverError('会话名称最多 80 个字');
        const result = await this.sessions.updateOne({ _id: session._id, ready: true, revision },
            { $set: { label: label.trim(), updatedAt: new Date() }, $inc: { revision: 1 } });
        if (!result.matchedCount) throw new ResolverError('会话已删除或内容已变化，请刷新后确认', 409);
    }

    async remove(session: ResolverSession, revision?: number) {
        const result = await this.sessions.updateOne(
            { _id: session._id, ...(revision === undefined ? {} : { revision }) },
            { $set: { ready: false, deleting: true } });
        if (revision !== undefined && !result.matchedCount) throw new ResolverError('会话已删除或播放进度已变化，请刷新后确认', 409);
        this.games.delete(session._id);
        if (session.domainId && session.contestId) await this.unbind(session.domainId, session.contestId, session._id);
        await this.chunks.deleteMany({ $or: [{ sessionId: session._id }, { parentSessionId: session._id }] });
        await this.sessions.deleteOne({ _id: session._id });
    }
}
