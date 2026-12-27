import type { pointsReport } from './points-report';
import { RECENT_WINDOW } from './overview';
import { statusLabel } from './monitor';
import { alphabeticId } from './submit';
import type { SitePlan } from './contest-sites';
import { attendanceBySite } from './overview-sites';

export interface PointsOverviewEntry {
    uid: number;
    unrank?: boolean;
    journal?: Array<{ rid: string | { getTimestamp(): Date }; pid: number; status?: number }>;
}

interface Input {
    title: string;
    rule: string;
    pids: number[];
    beginAt: number;
    endAt: number;
    lockAt: number | null;
    now: number;
    entries: PointsOverviewEntry[];
    sites: SitePlan | null;
    standings: ReturnType<typeof pointsReport> | null;
    visibleRecords: boolean;
    recordStatuses?: ReadonlyMap<string, number>;
}

/** Count submissions for operations. Only the native, permission-checked
 * scoreboard supplies scores and ranks, including strict IOI subtask totals. */
export function pointsOverview(input: Input) {
    const { title, rule, entries, standings, beginAt, endAt, lockAt, now } = input;
    let visibleRecords = input.visibleRecords;
    const status = now < beginAt ? 'before' : now >= endAt ? 'ended'
        : lockAt !== null && now >= lockAt ? 'frozen' : 'running';
    const ordered = standings?.rows.filter(row => row.rank !== '*' && row.rank !== 'DQ') ?? [];
    const officialTeams = entries.filter(entry => !entry.unrank).length;
    const topTeams = ordered.slice(0, 10).map(({ rank, name, score }) => ({ rank, name, score }));
    const stats = input.pids.map((pid, i) => ({
        pid, label: standings?.labels[i] ?? alphabeticId(i), attempted: 0, submissions: 0,
        // Hydro may append a pending count such as "+1" to a score cell.
        scored: standings?.rows.filter(row => Number(row.points[i]?.match(/^\d+(?:\.\d+)?(?=\s|$)/)?.[0]) > 0).length,
    }));
    const byId = new Map(stats.map(row => [row.pid, row]));
    const elapsed = Math.max(0, Math.min(now, endAt) - beginAt);
    const steps = elapsed ? Math.min(60, Math.ceil(elapsed / 60_000)) : 0;
    const width = steps ? elapsed / steps : 0;
    const trend = Array.from({ length: steps }, (_, index) => ({
        minute: Math.round((index + 1) * width / 60000), submissions: 0, accepted: 0,
    }));
    let accepted = 0, pending = 0, submissions = 0, recentSubmissions = 0;
    const verdicts = new Map<string, number>();
    for (const entry of entries) {
        const attempted = new Set<number>();
        const latest = new Map((entry.journal || []).map(run => [String(run.rid), run]));
        for (const run of latest.values()) {
            const row = byId.get(run.pid);
            // A restored Hydro journal can contain serialized ObjectIds.
            const at = typeof run.rid === 'string' ? Number.parseInt(run.rid.slice(0, 8), 16) * 1000 : +run.rid.getTimestamp();
            if (!row || !Number.isFinite(at) || at < beginAt || at >= endAt || at > now) continue;
            if (!attempted.has(run.pid)) row.attempted++;
            attempted.add(run.pid);
            submissions++;
            row.submissions++;
            if (at >= beginAt + elapsed - RECENT_WINDOW) recentSubmissions++;
            const bucket = trend[Math.min(steps - 1, Math.floor((at - beginAt) / width))];
            if (bucket) bucket.submissions++;
            if (!visibleRecords) continue;
            // Strict IOI rewrites journal.status with the cumulative best subtasks.
            // Missing records make the whole distribution unreliable.
            const verdict = rule === 'strictioi' ? input.recordStatuses?.get(String(run.rid)) : run.status;
            if (verdict === undefined || !Number.isInteger(verdict)) {
                if (rule === 'strictioi') visibleRecords = false;
                continue;
            }
            const label = statusLabel(verdict);
            verdicts.set(label, (verdicts.get(label) || 0) + 1);
            if ([0, 20, 21, 22].includes(verdict)) pending++;
            if (verdict === 1) {
                accepted++;
                if (bucket) bucket.accepted++;
            }
        }
    }
    if (!visibleRecords) {
        verdicts.clear();
        for (const bucket of trend) bucket.accepted = 0;
    }
    for (let i = 1; i < trend.length; i++) {
        trend[i].submissions += trend[i - 1].submissions;
        trend[i].accepted += trend[i - 1].accepted;
    }
    return {
        title, rule, status, serverTime: now, beginAt, endAt, lockAt,
        teams: entries.length, officialTeams, unofficialTeams: entries.length - officialTeams,
        sites: input.sites ? attendanceBySite(input.sites, entries.map(entry => entry.uid)) : undefined,
        problems: stats.length, problemStats: stats.map(({ label, attempted, scored, submissions }) =>
            ({ label, attempted, submissions, ...(scored === undefined ? {} : { scored }) })),
        submissions, recentSubmissions, scoreVisible: !!standings, visibleRecords, topTeams, trend,
        accepted: visibleRecords ? accepted : null, pending: visibleRecords ? pending : null,
        verdicts: [...verdicts].map(([label, count]) => ({ label, count })),
    };
}
