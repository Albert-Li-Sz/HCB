import { applyVenue } from './lib/venue-routes';
import { applySites } from './lib/site-routes';
import { applyParticipantPrint } from './lib/participant-print';
import { applyRegistration, registrationConfig } from './lib/registration-plugin';
import { applySiteRegistration } from './lib/site-registration';
import { supportedRule } from './lib/contest-sites';
import { applyContestCenter } from './lib/cc-routes';
// Derived from hydro-dev/Hydro/packages/scoreboard-xcpcio (AGPL-3.0-or-later).
import fs from 'node:fs';
import path from 'node:path';
import './lib/events';
import { applyDesktop } from './lib/desktop-routes';
import { enabled, routeAllowed, routeFeature } from './lib/contest-features';
import { applyScenarioCreation } from './lib/scenario-creation';
import {
    type ConnectionHandler, ContestModel, Context, ForbiddenError, getAlphabeticId, Handler, NotFoundError, ObjectId,
    param, PERM, PRIV, Schema, STATUS, Tdoc, Types, UserModel, ValidationError,
} from 'hydrooj';
import { applyQualification } from './lib/qualification-routes';
import { scoreData } from './lib/qualification';
import { BoardData, BoardTeam, migrateBoards, boardBalloon, enhanceBoard, reservedBoardNames, schoolName } from './lib/board';
import { BoardSettings, checkBoardNames, defaultSettings, normalizeSettings, pruneMembers, toScriptJson } from './lib/settings';
import { buildRosterTeam, defaultProfileFields, FilterField, rosterFields } from './lib/roster';
import { replacementRequest } from './lib/access';
import { loadBoardProfiles, describeTeam, memberIds, type TeamEntry } from './lib/teams';
import { applyPerspective } from './lib/perspective';
import { applyResolver } from './lib/resolver-routes';
import { resolverCodeBase } from './lib/resolver-data';
import { applyReactions } from './lib/reactions-routes';
import { applyScreens } from './lib/screens-routes';
import { applyRelayAdmin } from './lib/live/relay-admin';
import { applyCaptureAlerts } from './lib/live/capture-alerts';
import { applyLive } from './lib/live/routes';
import { applyMonitor } from './lib/monitor-routes';
import { applyOverview } from './lib/overview-routes';
import * as Hydro from 'hydrooj';
import { createCcsSourceLoader } from './lib/ccs/source';
import { applyResults } from './lib/results-routes';
import { removeRetiredCertificates } from './lib/retired-certificates';
import { activeHolds, applyJury, type JuryState } from './lib/jury';
import { applyJuryRoutes, juryStore } from './lib/jury-routes';
import { applyCcs } from './lib/ccs/routes';
import { applyManage } from './lib/manage-routes';
import { applySubmit } from './lib/submit-routes';
import { applyPrintServers } from './lib/print-routes';
import { applyBalloons } from './lib/balloon-routes';
import { ContestLinks } from './lib/links';
import { applyPresence } from './lib/presence-routes';
import { applyClarificationDesk } from './lib/clarification-desk-routes';
import { unfreezeAt } from './lib/auto-unfreeze';
import { checkRevision, contestFields, contestHistory, editReason, RevisionConflict, revisions } from './lib/contest-ops';
import { inspectContest } from './lib/contest-health';
import { applyControl } from './lib/control-routes';
import { displaySpecialAwards } from './lib/special-awards';
import { applyBoardRules, beforeContestBoard, labelsHidden } from './lib/ccpc-board';
import { setTimeZone } from './lib/time-zone';

export const name = 'scoreboard-xcpcio-plus';
export const inject = ['storage'];
export const Config = Schema.object({
    registration: registrationConfig,
    asDefault: Schema.boolean().default(true).description('将 ACM 比赛默认计分板替换为增强榜'),
    publicByDefault: Schema.boolean().default(false).description('未保存过设置的比赛默认开放免登录公开榜单'),
    refreshInterval: Schema.number().min(5000).max(300000).default(15000).description('榜单刷新间隔（毫秒）'),
    resolverSessionDays: Schema.number().min(0).max(365).step(1).default(0).description('滚榜会话闲置清理天数，0 为永久保留'),
    live: Schema.boolean().default(true).description('启用直播模块（ICPC Live 导播台与 OBS 画面）'),
    liveCaptureStunPort: Schema.number().min(0).max(65535).step(1).default(3478).description('画面采集内置 STUN 服务的 UDP 端口，0 为关闭（只采集屏幕时帮助选手机与 OBS 建立连接，需放行该端口）'),
    liveCapture: Schema.boolean().default(true).description('启用直播的画面采集（选手屏幕与摄像头，需同时启用直播模块；各场比赛还需在“画面采集”页单独启用）'),
    profileFields: Schema.array(Schema.object({
        key: Schema.string().required().description('Hydro 公开个人资料字段名'),
        label: Schema.string().required().description('筛选项名称'),
    })).default(defaultProfileFields).description('成员批量筛选使用的额外公开资料字段'),
    timeZone: Schema.string().default('Asia/Shanghai').description('赛场时区（IANA 名称，如 Asia/Shanghai），用于封榜提醒、气球小票、打印与成绩快照的时间'),
});

interface SettingsDoc {
    _id: string;
    settings: BoardSettings;
    revision?: number;
    unlockCheckAt?: Date | null;
    unlockLeaseUntil?: Date;
    updatedBy: number;
    updatedAt: Date;
}
declare module 'hydrooj' {
    interface Collections { 'xcpcio.enhanced.settings': SettingsDoc }
}

const status = new Map<number, string>([
    [STATUS.STATUS_ACCEPTED, 'CORRECT'], [STATUS.STATUS_WRONG_ANSWER, 'WRONG_ANSWER'],
    [STATUS.STATUS_COMPILING, 'PENDING'], [STATUS.STATUS_WAITING, 'PENDING'], [STATUS.STATUS_JUDGING, 'PENDING'],
    [STATUS.STATUS_TIME_LIMIT_EXCEEDED, 'TIME_LIMIT_EXCEEDED'], [STATUS.STATUS_MEMORY_LIMIT_EXCEEDED, 'MEMORY_LIMIT_EXCEEDED'],
    // Hydro's ACM rule charges penalty for system/unknown errors and hacks, but not for format errors.
    [STATUS.STATUS_RUNTIME_ERROR, 'RUNTIME_ERROR'], [STATUS.STATUS_SYSTEM_ERROR, 'JUDGEMENT_FAILED'],
    [STATUS.STATUS_COMPILE_ERROR, 'COMPILATION_ERROR'], [STATUS.STATUS_FETCHED, 'PENDING'],
    [STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, 'OUTPUT_LIMIT_EXCEEDED'], [STATUS.STATUS_ETC, 'JUDGEMENT_FAILED'],
    [STATUS.STATUS_HACKED, 'HACKED'], [STATUS.STATUS_FORMAT_ERROR, 'PRESENTATION_ERROR'],
    // Hydro exempts only accepted, compile error, format error and canceled; ignored records are charged.
    [STATUS.STATUS_IGNORED, 'REJECTED'], [STATUS.STATUS_CANCELED, 'CANCELED'],
]);
const liveStatuses = new Map<number, string>([
    ...status, [STATUS.STATUS_IGNORED, 'IGNORED'], [STATUS.STATUS_ETC, 'UNKNOWN_ERROR'],
    [STATUS.STATUS_HACK_SUCCESSFUL, 'HACK_SUCCESSFUL'], [STATUS.STATUS_HACK_UNSUCCESSFUL, 'HACK_UNSUCCESSFUL'],
]);
const maskedResults = ['WRONG_ANSWER', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'RUNTIME_ERROR', 'OUTPUT_LIMIT_EXCEEDED', 'HACKED'];
const boardStatus = (code: number) => status.get(code) || 'JUDGEMENT_FAILED';

/** `identity` adds the display name and school, which Hydro treats as private user information. */
export async function loadContestData(tdoc: Tdoc, realtime: boolean, identity = false, results: boolean | 'live' = false, profileDb?: Context['db']): Promise<BoardData> {
    const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId }).toArray();
    // Team contests (Hydro 5.1): load the members along with the teams.
    const uids = entries.map((entry) => entry.uid);
    const [users, profiles] = await Promise.all([UserModel.getList(tdoc.domainId, [...uids, ...memberIds(tdoc, entries as TeamEntry[])]),
        identity && profileDb ? loadBoardProfiles(profileDb, uids, tdoc) : undefined]);
    const ended = ContestModel.isDone(tdoc);
    const frozen = ContestModel.isLocked(tdoc) && !realtime;
    // School ranks need to know which teams share a school, also where the school name stays private.
    const schoolKeys = new Map<string, string>();
    const teams: BoardTeam[] = entries.filter((entry) => users[entry.uid]).map((entry) => {
        const team = describeTeam(entry as TeamEntry, users, identity)!;
        // A team without a school counts on its own.
        const own = describeTeam(entry as TeamEntry, users, true)!.school?.trim();
        const school = own ? schoolName(own) : `#${entry.uid}`;
        if (!schoolKeys.has(school)) schoolKeys.set(school, `s${schoolKeys.size + 1}`);
        return {
            team_id: `${entry.uid}`,
            name: team.name,
            organization: team.school,
            group: [entry.unrank ? 'unofficial' : 'official'],
            school_key: schoolKeys.get(school),
            ...profiles?.get(entry.uid),
            ...team.members?.length ? { members: team.members } : {},
        };
    });
    const knownIds = new Set(teams.map((team) => team.team_id));
    const duration = tdoc.endAt.getTime() - tdoc.beginAt.getTime();
    const submissions: BoardData['submissions'] = [];
    for (const entry of entries) {
        if (!knownIds.has(`${entry.uid}`)) continue;
        // The current journal is authoritative after a rejudge; duplicate IDs must not add penalty twice.
        const journal = new Map((entry.journal || []).map((record) => [`${record.rid}`, record]));
        // Hydro's ACM rule times every submission from the contest start, also when
        // participants have a personal window; follow it so both boards rank alike.
        const start = tdoc.beginAt.getTime();
        const limit = duration;
        for (const record of journal.values()) {
            const submitted = new ObjectId(record.rid).getTimestamp().getTime();
            const timestamp = submitted - start;
            const problemId = tdoc.pids.indexOf(record.pid);
            if (problemId < 0 || timestamp < 0 || timestamp >= limit) continue;
            let result = results === 'live' ? liveStatuses.get(record.status) || 'UNKNOWN_ERROR' : boardStatus(record.status);
            if (!results && !ended && maskedResults.includes(result)) {
                result = 'REJECTED';
            }
            // Strictly after the freeze, as in Hydro: a submission in the freeze second itself stays visible.
            if (frozen && tdoc.lockAt && submitted > tdoc.lockAt.getTime()) result = 'FROZEN';
            submissions.push({
                submission_id: `${record.rid}`, team_id: `${entry.uid}`, problem_id: problemId,
                timestamp, status: result,
                ...results === true && 'lang' in record && typeof record.lang === 'string' ? { language: record.lang } : {},
                ...results === true && typeof record.score === 'number' ? { score: record.score } : {},
            });
        }
    }
    return {
        contest: {
            contest_name: tdoc.title,
            start_time: Math.floor(tdoc.beginAt.getTime() / 1000),
            end_time: Math.floor(tdoc.endAt.getTime() / 1000),
            frozen_time: tdoc.lockAt ? Math.floor((tdoc.endAt.getTime() - tdoc.lockAt.getTime()) / 1000) : 0,
            penalty: 1200,
            problem_quantity: tdoc.pids.length,
            problem_id: tdoc.pids.map((_pid, index) => getAlphabeticId(index)),
            // The contest's own balloon colours (Hydro: contest management → balloon → set colour).
            // The engine derives a readable text colour from each background itself.
            balloon_color: tdoc.pids.map((pid) => boardBalloon(tdoc.balloon?.[pid])),
            organization: '学校',
            status_time_display: { correct: true, incorrect: true, pending: true },
            logo: { preset: 'ICPC' },
            options: { submission_timestamp_unit: 'millisecond' },
        },
        teams,
        submissions,
    };
}

export async function loadRoster(tdoc: Tdoc, fields: FilterField[] = defaultProfileFields) {
    const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId }).toArray();
    const users = await UserModel.getList(tdoc.domainId, [...entries.map((entry) => entry.uid), ...memberIds(tdoc, entries as TeamEntry[])]);
    return entries.filter((entry) => users[entry.uid]).map((entry) => {
        const roster = buildRosterTeam(users[entry.uid], !!entry.unrank, fields);
        const team = describeTeam(entry as TeamEntry, users, true)!;
        // A team's school comes from its members; the settings page is for contest managers.
        return team.members ? { ...roster, name: team.name, organization: schoolName(team.school), members: team.members } : roster;
    });
}

export async function apply(ctx: Context, config: ReturnType<typeof Config>) {
    if (!setTimeZone(config.timeZone)) ctx.logger('xcpcio').warn('timeZone %s is not a known IANA time zone; using Asia/Shanghai', config.timeZone);
    applyRegistration(ctx, config.registration);
    applyScenarioCreation(ctx, {
        ...(config.live === false ? { live: '站点未启用直播导播' } : {}),
        ...(config.live === false || config.liveCapture === false ? { capture: '站点未启用画面采集' } : {}),
    });
    // Hydro sets handler.domain during handler/create. Run after that hook for HTTP and WebSockets.
    const checkFeatures = async (handler: Handler | ConnectionHandler) => {
        const path = handler.context.originalPath || handler.request.path;
        const route = /\/contest\/([\da-f]{24})\/(.+)$/i.exec(path);
        if (!route) return;
        let resource: string;
        try { resource = decodeURIComponent(route[2]); } catch { throw new NotFoundError('无效的比赛地址'); }
        if (!routeFeature(resource)) return;
        const doc = await ContestModel.get(handler.domain._id, new ObjectId(route[1]));
        if (doc && supportedRule(doc.rule) && !routeAllowed(doc, resource)) throw new NotFoundError('本场比赛未启用此功能');
    };
    ctx.on('handler/create/http', checkFeatures);
    ctx.on('handler/create/ws', checkFeatures);
    const collection = ctx.db.collection('xcpcio.enhanced.settings');
    const settingsKey = (domainId: string, contestId: string) => `${domainId}/${contestId}`;
    // Every request reads the saved settings anyway; their revision & save time version the cache, so a
    // save handled by another Hydro process invalidates this one's entry too.
    const settingsVersion = new WeakMap<BoardSettings, string>();
    const versionOf = (doc?: SettingsDoc | null) => `${doc?.revision ?? 0}:${doc?.updatedAt ? new Date(doc.updatedAt).getTime() : 0}`;
    const loadSettings = async (tdoc: Tdoc) => {
        const key = settingsKey(tdoc.domainId, String(tdoc.docId));
        for (let attempt = 0; attempt < 5; attempt++) {
            const doc = await collection.findOne({ _id: key });
            const settings = normalizeSettings(doc?.settings || { ...defaultSettings, manualOnly: true, publicAccess: !!config.publicByDefault });
            if (doc && !settings.manualOnly) {
                const teams = settings.schoolBoards || settings.participationBoards || settings.showIdentity
                    ? (await loadContestData(tdoc, true, true, true, settings.showIdentity ? ctx.db : undefined)).teams : [];
                const next = migrateBoards(settings, teams);
                const result = await collection.updateOne({ _id: key, revision: doc.revision ?? { $exists: false } },
                    { $set: { settings: next, revision: (doc.revision ?? 0) + 1, updatedAt: new Date() } });
                if (!result.matchedCount) continue;
                ctx.broadcast('xcpcio/ccs-touch', key);
                await contestHistory(ctx).write(tdoc, 0, '手动分榜', 'v2.1 固定原分榜成员及奖项', settings, next);
                continue;
            }
            settingsVersion.set(settings, versionOf(doc));
            return settings;
        }
        throw new ValidationError('config', '分榜配置正在修改，请稍后重试');
    };
    // Poll cache shared by anonymous and authenticated scoreboard viewers (short TTL, invalidated on ccs-touch).
    const publicCache = new Map<string, { expires: number, body: Promise<BoardData> }>();
    ctx.on('xcpcio/ccs-touch', (contest) => {
        for (const key of publicCache.keys()) if (key.startsWith(`${contest}@`)) publicCache.delete(key);
    });
    ctx.on('contest/del', (domainId, tid) => {
        const key = settingsKey(domainId, `${tid}`);
        for (const cached of publicCache.keys()) if (cached.startsWith(`${key}@`)) publicCache.delete(cached);
        void collection.deleteOne({ _id: key }).catch(() => null);
    });
    ctx.on('domain/delete', (domainId) => {
        const prefix = `${domainId}/`;
        for (const cached of publicCache.keys()) if (cached.startsWith(prefix)) publicCache.delete(cached);
        void collection.deleteMany({ _id: new RegExp(`^${domainId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`) }).catch(() => null);
    });
    ctx.on('app/started', () => {
        // The collection double in tests has no indexes; production's mongodb collection does.
        void collection.createIndex?.(
            { 'settings.ccsApi': 1 },
            { partialFilterExpression: { 'settings.ccsApi': true } },
        ).catch(() => null);
    });
    const publicTtl = Math.min(5000, Math.floor(config.refreshInterval / 2));
    const authTtl = Math.min(2000, publicTtl);
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'public/hydro-xcpcio/manifest.json'), 'utf8'));
    const profileFields = config.profileFields || defaultProfileFields;
    const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
    const audiencePath = (tdoc: Tdoc) => `${contestBase(tdoc)}/xcpcio-audience`;
    const publicPath = (tdoc: Tdoc) => `${contestBase(tdoc)}/xcpcio-public`;
    /**
     * The contest's board data with its board rules: 过题后忽略再次提交 for everyone, and before the freeze the CCPC
     * board's hidden labels for every public projection (`realtime` false). Every channel reads it through here.
     */
    const qualification = applyQualification(ctx, (tdoc, identity) => loadContestData(tdoc, true, identity, true),
        (tdoc) => loadRoster(tdoc, profileFields));
    const jury = juryStore(ctx.db);
    const rawData = async (tdoc: Tdoc, realtime: boolean, identity = false, results: boolean | 'live' = false, saved?: BoardSettings) =>
        loadContestData(tdoc, realtime, identity, results, identity && (saved || await loadSettings(tdoc)).showIdentity ? ctx.db : undefined);
    const loadData = async (tdoc: Tdoc, realtime: boolean, identity = false, results: boolean | 'live' = false, saved?: BoardSettings, mode: 'rank' | 'display' | 'archive' = 'rank', savedJury?: JuryState) => {
        const settings = saved || await loadSettings(tdoc);
        const [input, state, decision] = await Promise.all([rawData(tdoc, realtime, identity, results, settings), savedJury ?? jury.load(tdoc),
            mode === 'archive' ? null : qualification(tdoc)]);
        const data = decision ? scoreData(input, decision, mode === 'display') : input;
        return applyBoardRules(applyJury(data, state, tdoc.pids, !realtime), settings, tdoc, Date.now(), realtime);
    };
    const archiveData: typeof loadData = (tdoc, realtime, identity, results, settings) =>
        loadData(tdoc, realtime, identity, results, settings, 'archive');
    const respond = async (handler: Handler, tdoc: Tdoc, realtime: boolean, json: boolean, view: 'member' | 'audience' | 'public' | 'contestant' = 'member', saved?: BoardSettings) => {
        if (!enabled(tdoc, 'board')) throw new NotFoundError('本场比赛未启用 XCPCIO 榜单');
        // Hydro's scoreboard route also calls its path parameter "view"; read the query itself.
        const perspective = new URLSearchParams(handler.request.querystring).get('view');
        const audience = view === 'audience' || (view === 'member' && perspective === 'audience');
        const publicView = view === 'public' || audience;
        const beforeStart = publicView && Date.now() <= tdoc.beginAt.getTime();
        if (audience) {
            handler.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!handler.user.own(tdoc)) {
                handler.checkPerm(PERM.PERM_EDIT_CONTEST);
                if (tdoc.assign?.length && !handler.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)) {
                    const groups = await UserModel.listGroup(tdoc.domainId, handler.user._id);
                    if (!groups.some((group) => tdoc.assign!.includes(group.name))) throw new ForbiddenError('不在比赛分组中');
                }
            }
            realtime = false;
        }
        if (publicView && !beforeStart && !ContestModel.canShowScoreboard.call(handler, tdoc, false)) {
            throw new ForbiddenError('比赛榜单暂未开放');
        }
        const settings = saved || await loadSettings(tdoc);
        if (realtime && !handler.user.own(tdoc)) handler.checkPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        handler.response.addHeader('Cache-Control', 'no-store');
        // Same rule as Hydro's native board, plus the per-contest opt-in for everyone else.
        const identity = settings.showIdentity || (view !== 'contestant' && !publicView && handler.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO));
        const ended = ContestModel.isDone(tdoc);
        const frozen = ContestModel.isLocked(tdoc) && !realtime;
        const board = async (savedJury?: JuryState) => {
            const data = beforeStart
                ? beforeContestBoard(scoreData(await rawData(tdoc, false, identity, false, settings), await qualification(tdoc), true), settings)
                : await loadData(tdoc, realtime, identity, false, settings, 'display', savedJury);
            return displaySpecialAwards(enhanceBoard(data, settings, { identity }), settings, ended && !beforeStart, frozen);
        };
        if (json || handler.request.json) {
            const ttl = publicView ? publicTtl : authTtl;
            const savedJury = realtime || beforeStart ? undefined : await jury.load(tdoc);
            const juryRevision = savedJury?.revision ?? 0;
            const key = `${settingsKey(tdoc.domainId, `${tdoc.docId}`)}@${settingsVersion.get(settings) ?? 0}:${audience ? 'audience' : publicView ? 'public' : 'member'}:${beforeStart}:${ended}:${frozen}:${realtime ? 1 : 0}:${identity ? 1 : 0}:${juryRevision}`;
            const now = Date.now();
            for (const [cached, entry] of publicCache) if (entry.expires <= now) publicCache.delete(cached);
            let entry = publicCache.get(key);
            if (!entry) {
                entry = { expires: now + ttl, body: board(savedJury) };
                entry.body.catch(() => publicCache.delete(key));
                publicCache.set(key, entry);
            }
            handler.response.body = await entry.body;
            return;
        }
        if (view === 'contestant') {
            const base = contestBase(tdoc);
            handler.response.template = 'xcpcio_plus_board.html';
            handler.response.body = {
                ccBoard: true, title: tdoc.title, tdoc: { title: tdoc.title }, hideSubmissions: true,
                runtimeJson: toScriptJson({ dataSource: `${base}/cc-board?json=true#allInOne=true`, refreshInterval: config.refreshInterval }),
                assetBase: manifest.base, js: manifest.js, css: manifest.css,
            };
            return;
        }
        const owner = handler.user.own(tdoc);
        const canManage = owner || handler.user.hasPerm(PERM.PERM_EDIT_CONTEST);
        const canRealtime = owner || handler.user.hasPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD);
        const base = contestBase(tdoc);
        const dataPath = audience ? audiencePath(tdoc) : publicView ? publicPath(tdoc) : `${base}/scoreboard/xcpcio-plus`;
        handler.response.template = 'xcpcio_plus_board.html';
        handler.response.body = {
            tdoc: publicView ? { title: tdoc.title, domainId: tdoc.domainId, docId: tdoc.docId } : tdoc,
            audienceUrl: canManage && !audience ? audiencePath(tdoc) : null,
            perspectiveUrl: canManage && !audience && !publicView ? `${base}/perspective` : null,
            managerUrl: !audience ? null : beforeStart && !owner ? `${base}/xcpcio-settings` : `${base}/scoreboard/xcpcio-plus?view=manager`,
            settingsUrl: canManage && !audience ? `${base}/xcpcio-settings` : null,
            publicUrl: settings.publicAccess && !publicView ? publicPath(tdoc) : null,
            // Only while frozen does the realtime board differ from what everyone sees.
            realtimeUrl: !audience && canRealtime && !realtime && ContestModel.isLocked(tdoc) ? `${base}/scoreboard/xcpcio-plus?realtime=true` : null,
            frozenUrl: realtime ? `${base}/scoreboard/xcpcio-plus` : null,
            // Hydro's own 解除封榜 (ContestScoreboardHandler.postUnlock, which checks the permission again); it
            // needs the contest to have ended. Also on the public page, where managers land when it is enabled.
            unlock: !audience && canManage && tdoc.lockAt && !tdoc.unlocked
                ? { url: `${base}/scoreboard`, ready: ContestModel.isDone(tdoc) } : null,
            // While the contest runs, the per-submission feed is for staff only. The page hides it;
            // the board data itself still needs every (result-masked) submission to rank.
            hideSubmissions: beforeStart || (!ended && (audience || (!canManage && !canRealtime))),
            runtimeJson: toScriptJson({
                dataSource: `${dataPath}?json=true${!publicView && perspective === 'manager' ? '&view=manager' : ''}${realtime ? '&realtime=true' : ''}#allInOne=true`,
                refreshInterval: config.refreshInterval,
            }),
            assetBase: manifest.base, js: manifest.js, css: manifest.css, realtime,

        };
    };

    /** Atomically updates checked settings with optimistic revision CAS so concurrent edits never drop fields. */
    const updateSettings = async (tdoc: Tdoc, mutate: (current: BoardSettings) => BoardSettings, uid: number, expectedVersion?: string, reason = '工作台快捷设置', base?: unknown) => {
        const key = settingsKey(tdoc.domainId, `${tdoc.docId}`);
        await loadSettings(tdoc);
        const teams = await loadRoster(tdoc, profileFields);
        const teamIds = new Set(teams.map((team) => team.team_id));
        for (let attempt = 0; attempt < 6; attempt++) {
            const doc = await collection.findOne({ _id: key });
            const current = normalizeSettings(doc?.settings || { ...defaultSettings, manualOnly: true, publicAccess: !!config.publicByDefault });
            checkRevision(current, base);
            if (expectedVersion !== undefined && expectedVersion !== versionOf(doc)) {
                throw Object.assign(new ValidationError('config', '设置已由其他管理员修改。已保留当前输入，请刷新核对后再保存。'), { status: 409 });
            }
            let settings: BoardSettings;
            try {
                // Participants can leave between page load and save; drop them instead of rejecting the form.
                settings = pruneMembers(mutate(current), teamIds);
                checkBoardNames(settings, reservedBoardNames(teams, settings));
            } catch (error) {
                throw new ValidationError('config', error instanceof Error ? error.message : '无效设置');
            }
            const nextRevision = typeof doc?.revision === 'number' ? doc.revision + 1 : 1;
            const set = { settings, revision: nextRevision, updatedBy: uid, updatedAt: new Date(), unlockCheckAt: unfreezeAt(tdoc, settings.autoUnfreezeMinutes) };
            const committed = async () => {
                settingsVersion.set(settings, versionOf({ _id: key, ...set }));
                ctx.broadcast('xcpcio/ccs-touch', key);
                await history.write(tdoc, uid, '榜单与计分', reason, current, settings);
                return settings;
            };
            try {
                if (!doc) {
                    const insertOne = (collection as { insertOne?: (value: unknown) => Promise<unknown> }).insertOne;
                    if (typeof insertOne === 'function') await insertOne.call(collection, { _id: key, ...set });
                    else await collection.updateOne({ _id: key }, { $set: set }, { upsert: true });
                    return committed();
                }
                const filter: Record<string, unknown> = typeof doc.revision === 'number'
                    ? { _id: key, revision: doc.revision }
                    : { _id: key, revision: { $exists: false }, updatedAt: doc.updatedAt !== undefined ? doc.updatedAt : { $exists: false } };
                const result = await collection.updateOne(filter, { $set: set }) as { matchedCount?: number } | undefined;
                if (!result || (result.matchedCount ?? 0) > 0) {
                    return committed();
                }
            } catch (error) {
                if ((error as { code?: number })?.code !== 11000) throw error;
            }
        }
        throw new ValidationError('config', '配置正在被其他操作同时修改，请重试');
    };
    class SettingsHandler extends Handler {
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            domainId = this.domain._id;
            const contest = await ContestModel.get(domainId, tid);
            if (!contest) throw new NotFoundError('Contest not found');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user.own(contest)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            if (contest.rule !== 'acm') throw new ValidationError('tid', '仅支持 ACM 比赛');
            this.tdoc = contest;
        }

        async get() {
            const teams = await loadRoster(this.tdoc, profileFields);
            const settings = await loadSettings(this.tdoc);
            this.response.template = 'xcpcio_plus_settings.html';
            this.response.body = {
                tdoc: this.tdoc,
                contestUrl: contestBase(this.tdoc), controlUrl: `${contestBase(this.tdoc)}/control`,
                boardEnabled: enabled(this.tdoc, 'board'),
                audienceUrl: audiencePath(this.tdoc),
                boardUrl: `${contestBase(this.tdoc)}/scoreboard/xcpcio-plus`,
                resolverUrl: enabled(this.tdoc, 'resolver') ? `${contestBase(this.tdoc)}/resolver` : null,
                screensUrl: enabled(this.tdoc, 'screens') ? `${contestBase(this.tdoc)}/screens` : null,
                publicUrl: publicPath(this.tdoc),
                ccsUrl: `/d/${encodeURIComponent(this.tdoc.domainId)}/ccsapi/contests/${this.tdoc.docId}`,
                replacementEnabled: config.asDefault,
                codeBase: resolverCodeBase(manifest.base),
                assetBase: manifest.base,
                settingsJson: toScriptJson({ settings, boardEnabled: enabled(this.tdoc, 'board'), fields: contestFields, versions: revisions(settings), baseVersion: settingsVersion.get(settings), teams, filterFields: rosterFields(teams, profileFields) }),
            };
        }

        @param('config', Schema.string().required())
        async post(_domainId: string, raw: string) {
            let settings: BoardSettings;
            let baseVersion: string;
            let reason: string;
            let versions: unknown;
            try {
                if (raw.length > 8000000) throw new Error('设置内容过大');
                const input = JSON.parse(raw);
                versions = input?.versions;
                reason = editReason(input?.reason, '榜单详细设置');
                baseVersion = input?.baseVersion ?? '0:0';
                if (typeof baseVersion !== 'string') throw new Error('设置版本无效');
                settings = normalizeSettings({ ...input, manualOnly: true });
            } catch (error) {
                throw new ValidationError('config', error instanceof Error ? error.message : '无效设置');
            }
            try {
                await updateSettings(this.tdoc, () => settings, this.user._id, baseVersion, reason, versions);
            } catch (error) {
                if (!(error instanceof RevisionConflict)) throw error;
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            this.response.redirect = `${contestBase(this.tdoc)}/xcpcio-settings?saved=1`;
        }
    }

    // Hydro's native scoreboard rejects non-owners before the start, even with edit permission.
    class AudienceBoardHandler extends Handler {
        @param('tid', Types.ObjectId)
        @param('json', (value: unknown) => Types.Boolean[0](value), true)
        async get(_domainId: string, tid: ObjectId, json = false) {
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc || tdoc.rule !== 'acm') throw new NotFoundError('Contest not found');
            await respond(this, tdoc, false, json, 'audience');
        }
    }

    class PublicBoardHandler extends Handler {
        noCheckPermView = true;
        tdoc!: Tdoc;
        savedSettings!: BoardSettings;

        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            domainId = this.domain._id;
            const tdoc = await ContestModel.get(domainId, tid);
            if (!tdoc || tdoc.rule !== 'acm') throw new NotFoundError('Contest not found');
            this.savedSettings = await loadSettings(tdoc);
            if (!this.savedSettings.publicAccess) throw new NotFoundError('Public scoreboard is disabled');
            this.tdoc = tdoc;
        }

        @param('json', (value: unknown) => Types.Boolean[0](value), true)
        @param('realtime', (value: unknown) => Types.Boolean[0](value), true)
        async get(_domainId: string, json = false, realtime = false) {
            if (realtime) throw new ForbiddenError('公开链接不提供未公开的实时结果');
            await respond(this, this.tdoc, false, json, 'public', this.savedSettings);
        }
    }

    ctx.Route('contest_xcpcio_plus_settings', '/contest/:tid/xcpcio-settings', SettingsHandler);
    const links = new ContestLinks<Tdoc>();
    applyResolver(ctx, { links, loadSettings, loadData: archiveData, loadJury: jury.load, qualification, sessionDays: config.resolverSessionDays ?? 0 });
    const history = contestHistory(ctx);
    applyDesktop(ctx);
    applySiteRegistration(ctx);
    applyParticipantPrint(ctx);
    const ccVenue = applyVenue(ctx);
    const monitor = applyMonitor(ctx);
    // 气球配送: its balloons feed the 气球配送图 screen, its tickets the print servers' receipt printers.
    // Links that work without a Hydro login register here, so they can be revoked after the contest.
    const balloons = applyBalloons(ctx, { loadSettings, links, jury: jury.load });
    const reactions = config.live !== false && config.liveCapture !== false ? applyReactions(ctx, {
        loadSettings, loadData: rawData, links, screenDuringContest: async (tdoc): Promise<boolean> => enabled(tdoc, 'live') && !!(await live?.capture?.get(tdoc))?.screenDuringContest,
    }) : undefined;
    applyScreens(ctx, { loadSettings, loadJury: jury.load, loadData: (tdoc, settings) => loadData(tdoc, false, settings.showIdentity, false, settings, 'display'),
        qualification, machines: monitor.machines, balloons: balloons.screen, balloonColors: balloons.screenColors, links,
        screenVideos: reactions?.screenVideos, playScreenVideo: reactions?.playScreenVideo, screenLayouts: reactions?.screenLayouts });
    applyOverview(ctx, { loadSettings, loadData });
    const { contestProblems } = createCcsSourceLoader(Hydro);
    const results = applyResults(ctx, { loadSettings, loadData: archiveData, loadJury: jury.load, qualification, loadProblems: async tdoc =>
        (await contestProblems(tdoc)).map(({ title, testCount, timeLimitMs, memoryMb, colorName }) => ({ title, testCount, timeLimitMs, memoryMb, colorName })),
    });
    ctx.on('app/started', () => removeRetiredCertificates(ctx.db));
    // 选手视角: Hydro's contest pages as one team sees them (team names as on the board, identities shown).
    applyPerspective(ctx, { teams: async (tdoc) => (await rawData(tdoc, true, true)).teams
        .map((team) => ({ uid: Number(team.team_id), name: team.name, school: team.organization || '' })).filter((team) => Number.isSafeInteger(team.uid)) });
    applyCcs(ctx, { loadSettings, loadData: rawData, qualification, loadJury: jury.load });
    applyManage(ctx, { machines: monitor.machines, links });
    applyPresence(ctx, links);
    applySubmit(ctx, jury.load);
    const printers = applyPrintServers(ctx, { receipts: balloons.receipts });
    applyRelayAdmin(ctx);
    const live = config.live !== false
        ? applyLive(ctx, { loadSettings, loadData: (tdoc, identity) => loadData(tdoc, false, identity, 'live'), capture: config.liveCapture !== false, publicVideos: reactions?.publicVideos, staffReplay: reactions?.staffReplay, captureStunPort: config.liveCaptureStunPort ?? 3478, links })
        : null;
    if (live?.capture) applyCaptureAlerts(ctx);
    applySites(ctx, live?.cc);
    applyContestCenter(ctx, ccVenue.bind, jury.load, (h, t, json) => respond(h, t, false, json, 'contestant'), live?.cc);
    const desk = applyClarificationDesk(ctx, { links, liveTicker: live?.announceOnTicker });
    applyJuryRoutes(ctx, { store: jury, correct: desk.correct, loadData: (tdoc) => archiveData(tdoc, true, true, true), snapshot: results.snapshot });
    const inspect = async (tdoc: Tdoc) => {
        const [data, state] = await Promise.all([loadData(tdoc, true, false, true), jury.load(tdoc)]);
        return { pending: data.submissions.filter(r => r.status === 'PENDING' || r.status === 'FROZEN').length,
            holds: state.holds.filter(hold => tdoc.pids.includes(hold.pid)).length };
    };
    applyControl(ctx, {
        center: { machines: monitor.machines, qualification, printers, capture: !!live?.capture },
        roster: (tdoc) => loadRoster(tdoc, profileFields),
        loadAwardData: (tdoc, settings) => loadData(tdoc, true, false, false, settings),
        version: (settings) => settingsVersion.get(settings), loadSettings, updateSettings, reactions,
        inspect, health: tdoc => inspectContest(ctx, tdoc, { machines: monitor.machines, printers, snapshots: results.list, review: inspect, capture: live?.capture || undefined }),
        balloons: balloons.control, capture: live?.capture ?? null, cc: live?.cc, announce: desk.correct, live: !!live,
    });
    ctx.Route('contest_xcpcio_plus_audience', '/contest/:tid/xcpcio-audience', AudienceBoardHandler, PERM.PERM_VIEW_CONTEST_SCOREBOARD);
    ctx.Route('contest_xcpcio_plus_public', '/contest/:tid/xcpcio-public', PublicBoardHandler);
    // Hydro's native views read aggregate contest status without the jury's publication rules.
    ctx.on('handler/before/ContestScoreboard#get', async (handler: Handler) => {
        const { tdoc } = handler as Handler & { tdoc?: Tdoc };
        const view = handler.args.view ?? 'default';
        if (tdoc?.rule !== 'acm' || view === 'xcpcio-plus') return;
        if (handler.user.own(tdoc) || handler.user.hasPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD)) return;
        if (ContestModel.isNotStarted(tdoc) || !ContestModel.canShowScoreboard.call(handler, tdoc, true)) return;
        if (!activeHolds(await jury.load(tdoc), tdoc.pids).length) return;
        if (view !== 'default' || !enabled(tdoc, 'board')) throw new ForbiddenError('部分题目的结果暂缓公布，暂无法查看此榜单');
        const query = new URLSearchParams(handler.request.querystring);
        query.delete('view');
        query.delete('realtime');
        handler.response.redirect = `${contestBase(tdoc)}/scoreboard/xcpcio-plus${query.size ? `?${query}` : ''}`;
        handler.response.addHeader('Cache-Control', 'no-store');
        return 'cleanup';
    });
    // CCPC 新榜单模式: Hydro's own board views (HTML, CSV) show every label; until the freeze they are for staff only.
    ctx.on('handler/before-prepare', async (handler: Handler) => {
        const match = /\/contest\/([a-f\d]{24})\/scoreboard\/([^/?#]+)\/?$/i.exec(handler.context.originalPath || handler.request.path);
        if (!match || match[2] === 'xcpcio-plus') return;
        const tdoc = await ContestModel.get(handler.domain._id, new ObjectId(match[1]));
        if (!tdoc || tdoc.rule !== 'acm' || !enabled(tdoc, 'board')) return;
        if (handler.user.own(tdoc) || handler.user.hasPerm(PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD)) return;
        if (labelsHidden((await loadSettings(tdoc)).ccpcBoard, tdoc, Date.now())) throw new ForbiddenError('封榜前隐藏题号期间不提供此榜单');
    });
    ctx.i18n.load('zh', {
        'XCPCIO Plus': 'XCPCIO 增强榜',
        contest_xcpcio_plus_settings: '榜单规则与奖项',
        contest_xcpcio_submit_client: '选手命令行 submit',
    });
    ctx.i18n.load('en', { contest_xcpcio_submit_client: 'Contestant submit CLI' });
    ctx.inject(['scoreboard', 'server'], ({ scoreboard, server }) => {
        scoreboard.addView('xcpcio-plus', 'XCPCIO Plus', { tdoc: 'tdoc', realtime: (value: unknown) => Types.Boolean[0](value), json: (value: unknown) => Types.Boolean[0](value) }, {
            async display({ tdoc, realtime, json }) {
                await respond(this, tdoc, !!realtime, !!json);
            },
            supportedRules: ['acm'],
        });
        // Handler layers run before native route/domain permission checkers and contest assignment checks.
        server.addHandlerLayer('xcpcio-plus-replacement', async (context, next) => {
            const route = replacementRequest(context.path, context.querystring || '');
            if (!route || context.pendingError || !['GET', 'HEAD'].includes(context.method)) return next();
            const domainId = context.HydroContext?.domain?._id || context.domainId;
            if (typeof domainId !== 'string') return next();
            const tdoc = await ContestModel.get(domainId, new ObjectId(route.tid));
            if (!tdoc || tdoc.rule !== 'acm' || !enabled(tdoc, 'board')) return next();
            const settings = await loadSettings(tdoc);
            // While the CCPC board hides labels, Hydro's own board (which shows them) is never served.
            const sealed = labelsHidden(settings.ccpcBoard, tdoc, Date.now());
            if (!route.audience && (route.enhanced ? !settings.publicAccess : !sealed && (!config.asDefault || !settings.replaceNative))) return next();
            const target = route.audience ? audiencePath(tdoc) : settings.publicAccess ? publicPath(tdoc) : `${contestBase(tdoc)}/scoreboard/xcpcio-plus`;
            const url = `${target}${route.query ? `?${route.query}` : ''}`;
            const response = context.HydroContext?.response;
            if (!response) { context.redirect(url); return; }
            // Hydro's outermost response layer rewrites the Koa response after this stack
            // unwinds, which turns a plain ctx.redirect() into `200 {}`. Hand the target to
            // that layer; the placeholder handler stops it from logging an unhandled request.
            response.redirect = url;
            context.handler ||= {};
        });
    });
}
