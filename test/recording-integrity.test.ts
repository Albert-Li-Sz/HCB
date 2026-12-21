import { expect, it } from 'vitest';
import { recordingIntegrity } from '../lib/recording-integrity';

const window = { from: 1000, to: 11000, now: 12000, expected: ['screen' as const, 'webcam' as const], segmentSeconds: 60 };
const source = { teamUid: 5, stream: 'screen' as const };
const segment = (startAt: number, endAt: number, createdAt = endAt + 20) =>
    ({ ...source, startAt, endAt, bytes: 100, createdAt, kind: 'archive' });
const gap = { ...source, from: 3000, to: 8000, reason: 'offline' };

it('merges overlapping device intervals, isolates team and camera and counts only archive receipts', () => {
    const data = recordingIntegrity([5, 6], [
        segment(7000, 12000), segment(6000, 7500, 13000), segment(0, 3000),
        { ...segment(1000, 11000), kind: 'clip' }, { ...segment(1000, 11000), kind: 'test' },
        { ...segment(0, 11000), teamUid: 6 },
    ], [gap, { ...gap, from: 5000 }], window);
    expect(data.integrity[0]).toMatchObject({ count: 3, bytes: 300, missingCount: 1, missingMs: 3000, lastReceipt: 13000,
        restoredMs: 2000, restored: [{ from: 6000, to: 8000 }] });
    expect(data.gaps[0]).toEqual({ ...gap, to: 6000 });
    expect(data.integrity.map(r => r.missingMs)).toEqual([3000, 10000, 0, 10000]);
    expect(data.integrity[1].lastReceipt).toBeNull();
});

it('exposes silent gaps without treating ongoing uploads as lost, skips sub-250 ms jitter', () => {
    const report = recordingIntegrity([5], [segment(1000, 3000), segment(3200, 4000), segment(6000, 11000)], [],
        { ...window, now: 101000, to: 201000, expected: ['screen'] });
    expect(report.gaps).toEqual([{ ...source, from: 4000, to: 6000, reason: 'uncovered' }]);
    expect(report.checkedUntil).toBe(11000);
    expect(report.ended).toBe(false);
    expect(recordingIntegrity([5], [], [], { ...window, now: 0 }).gaps).toEqual([]);
});

it('a late receipt fills the report without rewriting the recorded incident', () => {
    const report = recordingIntegrity([5], [segment(0, 12000)], [gap], { ...window, expected: [] });
    expect(report.gaps).toEqual([]);
    expect(report.integrity[0].restoredMs).toBe(5000);
    expect(recordingIntegrity([5], [], [], { ...window, expected: [] }).integrity).toEqual([]);
});
