import { ContestModel, type Context, type Tdoc } from 'hydrooj';
import { isCaptureOnline, type CaptureDevice } from './live/capture';
import { contestRelay } from './live/video-relay';
import { recordingFreeBytes } from './recording-store';
import { estimateRecording, STORAGE_RESERVE_BYTES } from './recording';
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
    const contestKey = tdoc.domainId + '/' + tdoc.docId;
    const raw = (name: string): any => ctx.db.collection(name as never);
    async function probe<T>(read: () => Promise<T>) {
        try { return await read(); } catch (error) {
            console.warn('[xcpcio] 检查未完成', contestKey, error);
            return null;
        }
    }
    const [roster, judges, printers, capture, screens, recording, storage, review, snapshots, config, free] = await Promise.all([
        probe(async () => {
            const entries = (await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId })
                .project<TeamEntry & { attend?: number }>({ uid: 1, members: 1, attend: 1 }).toArray()).filter(team => !!team.attend);
            const seats = await loadSeats(ctx.db, [...entries.map(team => team.uid), ...memberIds(tdoc, entries)], tdoc);
            return { count: entries.length, missing: entries.filter(team => !seatOf(seats, team.uid, isTeamEntry(team) ? team.members : [])).length };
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
        probe(async () => {
            const rows = await ctx.db.collection('xcpcio.screens.devices')
                .find({ contestKey, secretHash: { $exists: true } }, { projection: { lastSeen: 1 } }).toArray();
            return { total: rows.length, online: rows.filter(device => screenOnline(device.lastSeen, checkedAt)).length };
        }),
        probe(async () => ({
            missing: await raw('xcpcio.recording.clips').countDocuments({ contestKey, state: { $in: ['partial', 'missing'] } }) as number,
            gaps: await raw('xcpcio.recording.gaps').countDocuments({ contestKey }) as number,
        })),
        probe(async () => {
            const [latest] = await raw('xcpcio.recording.tests').find({ contestKey, kind: 'venue' },
                { projection: { storage: 1, storageError: 1 } }).sort({ startedAt: -1 }).limit(1).toArray();
            return latest?.storageError ? 'failed' : latest?.storage ? 'passed' : 'untested';
        }),
        probe(() => deps.review(tdoc)),
        probe(async () => {
            const saved = await deps.snapshots(tdoc);
            return { total: saved.length, afterEnd: saved.filter(row => row.createdAt.getTime() >= tdoc.endAt.getTime()).length };
        }),
        probe(async () => deps.capture ? await deps.capture.get(tdoc) : null),
        probe(async () => recordingFreeBytes(ctx, await contestRelay(ctx, contestKey))),
    ]);
    const planned = config?.enabled && roster && (config.recording.archive.enabled || config.recording.clips.enabled)
        ? estimateRecording(config.recording, { teams: roster.count, seconds: (tdoc.endAt.getTime() - tdoc.beginAt.getTime()) / 1000,
            problems: tdoc.pids.length }, {}, config.webcam).storageBytes : null;
    const capacity = planned === null ? null : { planned, free, low: free !== null && free < planned + STORAGE_RESERVE_BYTES };
    return { checkedAt, capacity, roster, judges, printers, capture, screens, recording, storage, review, snapshots };
}
