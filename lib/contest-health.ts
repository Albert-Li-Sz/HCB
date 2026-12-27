import { ContestModel, RecordModel, STATUS, type Context, type Tdoc } from 'hydrooj';
import { isCaptureOnline, type CaptureDevice } from './live/capture';
import { primaryRelay, relayEnabled } from './live/video-relay';
import { checkRelay, routeHealth, type RelayAssignment } from './live/relay-plan';
import { enabled } from './contest-features';
import { relayFreeBytes } from './recording-store';
import { estimateVenue } from './venue-capacity';
import { entryOf } from './contest-entry';
import { isPointsRule } from './contest-sites';
import { readSitePlan } from './site-store';
import { attendanceBySite } from './overview-sites';
import type { CaptureSettings } from './live/capture';
import { screenOnline } from './screen-devices';
import { seatOf } from './print';
import { isTeamEntry, loadSeats, memberIds, type TeamEntry } from './teams';
import type { MonitorMachine } from './monitor';
import type { SnapshotMeta } from './results-store';

export interface ReviewState { pending: number; holds: number }
interface Inspection {
    machines(now: number): Promise<MonitorMachine[]>;
    printers(key: string, now: number): Promise<number>;
    snapshots(tdoc: Tdoc): Promise<SnapshotMeta[]>;
    review(tdoc: Tdoc): Promise<ReviewState>;
    capture?: { get(tdoc: Tdoc): Promise<CaptureSettings> };
}

/** Read-only, contest-scoped aggregates. A failed probe must never become a green zero. */
export async function inspectContest(ctx: Context, tdoc: Tdoc, deps: Inspection) {
    const checkedAt = Date.now();
    const points = isPointsRule(tdoc.rule);
    const entry = entryOf(tdoc);
    const contestKey = tdoc.domainId + '/' + tdoc.docId;
    const raw = (name: string): any => ctx.db.collection(name as never);
    async function probe<T>(read: () => Promise<T>) {
        try { return await read(); } catch (error) {
            console.warn('[xcpcio] 检查未完成', contestKey, error);
            return null;
        }
    }
    const assignment = enabled(tdoc, 'capture') && deps.capture ? probe(async (): Promise<RelayAssignment> =>
        (await raw('xcpcio.live.capture.config').findOne({ _id: contestKey },
            { projection: { relayId: 1, relayPlan: 1, relayRequired: 1, relayProbe: 1, relaySwitchedAt: 1 } })) || {}) : null;
    // One status request supplies both capacity and the active route. A wave
    // of workstations refreshing at the same time shares in-flight probes.
    const inspectRoute = async () => {
        const doc = await assignment;
        if (!doc) return null;
        const relay = !!(doc?.relayRequired || doc?.relayId || relayEnabled());
        if (!relay) return {relay:false, online:false, standby:false, standbyOnline:false, warning:'', free:null};
        const status = await checkRelay(doc?.relayId || primaryRelay);
        const health = await routeHealth(doc, status.online);
        return { relay, online:status.online, standby:!!health.standby, standbyOnline:health.standbyOnline,
            warning:health.warning, free:relayFreeBytes(status) };
    };
    const [roster, judges, printers, capture, screens, recording, tests, review, snapshots, config, route] = await Promise.all([
        probe(async () => {
            const [registered, plan] = await Promise.all([
                ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, attend: 1 })
                    .project<TeamEntry & { attend?: number }>({ uid: 1, members: 1, attend: 1 }).toArray(),
                readSitePlan(ctx, tdoc),
            ]);
            const entries = registered.filter(team => !!team.attend);
            const ids = entries.map(team => team.uid);
            const sites = plan ? attendanceBySite(plan, ids) : undefined;
            const seats = await loadSeats(ctx.db, [...ids, ...memberIds(tdoc, entries)], tdoc, undefined, plan);
            const missing = entries.filter(team => (seats.locations ? seats.locations.get(team.uid)?.team === team.uid : entry.mode !== 'cc')
                && !seatOf(seats, team.uid, isTeamEntry(team) ? team.members : [])).length;
            return { count: entries.length, missing, ...(sites ? { sites } : {}) };
        }),
        probe(async () => {
            const machines = await deps.machines(checkedAt);
            return { total: machines.length, online: machines.filter(m => m.tracked?.disconnectedAt === null).length };
        }),
        probe(() => deps.printers(contestKey, checkedAt)),
        probe(async () => {
            const rows: Pick<CaptureDevice, 'lastSeen' | 'connection' | 'streams'>[] = await raw('xcpcio.live.capture')
                .find({ contestKey }, { projection: { lastSeen: 1, connection: 1, streams: 1 } }).toArray();
            return { total: rows.length, online: rows.filter(device => isCaptureOnline(device, checkedAt) && device.streams?.length).length };
        }),
        points ? null : probe(async () => {
            const rows = await ctx.db.collection('xcpcio.screens.devices')
                .find({ contestKey, secretHash: { $exists: true } }, { projection: { lastSeen: 1 } }).toArray();
            return { total: rows.length, online: rows.filter(device => screenOnline(device.lastSeen, checkedAt)).length };
        }),
        probe(async () => ({
            missing: await raw('xcpcio.recording.clips').countDocuments({ contestKey, state: { $in: ['partial', 'missing'] } }) as number,
            gaps: await raw('xcpcio.recording.gaps').countDocuments({ contestKey }) as number,
        })),
        probe(async () => {
            const doc = await assignment;
            if (!doc) return null;
            // A previous route's successful probe must not certify a different disk.
            // Returning to the same node also needs a fresh check after recovery.
            const scope = { contestKey, relayId: doc.relayId || primaryRelay, startedAt: { $gte: doc.relaySwitchedAt?.getTime() || 0 } };
            const recent = (kind: string) => raw('xcpcio.recording.tests').findOne({ ...scope, kind }, {
                projection: { startedAt: 1, endedAt: 1, 'summary.passed': 1, storage: 1, storageError: 1 },
                sort: { startedAt: -1 },
            });
            const [venue, disk] = await Promise.all([recent('venue'), recent('storage')]);
            const latest = (disk?.startedAt || 0) > (venue?.startedAt || 0) ? disk : venue;
            const storage = latest?.storageError ? 'failed' : latest?.storage ? 'passed' : 'untested';
            const trial = !venue ? 'untested' : !venue.endedAt ? 'running' : venue.summary?.passed ? 'passed' : 'failed';
            return { storage, trial };
        }),
        probe(async () => points ? {
            pending: await RecordModel.count(tdoc.domainId, { contest: tdoc.docId, pid: { $in: tdoc.pids },
                status: { $in: [STATUS.STATUS_WAITING, STATUS.STATUS_COMPILING, STATUS.STATUS_JUDGING, STATUS.STATUS_FETCHED] } }),
            holds: 0,
        } : deps.review(tdoc)),
        points ? null : probe(async () => {
            const saved = await deps.snapshots(tdoc);
            return { total: saved.length, afterEnd: saved.filter(row => row.createdAt.getTime() >= tdoc.endAt.getTime()).length };
        }),
        probe(async () => deps.capture ? await deps.capture.get(tdoc) : null),
        probe(inspectRoute),
    ]);
    const free = route?.free ?? null;
    const options = config && {
        ...config.recording,
        archive: { ...config.recording.archive, enabled: enabled(tdoc,'recording') && config.recording.archive.enabled },
        clips: { ...config.recording.clips, enabled: enabled(tdoc,'reactions') && config.recording.clips.enabled },
    };
    const policy = options && config && route && { enabled:config.enabled, recording:options.archive.enabled || options.clips.enabled,
        relay:route.relay, online:route.online, warning:route.warning, standby:route.standby, standbyOnline:route.standbyOnline };
    const budget = config?.enabled && options && policy && roster
        ? estimateVenue(options, { teams: roster.count, seconds: (tdoc.endAt.getTime() - tdoc.beginAt.getTime()) / 1000,
            problems: tdoc.pids.length }, { webcam: config.webcam, audio: config.webcamAudio, enabled: true,
            rear: roster.sites?.rear ?? (entry.mode === 'cc' && !!entry.rear), relay: policy.relay }) : null;
    const capacity = budget ? { planned: budget.recording.storageBytes, required: budget.venue.diskBytes,
        venue: budget.venue, free, low: free !== null && free < budget.venue.diskBytes } : null;
    return { checkedAt, rule: tdoc.rule, policy, capacity, roster, judges, printers, capture, screens, recording,
        storage: tests?.storage ?? null, trial: tests?.trial ?? null, review, snapshots };
}
