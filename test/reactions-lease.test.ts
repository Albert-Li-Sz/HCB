import { markDesk } from '../lib/workstations';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { previewDatabase } from '../preview/resolver-memory-db';
import { applyReactions } from '../lib/reactions-routes';
import { defaultLayouts } from '../lib/reactions';
import { hashToken, newPrintToken } from '../lib/print';

vi.mock('hydrooj', () => ({
    Handler: class { response = { addHeader: vi.fn() }; domain = { _id: 'sample' }; },
    ObjectId: String, NotFoundError: Error, PERM: {}, PRIV: {}, Types: { ObjectId: String }, param: () => () => {},
    ContestModel: { get: async (domainId: string, docId: string) => ({ domainId, docId, rule: 'acm' }) },
    SystemModel: {},
}));

const tid = 'a'.repeat(24), rid = 'b'.repeat(24), layoutId = 'portrait';
const key = 'sample/' + tid, jobId = key + '/' + rid + '/' + layoutId;
const videoFile = fileURLToPath(new URL('../preview/media/reaction-demo.mp4', import.meta.url));
const upload = { filepath: videoFile, size: statSync(videoFile).size };

async function setup() {
    const memory = previewDatabase(), routes = new Map<string, new () => any>();
    const storage = { put: vi.fn(async (_target: string, _file: string) => {}), del: vi.fn(async (_target: string) => {}) };
    applyReactions({
        db: memory.db, storage, on: vi.fn(), i18n: { load: vi.fn() },
        Route: (name: string, _path: string, route: new () => any) => routes.set(name, route),
    } as any, {} as any);
    const table = memory.tables.get('xcpcio.reactions.videos')!;
    const layout = defaultLayouts()[0];
    table.set(jobId, {
        _id: jobId, contestKey: key, generation: 1, state: 'waiting', attempts: 0, rid, layoutId, layout,
        layoutRevision: layout.revision, priority: 1, createdAt: 10,
    });
    const workers = memory.tables.get('xcpcio.reactions.workers')!;
    async function feed(query: Record<string, unknown> = {}, template = 'icpc-v1') {
        const Handler = routes.get('contest_xcpcio_reactions_connected_feed')!;
        const handler = new Handler();
        markDesk(handler, tid, ['render'], 'a'.repeat(64), async () => true);
        handler.request = { query, params: { feed: 'layouts.json' }, headers: { 'x-hydro-reaction-template': template } };
        await handler.prepare('sample', tid);
        await handler.get();
        return handler.response.body as {
            tasks: Array<{ runId: string; siteId?: string; generation: number; priority: number; layout?: object }>;
            next?: string | null;
        };
    }
    const connections = memory.tables.get('xcpcio.reactions.connections')!;
    const legacy = newPrintToken();
    memory.tables.get('xcpcio.reactions.config')!.set(key, { _id: key, token: legacy });
    function node(id?: string) {
        const bearer = newPrintToken();
        if (id) connections.set(id, { _id: id, contestKey: key, revision: 1, tokenHash: hashToken(bearer) });
        async function call(route: 'worker' | 'result' | 'error', body: object, lease?: string) {
            const Handler = routes.get('contest_xcpcio_reactions_connected_' + route)!;
            const handler = new Handler();
            markDesk(handler,tid,['render'],id || 'a'.repeat(64),async () => !id || connections.get(id)?.revision === 1);
            handler.request = {
                path: '/sample/' + route, body, query: { generation: 1, durationMs: 1000 }, files: { file: upload },
                params: { ...(id ? { workerId: id } : { token: legacy }), rid, layoutId },
                headers: { authorization: 'Bearer ' + bearer, 'x-hydro-reaction-lease': lease },
            };
            await handler.prepare('sample', tid);
            await handler.post();
            return handler.response.body;
        }
        const worker = { name: 'node-0', current: { runId: rid, layoutId, generation: 1 }, template: 'icpc-v1' };
        return {
            heartbeat: (body: object) => call('worker', { name: worker.name, ...body }),
            claim: async (scope: object = {}): Promise<string> => (await call('worker', { ...worker, ...scope, claim: true })).lease,
            renew: (lease?: string) => call('worker', worker, lease),
            finish: (lease?: string) => call('result', {}, lease),
            fail: (lease?: string) => call('error', { error: 'fixture error' }, lease),
        };
    }
    return { table, storage, connections, node, feed, workers };
}

describe('media worker feed', () => {
    const run = (n: number) => n.toString(16).padStart(24, '0');
    const id = (n: number) => key + '/' + run(n) + '/' + layoutId;
    it('filters sites and the same SHA-256 partitions as Python, including empty windows and ties', async () => {
        const { feed, table } = await setup();
        for (let i = 19; i >= 1; i--) table.set(id(i), { ...table.get(jobId), _id: id(i), siteId: 'main', rid: run(i) });
        table.set(id(20), { ...table.get(jobId), _id: id(20), siteId: 'west', rid: run(20), priority: 0 });
        const all = await feed();
        expect(all.tasks).toHaveLength(21);
        expect(all.next).toBeUndefined();
        expect(all.tasks[0].siteId).toBe('west');
        expect((await feed({}, 'legacy')).tasks).toHaveLength(0);
        const query = { limit: '1', siteId: 'main', partition: '2/3' };
        let page = await feed(query);
        expect(page.tasks).toEqual([]);
        expect(page.next).toBeTruthy();
        table.delete(id(1)); // A concurrent renderer removed a row preceding the cursor.
        const ids: string[] = [];
        for (let step = 0; page.next && step < 20; step++) {
            page = await feed({ ...query, cursor: page.next });
            expect(page.tasks.length).toBeLessThanOrEqual(1);
            ids.push(...page.tasks.map(t => t.runId));
        }
        expect(page.next).toBeNull();
        expect(ids).toEqual([run(4), run(19)]);
        table.get(id(19))!.priority = 0;
        expect((await feed(query)).tasks[0].runId).toBe(run(19));
    });
    it('bounds each page even if the requested size is excessive, and refreshes priority after each completion', async () => {
        const { feed, table } = await setup();
        for (let i = 1; i < 64; i++) table.set(id(i), { ...table.get(jobId), _id: id(i), rid: run(i) });
        expect((await feed({ limit: '9999' })).tasks).toHaveLength(32);
        let returned = 0;
        for (let i = 0; i < 64; i++) {
            if (i === 1) table.get(jobId)!.priority = 0;
            const page = await feed({ limit: '8', partition: '0/1' });
            if (i === 1) expect(page.tasks[0].runId).toBe(rid);
            returned += page.tasks.length;
            const job = table.get(key + '/' + page.tasks[0].runId + '/' + layoutId)!;
            job.state = 'ready';
        }
        expect(returned).toBe(484);
        expect((await feed({ limit: '8' })).tasks).toEqual([]);
    });
    it('rejects malformed queue controls instead of falling back to an unscoped response', async () => {
        const { feed } = await setup();
        for (const query of [{ limit: '0' }, { partition: '2/2' }, { partition: '-1/1' }, { siteId: { $ne: 'main' } }, { cursor: 'x' }])
            await expect(feed(query)).rejects.toMatchObject({ status: 400 });
    });
    it('stores separate ready, delayed and failed counts and clears them for legacy heartbeats', async () => {
        const { node, workers } = await setup();
        const machine = node();
        const counts = { queue: 0, queueMore: true, backoff: 2, failed: 3, siteId: 'main', partition: '1/2' };
        await machine.heartbeat(counts);
        expect([...workers.values()][0]).toMatchObject(counts);
        await machine.heartbeat({ queue: 4, partition: '1/2' });
        expect([...workers.values()][0]).toMatchObject({ queue: 4, queueMore: false, backoff: 0, failed: 0, siteId: '' });
    });
    it('checks the selected site and partition again at claim time', async () => {
        const { node, table } = await setup();
        table.get(jobId)!.siteId = 'west';
        const machine = node();
        await expect(machine.claim({ siteId: 'main', partition: '1/3' })).rejects.toMatchObject({ status: 409 });
        await expect(machine.claim({ siteId: 'west', partition: '2/3' })).rejects.toMatchObject({ status: 409 });
        expect(table.get(jobId)!.state).toBe('waiting');
        await machine.claim({ siteId: 'west', partition: '1/3' });
        expect(table.get(jobId)!.state).toBe('rendering');
    });
    it('lets exactly one concurrent claimant win, then offers failed and expired jobs for takeover', async () => {
        const { node, feed, table } = await setup();
        const machines = [node('1'.repeat(24)), node('2'.repeat(24))];
        const claims = await Promise.allSettled(machines.map(machine => machine.claim()));
        expect(claims.filter(c => c.status === 'fulfilled')).toHaveLength(1);
        const winner = claims.findIndex(c => c.status === 'fulfilled');
        const lease = (claims[winner] as PromiseFulfilledResult<string>).value;
        const query = { limit: '1' };
        expect((await feed(query)).tasks).toEqual([]);
        await machines[winner].fail(lease);
        expect((await feed(query)).tasks[0].runId).toBe(rid);
        const replacement = await machines[1 - winner].claim();
        table.get(jobId)!.leaseAt = 0;
        expect((await feed(query)).tasks[0].runId).toBe(rid);
        await machines[winner].claim();
        await expect(machines[1 - winner].renew(replacement)).rejects.toMatchObject({ status: 409 });
    });
});

describe('media task leases', () => {
    it.each([true, false])('requires the current lease for every outcome (different Desktop sessions: %s)', async (dedicated) => {
        const { node, table, storage } = await setup();
        const first = node(dedicated ? '1'.repeat(24) : undefined), second = node('2'.repeat(24));
        const lease = await first.claim();
        expect(lease).toMatch(/^[\w-]{32}$/);
        expect(JSON.stringify(table.get(jobId))).not.toContain(lease);
        await first.renew(lease);
        await expect(first.renew()).rejects.toMatchObject({ status: 409 });
        await expect(first.finish()).rejects.toMatchObject({ status: 409 });
        await expect(first.fail()).rejects.toMatchObject({ status: 409 });
        await expect(second.finish(lease)).rejects.toMatchObject({ status: 409 });
        await expect(second.fail(lease)).rejects.toMatchObject({ status: 409 });
        await expect(second.claim()).rejects.toMatchObject({ status: 409 });
        expect(storage.put).not.toHaveBeenCalled();
        await first.finish(lease);
        await first.finish(lease);
        expect(table.get(jobId)).toMatchObject({ state: 'ready', attempts: 1 });
        expect(storage.put).toHaveBeenCalledTimes(1);
        await expect(second.finish(lease)).rejects.toMatchObject({ status: 409 });
        await expect(first.fail(lease)).rejects.toMatchObject({ status: 409 });
    });

    it('rotates the lease on reacquisition and keeps failure reports idempotent', async () => {
        const { node, table } = await setup();
        const media = node('1'.repeat(24)), old = await media.claim();
        table.get(jobId)!.leaseAt = 0;
        await expect(media.renew(old)).rejects.toMatchObject({ status: 409 });
        await expect(media.fail(old)).rejects.toMatchObject({ status: 409 });
        const current = await media.claim();
        expect(current).not.toBe(old);
        await expect(media.finish(old)).rejects.toMatchObject({ status: 409 });
        await media.fail(current);
        await media.fail(current);
        expect(table.get(jobId)).toMatchObject({ state: 'failed', attempts: 1 });
    });

    it.each(['lease', 'credential'])('discards staged media if the %s changes during storage', async (change) => {
        const { node, connections, table, storage } = await setup();
        const id = '1'.repeat(24), media = node(id), replacement = node('2'.repeat(24));
        const original = await media.claim();
        storage.put.mockImplementationOnce(async () => {
            if (change === 'credential') connections.get(id)!.revision++;
            else {
                table.get(jobId)!.leaseAt = 0;
                await replacement.claim();
            }
        });
        await expect(media.finish(original)).rejects.toMatchObject({ status: change === 'credential' ? 401 : 409 });
        expect(table.get(jobId)?.state).toBe('rendering');
        expect(table.get(jobId)?.path).toBeUndefined();
        expect(storage.del).toHaveBeenCalledExactlyOnceWith(storage.put.mock.calls[0][0]);
    });
});
