import { markDesk } from '../lib/workstations';
import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { previewDatabase } from '../preview/resolver-memory-db';
import { applyReactions } from '../lib/reactions-routes';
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
    table.set(jobId, { _id: jobId, contestKey: key, generation: 1, state: 'waiting', attempts: 0 });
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
            claim: async (): Promise<string> => (await call('worker', { ...worker, claim: true })).lease,
            renew: (lease?: string) => call('worker', worker, lease),
            finish: (lease?: string) => call('result', {}, lease),
            fail: (lease?: string) => call('error', { error: 'fixture error' }, lease),
        };
    }
    return { table, storage, connections, node };
}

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
