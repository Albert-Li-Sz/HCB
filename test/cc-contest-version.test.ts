import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import { applyCCContestVersion, ccVersionStatus, changeCCVersion, makeCCContestSource } from '../lib/cc-contest-version';
import { type Channel, type Report, makeCCVersionSource, verifyCCManifest } from '../lib/cc-version';

const contestById = vi.hoisted(() => vi.fn());
vi.mock('hydrooj', () => ({
    Handler: class {}, DocumentModel: { TYPE_CONTEST: 30 }, ObjectId: class {}, ContestModel: { get: contestById },
}));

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
    type Freeze = { _id: string; channel: Channel; report: Report; beginAt: number; by: number; frozenAt: number; version: string };
    const frozen = new Map<string, Freeze>();
    const highest = new Map<Channel, { report: Report }>();
    const high = {
        findOneAndUpdate({ _id }: { _id: Channel }, { $setOnInsert }: { $setOnInsert: { report: Report } }) {
            if (!highest.has(_id)) highest.set(_id, $setOnInsert);
            return highest.get(_id);
        },
        updateOne(filter: { _id: Channel; 'report.signature': string }, { $set }: { $set: { report: Report } }) {
            if (highest.get(filter._id)?.report.signature !== filter['report.signature']) return { matchedCount: 0 };
            highest.set(filter._id, $set);
            return { matchedCount: 1 };
        },
    };
    const freezes = {
        findOne: ({ _id }: { _id: string }) => frozen.get(_id) ?? null,
        insertOne(doc: Freeze) {
            if (frozen.has(doc._id)) throw Object.assign(Error('duplicate'), { code: 11000 });
            frozen.set(doc._id, structuredClone(doc));
        },
        deleteOne({ _id, frozenAt }: Pick<Freeze, '_id' | 'frozenAt'>) {
            const doc = frozen.get(_id);
            if (!doc || Date.now() >= doc.beginAt || frozenAt !== doc.frozenAt) return { deletedCount: 0 };
            return { deletedCount: +frozen.delete(_id) };
        },
    };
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
        'hcb.cc.freezes': freezes,
        'hcb.cc.channels': high,
        'hcb.sites': { findOne: () => null },
        document: { find: () => ({ project: () => ({ toArray: () => [t, other] }) }) },
    };
    type VersionHandler = new () => { get(): Promise<void> };
    let route: VersionHandler;
    const ctx = { db: { collection: (id: keyof typeof tables) => tables[id] }, on() {}, logger: () => ({ warn() {} }),
        Route(_name: string, _path: string, handler: VersionHandler) { route = handler; } } as unknown as Context;
    const request = async (channel: Channel) => {
        contestById.mockResolvedValueOnce(t);
        const response = { status: 200, type: '', addHeader: vi.fn(), body: undefined as unknown };
        const handler = Object.assign(new route(), {
            domain: { _id: t.domainId }, request: { params: { tid: String(t.docId), channel } }, response,
        });
        await handler.get();
        return response;
    };
    const read = vi.fn(async (channel: Channel) => signed(channel));
    const latest = makeCCContestSource(ctx, read);
    return { t, other, read, rows, frozen, request, ctx, ...applyCCContestVersion(ctx, latest) };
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

const freeze = { action: 'freeze', channel: 'preview', beginAt: start } as const;
const release = { ...freeze, action: 'release' } as const;
const oneDay = 86_400_000;
function historical() {
    // Actual signed preview from d4aa2f5, including the publisher's LF line endings.
    const path = 'test/fixtures/cc-0.6.0-rc.1.json';
    const bytes = Buffer.from(readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
    return verifyCCManifest('preview', bytes, readFileSync(path + '.sig', 'utf8').trim(), Date.now());
}

describe('CC offline replacement after a deliberate pre-contest freeze', () => {
    afterEach(() => vi.useRealTimers());

    it('serves an uncached scoped proof and distinguishes an unavailable proof from an invalid one', async () => {
        const { t, ctx, read, frozen, request } = fixture();
        vi.setSystemTime(start - 3_600_000);
        expect((await request('preview')).status).toBe(204);
        await changeCCVersion(ctx, t, freeze, 7);
        read.mockRejectedValue(Error('offline'));
        vi.setSystemTime(start + 1);
        const result = await request('preview');
        expect(result.addHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
        expect(result.body).toEqual({
            domainId: t.domainId, contestId: String(t.docId), channel: 'preview', beginAt: start, endAt: +t.endAt,
            servedAt: Date.now(), frozenAt: start - 3_600_000, ...signed('preview', start - 3_600_000),
        });
        expect((await request('stable')).status).toBe(204);
        const row = [...frozen.values()][0];
        row.report.signature = 'invalid';
        expect((await request('preview')).status).toBe(503);
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('keeps real checkedAt through a day without internet, including a restart and an extension', async () => {
        const { t, other, ctx, read, lookup } = fixture();
        vi.setSystemTime(start - oneDay);
        const report = signed('preview');
        const version = JSON.parse(Buffer.from(report.manifest, 'base64').toString()).version;
        expect(await ccVersionStatus(ctx, t)).toMatchObject({ enabled: true, opensAt: Date.now(),
            channels: [{ state: 'pending' }, { state: 'pending', canFreeze: true }] });
        expect(read).not.toHaveBeenCalled();
        const status = await changeCCVersion(ctx, t, freeze, 7);
        expect(status.channels[1]).toMatchObject({ channel: 'preview', version, checkedAt: Date.now(), state: 'frozen',
            canFreeze: false, canRelease: true, by: 7, frozenAt: Date.now() });
        expect(JSON.stringify(status)).not.toContain(report.signature);
        read.mockRejectedValue(Error('offline'));
        vi.setSystemTime(start - 3_600_000);
        const proof = await lookup(t, 'preview');
        expect(proof).toMatchObject({ ...report, frozenAt: start - oneDay, servedAt: Date.now(), beginAt: start });
        expect(proof).not.toHaveProperty('by');
        expect(await lookup(t, 'stable')).toBeUndefined();
        expect(await lookup(other, 'preview')).toBeUndefined();
        const restarted = applyCCContestVersion(ctx, makeCCContestSource(ctx, read));
        vi.setSystemTime(start - 10_000);
        await restarted.scan();
        const requests = read.mock.calls.length;
        vi.setSystemTime(start + 300_000);
        expect(await restarted.lookup(t, 'preview')).toMatchObject({ ...report, servedAt: Date.now() });
        expect(await restarted.lookup({ ...t, beginAt: new Date(start + 1) }, 'preview')).toBeUndefined();
        expect(await restarted.lookup({ ...t, docId: 'fedcba987654321001234567' as unknown as Tdoc['docId'] }, 'preview')).toBeUndefined();
        expect(await restarted.lookup({ ...t, rule: 'homework' }, 'preview')).toBeUndefined();
        expect((await ccVersionStatus(ctx, t)).channels[1]).toMatchObject({ state: 'frozen', canRelease: false });
        await expect(changeCCVersion(ctx, t, { ...release, frozenAt: start - oneDay }, 7)).rejects.toMatchObject({ status: 409 });
        vi.setSystemTime(+t.endAt);
        expect(await restarted.lookup(t, 'preview')).toBeUndefined();
        expect(await restarted.lookup({ ...t, endAt: new Date(start + 900_000) }, 'preview')).toMatchObject(report);
        expect((await ccVersionStatus(ctx, t)).channels[1].state).toBe('ended');
        expect(read).toHaveBeenCalledTimes(requests);
    });

    it('does not let automatic preflight replace an explicit pin, but serves a fresh identical check to older clients', async () => {
        const { t, ctx, read, lookup, scan } = fixture();
        vi.setSystemTime(start - 3_600_000);
        const first = historical();
        read.mockResolvedValueOnce(first);
        await changeCCVersion(ctx, t, freeze, 7);
        await changeCCVersion(ctx, t, { ...freeze, channel: 'stable' }, 7);
        vi.setSystemTime(start - 10_000);
        await scan();
        vi.setSystemTime(start);
        expect(await lookup(t, 'preview')).toMatchObject({ ...first, frozenAt: start - 3_600_000 });
        const stable = await lookup(t, 'stable');
        expect(stable).toMatchObject(signed('stable', start - 10_000));
        expect(stable).not.toHaveProperty('frozenAt');
    });

    it('does a new official check on every freeze and does not accept an earlier signed release after restart', async () => {
        const { t, ctx, read, latest, frozen } = fixture();
        vi.setSystemTime(start - 600_000);
        await latest('preview');
        read.mockRejectedValueOnce(Error('offline'));
        await expect(changeCCVersion(ctx, t, freeze, 7)).rejects.toMatchObject({ status: 503 });
        expect(read).toHaveBeenCalledTimes(2);
        applyCCContestVersion(ctx, makeCCContestSource(ctx, async () => historical()));
        await expect(changeCCVersion(ctx, t, freeze, 7)).rejects.toThrow('回退');
        expect(frozen.size).toBe(0);
    });

    it('refuses forged, stale or wrong-channel responses, including a reply arriving after the start', async () => {
        const { t, ctx, read, frozen } = fixture();
        for (const report of [signed('stable'), signed('preview', Date.now() - 1), signed('preview', Date.now() + 1),
            { ...signed('preview'), signature: 'invalid' }, { ...signed('preview'), manifest: signed('preview').manifest + '!' }]) {
            read.mockResolvedValueOnce(report);
            await expect(changeCCVersion(ctx, t, freeze, 7)).rejects.toMatchObject({ status: 503 });
        }
        read.mockImplementationOnce(async () => { vi.setSystemTime(start); return signed('preview'); });
        await expect(changeCCVersion(ctx, t, freeze, 7)).rejects.toMatchObject({ status: 409 });
        expect(frozen.size).toBe(0);
    });

    it('checks the schedule, CC mode and requested channel before contacting the publisher', async () => {
        const { t, ctx, read } = fixture();
        vi.setSystemTime(start - oneDay - 1);
        expect((await ccVersionStatus(ctx, t)).channels[0].canFreeze).toBe(false);
        await expect(changeCCVersion(ctx, t, freeze, 7)).rejects.toMatchObject({ status: 409 });
        vi.setSystemTime(start - 600_000);
        const web = { ...t, hcbEntry: { mode: 'web' } };
        expect(await ccVersionStatus(ctx, web)).toMatchObject({ enabled: false, channels: [] });
        await expect(changeCCVersion(ctx, web, freeze, 7)).rejects.toMatchObject({ status: 409 });
        await expect(changeCCVersion(ctx, t, { ...freeze, beginAt: start + 1 }, 7)).rejects.toMatchObject({ status: 409 });
        await expect(changeCCVersion(ctx, t, { ...freeze, channel: 'x' as Channel }, 7)).rejects.toMatchObject({ status: 400 });
        await expect(changeCCVersion(ctx, t, freeze, 0)).rejects.toMatchObject({ status: 403 });
        expect(read).not.toHaveBeenCalled();
    });

    it('protects concurrent freezes and stale releases, then restores the normal automatic path', async () => {
        const { t, ctx, scan, lookup, frozen } = fixture();
        vi.setSystemTime(start - 600_000);
        const writes = await Promise.allSettled([7, 8].map(uid => changeCCVersion(ctx, t, freeze, uid)));
        expect(writes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(frozen.size).toBe(1);
        const frozenAt = Date.now();
        await changeCCVersion(ctx, t, { ...release, frozenAt }, 7);
        expect(await lookup(t, 'preview')).toBeUndefined();
        vi.setSystemTime(start - 500_000);
        await changeCCVersion(ctx, t, freeze, 9);
        await expect(changeCCVersion(ctx, t, { ...release, frozenAt }, 7)).rejects.toMatchObject({ status: 409 });
        expect((await ccVersionStatus(ctx, t)).channels[1]).toMatchObject({ by: 9 });
        await changeCCVersion(ctx, t, { ...release, frozenAt: Date.now() }, 9);
        vi.setSystemTime(start - 10_000);
        await scan();
        vi.setSystemTime(start);
        expect((await ccVersionStatus(ctx, t)).channels[1].state).toBe('ready');
        expect(await lookup(t, 'preview')).toMatchObject(signed('preview', start - 10_000));
    });

    it('does not fall back to an automatic record when the stored freeze is corrupt', async () => {
        const { t, ctx, frozen, scan, lookup } = fixture();
        vi.setSystemTime(start - 3_600_000);
        await changeCCVersion(ctx, t, freeze, 7);
        const row = [...frozen.values()][0];
        vi.setSystemTime(start - 10_000);
        await scan();
        vi.setSystemTime(start);
        for (const edit of [{ beginAt: start + 1 }, { by: 0 }, { frozenAt: start }, { frozenAt: row.frozenAt + 90_001 },
            { report: signed('stable', row.frozenAt) }, { report: signed('preview', start - oneDay - 1) },
            { report: { ...historical(), checkedAt: row.frozenAt } }, { report: { ...row.report, signature: 'invalid' } }]) {
            frozen.set(row._id, { ...row, ...edit });
            expect((await ccVersionStatus(ctx, t)).channels[1]).toMatchObject({ state: 'invalid', canRelease: false });
            await expect(lookup(t, 'preview')).rejects.toThrow();
        }
    });

    it('requires the operator to target a specific record even when recovering a corrupt freeze', async () => {
        const { t, ctx, frozen } = fixture();
        await changeCCVersion(ctx, t, freeze, 7);
        const row = [...frozen.values()][0];
        frozen.set(row._id, { ...row, frozenAt: NaN });
        expect((await ccVersionStatus(ctx, t)).channels[1]).toMatchObject({ state: 'invalid', canRelease: false });
        frozen.set(row._id, { ...row, report: { ...row.report, signature: 'invalid' } });
        expect((await ccVersionStatus(ctx, t)).channels[1]).toMatchObject({ state: 'invalid', canRelease: true, frozenAt: row.frozenAt });
        // @ts-expect-error The service must also check untyped request data.
        await expect(changeCCVersion(ctx, t, release, 7)).rejects.toMatchObject({ status: 409 });
        expect(frozen.size).toBe(1);
        await changeCCVersion(ctx, t, { ...release, frozenAt: row.frozenAt }, 7);
        expect(frozen.size).toBe(0);
    });
});
