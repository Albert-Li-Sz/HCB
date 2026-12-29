import { applyCenterList } from './ops-center-routes';
import { centerSnapshot, centerHost, type CenterSources } from './ops-center';
import { changeCCVersion } from './cc-contest-version';
import { validVersionChange } from './desktop-access';
import { managesContest } from './contest-manager';
import { isPointsRule, deskSiteAccess, supportedRule } from './contest-sites';
import { initializeMixedSites, readSitePlan } from './site-store';
import { isDesk, deskGrant } from './workstations';
import { applyAudit } from './audit-routes';
import type { CCCamera } from './cc-camera';
import { handover, incidentStatus } from './entry-handover';
import { canEditContest, saveSchedule, scheduleView } from './contest-schedule';
import { applyContestCopy } from './copy-routes';
import { changeDivision } from './desktop-divisions';
import type { RosterTeam } from './roster';
import { enabled as serviceEnabled, profileOf, featureNames, featureState, acmOnly } from './contest-features';
import { featureStore } from './feature-store';
import { currentEpoch, entryMatch, entryOf, nextEntry } from './contest-entry';
import { isScenarioId, scenarioEntry, scenarioPlan, scenarioState, type ScenarioOptions } from './contest-scenarios';
import { checkRevision, contestFields, contestHistory, editReason, revisions, RevisionConflict } from './contest-ops';
import type { ReviewState, inspectContest } from './contest-health';
import { preflight, type CheckInputs } from './preflight';
import { startTrial, trialStatus, type JudgeTrial } from './preflight-trial';
import { formatShortDateTime, timeZone, zoneLabel } from './time-zone';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, type Context, DocumentModel, Handler, ProblemModel, SystemModel, NotFoundError, ObjectId, param, PERM, PRIV, type Tdoc, Types, ValidationError,
} from 'hydrooj';
import type { BoardData } from './board';
import { type BalloonSettings } from './balloons';
import { applyPreset, contestPhase, controlMedalCounts, patchBoard, presetChanges, presetIds, presetOf, presets, type PresetId } from './control';
import { applyAutoUnfreeze } from './auto-unfreeze';
import type { CaptureSettings } from './live/capture';
import { contestRelay, relayAvailable } from './live/video-relay';
import { resolverCodeBase } from './resolver-data';
import { type BoardSettings, toScriptJson } from './settings';

class ControlError extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

/**
 * 比赛配置与工作台 (/contest/:tid/control): the board's rules, awards and access, the balloons, printing, the public
 * screens and 解除封榜 on one page, each saved through its own module.
 */
export function applyControl(ctx: Context, dependencies: {
    center: CenterSources;
    cc?: Pick<CCCamera, 'close'>;
    announce?: (t: Tdoc, pid: number, text: string, ip: string, id: ObjectId) => Promise<{ warning?: string }>;
    roster: (tdoc: Tdoc) => Promise<RosterTeam[]>;
    loadAwardData: (tdoc: Tdoc, settings: BoardSettings) => Promise<BoardData>;
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
    version: (settings: BoardSettings) => string | undefined;
    updateSettings: (tdoc: Tdoc, mutate: (current: BoardSettings) => BoardSettings, uid: number,
        expected?: string, reason?: string, base?: unknown) => Promise<BoardSettings>;
    inspect(tdoc: Tdoc): Promise<ReviewState>;
    health(tdoc: Tdoc): ReturnType<typeof inspectContest>;
    balloons: { get: (tdoc: Tdoc) => Promise<BalloonSettings>;
        checkTickets: (tdoc: Tdoc, now: number) => Promise<NonNullable<CheckInputs['tickets']>>;
        save: (tdoc: Tdoc, input: unknown, uid: number, base?: unknown, reason?: string) => Promise<BalloonSettings> };
    capture: { get: (tdoc: Tdoc) => Promise<CaptureSettings>;
        save: (tdoc: Tdoc, input: unknown, uid: number, base?: unknown, reason?: string) => Promise<CaptureSettings> } | null;
    reactions?: { summary(tdoc: Tdoc): Promise<{ready: number; waiting: number; failed: number; publicEnabled: boolean}>;
        setPublic(tdoc: Tdoc, enabled: boolean): Promise<unknown> };
    live: boolean;
}) {
    applyAudit(ctx);
    applyContestCopy(ctx, dependencies.loadSettings);
    const history = contestHistory(ctx);
    const profiles = featureStore(ctx);
    const recordUnlock = (tdoc: Tdoc, uid: number, reason: string) =>
        history.write(tdoc, uid, '解除封榜', reason, { unlocked: false }, { unlocked: true });
    applyAutoUnfreeze(ctx, dependencies.inspect, tdoc => recordUnlock(tdoc, 0, '满足自动解封条件'));
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version);
    applyCenterList(ctx, codeBase);
    const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
    const unavailable = {
        ...(!dependencies.live ? { live: '站点未启用直播导播' } : {}),
        ...(!dependencies.capture ? { capture: '站点未启用画面采集', recording: '站点未启用画面采集' } : {}),
        ...(!dependencies.capture || !dependencies.reactions ? { reactions: '站点未启用画面采集或反应视频服务' } : {}),
    };

    function unavailableFor(tdoc: Tdoc) {
        return isPointsRule(tdoc.rule) ? { ...unavailable, ...Object.fromEntries(acmOnly.map(key => [key, '本场使用 Hydro 得分制'])) } : unavailable;
    }

    function contestInfo(tdoc: Tdoc) {
        return {
            title: tdoc.title, rule: tdoc.rule, beginAt: tdoc.beginAt, endAt: tdoc.endAt, lockAt: tdoc.lockAt || null, unlocked: !!tdoc.unlocked,
            phase: contestPhase(tdoc, Date.now()), allowPrint: !!(tdoc as { allowPrint?: boolean }).allowPrint,
        };
    }

    async function scenarioOptions(tdoc: Tdoc, canApply: boolean, capture: CaptureSettings | null, balloons: BalloonSettings): Promise<ScenarioOptions> {
        const now = Date.now();
        const scope = { domain: tdoc.domainId, tid: String(tdoc.docId) };
        const key = `${scope.domain}/${scope.tid}`;
        const entry = entryOf(tdoc);
        const occupied = canApply && now < +tdoc.beginAt && !entry.locked ? Promise.all([
            ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, attend: 1, startAt: { $type: 'date' } }).limit(1).hasNext(),
            ctx.db.collection('hcb.venues').findOne({ _id: key, labPublished: true, 'lab.published': { $ne: null } }, { projection: { _id: 1 } }),
            ctx.db.collection('hcb.machines').findOne({ key, ...currentEpoch(tdoc), device: { $ne: '' } }, { projection: { _id: 1 } }),
            entry.mode === 'cc' ? ctx.db.collection('hcb.cc.grants').findOne({ ...scope, version: entry.revision,
                team: { $exists: true }, expires: { $gt: new Date(now) } }, { projection: { _id: 1 } }) : null,
        ]) : [];
        const [relay, evidence, plan] = await Promise.all([dependencies.capture ? contestRelay(ctx, key) : null, occupied, readSitePlan(ctx, tdoc, 0)]);
        return { canApply, now, unavailable: unavailableFor(tdoc), sitesEnabled: !!plan, relayAvailable: relay !== null && relayAvailable(relay), participantsEntered: evidence.some(Boolean),
            capture, balloonsEnabled: balloons.enabled };
    }

    async function state(tdoc: Tdoc, systemAdmin: boolean, canVerdict: boolean, canBoard: boolean, canManage: boolean, canApplyScenario: boolean) {
        const [board, balloons, capture, reactions] = await Promise.all([
            dependencies.loadSettings(tdoc), dependencies.balloons.get(tdoc), dependencies.capture?.get(tdoc) ?? null,
            dependencies.reactions?.summary(tdoc),
        ]);
        const base = contestBase(tdoc);
        const points = isPointsRule(tdoc.rule);
        const [services, scenario] = await Promise.all([profiles.read(tdoc, canManage), scenarioOptions(tdoc, canApplyScenario, capture, balloons)]);
        return {
            services: { ...services, unavailable: unavailableFor(tdoc), scenarios: scenarioState(tdoc, scenario),
                ...(isPointsRule(tdoc.rule) ? { excluded: acmOnly } : {}) },
            versions: {
                board: revisions(board), balloons: revisions(balloons), capture: capture && revisions(capture),
                print: revisions({ allowPrint: !!(tdoc as { allowPrint?: boolean }).allowPrint }),
                reactions: reactions && revisions({ publicEnabled: reactions.publicEnabled }),
                unlock: revisions({ unlocked: !!tdoc.unlocked, lockAt: tdoc.lockAt, endAt: tdoc.endAt }),
            },
            fields: contestFields, canVerdict: !points && canVerdict, systemAdmin,
            contest: contestInfo(tdoc),
            preset: presetOf(board, balloons),
            presets: presetIds.map((id) => ({ id, name: presets[id].name, changes: presetChanges(id, board, balloons) })),
            board: {
                tieBreak: board.tieBreak, ccpcBoard: board.ccpcBoard, ignoreAfterAccept: board.ignoreAfterAccept, autoUnfreezeMinutes: board.autoUnfreezeMinutes, unfreezePolicy: board.unfreezePolicy,
                medalCounts: isPointsRule(tdoc.rule) || board.medalBasis === 'count' ? board.medals : controlMedalCounts(board, await dependencies.loadAwardData(tdoc, board)),
                podiumCounts: board.podiumCounts,
                goldCitation: board.goldCitation, silverCitation: board.silverCitation, bronzeCitation: board.bronzeCitation,
                medals: board.medals, medalBasis: board.medalBasis, medalBase: board.medalBase, medalRounding: board.medalRounding, medalFixed: board.medalFixed, honors: board.honors,
                medalRanking: board.medalRanking, medalSameScore: board.medalSameScore, unofficialMedals: board.unofficialMedals,
                podiumEnabled: board.podiumEnabled, podiumBasis: board.podiumBasis, podiumTie: board.podiumTie, podiumNames: board.podiumNames,
                firstSolve: board.firstSolve, unofficialFirstSolve: board.unofficialFirstSolve,
                schoolBoards: board.schoolBoards, participationBoards: board.participationBoards, manualBoards: board.manualBoards.length,
                specialAwards: board.specialAwards.length,
                publicAccess: board.publicAccess, showIdentity: board.showIdentity, ccsApi: board.ccsApi,
            },
            balloons: { enabled: balloons.enabled, afterFreeze: balloons.afterFreeze, encourageCount: balloons.encourageCount, first: balloons.first, teamColors: balloons.teamColors, tickets: balloons.tickets.enabled },
            reactions,
            capture: capture && {
                clips: capture.recording.clips.enabled, archive: capture.recording.archive.enabled,
                enabled: capture.enabled, screenDuringContest: capture.screenDuringContest, webcam: capture.webcam,
                monitorOnly: capture.monitorOnly, allowBroadcast: capture.allowBroadcast,
            },
            links: {
                sites: base + '/sites',
                submit: entryOf(tdoc).mode === 'web' || scenario.sitesEnabled ? base + '/submit-client' : null,
                settings: points ? null : base + '/xcpcio-settings',
                board: points ? base + '/scoreboard' : canBoard ? base + '/scoreboard/xcpcio-plus' : null,
                audience: !points && canBoard ? base + '/xcpcio-audience' : null,
                publicBoard: !points && board.publicAccess ? base + '/xcpcio-public' : null,
                results: `${base}/results`, perspective: `${base}/perspective`, jury: points ? null : base + '/jury',
                resolver: points ? null : base + '/resolver', screens: points ? null : base + '/screens',
                reactions: !points && reactions ? base + '/reactions/manage' : null, balloons: points ? null : base + '/balloons',
                live: !points && dependencies.live ? base + '/live' : null, capture: dependencies.capture ? `${base}/live/capture` : null,
                presence: `${base}/presence`, monitor: `${base}/monitor`, overview: `${base}/overview`, desk: `${base}/clarification-desk`,
                printers: systemAdmin ? '/manage/xcpcio-printers' : null,
                judges: systemAdmin ? '/manage/xcpcio-judges' : null, seats: canManage ? base + '/workstations' : null, edit: `${base}/edit`,
            },
        };
    }

    abstract class ControlBase extends Handler {
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            if (!this.user._id) throw new ControlError('请登录比赛管理账号', 403);
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!isDesk(this, tdoc) && !managesContest(this.user, tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            if (!supportedRule(tdoc.rule)) throw new ControlError('本场比赛不支持 HCB 配置');
            if (isPointsRule(tdoc.rule) && (this instanceof DivisionsHandler ||
                ['board', 'divisions', 'balloons', 'preset', 'unlock', 'reactions'].includes(this.request.body?.operation)))
                throw new ControlError('得分制比赛使用 Hydro 原生榜单和复评', 400);
            this.tdoc = tdoc;
        }

        get canAnnounce() {
            return !!dependencies.announce && serviceEnabled(this.tdoc, 'desk') &&
                (!isDesk(this, this.tdoc) || isDesk(this, this.tdoc, 'desk'));
        }

        payload(input: string): Record<string, unknown> {
            try {
                const value = JSON.parse(input);
                if (value && typeof value === 'object' && !Array.isArray(value)) return value;
            } catch { /* below */ }
            throw new ControlError('请求格式无效');
        }

        input(raw: string, fallback = '工作台快捷设置') {
            const { _versions, _reason, ...patch } = this.payload(raw);
            if (_versions != null && (typeof _versions !== 'object' || Array.isArray(_versions))) throw new ControlError('无效的配置版本');
            const versions = (_versions || {}) as Record<string, unknown>;
            return { patch, versions, reason: editReason(_reason, fallback) };
        }

        async onerror(error: Parameters<Handler['onerror']>[0]) {
            // The modules' own validation (settings, balloons, capture) speaks Chinese; Hydro's errors carry a code.
            const hydro = typeof (error as { code?: unknown }).code === 'number';
            if (error instanceof ValidationError || (error instanceof Error && !hydro)) {
                this.response.status = (error as { status?: number }).status ?? 400;
                const detail = (error as { params?: unknown[] }).params?.[1];
                this.response.body = { error: typeof detail === 'string' && detail ? detail : error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    class ControlHandler extends ControlBase {
        @param('payload', Types.String)
        async postEmergency(_domainId: string, input: string) {
            if (await readSitePlan(ctx, this.tdoc, 0)) throw new ControlError('本场按分区参赛，不能覆盖全场入口', 409);
            const { patch, reason } = this.input(input, '');
            this.response.body = await handover(ctx, this.tdoc, this.user, patch, reason, dependencies.cc);
        }

        @param('payload', Types.String)
        async postSchedule(_domainId: string, input: string) {
            const { patch, reason } = this.input(input, '');
            const action = patch.extendMinutes !== undefined ? '比赛延时' : patch.delayMinutes !== undefined ? '整体顺延'
                : patch.freezeMinutes !== undefined ? '调整封榜' : '';
            if (action && !reason) throw new ControlError('请填写本次赛程调整原因');
            if (patch.announce && (!action || !this.canAnnounce)) throw new ControlError('请联系本场答疑与公告负责人', 403);
            const next = await saveSchedule(ctx,this.user,this.tdoc,patch);
            const summary = (t:Tdoc) => ({title:t.title,beginAt:t.beginAt,endAt:t.endAt,lockAt:t.lockAt || null,
                pids:t.pids,restricted:!!t.assign?.length});
            await history.write(this.tdoc,this.user._id,action || '赛程与题单',reason || '赛程与题单',summary(this.tdoc),summary(next));
            const warnings: string[] = [];
            if (patch.freezeMinutes !== undefined) {
                try { await ContestModel.recalcStatus(next.domainId, next.docId); }
                catch { warnings.push('封榜设置已保存，Hydro 榜单重算未完成。请在比赛管理中重新统计。'); }
            }
            if (patch.announce === true && dependencies.announce) {
                // Never include the operator's private audit reason in a public message.
                const message = action + '。开赛 ' + formatShortDateTime(next.beginAt) + '，结束 ' + formatShortDateTime(next.endAt)
                    + (next.lockAt ? '，封榜 ' + formatShortDateTime(next.lockAt) : '，不封榜') + '（' + zoneLabel() + '）。请核对倒计时。';
                try {
                    const result = await dependencies.announce(next, 0, message, this.request.ip, new ObjectId());
                    if (result.warning) warnings.push(result.warning);
                } catch { warnings.push('赛程已保存，公告发送结果未知。请到答疑台核对，勿重复调整时间。'); }
            }
            if (warnings.length) await history.write(next, this.user._id, action + ' · 待核对', warnings.join(' '), {}, {}, true);
            this.response.body = { ok: true, notified: patch.announce === true && !warnings.length, warning: warnings.join(' ') };
        }

        @param('payload', Types.String)
        async postDivisions(_domainId: string, input: string) {
            const { patch, reason } = this.input(input, '分榜与独立奖项');
            if (typeof patch.version !== 'string') throw new ControlError('请重新载入分榜后保存', 409);
            const ids = new Set((await dependencies.roster(this.tdoc)).map(t => t.team_id));
            await dependencies.updateSettings(this.tdoc, current => changeDivision(current, patch, ids),
                this.user._id, patch.version, reason);
            this.response.body = { ok: true };
        }
        @param('payload', Types.String)
        async postParticipation(_domainId: string, input: string) {
            if (await readSitePlan(ctx, this.tdoc, 0)) throw new ControlError('请在考点与分区中调整参赛方式', 409);
            const t = this.tdoc;
            if (!managesContest(this.user, t))
                throw new ControlError('请使用本场管理员账号设置参赛方式', 403);
            const { patch, reason } = this.input(input, '选择选手参赛方式');
            const before = entryOf(t);
            const next = nextEntry(t, patch);
            if (next.warmup) {
                const task = await ProblemModel.get(t.domainId, next.warmup);
                if (!task || t.pids.includes(task.docId) || task.hidden || task.reference ||
                    typeof task.config !== 'object' || task.config?.type !== 'default')
                    throw new ControlError('请单独准备一道非本场、公开且可运行的普通编程题用于自测', 400);
            }
            if (ContestModel.isDone(t) || (before.mode === 'web' && await ContestModel.getMultiStatus(t.domainId, {
                docId: t.docId, attend: 1, startAt: { $type: 'date' },
            }).limit(1).hasNext())) throw new ControlError('比赛已结束或已有选手在网页正式入场', 409);
            const result = await ctx.db.collection('document').updateOne({
                docType: DocumentModel.TYPE_CONTEST, domainId: t.domainId, docId: t.docId, ...entryMatch(t),
            }, { $set: { hcbEntry: next } });
            if (!result.matchedCount) throw new ControlError('入口已变更或锁定，请刷新后重试', 409);
            await history.write(t, this.user._id, '参赛方式', reason, { mode: before.mode, editor: before.editor },
                { mode: next.mode, editor: next.editor });
            this.response.body = { ok: true };
        }

        async get() {
            const base = `${contestBase(this.tdoc)}/control`;
            this.response.template = 'xcpcio_control.html';
            const manager = managesContest(this.user, this.tdoc);
            this.response.body = { tdoc: this.tdoc, sites: contestBase(this.tdoc) + '/sites',
                center: manager ? base + '/center?view=page' : null,
                workstations: manager ? contestBase(this.tdoc) + '/workstations' : null,
                codeBase, runtimeJson: toScriptJson({ timeZone: timeZone(), base, dataUrl: base + '/data' }) };
        }

        @param('payload', Types.String)
        async postFeatures(_domainId: string, input: string) {
            return this.updateFeatures(input, 'profile');
        }

        @param('payload', Types.String)
        async postEnableFeature(_domainId: string, input: string) {
            return this.updateFeatures(input, 'enable');
        }

        @param('payload', Types.String)
        async postContestScenario(_domainId: string, input: string) {
            const tdoc = this.tdoc;
            if (!canEditContest(this.user, tdoc)) throw new ControlError('需要本场 Hydro 比赛编辑权限', 403);
            const { patch, reason } = this.input(input, '切换比赛场景');
            const { id, version } = patch;
            if (!isScenarioId(id) || typeof version !== 'string' || Object.keys(patch).some(key => key !== 'id' && key !== 'version'))
                throw new ControlError('请选择比赛场景并核对预览');
            const [balloons, capture] = await Promise.all([dependencies.balloons.get(tdoc), dependencies.capture?.get(tdoc) ?? null]);
            const options = await scenarioOptions(tdoc, true, capture, balloons);
            const plan = scenarioPlan(tdoc, id, options);
            if (plan.blockers.length) throw new RevisionConflict(plan.blockers.join(' '));
            if (version !== scenarioState(tdoc, options).version) throw new RevisionConflict('比赛场景预览已变化，请刷新后重新确认');
            const before = profileOf(tdoc);
            const entry = scenarioEntry(tdoc, plan.entry);
            const print = revisions({ allowPrint: !!tdoc.allowPrint });
            const balloonRevision = revisions(balloons);
            const updated = await profiles.apply(tdoc, { ...plan.profile, revision: before?.revision ?? 0 }, { print, balloons: balloonRevision }, balloons,
                enabled => dependencies.balloons.save(tdoc, { enabled }, this.user._id, balloonRevision, reason), 'profile', { entry });
            if (id === 'mixed') await initializeMixedSites(ctx, tdoc);
            const key = `${tdoc.domainId}/${tdoc.docId}`;
            ctx.broadcast('xcpcio/features', key);
            ctx.broadcast('xcpcio/ccs-touch', key);
            await history.write(tdoc, this.user._id, '比赛场景', reason,
                { kind: before?.kind ?? 'legacy', mode: entryOf(tdoc).mode, ...before?.features }, { kind: updated.kind, mode: plan.entry, ...updated.features });
            this.response.body = { ok: true, revision: updated.revision };
        }

        private async updateFeatures(input: string, mode: 'profile' | 'enable') {
            if (!managesContest(this.user, this.tdoc))
                throw new ControlError('请使用本场管理员账号修改比赛功能', 403);
            const { patch, versions, reason } = this.input(input, '切换比赛功能');
            const tdoc = this.tdoc;
            const unavailable = unavailableFor(tdoc);
            if (isPointsRule(tdoc.rule) && mode === 'profile' &&
                acmOnly.some(key => (patch.features as Record<string, unknown> | undefined)?.[key]))
                throw new ControlError('得分制比赛不使用 ACM 专属功能，请刷新后核对配置');
            if (mode === 'enable' && typeof patch.feature === 'string' && Object.hasOwn(unavailable, patch.feature))
                throw new ControlError(unavailable[patch.feature as keyof typeof unavailable]!);
            const balloons = mode === 'profile' || patch.feature === 'balloons' ? await dependencies.balloons.get(tdoc) : undefined;
            const updated = await profiles.apply(tdoc, patch, versions, balloons, enabled =>
                dependencies.balloons.save(tdoc, { enabled }, this.user._id, versions.balloons, reason), mode);
            ctx.broadcast('xcpcio/features', tdoc.domainId + '/' + tdoc.docId);
            const before = profileOf(tdoc);
            await history.write(tdoc, this.user._id, '比赛类型与功能', reason,
                { kind: before?.kind ?? 'legacy', ...before?.features }, { kind: updated.kind, ...updated.features });
            ctx.broadcast('xcpcio/ccs-touch', tdoc.domainId + '/' + tdoc.docId);
            this.response.body = { ok: true, revision: updated.revision };
        }

        @param('payload', Types.String)
        async postFeaturePreset(_domainId: string, input: string) {
            this.checkPerm(PERM.PERM_EDIT_CONTEST);
            const { patch, reason } = this.input(input, '维护域内功能预设');
            try { await profiles.editPreset(this.tdoc.domainId, patch); }
            catch (error) {
                if ((error as { code?: number }).code === 11000) throw new ControlError('当前域已有同名预设', 409);
                throw error;
            }
            await history.write(this.tdoc, this.user._id, '域内功能预设', reason, {}, { action: patch.action, name: patch.name });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postBoard(_domainId: string, input: string) {
            const { patch, versions, reason } = this.input(input);
            await dependencies.updateSettings(this.tdoc, current => patchBoard(current, patch), this.user._id, undefined, reason, versions.board);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postBalloons(_domainId: string, input: string) {
            if (!serviceEnabled(this.tdoc, 'balloons')) throw new ControlError('本场比赛未启用' + featureNames.balloons, 404);
            const { patch, versions, reason } = this.input(input);
            const { tickets, ...other } = patch as Partial<BalloonSettings>;
            const toggle = typeof tickets?.enabled === 'boolean' ? { tickets: { enabled: tickets.enabled } } : {};
            await dependencies.balloons.save(this.tdoc, { ...other, ...toggle }, this.user._id, versions.balloons, reason);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postCapture(_domainId: string, input: string) {
            if (!serviceEnabled(this.tdoc, 'capture')) throw new ControlError('本场比赛未启用' + featureNames.capture, 404);
            if (!dependencies.capture) throw new ControlError('画面采集未启用', 404);
            const { patch, versions, reason } = this.input(input);
            await dependencies.capture.save(this.tdoc, patch, this.user._id, versions.capture, reason);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postReactions(_domainId: string, input: string) {
            if (!serviceEnabled(this.tdoc, 'reactions')) throw new ControlError('本场比赛未启用' + featureNames.reactions, 404);
            const { patch: { enabled }, versions, reason } = this.input(input);
            if (!dependencies.reactions || typeof enabled !== 'boolean') throw new ControlError('公开视频设置无效');
            const before = { publicEnabled: (await dependencies.reactions.summary(this.tdoc)).publicEnabled };
            checkRevision(before, versions.reactions);
            await dependencies.reactions.setPublic(this.tdoc, enabled);
            await history.write(this.tdoc, this.user._id, '反应视频', reason, before, { publicEnabled: enabled });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postPrint(_domainId: string, input: string) {
            if (!serviceEnabled(this.tdoc, 'print')) throw new ControlError('本场比赛未启用' + featureNames.print, 404);
            const { patch: { allowPrint }, versions, reason } = this.input(input);
            if (typeof allowPrint !== 'boolean') throw new ControlError('打印开关无效');
            const before = { allowPrint: !!(this.tdoc as { allowPrint?: boolean }).allowPrint };
            checkRevision(before, versions.print);
            await ContestModel.edit(this.tdoc.domainId, this.tdoc.docId, { allowPrint } as Partial<Tdoc>);
            await history.write(this.tdoc, this.user._id, '现场服务', reason, before, { allowPrint });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postPreset(_domainId: string, input: string) {
            const { patch, versions, reason } = this.input(input, '切换赛制');
            const id = patch.id as PresetId;
            if (!presetIds.includes(id)) throw new ControlError('未知的赛制');
            const preset = presets[id];
            const note = preset.name + ' · ' + reason;
            const tdoc = this.tdoc, uid = this.user._id;
            const [previous, balloons] = await Promise.all([dependencies.loadSettings(tdoc), dependencies.balloons.get(tdoc)]);
            checkRevision(previous, versions.board);
            checkRevision(balloons, versions.balloons);
            const saved = await dependencies.updateSettings(tdoc, current => applyPreset(current, id),
                uid, dependencies.version(previous), note);
            try {
                await dependencies.balloons.save(tdoc, preset.balloons, uid, revisions(balloons), note);
            } catch {
                // Compensate only our write. Never overwrite a later administrator's settings.
                const version = dependencies.version(saved);
                try {
                    if (!version) throw new Error('缺少版本');
                    await dependencies.updateSettings(tdoc, () => previous, uid, version, '切换失败，回滚 ' + preset.name);
                } catch {
                    await history.write(tdoc, uid, '赛制回滚冲突', note, {}, {}, true);
                    throw new ControlError('气球设置保存失败，榜单又有新修改，未覆盖新修改。请核对两处设置。', 409);
                }
                await history.write(tdoc, uid, '赛制切换已回滚', note, {}, {}, true);
                throw new ControlError('气球设置保存失败，榜单设置已回滚。请核对后重试。', 409);
            }
            this.response.body = { ok: true };
        }

        @param('payload', Types.String, true)
        async postUnlock(_domainId: string, input = '{}') {
            const { versions, reason } = this.input(input, '工作台手动解封');
            checkRevision({ unlocked: !!this.tdoc.unlocked, lockAt: this.tdoc.lockAt, endAt: this.tdoc.endAt }, versions.unlock);
            if (!this.tdoc.lockAt || this.tdoc.unlocked) throw new ControlError('榜单没有封榜或已经解除');
            if (!ContestModel.isDone(this.tdoc)) throw new ControlError('比赛结束后才能解除封榜');
            await ContestModel.unlockScoreboard(this.tdoc.domainId, this.tdoc.docId);
            await recordUnlock(this.tdoc, this.user._id, reason);
            this.response.body = { ok: true };
        }
    }

    class DivisionsHandler extends ControlBase {
        notUsage = true;
        async get() {
            const [settings, roster] = await Promise.all([dependencies.loadSettings(this.tdoc), dependencies.roster(this.tdoc)]);
            const { manualBoards, boardAwards, specialAwards } = settings;
            this.response.body = { manualBoards, boardAwards, specialAwards, version: dependencies.version(settings),
                teams: roster.map(({ team_id, name, organization, group, username }) => ({ id: team_id, name, organization, group, username })) };
        }
    }
    class CenterHandler extends ControlBase {
        notUsage = true;

        authorize() {
            const grant = deskGrant(this);
            if (!managesContest(this.user, this.tdoc) || grant && (!isDesk(this, this.tdoc) || grant.siteIds)
                || this.request.headers['x-hcb-desktop'] && !grant)
                throw new ControlError('只有本场比赛管理员可以使用办赛中心', 403);
            return { systemAdmin: this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM), operator: grant ? this.user._id : null };
        }

        async get() {
            const { systemAdmin, operator } = this.authorize();
            const view = this.request.query?.view;
            if (view === 'page' && !operator) {
                this.response.template = 'hcb_center.html';
                this.response.body = { tdoc: this.tdoc, codeBase, base: contestBase(this.tdoc), systemAdmin,
                    listUrl: '/d/' + encodeURIComponent(this.tdoc.domainId) + '/hcb/center', timeZone: timeZone() };
                return;
            }
            this.response.type = 'application/json';
            if (view === 'host') {
                if (!systemAdmin) throw new ControlError('仅系统管理员可查看 Hydro 服务器资源', 403);
                await this.limitRate('hcb_center_host', 60, 90, '{{user}}');
                this.response.body = await centerHost(true);
                return;
            }
            if (view !== undefined) throw new ControlError('无效的办赛中心视图');
            await this.limitRate('hcb_center', 60, 40, '{{user}}');
            try { this.response.body = await centerSnapshot(ctx, this.tdoc, dependencies.center, systemAdmin, operator); }
            catch (error) {
                ctx.logger('hcb').warn('办赛中心无法读取基础名单', error);
                throw new ControlError('无法读取当前报名和考点名单，请稍后刷新', 503);
            }
        }

        async post() {
            this.authorize();
            const input: unknown = this.request.body;
            if (this.request.query?.view !== undefined || !validVersionChange(input))
                throw new ControlError('请核对比赛时间、版本通道和冻结记录');
            await this.limitRate('hcb_center_version', 60, 8, '{{user}}');
            const freeze = input.action === 'freeze';
            const action = freeze ? '赛前冻结 CC 版本' : '撤销 CC 版本冻结';
            const reason = (input.channel === 'stable' ? '正式通道' : '预览通道') + ' · ' + formatShortDateTime(new Date(input.beginAt));
            const previous = { 冻结时间: freeze ? null : input.frozenAt };
            try {
                const cc = await changeCCVersion(ctx, this.tdoc, input, this.user._id);
                const row = cc.channels.find(item => item.channel === input.channel);
                await history.write(this.tdoc, this.user._id, action, reason, previous,
                    { 冻结时间: row?.frozenAt ?? null, 版本: row?.version, 状态: row?.state });
                this.response.body = { cc };
            } catch (error) {
                await history.write(this.tdoc, this.user._id, action, reason, previous, previous, true);
                throw error;
            }
        }
    }

    class HealthHandler extends ControlBase {
        notUsage = true;

        get mayTrial() {
            return canEditContest(this.user, this.tdoc) && (!deskGrant(this) || isDesk(this, this.tdoc, 'control')) &&
                this.user.hasPerm(PERM.PERM_VIEW_PROBLEM) && this.user.hasPerm(PERM.PERM_SUBMIT_PROBLEM);
        }

        describeTrial(trial?: JudgeTrial | null) {
            return trial && { ...trial, available: !!this.mayTrial && Date.now() < +this.tdoc.beginAt };
        }

        async post() {
            if (!this.mayTrial) throw new ControlError('需要比赛编辑、题目查看和提交权限，工作台还需现场控制权限', 403);
            const body = this.request.body;
            if (!body || Object.keys(body).some(key => key !== 'pid')) throw new ControlError('试交只接受公开自测题数字编号');
            this.response.body = { judgeTrial: this.describeTrial(await startTrial(ctx, this.tdoc, this, body.pid)) };
        }

        async get() {
            const t = this.tdoc;
            if (this.request.query?.view === 'incident') {
                if (!canEditContest(this.user, t) || (deskGrant(this) && !isDesk(this, t, 'control')))
                    throw new ControlError('请联系本场现场控制负责人核对机位和提交回执', 403);
                this.response.body = await incidentStatus(ctx, t, !deskGrant(this) || isDesk(this, t, 'presence'));
                return;
            }
            if (this.request.query?.view === 'trial') {
                this.response.body = { judgeTrial: this.describeTrial(await trialStatus(ctx, t)) };
                return;
            }
            if (this.request.query?.view !== 'full') {
                const health = await dependencies.health(t);
                this.response.body = { ...health, judgeTrial: this.describeTrial(health.judgeTrial) };
                return;
            }
            const now = Date.now();
            const [health, settings, staff, problems, tickets] = await Promise.all([
                dependencies.health(t), dependencies.loadSettings(t).catch(() => null),
                ctx.db.collection('hcb.venues').find({ domain: t.domainId, tid: String(t.docId) }, { projection: { 'staff.uid': 1 } })
                    .toArray().then(venues => new Set(venues.flatMap(v => (v.staff || []).map(s => s.uid))).size).catch(() => null),
                ProblemModel.getMulti(t.domainId, { docId: { $in: t.pids } }).project({ docId: 1 }).toArray()
                    .then(p => p.length).catch(() => null),
                serviceEnabled(t, 'balloons') && +t.endAt > now
                    ? dependencies.balloons.checkTickets(t, now).catch(() => null) : null,
            ]);
            this.response.body = { ...health, judgeTrial: this.describeTrial(health.judgeTrial), report: preflight(t, health, { settings, staff, problems, tickets, capture: health.policy }) };
        }
    }
    class HistoryHandler extends ControlBase {
        notUsage = true;
        async get() { this.response.body = { entries: await history.list(this.tdoc) }; }
    }

    class ControlDataHandler extends ControlBase {
        notUsage = true;

        async get() {
            this.response.type = 'application/json';
            const grant = deskGrant(this);
            const plan = await readSitePlan(ctx, this.tdoc, 0);
            const canGrant = this.user.role === 'root' || this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST) ||
                !!plan && this.user.own(this.tdoc);
            const manager = managesContest(this.user, this.tdoc);
            const siteAccess = deskSiteAccess(plan, this.user._id, manager);
            const rule = this.tdoc.rule === 'acm' ? {} : { rule: this.tdoc.rule };
            const configuration = grant && manager && this.request.query?.view === 'settings';
            if (grant && !configuration && (!grant.roles.includes('control') || this.request.query?.view === 'profile')) {
                // No standings, awards, history, media or domain preset queries for a station profile.
                const { current } = featureState(profileOf(this.tdoc), [], false, this.tdoc.rule);
                this.response.body = { contest: contestInfo(this.tdoc), services: { current, unavailable: unavailableFor(this.tdoc) }, manager, canGrant, jobs: grant.roles, ...rule, ...siteAccess };
                return;
            }
            const value = await state(this.tdoc, this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM),
                this.user.hasPerm(PERM.PERM_REJUDGE), this.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD), this.user.hasPerm(PERM.PERM_EDIT_CONTEST),
                canEditContest(this.user, this.tdoc));
            if (manager) value.links.seats = contestBase(this.tdoc) + '/workstations';
            this.response.body = { ...value, ...rule, ...siteAccess, manager, canGrant, jobs: grant?.roles,
                canInspectIncidents: canEditContest(this.user, this.tdoc) && (!grant || isDesk(this, this.tdoc, 'control')),
                schedule: configuration || (!grant && manager) ? { ...scheduleView(this.tdoc,this.user), canAnnounce: this.canAnnounce } : undefined, participation: grant && !configuration ? undefined : {
                ...entryOf(this.tdoc), ...(plan ? { bySite: true, hasAgent: plan.sites.some(s => s.sections.some(r => r.policy === 'agent')) } : {}),
                canSwitch: !plan && canEditContest(this.user, this.tdoc) && Date.now() < +this.tdoc.endAt,
                sharedLimit: SystemModel.get('limit.by_user') ? null : Number(SystemModel.get('limit.add_record') || SystemModel.get('limit.submission')),
            } };
        }
    }

    ctx.Route('contest_xcpcio_control', '/contest/:tid/control', ControlHandler);
    ctx.Route('hcb_divisions', '/contest/:tid/control/divisions', DivisionsHandler);
    ctx.Route('contest_hcb_center', '/contest/:tid/control/center', CenterHandler);
    ctx.Route('contest_xcpcio_control_checks', '/contest/:tid/control/checks', HealthHandler);
    ctx.Route('contest_xcpcio_control_history', '/contest/:tid/control/history', HistoryHandler);
    ctx.Route('contest_xcpcio_control_data', '/contest/:tid/control/data', ControlDataHandler);
    ctx.i18n.load('zh', { contest_hcb_center: '办赛中心', contest_xcpcio_control: '比赛配置与工作台' });
}
