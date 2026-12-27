import { deskGrant, isDesk } from './workstations';
import { timeZone } from './time-zone';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, Context, ForbiddenError, Handler, NotFoundError, ObjectId, param, PERM, PRIV, RecordModel, TaskModel, Tdoc, Types,
} from 'hydrooj';
import type { BoardData } from './board';
import { hostPressure, judgePressure, type StatusReport } from './host';
import { contestOverview, type ContestOverview } from './overview';
import { managesContest } from './contest-manager';
import { isPointsRule, supportedRule } from './contest-sites';
import { readSitePlan } from './site-store';
import { attendanceBySite, type SiteAttendance } from './overview-sites';
import { readPoints } from './points-routes';
import { pointsOverview, type PointsOverviewEntry } from './overview-points';
import { resolverCodeBase } from './resolver-data';
import { type BoardSettings, toScriptJson } from './settings';

/**
 * Inspection screen: the contest at a glance for visitors, on a manager's computer. Behind the
 * Hydro login (contest managers), so it shows real-time numbers also while the board is frozen.
 */
export function applyOverview(ctx: Context, dependencies: {
    loadData: (tdoc: Tdoc, realtime: boolean, identity: boolean, results: boolean | 'live') => Promise<BoardData>;
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
}) {
    const version = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version;
    const codeBase = resolverCodeBase(version);
    const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
    const cache = new Map<string, { expires: number; value: Promise<OverviewBody> }>();
    type OverviewBody = ContestOverview & { system: Awaited<ReturnType<typeof system>>; sites?: SiteAttendance };
    async function attendance(tdoc: Tdoc) {
        const plan = await readSitePlan(ctx, tdoc);
        if (!plan) return;
        const enrolled = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, attend: 1 })
            .project<{ uid: number }>({ uid: 1 }).toArray();
        return attendanceBySite(plan, enrolled.map(e => e.uid));
    }
    // Judge machines and Hydro servers report to Hydro's `status` collection (service/monitor.ts).
    const status = ctx.db.collection('status' as never) as unknown as {
        find: (query: object, options?: object) => { toArray: () => Promise<StatusReport[]> };
    };
    // Hydro lists its loaded addons in global.Hydro.version; hydrojudge judges inside this server.
    const localJudge = () => Object.keys((globalThis as { Hydro?: { version?: Record<string, unknown> } }).Hydro?.version || {})
        .some((name) => name === 'hydrojudge' || name.endsWith('/hydrojudge'));

    /** Machine pressure: this server live, judges as last reported, and Hydro's whole judge queue. */
    async function system() {
        const host = hostPressure();
        const [reports, queue] = await Promise.all([
            status.find({ $or: [{ type: 'judge' }, { type: 'server', compilers: { $exists: true } }] },
                { projection: { mid: 1, type: 1, updateAt: 1, memory: 1, load: 1 } }).toArray(),
            TaskModel.count({ type: 'judge' }),
        ]);
        return { host, judges: judgePressure(reports, Date.now(), localJudge() ? host : null), queue };
    }

    // Share only concurrent reads of the same projection. Each request still
    // checks its own permissions and obtains its own native Hydro scoreboard.
    async function readRuns(tdoc: Tdoc, visible: boolean) {
        const strict = tdoc.rule === 'strictioi';
        const [entries, records] = await Promise.all([
            ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, attend: 1 })
                .project<PointsOverviewEntry>({
                    uid: 1, unrank: 1, 'journal.pid': 1, 'journal.rid': 1, ...(visible && !strict ? { 'journal.status': 1 } : {}),
                }).toArray(),
            visible && strict ? RecordModel.getMulti(tdoc.domainId, { contest: tdoc.docId },
                { projection: { _id: 1, status: 1 } }).toArray() : undefined,
        ]);
        return { entries, recordStatuses: records && new Map(records.map(record => [String(record._id), record.status])) };
    }
    const inFlight = new Map<string, ReturnType<typeof readRuns>>();
    function pointsRuns(tdoc: Tdoc, uid: number, visible: boolean) {
        const key = JSON.stringify([tdoc.domainId, String(tdoc.docId), uid, tdoc.rule, visible,
            +tdoc.beginAt, +tdoc.endAt, tdoc.lockAt, tdoc.unlocked, ContestModel.isLocked(tdoc)]);
        const active = inFlight.get(key);
        if (active) return active;
        const request = readRuns(tdoc, visible).finally(() => inFlight.delete(key));
        inFlight.set(key, request);
        return request;
    }

    class OverviewHandler extends Handler {
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const grant = deskGrant(this);
            if (grant?.siteIds) throw new ForbiddenError('请在本考点的机位监控查看入场状态');
            if (grant && !isDesk(this, tdoc, 'overview')) throw new ForbiddenError('需要本场比赛的赛况总览权限');
            if (!grant && !managesContest(this.user, tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            if (!supportedRule(tdoc.rule)) throw new NotFoundError('该赛制暂不支持赛况总览');
            this.tdoc = tdoc;
        }

        async get() {
            const base = contestBase(this.tdoc);
            this.response.template = 'xcpcio_overview.html';
            this.response.body = {
                codeBase, tdoc: this.tdoc, contestUrl: base,
                canManageSites: !deskGrant(this) && managesContest(this.user, this.tdoc),
                runtimeJson: toScriptJson({ timeZone: timeZone(), dataUrl: `${base}/overview/data`, contestUrl: base,
                    refreshMs: isPointsRule(this.tdoc.rule) ? 10000 : 3000 }),
            };
        }
    }

    class OverviewDataHandler extends OverviewHandler {
        notUsage = true;

        async get() {
            const tdoc = this.tdoc;
            this.response.type = 'application/json';
            if (isPointsRule(tdoc.rule)) {
                // The duty to monitor submissions does not grant access to
                // unpublished results. Never share this response across users.
                const allowed = this.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD);
                const scores = allowed ? await readPoints(this, tdoc, 'board').catch(error => {
                    if (error instanceof ForbiddenError) return null;
                    throw error;
                }) : null;
                const visibleRecords = !!scores && ContestModel.canShowRecord.call(this, tdoc, true);
                const [runs, sites, machines] = await Promise.all([
                    pointsRuns(tdoc, this.user._id, visibleRecords), readSitePlan(ctx, tdoc), system(),
                ]);
                const grant = deskGrant(this);
                if (grant && !await grant.valid('overview')) throw new ForbiddenError('赛况总览权限已变化');
                const summary = pointsOverview({
                    rule: tdoc.rule, title: tdoc.title, beginAt: +tdoc.beginAt, endAt: +tdoc.endAt, now: Date.now(),
                    lockAt: !tdoc.unlocked && tdoc.lockAt ? +tdoc.lockAt : null, pids: tdoc.pids,
                    ...runs, sites, standings: scores?.points || null, visibleRecords,
                });
                this.response.body = JSON.stringify({ ...summary, system: machines });
                return;
            }
            const settings = await dependencies.loadSettings(tdoc);
            const identity = settings.showIdentity || this.user.own(tdoc) || this.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO);
            const now = Date.now();
            const key = JSON.stringify([tdoc.domainId, String(tdoc.docId), identity, tdoc.beginAt, tdoc.endAt, tdoc.lockAt,
                tdoc.unlocked, now >= +tdoc.beginAt, now >= +tdoc.endAt, ContestModel.isLocked(tdoc)]);
            for (const [name, entry] of cache) if (entry.expires <= now) cache.delete(name);
            let entry = cache.get(key);
            if (!entry) {
                entry = {
                    expires: now + 2000,
                    value: Promise.all([dependencies.loadData(tdoc, true, identity, 'live'), system(), attendance(tdoc)]).then(([data, machines, sites]) => ({
                        ...contestOverview({
                            title: tdoc.title, beginAt: tdoc.beginAt.getTime(), endAt: tdoc.endAt.getTime(),
                            lockAt: tdoc.lockAt ? tdoc.lockAt.getTime() : null, unlocked: !!tdoc.unlocked, now: Date.now(), data,
                            unofficialFirstSolve: settings.unofficialFirstSolve, tieBreak: settings.tieBreak,
                        }),
                        system: machines, sites,
                    })),
                };
                entry.value.catch(() => cache.delete(key));
                cache.set(key, entry);
            }
            this.response.body = JSON.stringify(await entry.value);
        }
    }

    ctx.Route('contest_xcpcio_overview', '/contest/:tid/overview', OverviewHandler);
    ctx.Route('contest_xcpcio_overview_data', '/contest/:tid/overview/data', OverviewDataHandler);
    ctx.i18n.load('zh', { contest_xcpcio_overview: '赛况总览' });
}
