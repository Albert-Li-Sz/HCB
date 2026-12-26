import { displaySync, deviceTopic, screenTopics } from './display-sync';
import { isDesk } from './workstations';
import { routeAllowed } from './contest-features';
import { contestHistory } from './contest-ops';
import { beforeContestBoard } from './ccpc-board';
import { schoolLogos } from './school-logos';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, Context, getAlphabeticId, Handler, NotFoundError, ObjectId, param, PERM, PRIV, ProblemModel, TaskModel, Tdoc, Types,
} from 'hydrooj';
import { problemColor, type BoardData } from './board';
import type { BoardSettings } from './settings';
import { toScriptJson } from './settings';
import { resolverBoards, resolverCodeBase } from './resolver-data';
import { awardsFor } from './settings';
import type { Qualifications } from './qualification';
import { ResolverSessions } from './resolver-sessions';
import { juryPublication, juryReleasePending, type JuryLoader } from './jury';
import type { BalloonScreenData } from './balloon-routes';
import type { ContestLinks } from './links';
import {
    currentScreenType, broadcastRows, decodePoster, imageBytes, defaultScreenConfig, groupSources, hiddenBeforeStart, intervalTypes, isPosterId, judgeScreen,
    eligibleScreenReaction, maxPosterImages, reactionPlaylist, type ScreenReaction, normalizeScreenConfig, presentationItem, problemRows, saveScreenConfig, screenCategories, ScreenConfig, type ScreenItem,
    screenData, ScreenError, screenLabels, screenProjection, ScreenType, screenTypes, screenVariants, standingsTypes, scalableTypes,
} from './screens-data';
import { judgeHealth } from './manage/judges';
import type { MonitorMachine } from './monitor';
import { activePanes, mediaPane, paneItem, readWall, screenPanes, type ScreenPane } from './screen-wall';
import { ScreenDevices, deviceItem, deviceState, screenClient, type ScreenDevice } from './screen-devices';
import { matchesScreenToken, newScreenLinkKey, screenLink, screenLinks } from './screen-links';
import { seatOf } from './print';
import { isTeamEntry, loadSeats, memberIds, type TeamEntry } from './teams';

interface ScreenDoc {
    _id: string;
    linkKey: string;
    token?: string;
    /** When the token was issued (absent on documents from early versions). */
    tokenAt?: Date;
    config: ScreenConfig;
    updatedAt: Date;
    updatedBy: number;
}
declare module 'hydrooj' {
    interface Collections {
        'xcpcio.screens': ScreenDoc;
        'xcpcio.screens.media': { _id: string; mime: string; data: Buffer };
    }
}

export function applyScreens(ctx: Context, dependencies: {
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
    qualification: Qualifications;
    loadJury: JuryLoader;
    loadData: (tdoc: Tdoc, settings: BoardSettings) => Promise<BoardData>;
    screenVideos?: (tdoc: Tdoc, layoutId?: string) => Promise<(ScreenReaction & { id: string })[]>;
    screenLayouts?: (tdoc: Tdoc) => Promise<{ id: string; name: string }[]>;
    playScreenVideo?: (tdoc: Tdoc, layoutId: string, id: string, handler: Handler,
        allowed: (video: Pick<ScreenReaction, 'teamUid' | 'accepted' | 'firstSolve'>) => boolean) => Promise<void>;
    machines: (now: number) => Promise<MonitorMachine[]>;
    /** 气球配送 (lib/balloon-routes.ts): its balloons and colours, when the contest uses it. */
    balloons?: (tdoc: Tdoc) => Promise<BalloonScreenData | null>;
    /** 气球配送's colour for each problem, or `perTeam` when every team has its own mapping. */
    balloonColors?: (tdoc: Tdoc) => Promise<{ colors: string[]; perTeam: boolean } | null>;
    /** The contest's no-login links, revoked together after the contest (lib/links.ts). */
    links?: ContestLinks<Tdoc>;
}) {
    const displays = displaySync(ctx);
    const history = contestHistory(ctx);
    const devices = new ScreenDevices(ctx.db);
    ctx.on('app/started', () => devices.ensureIndexes());
    const collection = ctx.db.collection('xcpcio.screens');
    const media = ctx.db.collection('xcpcio.screens.media');
    const sessions = new ResolverSessions(ctx.db, dependencies.qualification);
    const publication = async (tdoc: Tdoc) => juryPublication(await dependencies.loadJury(tdoc), tdoc.pids);
    const findResolver = async (tdoc: Tdoc, id: string) =>
        sessions.find(tdoc.domainId, String(tdoc.docId), id, await publication(tdoc));
    const logos = schoolLogos(ctx.db);
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version);
    const key = (tdoc: Tdoc) => `${tdoc.domainId}/${tdoc.docId}`;
    const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
    // Every screen polls; screens of one contest and board share a computation for a few seconds.
    const cache = new Map<string, { expires: number; value: Promise<unknown> }>();
    function cached<T>(name: string, load: () => Promise<T>): Promise<T> {
        const now = Date.now();
        const existing = cache.get(name);
        if (existing && existing.expires > now) return existing.value as Promise<T>;
        // Entries expire in insertion order. Never scan unrelated contests on a hit.
        for (const [id, entry] of cache) {
            if (entry.expires > now) break;
            cache.delete(id);
        }
        const value = load();
        cache.set(name, { expires: now + 3000, value });
        value.catch(() => { if (cache.get(name)?.value === value) cache.delete(name); });
        return value;
    }
    async function loadDoc(tdoc: Tdoc, userId?: number) {
        const _id = key(tdoc);
        let doc = await collection.findOne({ _id });
        if (!doc) {
            if (userId === undefined) return null;
            const initial: ScreenDoc = { _id, linkKey: newScreenLinkKey(), tokenAt: new Date(), config: defaultScreenConfig(), updatedAt: new Date(), updatedBy: userId };
            doc = await collection.findOneAndUpdate({ _id }, { $setOnInsert: initial }, { upsert: true, returnDocument: 'after' });
        }
        if (doc && !doc.linkKey) {
            await collection.updateOne({ _id, linkKey: { $exists: false } }, { $set: { linkKey: newScreenLinkKey(), tokenAt: new Date() }, $unset: { token: '' } });
            doc = await collection.findOne({ _id });
        }
        return doc?.linkKey ? { ...doc, config: normalizeScreenConfig(doc.config) } : null;
    }

    ctx.on('xcpcio/ccs-touch', (contest) => {
        for (const id of cache.keys()) if (id.startsWith(`${contest}|`)) cache.delete(id);
    });
    ctx.on('contest/del', async (domainId, tid) => {
        const id = `${domainId}/${tid}`;
        await Promise.all([
            devices.remove(id), collection.deleteOne({ _id: id }),
            media.deleteMany({ _id: new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`) }),
        ]).catch(() => null);
    });
    ctx.on('domain/delete', async (domainId) => {
        const pattern = new RegExp(`^${domainId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
        await Promise.all([devices.remove(pattern), collection.deleteMany({ _id: pattern }), media.deleteMany({ _id: pattern })]).catch(() => null);
    });

    dependencies.links?.add({ id: 'screen-devices', label: '大屏设备',
        status: tdoc => devices.status(key(tdoc)), revoke: tdoc => devices.revoke(key(tdoc)) });
    dependencies.links?.add({
        id: 'screens', label: '大屏',
        async status(tdoc) {
            const doc = await collection.findOne({ _id: key(tdoc) });
            return { count: doc?.linkKey ? screenTypes.length : 0, issuedAt: doc?.linkKey ? doc.tokenAt ?? null : null };
        },
        // Screens poll with their token, so open ones stop at their next refresh.
        async revoke(tdoc) {
            const result = await collection.updateOne({ _id: key(tdoc) }, { $set: { linkKey: newScreenLinkKey(), tokenAt: new Date() }, $unset: { token: '' } });
            return result.matchedCount * screenTypes.length;
        },
    });

    async function source(tdoc: Tdoc, beforeStart = false) {
        const settings = await dependencies.loadSettings(tdoc);
        // Screens are seen by anyone in the room: same data and identity rules as the public board.
        const raw = await dependencies.loadData(tdoc, settings);
        const data = beforeStart ? beforeContestBoard(raw, settings) : raw;
        return { settings, data, boards: resolverBoards(data, settings, settings.showIdentity) };
    }

    async function screenTeamIds(tdoc: Tdoc, boardId: string) {
        if (boardId === 'all') return null;
        const { boards } = await source(tdoc);
        const board = boards.find(candidate => candidate.id === boardId);
        if (!board) throw new ScreenError('所选分榜已不存在', 404);
        return new Set(board.teamIds);
    }

    async function contestSeats(tdoc: Tdoc) {
        const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId })
            .project<TeamEntry>({ uid: 1, members: 1 }).toArray();
        const seats = await loadSeats(ctx.db, [...entries.map((entry) => entry.uid), ...memberIds(tdoc, entries)], tdoc);
        return new Map(entries.map((entry) => [String(entry.uid), seatOf(seats, entry.uid, isTeamEntry(entry) ? entry.members : [])]));
    }

    const labelsOf = (tdoc: Tdoc) => tdoc.pids.map((_, index) => getAlphabeticId(index));
    const colorsOf = (tdoc: Tdoc) => tdoc.pids.map((pid) => problemColor(tdoc.balloon?.[pid]));
    /** The balloons' colours: 气球配送's when the contest uses it; none when each team has its own mapping. */
    const balloonColorsOf = async (tdoc: Tdoc) => {
        const own = await cached(`${key(tdoc)}|balloon-colors`, async () => (await dependencies.balloonColors?.(tdoc)) ?? null);
        return { perTeam: !!own?.perTeam, colors: colorsOf(tdoc).map((color, index) => (own?.perTeam ? '' : own?.colors[index] || color)) };
    };

    function contestClock(tdoc: Tdoc): BoardData {
        return { contest: { contest_name: tdoc.title, problem_quantity: tdoc.pids.length, problem_id: labelsOf(tdoc),
            balloon_color: colorsOf(tdoc).map((background_color) => ({ background_color })),
            start_time: tdoc.beginAt.getTime() / 1000, end_time: tdoc.endAt.getTime() / 1000 }, teams: [], submissions: [] };
    }

    class ScreensHandler extends Handler {
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            if (!this.user._id) throw new ScreenError('请登录比赛管理账号', 403);
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!isDesk(this, tdoc) && !this.user.own(tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            if (tdoc.rule !== 'acm') throw new ScreenError('大屏仅支持 ACM 比赛');
            this.tdoc = tdoc;
        }

        async get() {
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            const { boards } = await source(this.tdoc);
            const scope = { domainId: this.tdoc.domainId, contestId: String(this.tdoc.docId), ownerId: isDesk(this,this.tdoc) ? 0 : this.user._id };
            const base = contestBase(this.tdoc);
            this.response.template = 'xcpcio_screens.html';
            this.response.body = {
                tdoc: this.tdoc, codeBase,
                runtimeJson: toScriptJson({
                    base: `${base}/screens`, contestUrl: base, links: screenLinks(base, doc.linkKey),
                    canManageFeatures: this.user.role === 'root' || this.user.own(this.tdoc) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST),
                    title: this.tdoc.title, config: doc.config, types: screenTypes, wallTypes: screenTypes.filter(type => routeAllowed(this.tdoc, 'screen/view/' + type)), wallSupport: true, labels: screenLabels, variants: screenVariants,
                    categories: screenCategories, groupSources, intervalTypes: [...intervalTypes],
                    reactionLayouts: await dependencies.screenLayouts?.(this.tdoc) ?? [],
                    standingsTypes: [...standingsTypes], scalableTypes: [...scalableTypes], boards: boards.map(({ id, name }) => ({ id, name })),
                    sessions: (await sessions.list(scope, await publication(this.tdoc), true)).filter(row => !row.stale).map((row) => ({
                        id: row.id, createdAt: row.createdAt, title: row.overview.title,
                        board: boards.find((board) => board.id === row.config.boardId)?.name || row.config.boardId,
                        rehearsal: row.config.rehearsal,
                    })),
                    contest: { start: this.tdoc.beginAt.toISOString(), end: this.tdoc.endAt.toISOString() },
                }),
            };
        }

        @param('config', Types.String, true)
        async post(_domainId: string, raw?: string) {
            // Hydro runs post() before postBindResolver, postUploadPoster and other named actions.
            if (this.request.body?.operation) return;
            if (typeof raw !== 'string') throw new ScreenError('缺少大屏配置');
            if (raw.length > 20000) throw new ScreenError('大屏配置内容过大');
            let input: unknown;
            try { input = JSON.parse(raw); } catch { throw new ScreenError('大屏配置必须是有效 JSON'); }
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            const config = saveScreenConfig(input, doc.config);
            const fields: Record<string, unknown> = {};
            for (const type of screenTypes) {
                for (const [field, value] of Object.entries(config.items[type])) {
                    if (field !== 'images' && Object.hasOwn((input as Partial<ScreenConfig>)?.items?.[type] || {}, field)) {
                        fields[`config.items.${type}.${field}`] = value;
                    }
                }
            }
            if (Object.hasOwn(input as object, 'locale')) fields['config.locale'] = config.locale;
            const binding = String(fields['config.items.resolver.sessionId'] || '');
            if (binding && !await findResolver(this.tdoc, binding)) {
                throw new ScreenError('该滚榜会话已失效或仍有裁判暂缓，请重新选择', 409);
            }
            await collection.updateOne({ _id: doc._id }, { $set: { ...fields, updatedAt: new Date(), updatedBy: this.user._id } });
            if (binding) await this.verifyBinding(binding);
            displays.publish(key(this.tdoc));
            const changes = (source: ScreenConfig) => {
                const selected: Record<string, unknown> = {};
                if ('config.locale' in fields) selected.locale = source.locale;
                for (const type of screenTypes) {
                    const changed = Object.entries(source.items[type]).filter(([field]) => ('config.items.' + type + '.' + field) in fields);
                    if (changed.length) selected[screenLabels[type]] = Object.fromEntries(changed);
                }
                return selected;
            };
            await history.write(this.tdoc, this.user._id, '大屏管理', '画面与投屏设置', changes(doc.config), changes(config));
            this.response.body = { config: (await loadDoc(this.tdoc))!.config };
        }

        // A concurrent delete can finish between validation and the screen update.
        private async verifyBinding(sessionId: string) {
            const domain = this.tdoc.domainId, contest = String(this.tdoc.docId);
            if (await findResolver(this.tdoc, sessionId)) return;
            await sessions.unbind(domain, contest, sessionId);
            throw new ScreenError('该滚榜会话已失效或仍有裁判暂缓，请重新选择', 409);
        }

        async postResolverSessions() {
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            const scope = { domainId: this.tdoc.domainId, contestId: String(this.tdoc.docId), ownerId: isDesk(this,this.tdoc) ? 0 : this.user._id };
            this.response.body = { sessions: (await sessions.list(scope, await publication(this.tdoc), true)).filter(row => !row.stale),
                sessionId: doc.config.items.resolver.sessionId };
        }

        @param('sessionId', Types.String)
        async postBindResolver(_domainId: string, sessionId: string) {
            const scope = { domainId: this.tdoc.domainId, contestId: String(this.tdoc.docId), ownerId: isDesk(this,this.tdoc) ? 0 : this.user._id };
            await sessions.get(scope, sessionId, false, await publication(this.tdoc));
            if (!await findResolver(this.tdoc, sessionId)) throw new ScreenError('该滚榜会话暂时无法投屏，请核对裁判暂缓状态', 409);
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            await collection.updateOne({ _id: doc._id }, { $set: { 'config.items.resolver.sessionId': sessionId, updatedAt: new Date(), updatedBy: this.user._id } });
            await this.verifyBinding(sessionId);
            displays.publish(key(this.tdoc));
            this.response.body = { sessionId, audienceUrl: screenLink(contestBase(this.tdoc), doc.linkKey, 'resolver') };
        }

        @param('image', Types.String)
        async postUploadPoster(_domainId: string, image: string) {
            const file = decodePoster(image);
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            const id = String(new ObjectId());
            const _id = `${doc._id}/${id}`;
            await media.insertOne({ _id, ...file });
            try {
                const result = await collection.updateOne({ _id: doc._id,
                    [`config.items.poster.images.${maxPosterImages - 1}`]: { $exists: false },
                }, { $push: { 'config.items.poster.images': id } });
                if (!result.modifiedCount) throw new ScreenError(`最多上传 ${maxPosterImages} 张图片`);
            } catch (error) {
                const attached = await collection.findOne({ _id: doc._id, 'config.items.poster.images': id });
                if (!attached) await media.deleteOne({ _id });
                throw error;
            }
            this.response.body = { images: (await loadDoc(this.tdoc))!.config.items.poster.images };
            displays.publish(key(this.tdoc));
        }

        @param('imageId', Types.String)
        async postRemovePoster(_domainId: string, id: string) {
            if (!isPosterId(id)) throw new ScreenError('图片编号无效');
            const _id = key(this.tdoc);
            await collection.updateOne({ _id }, { $pull: { 'config.items.poster.images': id } });
            await media.deleteOne({ _id: `${_id}/${id}` });
            this.response.body = { images: (await loadDoc(this.tdoc, this.user._id))!.config.items.poster.images };
            displays.publish(key(this.tdoc));
        }

        async postResetToken() {
            const doc = (await loadDoc(this.tdoc, this.user._id))!;
            const linkKey = newScreenLinkKey();
            await collection.updateOne({ _id: doc._id }, { $set: { linkKey, tokenAt: new Date(), updatedAt: new Date(), updatedBy: this.user._id } });
            this.response.body = { links: screenLinks(contestBase(this.tdoc), linkKey) };
            displays.publish(key(this.tdoc));
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | ScreenError) {
            if (error instanceof ScreenError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    /** Screen links carry their own capability, so venue computers need no Hydro login. */
    class ScreenPublicHandler extends Handler {
        noCheckPermView = true;
        tdoc!: Tdoc;
        doc!: ScreenDoc;
        projected?: ScreenDevice;
        type!: ScreenType;
        screenUrl!: string;

        @param('tid', Types.ObjectId)
        @param('token', Types.String)
        @param('type', Types.String)
        async prepare(_domainId: string, tid: ObjectId, token: string, type: string) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            const doc = tdoc?.rule === 'acm' ? await loadDoc(tdoc) : null;
            type = currentScreenType(type);
            if (type === 'wall' && tdoc && doc) {
                const device = await devices.projected(key(tdoc), token, doc.linkKey);
                if (!device?.wall || !routeAllowed(tdoc, 'screens')) throw new NotFoundError('本机投放已失效');
                this.projected = device;
                this.tdoc = tdoc;
                this.doc = doc;
                this.type = device.type;
                this.screenUrl = `${contestBase(tdoc)}/screen/${token}/wall`;
                return;
            }
            if (!tdoc || !doc || !screenTypes.includes(type as ScreenType)
                || !matchesScreenToken(doc.linkKey, type as ScreenType, token)) {
                throw new NotFoundError('大屏链接无效或已作废');
            }
            this.tdoc = tdoc;
            this.doc = doc;
            this.type = type as ScreenType;
            this.screenUrl = screenLink(contestBase(tdoc), doc.linkKey, this.type);
        }
    }

    class ScreenViewHandler extends ScreenPublicHandler {
        async get() {
            if (this.projected) {
                this.response.template = 'xcpcio_screen_device.html';
                this.response.body = { codeBase, title: this.projected.name, runtimeJson: toScriptJson({
                    device: true, projected: true, version: codeBase.split('/').pop(), dataUrl: this.screenUrl + '/data', thumbUrl: this.screenUrl + '/thumb',
                }) };
                return;
            }
            this.response.template = 'xcpcio_screen_view.html';
            this.response.body = {
                codeBase, title: `${this.tdoc.title} · ${screenLabels[this.type]}`,
                runtimeJson: toScriptJson({ type: this.type, dataUrl: `${this.screenUrl}/data` }),
            };
        }
    }

    async function serveImage(handler: Handler, doc: ScreenDoc, type: ScreenType, id: string) {
        if (type !== 'poster' || !isPosterId(id) || !doc.config.items.poster.images.includes(id)) throw new NotFoundError('Poster not found');
        const file = await media.findOne({ _id: `${doc._id}/${id}` });
        if (!file) throw new NotFoundError('Poster not found');
        handler.response.addHeader('X-Content-Type-Options', 'nosniff');
        handler.response.addHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        handler.response.type = file.mime;
        handler.response.body = imageBytes(file.data);
    }
    async function serveVideo(handler: Handler, tdoc: Tdoc, doc: ScreenDoc, type: ScreenType, id: string, boardId?: string | null, pane?: ScreenPane) {
        if (type !== 'reactions' || !dependencies.playScreenVideo || !ContestModel.canShowScoreboard.call(handler, tdoc, false)) {
            throw new NotFoundError('视频不可播放');
        }
        const item = pane ? paneItem(doc.config, pane) : deviceItem(type, doc.config.items.reactions, boardId);
        const teams = await screenTeamIds(tdoc, item.boardId);
        await dependencies.playScreenVideo(tdoc, item.layoutId || '', id, handler, video => eligibleScreenReaction(video, item, teams));
    }
    function assignedMedia(handler: Handler, tdoc: Tdoc, device: ScreenDevice) {
        const pane = device.wall ? mediaPane(device.wall, handler.request.query.slot, handler.request.query.layout) : undefined;
        const type = pane?.type ?? device.type;
        if (!routeAllowed(tdoc, 'screen/view/' + type)) throw new NotFoundError('该画面不可用');
        return { pane, type };
    }
    class ScreenImageHandler extends ScreenPublicHandler {
        notUsage = true;
        @param('mid', Types.String)
        async get(_domain: string, id: string) { await serveImage(this, this.doc, this.projected ? assignedMedia(this, this.tdoc, this.projected).type : this.type, id); }
    }
    class ScreenReactionHandler extends ScreenPublicHandler {
        notUsage = true;
        @param('vid', Types.String)
        async get(_domain: string, id: string) {
            const pane = this.projected && assignedMedia(this, this.tdoc, this.projected).pane;
            await serveVideo(this, this.tdoc, this.doc, pane?.type ?? this.type, id, null, pane);
        }
    }

    async function readScreen(handler: Handler, tdoc: Tdoc, doc: ScreenDoc, type: ScreenType, mediaBase: string,
        boardId?: string | null, revision?: number, known?: string, index?: number, override?: ScreenItem, suffix = '') {
        if (!routeAllowed(tdoc, 'screen/view/' + type)) throw new ScreenError('本场比赛未启用此功能', 404);
        const { locale, items } = doc.config;
        const item = override ?? deviceItem(type, items[type], boardId);
        const base = { type, locale, serverTime: Date.now() };
        if (type === 'resolver') {
            const jury = item.sessionId ? await publication(tdoc) : undefined;
            const session = item.sessionId ? await sessions.find(tdoc.domainId, String(tdoc.docId), item.sessionId, jury) : null;
            if (!session) {
                return { ...base, notice: jury?.holdCount ? '裁判暂缓期间暂停滚榜投屏' : item.sessionId ? '滚榜会话已失效，请重新投屏' : '等待主持人投到观众屏' };
            }
            const content = await sessions.audience(session, known, revision, index);
            if (juryReleasePending(session.jury, await publication(tdoc))) return { ...base, notice: '裁判暂缓状态已变化，请重新投屏' };
            return { ...base, renderer: item.variant, session: session._id, ...content };
        }
        const beforeStart = type === 'scoreboard' && Date.now() <= tdoc.beginAt.getTime();
        if (!beforeStart && hiddenBeforeStart.has(type) && !ContestModel.canShowScoreboard.call(handler, tdoc, false)) {
            return { ...base, notice: '比赛尚未开始' };
        }
        const contest = contestClock(tdoc);
        const program = presentationItem(type, item, contest);
        try {
            let payload: unknown;
            if (type === 'poster') payload = item.images.map((id) => `${mediaBase}/images/${id}${suffix}`);
            else if (type === 'reactions') {
                const [videos, teams] = await Promise.all([
                    dependencies.screenVideos?.(tdoc, item.layoutId || undefined) ?? [],
                    screenTeamIds(tdoc, item.boardId),
                ]);
                payload = reactionPlaylist(videos.map(v => ({ ...v, url: `${mediaBase}/videos/${encodeURIComponent(v.id)}${suffix}` })), item, teams);
            }
            else if (type === 'clarifications') payload = await cached(`${key(tdoc)}|broadcast`, async () => broadcastRows(
                await ContestModel.getMultiClarification(tdoc.domainId, tdoc.docId, 0), tdoc.pids, labelsOf(tdoc),
            ));
            else if (type === 'problem-list') payload = await cached(`${key(tdoc)}|problems`, async () => problemRows(tdoc.pids,
                await ProblemModel.getList(tdoc.domainId, tdoc.pids, true, false, ['docId', 'title', 'config'], true), (await balloonColorsOf(tdoc)).colors, labelsOf(tdoc),
            ));
            else if (type === 'judges') payload = await cached('judges', async () => {
                const now = Date.now();
                const [machines, count] = await Promise.all([dependencies.machines(now), TaskModel.count({ type: 'judge' })]);
                return judgeScreen(judgeHealth(now, machines, count), count);
            });
            else if (!standingsTypes.has(type)) payload = screenData(contest, null, { logoNames: {}, locked: false, firstSolve: false, unofficialFirstSolve: false });
            else {
                const registry = await logos.registry();
                const boardId = item.boardId;
                const locked = ContestModel.isLocked(tdoc);
                const withSeats = type === 'floor' || type === 'balloons';
                const options = type === 'groups' ? item.source : type === 'rank-trend' ? type : withSeats ? 'seats' : '';
                const prefix = `${key(tdoc)}|${tdoc.beginAt.getTime()}|${tdoc.endAt.getTime()}|${tdoc.lockAt?.getTime() || ''}|${locked}|${beforeStart}`;
                const { settings, data, boards } = await cached(`${prefix}|source`, () => source(tdoc, beforeStart));
                if (type === 'floor' && !settings.showIdentity) throw new ScreenError('请先开启“向所有观众显示学校”后再展示赛场平面图');
                const projection = await cached(`${prefix}|r${registry.revision}|i${settings.showIdentity ? 1 : 0}|${boardId}|${options}`, async () => {
                    const seats = withSeats && settings.showIdentity ? await cached(`${prefix}|seat-list`, () => contestSeats(tdoc)) : undefined;
                    const board = boards.find((candidate) => candidate.id === boardId);
                    if (!board) throw new ScreenError('所选分榜已不存在，请在大屏管理页重新选择', 404);
                    const rules = awardsFor(settings, boardId);
                    return screenData(data, boardId === 'all' ? null : new Set(board.teamIds), {
                        logoNames: registry.names, locked, seats, trend: type === 'rank-trend',
                        groups: type === 'groups' && item.source === 'boards' ? boards.filter((group) => group.id !== 'all') : null,
                        firstSolve: rules.firstSolve, unofficialFirstSolve: rules.unofficialFirstSolve, tieBreak: rules.tieBreak,
                    });
                });
                if (type === 'logo-wall' && !projection.contest.organizations.length) throw new ScreenError('暂无可展示的学校，请检查公开榜的学校显示设置');
                // CCPC 新榜单模式: before the freeze the board's columns are not problems.
                if (type === 'balloons' && data.hiddenFrom !== undefined) {
                    throw new ScreenError('封榜前隐藏题号时不显示气球配送图');
                }
                const balloons = type === 'balloons' ? await cached(`${prefix}|balloons`, async () => {
                    // 气球配送 tracks the balloons itself when the contest uses it (also after the freeze, in its colours).
                    const own = await dependencies.balloons?.(tdoc);
                    if (own?.withheld) throw new ScreenError('按队配色或统一一血气球时不显示气球配送图');
                    if (own) return own;
                    const index = new Map(tdoc.pids.map((pid, i) => [pid, String(i)]));
                    const rows = await ContestModel.getMultiBalloon(tdoc.domainId, tdoc.docId, { sent: { $exists: false } })
                        .project<{ _id: ObjectId; uid: number; pid: number }>({ uid: 1, pid: 1 }).toArray();
                    return { pending: rows.flatMap((row) => index.has(row.pid) ? [{ teamId: String(row.uid), problemId: index.get(row.pid)!, submissionId: String(row._id) }] : []), colors: null };
                }) : undefined;
                payload = screenProjection(type, item, projection, balloons?.pending);
                // The colours 气球配送 sets for its tickets are the balloons' colours on the screen too.
                if (balloons?.colors && payload && typeof payload === 'object' && Array.isArray((payload as { problems?: unknown }).problems)) {
                    for (const problem of (payload as { problems: { id: string; color: string }[] }).problems) {
                        const color = balloons.colors[Number(problem.id)];
                        if (color) problem.color = color;
                    }
                }
            }
            return { ...base, item: program, data: payload, title: tdoc.title };
        } catch (error) {
            if (!(error instanceof ScreenError)) throw error;
            return { ...base, notice: error.message };
        }
    }
    class ProjectionThumbHandler extends ScreenPublicHandler {
        async post() {
            if (!this.projected) throw new NotFoundError('投屏已结束');
            this.response.body = { saved: await devices.saveThumb(this.projected, this.request.body) };
        }
    }
    class ScreenDataHandler extends ScreenPublicHandler {
        @param('revision', Types.Int, true)
        @param('session', Types.String, true)
        @param('index', Types.Int, true)
        async get(_domain: string, revision?: number, known?: string, index?: number) {
            if (this.projected) return deviceData(this, this.projected, this.tdoc, this.doc, this.screenUrl);
            if (this.request.headers['x-hcb-watch'] === '1') {
                const id = key(this.tdoc);
                return displays.watch(this, id, screenTopics(id, this.type === 'resolver' ? this.doc.config.items.resolver.sessionId : ''));
            }
            this.response.body = await readScreen(this, this.tdoc, this.doc, this.type,
                this.screenUrl, null, revision, known, index);
        }
    }

    class DeviceAdminHandler extends ScreensHandler {
        async get() {
            const thumb = typeof this.request.query?.thumb === 'string' ? this.request.query.thumb : '';
            if (thumb) { this.response.body = { thumb: await devices.thumb(key(this.tdoc), thumb) }; return; }
            await devices.watch(key(this.tdoc));
            this.response.body = { devices: await devices.list(key(this.tdoc)) };
        }
        @param('payload', Types.String)
        async post(_domain: string, payload: string) {
            let input;
            try { input = JSON.parse(payload); } catch { throw new ScreenError('设备设置无效'); }
            if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ScreenError('设备设置无效');
            if (input.type && !routeAllowed(this.tdoc, 'screen/view/' + input.type)) throw new ScreenError('本场比赛未启用此画面', 409);
            const program = ['layout', 'project', 'preview'].includes(input.action);
            const boardIds = input.boardId || program ? (await source(this.tdoc)).boards.map(b => b.id) : [];
            const doc = program || input.action === 'claim' ? await loadDoc(this.tdoc, this.user._id) : null;
            const enabled = (type: ScreenType) => routeAllowed(this.tdoc, 'screen/view/' + type);
            if (input.action === 'preview' && doc) {
                const panes = screenPanes(input.panes, boardIds, enabled);
                this.response.body = await readWall(panes, 0, doc.config, (type, item) =>
                    readScreen(this, this.tdoc, doc, type, screenLink(contestBase(this.tdoc), doc.linkKey, type),
                        null, undefined, undefined, undefined, item));
                return;
            }
            this.response.body = await devices.action(key(this.tdoc), input, boardIds, Date.now(), enabled, doc?.linkKey);
            if (input.id) displays.publish(deviceTopic(key(this.tdoc), String(input.id)));
        }
    }
    const deviceBase = '/xcpcio-screen';
    const cookieName = 'xcpcio_screen';
    class DeviceHandler extends Handler {
        noCheckPermView = true;
        notUsage = true;
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
        }
        cookie() { return this.context.cookies.get(cookieName, { signed: false }); }
        setCookie(value: string) {
            this.context.cookies.set(cookieName, value, { signed: false, httpOnly: true, sameSite: 'lax',
                path: deviceBase, maxAge: 365 * 86400000, secure: this.context.secure });
        }
        async get() {
            this.response.template = 'xcpcio_screen_device.html';
            this.response.body = { codeBase, title: '大屏设备', runtimeJson: toScriptJson({
                device: true, version: codeBase.split('/').pop(), dataUrl: deviceBase + '/data', pairUrl: deviceBase + '/pair', thumbUrl: deviceBase + '/thumb',
            }) };
        }
        async onerror(error: Parameters<Handler['onerror']>[0] | ScreenError) {
            if (error instanceof ScreenError) { this.response.status = error.status; this.response.body = { error: error.message }; return; }
            return super.onerror(error);
        }
    }
    class PairHandler extends DeviceHandler {
        async post() {
            const result = await devices.pair(this.cookie(), this.request.ip);
            if ('cookie' in result && result.cookie) this.setCookie(result.cookie);
            this.response.body = 'code' in result ? { code: result.code, expiresAt: result.expiresAt } : { paired: true };
        }
    }
    class KioskHandler extends DeviceHandler {
        @param('token', Types.String)
        async get(_domain?: string, token = '') {
            const cookie = await devices.redeem(token);
            if (!cookie) throw new NotFoundError('启动链接已失效');
            this.setCookie(cookie); this.response.redirect = deviceBase;
        }
    }
    async function boundContest(device: ScreenDevice) {
        const [domain, tid] = device.contestKey.split('/');
        const tdoc = await ContestModel.get(domain, new ObjectId(tid));
        const doc = tdoc?.rule === 'acm' ? await loadDoc(tdoc) : null;
        if (!tdoc || !doc) throw new ScreenError('比赛已删除', 404);
        if (!routeAllowed(tdoc, device.wall ? 'screens' : 'screen/view/' + device.type)) throw new ScreenError('本场比赛未启用此功能', 404);
        return { tdoc, doc };
    }
    async function deviceData(handler: Handler, device: ScreenDevice, tdoc: Tdoc, doc: ScreenDoc, base: string) {
        const wall = device.wall!;
        const panes = activePanes(wall);
        if (handler.request.headers['x-hcb-watch'] === '1') {
            const hasResolver = panes.some(p => p.type === 'resolver' && !p.blank);
            return displays.watch(handler, key(tdoc), screenTopics(key(tdoc), hasResolver ? doc.config.items.resolver.sessionId : '', device._id));
        }
        let raw, acks;
        try {
            raw = JSON.parse(handler.request.query.client || '{}');
            acks = JSON.parse(handler.request.query.acks || '[]');
        } catch { throw new ScreenError('设备状态无效'); }
        await devices.heartbeat(device, screenClient(raw, handler.request.ip, handler.request.headers['user-agent'] || ''));
        // Viewers open before a server update understand a notice and a one-shot reload, not a wall payload.
        if (raw?.version && raw.wallSupport !== true) {
            handler.response.body = { paired: true, type: 'message', locale: doc.config.locale, serverTime: Date.now(),
                notice: '请刷新大屏页面以启用分屏', device: { ...deviceState(device), commands: [], reloadAt: device.issuedAt.getTime() } };
            return;
        }
        await devices.acknowledge(device, acks);
        const data = await readWall(panes, wall.revision, doc.config, (type, item, slot) => {
            const cursor = raw?.cursors?.[slot];
            const valid = typeof cursor?.session === 'string' && Number.isSafeInteger(cursor.index) && Number.isSafeInteger(cursor.revision);
            return readScreen(handler, tdoc, doc, type, base, null, valid ? cursor.revision : undefined, valid ? cursor.session : undefined,
                valid ? cursor.index : undefined, item, `?slot=${slot}&layout=${wall.revision}`);
        });
        handler.response.body = { ...data, paired: true, device: deviceState(device) };
    }
    class DeviceDataHandler extends DeviceHandler {
        @param('revision', Types.Int, true)
        @param('session', Types.String, true)
        @param('index', Types.Int, true)
        @param('acks', Types.String, true)
        async get(_domain?: string, revision?: number, known?: string, index?: number, acks?: string) {
            const device = await devices.authenticate(this.cookie());
            if (!device) { this.response.body = { paired: false }; return; }
            const { tdoc, doc } = await boundContest(device);
            if (device.wall) return deviceData(this, device, tdoc, doc, deviceBase);
            if (this.request.headers['x-hcb-watch'] === '1') {
                const id = key(tdoc);
                return displays.watch(this, id, screenTopics(id, device.type === 'resolver' ? doc.config.items.resolver.sessionId : '', device._id));
            }
            let raw;
            try { raw = JSON.parse(this.request.query.client || '{}'); } catch { throw new ScreenError('设备状态无效'); }
            await devices.heartbeat(device, screenClient(raw, this.request.ip, this.request.headers['user-agent'] || ''));
            if (acks) {
                let parsed;
                try { parsed = JSON.parse(acks); } catch { throw new ScreenError('设备回执无效'); }
                await devices.acknowledge(device, parsed);
            }
            const data = await readScreen(this, tdoc, doc, device.type, deviceBase, device.boardId, revision, known, index);
            this.response.body = { ...data, paired: true, device: deviceState(device) };
        }
    }
    class DeviceThumbHandler extends DeviceHandler {
        async post() {
            const device = await devices.authenticate(this.cookie());
            if (!device) throw new NotFoundError('设备未配对');
            this.response.body = { saved: await devices.saveThumb(device, this.request.body) };
        }
    }
    class DeviceMediaHandler extends DeviceHandler {
        @param('kind', Types.String)
        @param('id', Types.String)
        async get(_domain?: string, kind = '', id = '') {
            const device = await devices.authenticate(this.cookie());
            if (!device) throw new NotFoundError('设备未配对');
            const { tdoc, doc } = await boundContest(device);
            const { type, pane } = assignedMedia(this, tdoc, device);
            if (kind === 'images') await serveImage(this, doc, type, id);
            else if (kind === 'videos') await serveVideo(this, tdoc, doc, type, id, device.boardId, pane);
            else throw new NotFoundError('未知素材');
        }
    }
    ctx.Route('xcpcio_screen_device', deviceBase, DeviceHandler);
    ctx.Route('xcpcio_screen_pair', deviceBase + '/pair', PairHandler);
    ctx.Route('xcpcio_screen_data', deviceBase + '/data', DeviceDataHandler);
    ctx.Route('xcpcio_screen_thumb', deviceBase + '/thumb', DeviceThumbHandler);
    ctx.Route('xcpcio_screen_kiosk', deviceBase + '/k/:token', KioskHandler);
    ctx.Route('xcpcio_screen_device_media', deviceBase + '/:kind/:id', DeviceMediaHandler);
    ctx.Route('contest_xcpcio_screen_devices', '/contest/:tid/screens/devices', DeviceAdminHandler);
    ctx.Route('contest_xcpcio_screens', '/contest/:tid/screens', ScreensHandler);
    ctx.Route('contest_xcpcio_screen_view', '/contest/:tid/screen/:token/:type', ScreenViewHandler);
    ctx.Route('contest_xcpcio_screen_projection_thumb', '/contest/:tid/screen/:token/:type/thumb', ProjectionThumbHandler);
    ctx.Route('contest_xcpcio_screen_data', '/contest/:tid/screen/:token/:type/data', ScreenDataHandler);
    ctx.Route('contest_xcpcio_screen_reaction', '/contest/:tid/screen/:token/:type/videos/:vid', ScreenReactionHandler);
    ctx.Route('contest_xcpcio_screen_image', '/contest/:tid/screen/:token/:type/images/:mid', ScreenImageHandler);
    ctx.i18n.load('zh', { contest_xcpcio_screens: '大屏画面与链接' });
}
