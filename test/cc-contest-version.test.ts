import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import { applyCCContestVersion } from '../lib/cc-contest-version';
import { type Channel, type Report, makeCCVersionSource, verifyCCManifest } from '../lib/cc-version';

vi.mock('hydrooj', () => ({ Handler: class {}, DocumentModel: { TYPE_CONTEST: 30 } }));

const start = 1_800_000_000_000;
function signed(channel: Channel, checkedAt = Date.now()) {
    const path = '.github/cc-updates/' + channel + '/latest.json';
    return verifyCCManifest(channel, readFileSync(path), readFileSync(path + '.sig', 'utf8').trim(), checkedAt);
}

function fixture() {
    vi.useFakeTimers();
    vi.setSystemTime(start - 10_000);
    const t = { domainId: 'demo', docId: '0123456789abcdef01234567', rule: 'acm',
        beginAt: new Date(start), endAt: new Date(start + 600_000), hcbEntry: { mode: 'cc' } } as unknown as Tdoc;
    const other = { ...t, domainId: 'other' };
    const rows = new Map<string, { report: Report; channel: Channel; beginAt: number }>();
    const pins = {
        findOne: ({ _id }: { _id: string }) => rows.get(_id),
        updateOne: ({ _id }: { _id: string }, [{ $set }]: any[]) => {
            const report = $set.report.$cond[2].$literal;
            if ((rows.get(_id)?.report.checkedAt ?? 0) < report.checkedAt) rows.set(_id, { ...$set, report });
        },
        findOneAndUpdate: ({ _id }: { _id: string }, { $setOnInsert }: any) => {
            if (!rows.has(_id)) rows.set(_id, $setOnInsert);
            return rows.get(_id);
        },
    };
    const tables = {
        'hcb.cc.versions': pins,
        'hcb.sites': { findOne: () => null },
        document: { find: () => ({ project: () => ({ toArray: () => [t, other] }) }) },
    };
    const ctx = { db: { collection: (id: keyof typeof tables) => tables[id] }, on() {}, Route() {}, logger: () => ({ warn() {} }) } as unknown as Context;
    const read = vi.fn(async (channel: Channel) => signed(channel));
    const latest = makeCCVersionSource(read);
    return { t, other, read, rows, latest, ctx, ...applyCCContestVersion(ctx, latest) };
}

describe('signed CC contest snapshots', () => {
    afterEach(() => vi.useRealTimers());
    it('shares preflight, survives a restart and extensions, isolates new start times and domains', async () => {
        const { t, other, ctx, read, rows, scan, lookup } = fixture();
        await scan();
        expect(rows.size).toBe(4);
        expect(read).toHaveBeenCalledTimes(2);
        expect(await lookup(t, 'preview')).toBeUndefined();
        vi.setSystemTime(start);
        expect(await lookup(t, 'preview')).toMatchObject({ ...signed('preview', start - 10_000), servedAt: start, channel: 'preview' });
        vi.setSystemTime(start + 300_000);
        const restarted = applyCCContestVersion(ctx, makeCCVersionSource(read));
        expect(await restarted.lookup(other, 'stable')).toMatchObject({ domainId: 'other', ...signed('stable', start - 10_000) });
        expect(await restarted.lookup({ ...t, endAt: new Date(start + 700_000) }, 'preview')).toMatchObject({ endAt: start + 700_000 });
        expect(await restarted.lookup({ ...t, beginAt: new Date(start + 1) }, 'preview')).toBeUndefined();
        expect(await restarted.lookup({ ...t, domainId: 'unknown' }, 'preview')).toBeUndefined();
        vi.setSystemTime(+t.endAt);
        expect(await restarted.lookup(t, 'preview')).toBeUndefined();
        expect(read).toHaveBeenCalledTimes(2);
    });
    it('never pins a post-start release and recovers a recent pre-start observation without fetching', async () => {
        const { t, read, latest, lookup } = fixture();
        await latest('preview');
        vi.setSystemTime(start + 51_000);
        await latest('preview');
        await latest('stable');
        expect(await lookup(t, 'stable')).toBeUndefined();
        expect(await lookup(t, 'preview')).toMatchObject(signed('preview', start - 10_000));
        expect(read).toHaveBeenCalledTimes(3);
    });
    it('uses a still-valid signed observation when refreshing fails, but never after its window', async () => {
        const { t, latest, read, scan, lookup } = fixture();
        vi.setSystemTime(start - 90_001);
        await latest('stable');
        vi.setSystemTime(start - 89_999);
        await latest('preview');
        read.mockRejectedValue(Error('offline'));
        vi.setSystemTime(start - 10_000);
        await scan();
        vi.setSystemTime(start + 120_000);
        expect(await lookup(t, 'stable')).toBeUndefined();
        expect(await lookup(t, 'preview')).toMatchObject(signed('preview', start - 89_999));
        await expect(latest('preview')).rejects.toThrow('offline');
    });
    it('rejects stale, forged or cross-channel snapshots instead of silently selecting latest', async () => {
        const { t, rows, scan, lookup } = fixture();
        await scan();
        vi.setSystemTime(start + 1000);
        const row = [...rows.values()].find(value => value.channel === 'preview')!;
        for (const report of [signed('stable', start), signed('preview', start + 1), signed('preview', start - 90_001),
            { ...signed('preview', start), signature: 'invalid' }]) {
            row.report = report;
            await expect(lookup(t, 'preview')).rejects.toThrow();
        }
    });
});
