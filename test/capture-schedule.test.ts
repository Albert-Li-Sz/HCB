import type { Context, Tdoc } from 'hydrooj';
import { expect, it, vi } from 'vitest';
import { applyCapture } from '../lib/live/capture-routes';
import { defaultCaptureSettings, newCaptureSecret } from '../lib/live/capture';
import { previewDatabase } from '../preview/resolver-memory-db';

const contestGet = vi.hoisted(() => vi.fn());
vi.mock('hydrooj', () => ({
    ContestModel: { get: contestGet },
    ConnectionHandler: class {
        domain = { _id: 'school' };
        request = { headers: {}, ip: '192.0.2.1' };
        send = vi.fn();
        close = vi.fn();
    },
    Handler: class {},
    ObjectId: class { constructor(readonly id: string) {} toString() { return this.id; } },
    param: () => () => {},
    Types: {}, PERM: {}, PRIV: {}, RecordModel: {}, ProblemModel: {},
}));

it('connected capture sockets on two workers refresh the authoritative schedule after edits and a missed broadcast', async () => {
    vi.useFakeTimers();
    const { db } = previewDatabase();
    const key = 'school/abc';
    const begin = Date.now() - 300_000, end = Date.now() + 300_000;
    let tdoc = { domainId: 'school', docId: 'abc', title: '比赛', beginAt: new Date(begin), endAt: new Date(end) } as unknown as Tdoc;
    contestGet.mockImplementation(async () => tdoc);
    await db.collection('xcpcio.live.capture.config' as never).insertOne({ _id: key, settings: { ...defaultCaptureSettings(), enabled: true } } as never);
    const disposables: (() => void)[] = [];
    const workers: ReturnType<typeof makeWorker>[] = [];
    let crossProcess = true;
    function makeWorker() {
        const listeners = new Map<string, ((...params: any[]) => unknown)[]>();
        const routes = new Map<string, new () => any>();
        const emit = async (name: string, ...params: unknown[]) =>
            Promise.all(listeners.get(name)?.map(listener => listener(...params)) ?? []);
        const ctx = {
            db,
            on: (name: string, callback: (...params: any[]) => unknown) => {
                const callbacks = listeners.get(name) ?? [];
                callbacks.push(callback);
                listeners.set(name, callbacks);
            },
            broadcast: async (name: string, ...params: unknown[]) => {
                if (crossProcess) await Promise.all(workers.map(worker => worker.emit(name, ...params)));
            },
            Connection: (name: string, _path: string, route: new () => any) => routes.set(name, route),
            Route() {},
            i18n: { load() {} },
            effect: (create: () => () => void) => disposables.push(create()),
        } as unknown as Context;
        applyCapture(ctx, {
            codeBase: '/assets', key: contest => contest.domainId + '/' + contest.docId, contestBase: () => '/contest/abc',
            checkAdmin: async () => tdoc, checkToken: async () => ({ tdoc, doc: { token: '' } }),
            sameSecret: (a, b) => a === b, currentToken: async () => null, stunPort: 0,
        });
        return { emit, Device: routes.get('contest_xcpcio_live_capture_device_ws')! };
    }
    workers.push(makeWorker(), makeWorker());
    const devices = workers.map(({ Device }) => new Device());
    try {
        for (const [index, device] of devices.entries()) {
            const id = String(index).padStart(24, '0'), secret = newCaptureSecret();
            await db.collection('xcpcio.live.capture' as never)
                .insertOne({ _id: id, contestKey: key, secret, teamUid: null, seat: '' } as never);
            await device.prepare('school', tdoc.docId, id, secret);
            expect(device.send.mock.lastCall[0]).toMatchObject({ type: 'config', beginAt: begin, endAt: end });
        }
        const original = tdoc;
        tdoc = { ...tdoc, endAt: new Date(end + 60_000) };
        // An older notification still resolves the current saved document.
        await workers[0].emit('contest/edit', original);
        const events = devices.map(device => device.send.mock.lastCall[0]);
        for (const event of events) expect(event).toMatchObject({ type: 'schedule', endAt: end + 60_000 });
        crossProcess = false;
        tdoc = { ...tdoc, endAt: new Date(end + 120_000) };
        await workers[0].emit('contest/edit', tdoc);
        await vi.advanceTimersByTimeAsync(15_000);
        for (const [index, device] of devices.entries()) {
            const event = device.send.mock.lastCall[0];
            expect(event).toMatchObject({ type: 'schedule', endAt: end + 120_000 });
            expect(event.scheduleRevision).toBeGreaterThan(events[index].scheduleRevision);
            expect(device.close).not.toHaveBeenCalled();
        }
    } finally {
        await Promise.all(devices.map(device => device.cleanup()));
        disposables.forEach(dispose => dispose());
        vi.useRealTimers();
    }
});
