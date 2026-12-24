import type { Context } from 'hydrooj';
import { relayObject } from './live/video-relay';
import { readCaptureSettings } from './live/capture';
import { recordingIntegrity } from './recording-integrity';
import type { ResultsData } from './results';
import type { Segment } from './recording-store';

type IndexEntry = Pick<Segment, 'teamUid' | 'stream' | 'kind' | 'path' | 'bytes' | 'startAt' | 'endAt' | 'createdAt' | 'mime'>;
export function recordingReference(s: IndexEntry) {
    const { teamUid, stream, kind, startAt, endAt, bytes, mime } = s;
    const record = { teamUid, stream, kind, startAt, endAt, bytes, mime };
    try {
        const { node, id, hash } = relayObject(s.path);
        return { ...record, node, id, sha256: hash ?? null };
    } catch {
        // Legacy or malformed paths must never reveal filesystem locations or signed URLs.
        return { ...record, node: null, id: null, sha256: null };
    }
}

export async function* recordingReports(ctx: Context, contestKey: string, teams: number[], from: number, to: number, cutoff: number) {
    const db = (name: string): any => ctx.db.collection(name as never);
    const config = await db('xcpcio.live.capture.config').findOne({ _id: contestKey }, { projection: { settings: 1 } });
    const capture = readCaptureSettings(config?.settings);
    const archive = capture.recording.archive;
    const window: Parameters<typeof recordingIntegrity>[3] = {
        from,
        to,
        now: cutoff,
        segmentSeconds: archive.segmentSeconds,
        expected: !archive.enabled ? [] : capture.webcam && archive.webcam ? ['screen', 'webcam'] : ['screen'],
    };
    const groupSize = 12;
    const batch = (i: number) => ({ contestKey, teamUid: { $in: teams.slice(i, i + groupSize) } });
    for (let i = 0; i < teams.length; i += groupSize) {
        const filter = batch(i);
        const [segments, gaps] = await Promise.all([
            db('xcpcio.recording.segments')
                .find(
                    { ...filter, kind: 'archive', deleting: { $ne: true }, createdAt: { $lte: cutoff } },
                    { projection: { _id: 0, teamUid: 1, stream: 1, kind: 1, startAt: 1, endAt: 1, bytes: 1, createdAt: 1 } },
                )
                .toArray(),
            db('xcpcio.recording.gaps')
                .find({ ...filter, from: { $lt: cutoff } }, { projection: { _id: 0, teamUid: 1, stream: 1, from: 1, to: 1 } })
                .toArray(),
        ]);
        const report = recordingIntegrity(
            teams.slice(i, i + groupSize),
            segments,
            gaps.map((g: object) => ({ ...g, reason: 'reported' })),
            window,
        );
        yield report;
    }
}

/** Process bounded groups of teams using the contest/team indexes. Never download media bytes. */
export async function* bundleMedia(ctx: Context, contestKey: string, source: ResultsData, cutoff: number) {
    const db = (name: string): any => ctx.db.collection(name as never);
    const teams = [...new Set(source.data.teams.map((t) => Number(t.team_id)).filter(Number.isSafeInteger))];
    const summary = {
        cutoff,
        teams: teams.length,
        receipts: 0,
        bytes: 0,
        missingHash: 0,
        missingIntervals: 0,
        missingMs: 0,
        partialClips: 0,
        note: '按回执核对覆盖时间，校验值来自录像封存。未重新读取原片。缺少校验值或回执不代表原片完整。',
    };
    const groupSize = 12;
    const batch = (i: number) => ({ contestKey, teamUid: { $in: teams.slice(i, i + groupSize) } });
    async function* index() {
        const cursor = db('xcpcio.recording.segments')
            .find(
                { contestKey, kind: { $in: ['clip', 'archive'] }, deleting: { $ne: true }, createdAt: { $lte: cutoff } },
                { projection: { _id: 0, teamUid: 1, stream: 1, kind: 1, startAt: 1, endAt: 1, bytes: 1, mime: 1, path: 1 } },
            )
            .batchSize(512);
        const allowed = new Set(teams);
        let block = '';
        for await (const segment of cursor) {
            if (!allowed.has(segment.teamUid)) continue;
            const row = recordingReference(segment);
            summary.receipts++;
            summary.bytes += row.bytes;
            if (!row.sha256) summary.missingHash++;
            block += JSON.stringify(row) + '\n';
            if (block.length > 65536) {
                yield Buffer.from(block);
                block = '';
            }
        }
        if (block) yield Buffer.from(block);
    }
    async function* reports() {
        for await (const report of recordingReports(ctx, contestKey, teams, source.beginAt, source.endAt, cutoff)) {
            summary.missingIntervals += report.gaps.length;
            for (const g of report.gaps) summary.missingMs += g.to - g.from;
            yield Buffer.from(JSON.stringify(report) + '\n');
        }
    }
    async function* clips() {
        for (let i = 0; i < teams.length; i += groupSize) {
            const cursor = db('xcpcio.recording.clips').find(
                { ...batch(i), submittedAt: { $lte: cutoff } },
                { projection: { _id: 0, rid: 1, teamUid: 1, state: 1, windowStart: 1, windowEnd: 1 } },
            );
            for await (const c of cursor) {
                if (c.state !== 'ready') summary.partialClips++;
                yield Buffer.from(JSON.stringify(c) + '\n');
            }
        }
    }
    yield { name: '分段索引.jsonl', data: index() };
    yield { name: '时间覆盖.jsonl', data: reports() };
    yield { name: '提交片段.jsonl', data: clips() };
    yield { name: '完整性报告.json', data: JSON.stringify(summary, null, 2) };
}
