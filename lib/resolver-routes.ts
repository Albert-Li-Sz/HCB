import { displaySync, playbackTopic } from './display-sync';
import { isDesk } from './workstations';
import { enabled, profileOf } from './contest-features';
import { entryOf } from './contest-entry';
import { supportedRule } from './contest-sites';
import { managesContest } from './contest-manager';
import { ResolverOpenings } from './resolver-opening';
import { schoolLogos } from './school-logos';
import { imageBytes } from './screens-data';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, Context, Handler, NotFoundError, ObjectId, param, PERM, PRIV, Tdoc, Types, UserModel,
} from 'hydrooj';
import { scoreData, type Qualifications } from './qualification';
import type { BoardData } from './board';
import { resultBoard, unsetAwards, type ResultsData } from './results';
import { ResultsStore } from './results-store';
import type { BoardSettings } from './settings';
import { toScriptJson } from './settings';
import { defaultResolverConfig, parseResolverConfig, prepareResolver, ResolverError, resolverAssetBase, resolverBoards, resolverCodeBase } from './resolver-data';
import { ResolverSessions, ResolverSession, ResolverScope, ResolverRecreateRequired } from './resolver-sessions';
import { ceremonyScript } from './ceremony';
import { juryPublication, juryReleasePending, sameJuryPublication, type JuryLoader, type JuryPublication } from './jury';

import type { ContestLinks } from './links';
import { ResolverPhotos, photoUrl } from './resolver-photos';

export function applyResolver(ctx: Context, dependencies: {
    /** Sessions idle for longer than this are deleted together with their snapshots. */
    sessionDays: number;
    qualification: Qualifications;
    loadJury: JuryLoader;
    links: ContestLinks<Tdoc>;
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
    loadData: (tdoc: Tdoc, realtime: boolean, identity: boolean, staffResults: boolean, saved?: BoardSettings) => Promise<BoardData>;
}) {
    const photos = new ResolverPhotos(ctx.db);
    const openings = new ResolverOpenings(ctx.db);
    const key = (tdoc: Tdoc) => `${tdoc.domainId}/${tdoc.docId}`;
    const photoBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}/resolver`;
    dependencies.links.add({ id: 'resolver-photos', label: '滚榜队伍照片',
        status: tdoc => photos.status(key(tdoc)), revoke: tdoc => photos.rotate(key(tdoc)) });
    const removeImages = (scope: string | RegExp) => Promise.all([photos.remove(scope), openings.remove(scope)]);
    ctx.on('contest/del', (domain, tid) => { void removeImages(`${domain}/${tid}`).catch(() => null); });
    ctx.on('domain/delete', (domain) => { void removeImages(new RegExp(`^${domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`)).catch(() => null); });
    const displays = displaySync(ctx);
    const sessions = new ResolverSessions(ctx.db, dependencies.qualification);
    const versions = new ResultsStore(ctx.db);
    const logos = schoolLogos(ctx.db);
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version);
    const sessionTtl = dependencies.sessionDays * 24 * 3600 * 1000;
    const publication = async (tdoc: Tdoc) => juryPublication(await dependencies.loadJury(tdoc), tdoc.pids);
    const verifyPublication = async (tdoc: Tdoc, expected: JuryPublication) => {
        if (!sameJuryPublication(expected, await publication(tdoc))) {
            throw new ResolverError('裁判暂缓状态已变化，请重新开始滚榜', 409);
        }
    };
    ctx.on('app/started', () => Promise.all([photos.ensureIndexes(), sessions.ensureIndexes(), sessions.prune(sessionTtl)]).catch((error) => console.warn('[xcpcio] 滚榜索引或清理失败', error)));
    ctx.on('contest/del', (domainId, tid) => { void sessions.removeByScope({ domainId, contestId: String(tid) }).catch(() => null); });
    ctx.on('domain/delete', (domainId) => { void sessions.removeByScope({ domainId }).catch(() => null); });

    async function sourceFor(tdoc: Tdoc, privateInfo: boolean, source = '') {
        if (source === 'current') source = '';
        if (source && !enabled(tdoc, 'results')) throw new ResolverError('成绩快照未启用', 404);
        const [fixed, capturedJury] = await Promise.all([
            source ? versions.read({ domainId: tdoc.domainId, contestId: String(tdoc.docId) }, source) : null,
            publication(tdoc),
        ]);
        if (source && (!fixed?.data || !fixed.settings)) throw new ResolverError('成绩版本已过期或不存在，请从成绩页重新进入', 404);
        const settings = fixed ? fixed.settings : await dependencies.loadSettings(tdoc);
        const identity = settings.showIdentity || privateInfo;
        const state = await dependencies.qualification(tdoc);
        const data = scoreData(fixed ? fixed.data : await dependencies.loadData(tdoc, true, identity, true, settings), state);
        const results: ResultsData = fixed ? { ...fixed, data } : { settings, data, beginAt: tdoc.beginAt.getTime(), endAt: tdoc.endAt.getTime(),
            lockAt: tdoc.lockAt?.getTime() ?? null, unlocked: !!tdoc.unlocked, coaches: {}, problemIds: tdoc.pids, at: Date.now(), jury: capturedJury };
        const jury = await publication(tdoc);
        const juryBlock = jury.holdCount ? `尚有 ${jury.holdCount} 条裁判暂缓，请解除后再开始正式滚榜。`
            : juryReleasePending(results.jury, jury) ? '成绩版本早于最新裁判暂缓状态，请用当前成绩重新开始滚榜。' : '';
        const boards = resolverBoards(data, settings, identity);
        const visible = fixed && !identity ? { ...data, teams: data.teams.map(team => ({ ...team, organization: '', members: [] })) } : data;
        return { source, qualificationRevision: state.revision, settings, data: visible, boards, results, jury, juryBlock,
            ended: results.at >= results.endAt && ContestModel.isDone(tdoc) };
    }

    async function payloadFor(tdoc: Tdoc, input: unknown, privateInfo: boolean) {
        const source = (input as { source?: unknown })?.source;
        if (source !== undefined && typeof source !== 'string') throw new ResolverError('成绩版本无效');
        const { settings, data, boards, ended, results, qualificationRevision, jury, juryBlock } = await sourceFor(tdoc, privateInfo, source);
        const board = boards.find((item) => item.id === (input as { boardId?: unknown })?.boardId);
        const defaults = defaultResolverConfig({ ...settings, medals: board?.medals || settings.medals }, ended && !juryBlock);
        const config = parseResolverConfig(input, defaults);
        try {
            const prepared = prepareResolver(data, boards, config, {
                contestId: String(tdoc.docId), ended, capturedAt: new Date(), logoNames: (await logos.registry()).names, photos: await photos.urls(key(tdoc), photoBase(tdoc)), opening: await openings.url(key(tdoc), photoBase(tdoc)),
                result: resultBoard(results, config.boardId), juryBlock, juryRevision: jury.revision,
            });
            if (!prepared.config.rehearsal) await verifyPublication(tdoc, jury);
            return { ...prepared, qualificationRevision, jury, capturedJury: results.jury };
        } catch (error) {
            // Upstream validates input size before generating potentially large step sets.
            if (error instanceof Error && 'expose' in error && error.expose === true && 'status' in error) {
                throw new ResolverError(error.message, Number(error.status));
            }
            throw error;
        }
    }

    class ResolverHandler extends Handler {
        tdoc!: Tdoc;
        scope!: ResolverScope;
        base!: string;
        resolverSession?: ResolverSession;
        deletingSession = false;
        openingPlayer = false;

        @param('tid', Types.ObjectId)
        @param('sid', Types.String, true)
        async prepare(_domainId: string, tid: ObjectId, sid?: string) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            if (!this.user._id) throw new ResolverError('请登录比赛管理账号', 403);
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!isDesk(this, tdoc) && !this.user.own(tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            if (tdoc.rule !== 'acm') throw new ResolverError('滚榜仅支持 ACM 比赛');
            this.tdoc = tdoc;
            this.scope = { domainId: this.domain._id, contestId: String(tdoc.docId), ownerId: isDesk(this, tdoc) ? 0 : this.user._id };
            this.base = `/d/${encodeURIComponent(this.domain._id)}/contest/${tdoc.docId}/resolver`;
            if (sid) {
                const jury = this.deletingSession ? undefined : await publication(tdoc);
                this.resolverSession = this.openingPlayer
                    ? await sessions.header(this.scope, sid, false, jury) : await sessions.get(this.scope, sid, this.deletingSession, jury);
            }
        }

        async source(source = '') {
            return sourceFor(this.tdoc, this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO), source);
        }

        async payload(raw: string) {
            if (typeof raw !== 'string' || raw.length > 10000) throw new ResolverError('滚榜配置格式无效或内容过大');
            let input: unknown;
            try { input = JSON.parse(raw); } catch { throw new ResolverError('滚榜配置必须是有效 JSON'); }
            return payloadFor(this.tdoc, input, this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO));
        }

        controlledSession() {
            if (!this.resolverSession) throw new ResolverError('滚榜会话不存在', 404);
            sessions.checkToken(this.resolverSession, this.request.headers['x-resolver-control']);
            return this.resolverSession;
        }

        async readSession(session: ResolverSession) {
            const payload = await sessions.read(session);
            if (!session.config?.rehearsal && juryReleasePending(session.jury, await publication(this.tdoc))) {
                throw new ResolverError('裁判暂缓状态已变化，请重新开始滚榜', 410);
            }
            return payload;
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | ResolverError) {
            if (error instanceof ResolverRecreateRequired && this instanceof ResolverDataHandler) {
                this.response.body = { notice: error.message };
                return;
            }
            if (error instanceof ResolverError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    class ResolverConfigHandler extends ResolverHandler {
        @param('source', Types.String, true)
        @param('board', Types.String, true)
        async get(_domain: string, selectedSource = '', board = 'all') {
            const { source, settings, data, boards, ended, results, juryBlock } = await this.source(selectedSource);
            if (!boards.some(b => b.id === board)) throw new ResolverError('成绩版本中没有可见的所选榜单');
            const users = await UserModel.getList(this.tdoc.domainId, data.teams.map(team => Number(team.team_id)));
            this.response.template = 'xcpcio_resolver_config.html';
            this.response.body = {
                canManageFeatures: this.user.role === 'root' || this.user.own(this.tdoc) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST),
                exportSource: encodeURIComponent(source || 'current'), resultsEnabled: enabled(this.tdoc, 'results'), juryBlock,
                tdoc: this.tdoc, assetBase: resolverAssetBase, codeBase, settingsUrl: `${this.base.slice(0, -'/resolver'.length)}/xcpcio-settings`, contestUrl: this.base.slice(0, -'/resolver'.length),
                runtimeJson: toScriptJson({
                    base: this.base, contestUrl: this.base.slice(0, -'/resolver'.length),
                    title: data.contest.contest_name, boards, ended, juryBlock, source, sourceAt: results.at, unsetAwards: unsetAwards(results, 'all'), opening: await openings.url(key(this.tdoc), this.base), photos: await photos.urls(key(this.tdoc), this.base),
                    teams: data.teams.map(team => ({ uid: team.team_id, account: users[Number(team.team_id)]?.uname, name: team.name })),
                    initialStats: {
                        teamCount: data.teams.length,
                        officialCount: data.teams.filter((team) => !team.group.includes('unofficial')).length,
                        problemCount: data.contest.problem_quantity,
                    },
                    durationSeconds: data.contest.end_time - data.contest.start_time,
                    contestFreezeAtSeconds: Number(data.contest.frozen_time) > 0
                        ? data.contest.end_time - data.contest.start_time - Number(data.contest.frozen_time) : null,
                    config: { ...defaultResolverConfig(settings, ended && !juryBlock), boardId: board }, sessionDays: dependencies.sessionDays,
                }),
            };
        }
    }

    class OpeningEditHandler extends ResolverHandler {
        @param('image', Types.String, true)
        async post(_domain: string, image?: string) { this.response.body = { url: await openings.save(key(this.tdoc), this.base, image) }; }
    }
    class OpeningViewHandler extends Handler {
        noCheckPermView = true;
        @param('tid', Types.ObjectId)
        @param('file', Types.String)
        async get(domainId: string, tid: ObjectId, file: string) {
            const photo = await openings.get(domainId + '/' + tid, file);
            if (!photo) throw new NotFoundError('开场照片不存在');
            this.response.addHeader('Cache-Control', 'private, max-age=86400');
            this.response.type = photo.mime;
            this.response.body = imageBytes(photo.data);
        }
    }

    class PhotoEditHandler extends ResolverHandler {
        @param('uid', Types.Int)
        @param('image', Types.String, true)
        async post(_domain: string, uid: number, image?: string) {
            const contest = key(this.tdoc);
            if (!image) {
                await photos.delete(contest, String(uid));
                this.response.body = { url: null };
                return;
            }
            const entry = await ContestModel.getStatus(this.tdoc.domainId, this.tdoc.docId, uid);
            if (!entry?.attend) throw new ResolverError('队伍未参加这场比赛');
            this.response.body = { url: photoUrl(this.base, await photos.put(contest, String(uid), image, this.user._id)) };
        }
    }

    class PhotoViewHandler extends Handler {
        noCheckPermView = true;
        @param('tid', Types.ObjectId)
        @param('file', Types.String)
        @param('check', (value: unknown) => Types.Boolean[0](value), true)
        async get(_domain: string, tid: ObjectId, file: string, check = false) {
            const id = /^([a-f0-9]{32})\.jpg$/.exec(file)?.[1];
            const contest = `${this.domain._id}/${tid}`;
            this.response.addHeader('Cache-Control', 'private, no-store');
            if (check) {
                if (!id || !await photos.exists(contest, id)) throw new NotFoundError('Photo not found');
                this.response.body = { valid: true };
                return;
            }
            const photo = id && await photos.get(contest, id);
            if (!photo) throw new NotFoundError('Photo not found');
            this.response.addHeader('X-Content-Type-Options', 'nosniff');
            this.response.type = photo.mime;
            this.response.body = imageBytes(photo.data);
        }
    }

    class ResolverPreviewHandler extends ResolverHandler {
        @param('config', Types.String)
        async post(_domainId: string, config: string) {
            const payload = await this.payload(config);
            this.response.body = this.request?.headers?.['x-hcb-desktop'] ? { version: payload.version }
                : { version: payload.version, game: payload.game, overview: payload.overview, config: payload.config };
        }
    }

    class ResolverSessionsHandler extends ResolverHandler {
        async get() {
            this.response.body = { sessions: await sessions.list(this.scope, await publication(this.tdoc)) };
        }

        @param('config', Types.String)
        async post(_domainId: string, config: string) {
            // A preview is advisory. Resolve and persist the source once per start, even for older clients sending a version.
            const payload = await this.payload(config);
            await sessions.prune(sessionTtl);
            const { jury, capturedJury, qualificationRevision, ...game } = payload;
            const session = await sessions.create(this.scope, game, qualificationRevision, {
                captured: capturedJury,
                verify: game.config.rehearsal ? undefined : () => verifyPublication(this.tdoc, jury),
            });
            this.response.body = { id: session._id, url: `${this.base}/sessions/${session._id}`, overview: session.overview };
        }
    }

    class ResolverPlayHandler extends ResolverHandler {
        openingPlayer = true;
        async get() {
            const session = this.resolverSession!;
            this.response.template = 'xcpcio_resolver_play.html';
            this.response.body = {
                tdoc: this.tdoc, codeBase,
                configUrl: this.base, scriptUrl: `${this.base}/sessions/${session._id}/script`,
                runtimeJson: toScriptJson({
                    id: session._id, controlToken: session.controlToken, screensUrl: `/d/${encodeURIComponent(this.tdoc.domainId)}/contest/${this.tdoc.docId}/screens`,
                    base: `${this.base}/sessions/${session._id}`, rehearsal: session.config?.rehearsal,
                }),
            };
        }
    }

    class ResolverDataHandler extends ResolverHandler {
        async get() {
            const session = this.controlledSession();
            const payload = await this.readSession(session);
            this.response.body = { ...payload.game, playback: sessions.playback(session), overview: session.overview };
        }
    }

    class ResolverPlaybackHandler extends ResolverHandler {
        async get() {
            const session = this.controlledSession();
            if (this.request.headers['x-hcb-watch'] === '1') {
                const id = this.scope.domainId + '/' + this.scope.contestId;
                return displays.watch(this, id, [id, playbackTopic(id, session._id)]);
            }
            this.response.body = { playback: sessions.playback(session), ...(this.args?.desktop === '1' ? { actions: session.actions } : {}) };
        }

        @param('index', Types.Int)
        @param('revision', Types.Int)
        async post(_domainId: string, index: number, revision: number) {
            const session = this.controlledSession();
            const result = await sessions.move(session, index, revision);
            if (result.status === 200) displays.publish(playbackTopic(this.scope.domainId + '/' + this.scope.contestId, session._id));
            this.response.status = result.status;
            this.response.body = result;
        }
    }

    /** 颁奖台本 of the session: printable, for the host and the staging area. */
    class ResolverScriptHandler extends ResolverHandler {
        async get() {
            const session = this.resolverSession;
            if (!session) throw new ResolverError('滚榜会话不存在', 404);
            this.response.template = 'xcpcio_resolver_script.html';
            this.response.body = { tdoc: this.tdoc, codeBase, playUrl: `${this.base}/sessions/${session._id}`, script: ceremonyScript(await this.readSession(session)) };
        }
    }

    class ResolverRenameHandler extends ResolverHandler {
        async post() {
            const { revision, label } = this.request.body;
            if (!Number.isSafeInteger(revision) || revision < 0) throw new ResolverError('会话版本无效');
            await sessions.rename(this.resolverSession!, revision, label);
            this.response.body = { ok: true };
        }
    }

    class ResolverDeleteHandler extends ResolverHandler {
        deletingSession = true;
        async post() {
            // The list page is authenticated and ownership was checked in prepare.
            const revision = this.request.body?.revision;
            if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new ResolverError('会话版本无效');
            await sessions.remove(this.resolverSession!, revision);
            displays.publish(playbackTopic(this.scope.domainId + '/' + this.scope.contestId, this.resolverSession!._id));
            this.response.body = { deleted: true };
        }
    }

    ctx.Route('contest_resolver', '/contest/:tid/resolver', ResolverConfigHandler);
    ctx.Route('contest_resolver_opening_edit', '/contest/:tid/resolver/opening', OpeningEditHandler);
    ctx.Route('contest_resolver_opening', '/contest/:tid/resolver/opening/:file', OpeningViewHandler);
    ctx.Route('contest_resolver_photos', '/contest/:tid/resolver/photos', PhotoEditHandler);
    ctx.Route('contest_resolver_photo', '/contest/:tid/resolver/photos/:file', PhotoViewHandler);
    ctx.Route('contest_resolver_preview', '/contest/:tid/resolver/preview', ResolverPreviewHandler);
    ctx.Route('contest_resolver_sessions', '/contest/:tid/resolver/sessions', ResolverSessionsHandler);
    ctx.Route('contest_resolver_play', '/contest/:tid/resolver/sessions/:sid', ResolverPlayHandler);
    ctx.Route('contest_resolver_data', '/contest/:tid/resolver/sessions/:sid/data', ResolverDataHandler);
    ctx.Route('contest_resolver_playback', '/contest/:tid/resolver/sessions/:sid/playback', ResolverPlaybackHandler);
    ctx.Route('contest_resolver_rename', '/contest/:tid/resolver/sessions/:sid/rename', ResolverRenameHandler);
    ctx.Route('contest_resolver_delete', '/contest/:tid/resolver/sessions/:sid/delete', ResolverDeleteHandler);
    ctx.Route('contest_resolver_script', '/contest/:tid/resolver/sessions/:sid/script', ResolverScriptHandler);
    ctx.on('handler/after', async (handler) => {
        const tdoc = handler.response.body?.tdoc;
        if (!tdoc?.docId || !supportedRule(tdoc.rule) || !handler.UiContext || !handler.user._id || handler.user._id <= 1) return;
        const domainId = handler.domain?._id ?? tdoc.domainId;
        if (!domainId || tdoc.domainId !== domainId) return;
        const base = `/d/${encodeURIComponent(domainId)}/contest/${tdoc.docId}`;
        if (!managesContest(handler.user, tdoc)) {
            // A local operator gets only the scoped editor. Never publish the
            // full management-menu flag, which also activates the Live controls.
            if (handler.response.template !== 'contest_detail.html') return;
            // This hook also runs for every contestant. Only check whether a
            // shortcut is needed; /sites enforces the scope on every request.
            const assigned = await ctx.db.collection('hcb.sites').findOne(
                { _id: key(tdoc), 'sites.admins': handler.user._id }, { projection: { _id: 1 } });
            if (assigned) {
                handler.response.addHeader('Cache-Control', 'private, no-store');
                handler.UiContext.hcbSitesUrl = base + '/sites';
            }
            return;
        }
        const profile = profileOf(tdoc);
        const mode = tdoc.hcbSitesRequired || profile?.kind === 'mixed' ? 'sites' : entryOf(tdoc).mode;
        handler.UiContext.hcbSitesUrl = base + '/sites';
        handler.UiContext.hcbContestRule = tdoc.rule;
        handler.UiContext.xcpcioEntryMode = mode;
        handler.UiContext.xcpcioFeatures = mode === 'cc' ? { ...profile?.features, submit: false } : profile?.features;
        handler.UiContext.xcpcioResolverUrl = base + '/resolver';
    });
    ctx.i18n.load('zh', { contest_resolver: '滚榜设置与播放', contest_resolver_play: '滚榜播放' });
}
