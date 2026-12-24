import { missingIntervals, type Interval, type StreamName } from './recording';

type Source = { teamUid: number; stream: StreamName };
type Gap = Source & Interval & { reason: string };
type Receipt = Source & { kind: string; startAt: number; endAt: number; createdAt?: number; bytes: number };
type RecordingWindow = Interval & { now: number; expected: StreamName[]; segmentSeconds: number };

function merge(ranges: Interval[]) {
    const result: Interval[] = [];
    for (const { from, to } of ranges.sort((a, b) => a.from - b.from)) {
        if (from >= to) continue;
        const last = result.at(-1);
        if (last && last.to >= from) last.to = Math.max(last.to, to);
        else result.push({ from, to });
    }
    return result;
}

function intersection(left: Interval[], right: Interval[]) {
    const ranges: Interval[] = [];
    for (let i = 0, j = 0; i < left.length && j < right.length;) {
        const a = left[i], b = right[j];
        const from = Math.max(a.from, b.from), to = Math.min(a.to, b.to);
        if (from < to) ranges.push({ from, to });
        if (a.to <= b.to) i++;
        else j++;
    }
    return ranges;
}

const duration = (rows: Interval[]) => rows.reduce((sum, row) => sum + row.to - row.from, 0);

// A team may change machines. Merge receipts by team and source, never by
// device or by submission. A reported outage can be covered only in part.
export function recordingIntegrity(teamUids: number[], segments: Receipt[], gaps: Gap[], window: RecordingWindow) {
    const tracks = new Map<string, Source & { receipts: Receipt[]; reported: Gap[] }>();
    function track(teamUid: number, stream: StreamName) {
        const key = teamUid + '/' + stream;
        if (!tracks.has(key)) tracks.set(key, { teamUid, stream, receipts: [], reported: [] });
        return tracks.get(key)!;
    }
    const until = Math.min(window.to, window.now);
    // A live archive segment may still be recording, sealing or in transit.
    const checkedUntil = window.now >= window.to ? window.to
        : Math.max(window.from, until - window.segmentSeconds * 1500);
    for (const uid of teamUids) for (const stream of window.expected) track(uid, stream);
    for (const s of segments) if (s.kind === 'archive' && s.endAt > s.startAt && s.startAt < until && s.endAt > window.from) {
        track(s.teamUid, s.stream).receipts.push(s);
    }
    for (const g of gaps) if (g.from < until && g.to > window.from && g.from < g.to) track(g.teamUid, g.stream).reported.push(g);
    const uncovered: Gap[] = [];
    const integrity = Array.from(tracks.values(), ({ teamUid, stream, receipts, reported }) => {
        let lastReceipt = 0, bytes = 0;
        const coverage = merge(receipts.map(s => {
            lastReceipt = Math.max(lastReceipt, s.createdAt || 0);
            bytes += s.bytes;
            return { from: Math.max(window.from, s.startAt), to: Math.min(until, s.endAt) };
        }));
        const outages = merge(reported.map(g => ({ from: Math.max(g.from, window.from), to: Math.min(g.to, until) })));
        const restored = intersection(outages, coverage);
        const planned = window.expected.includes(stream) && checkedUntil > window.from
            ? [{ from: window.from, to: checkedUntil }] : [];
        // If recording was turned off, still surface internal holes and explicit reports.
        if (coverage.length) planned.push({ from: coverage[0].from, to: coverage.at(-1)!.to });
        const expected = merge([...planned, ...outages]);
        const missing = intersection(expected, missingIntervals(window.from, until,
            coverage.map(s => ({ startAt: s.from, endAt: s.to }))));
        const reports = reported.sort((a, b) => a.from - b.from);
        let i = 0;
        for (const range of missing) {
            while (i < reports.length && reports[i].to <= range.from) i++;
            const reason = reports[i]?.from < range.to ? reports[i].reason : 'uncovered';
            uncovered.push({ teamUid, stream, ...range, reason });
        }
        return { teamUid, stream, count: receipts.length, bytes, lastReceipt: lastReceipt || null,
            firstStart: coverage[0]?.from ?? null, lastEnd: coverage.at(-1)?.to ?? null,
            missingCount: missing.length, missingMs: duration(missing), restoredMs: duration(restored), restored };
    });
    return { integrity, gaps: uncovered, checkedUntil, ended: window.now >= window.to };
}
