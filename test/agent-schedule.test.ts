import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as hydro from 'hydrooj';
import type { Context, Handler, Tdoc } from 'hydrooj';
import { desktopId } from '../lib/desktop-access';
import { applySubmitApi } from '../lib/submit-api';
import { applyVenue, isAgentWindow, ownsMachine } from '../lib/venue-routes';
import { previewDatabase } from '../preview/resolver-memory-db';

const contestMock = vi.hoisted(() => ({
    get: vi.fn(), getMulti: vi.fn(), getMultiStatus: vi.fn(),
    isOngoing: (t: { endAt: Date }) => Date.now() < +t.endAt,
    RULES: { acm: { hidden: false } },
}));
vi.mock('hydrooj', () => {
    const actor = { _id: 83, own: () => false, hasPerm: () => true, hasPriv: () => true };
    return {
        ContestModel: contestMock, ContestNotFoundError: class extends Error {},
        Handler: class { checkPerm = vi.fn(); checkPriv = vi.fn(); },
        ObjectId: class { constructor(readonly id: string) {} toString() { return this.id; } },
        ForbiddenError: class extends Error {}, PERM: {}, PRIV: {},
        UserModel: { getById: async () => ({ ...actor, private: async () => actor }) },
        DomainModel: {}, ProblemModel: {}, SettingModel: {}, SystemModel: {}, RecordModel: {}, BUILTIN_ROLES: {},
        DocumentModel: {}, NotFoundError: class extends Error {}, getAlphabeticId: vi.fn(),
    };
});

const domain = 'school';
const tid = '68ea00000000000000000000';
const otherTid = '68ea00000000000000000001';
const key = domain + '/' + tid;
const ip = '192.0.2.50';
const team = 83;
const proof = '11'.repeat(32);
const id = desktopId(proof);
const originalEnd = new Date('2026-11-21T06:00:00Z');
const at = (ms: number) => new Date(+originalEnd + ms);
const capturePath = '/d/' + key.replace('/', '/contest/') + '/live-capture/me';

async function setup() {
    const { db, tables } = previewDatabase();
    const listeners = new Map<string, ((...args: any[]) => unknown)[]>();
    const routes = new Map<string, new () => any>();
    const ctx = {
        db,
        i18n: { load: vi.fn() },
        on: (name: string, callback: (...args: any[]) => unknown) => {
            const handlers = listeners.get(name) ?? [];
            handlers.push(callback);
            listeners.set(name, handlers);
        },
        Route: (name: string, _path: string, route: new () => any) => routes.set(name, route),
        withHandlerClass: vi.fn(),
    } as unknown as Context;
    applyVenue(ctx);
    applySubmitApi(hydro, ctx, async () => null);
    let contest = {
        docId: new hydro.ObjectId(tid), domainId: domain, rule: 'acm', title: 'Web ACM', pids: [],
        beginAt: at(-3600000), endAt: originalEnd, hcbEntry: { mode: 'web', epoch: 5 },
    } as unknown as Tdoc;
    contestMock.get.mockImplementation(async (d, ref) => {
        if (d !== domain || String(ref) !== tid) throw new hydro.ContestNotFoundError(d, ref);
        return contest;
    });
    const status = { uid: team, docId: contest.docId, attend: 1 };
    contestMock.getMultiStatus.mockImplementation(() => {
        const toArray = async () => [status];
        return { project: () => ({ toArray }), toArray };
    });
    contestMock.getMulti.mockImplementation(() => ({ toArray: async () => +contest.endAt > Date.now() ? [contest] : [] }));
    const agents = db.collection('hcb.agents');
    const machines = db.collection('hcb.machines');
    const machine = { _id: key + '/' + team, key, uid: 83, team, revision: 1, epoch: 5, device: 'device', ip, updatedAt: at(-10000) };
    const agent = { _id: id, uid: 83, team, domain, tid, revision: 1, epoch: 5, device: machine.device, ip, expires: originalEnd };
    await machines.insertOne(machine);
    await agents.insertOne(agent);
    db.collection('xcpcio.live.capture.config' as never);
    tables.get('xcpcio.live.capture.config')!.set(key, { _id: key, settings: { enabled: true } });

    async function emit(name: string, payload: unknown) {
        await Promise.all(listeners.get(name)?.map((callback) => callback(payload)) ?? []);
    }
    function handler(name: string, path: string, options: { action?: string; body?: object; cookie?: string; agent?: boolean } = {}) {
        const instance = name ? new (routes.get(name)!)() : new hydro.Handler({} as never, {} as never);
        Object.assign(instance, {
            domain: { _id: domain }, user: { _id: 0 }, response: { addHeader: vi.fn() }, limitRate: vi.fn(),
            request: {
                ip, path, params: { action: options.action }, method: options.body ? 'POST' : 'GET',
                body: options.body, headers: options.agent ? { 'x-hcb-agent': proof } : {},
            },
            context: { secure: true, cookies: { get: () => options.cookie, set: vi.fn() } },
        });
        return instance;
    }
    return {
        ctx, agent, agents, machines, machine,
        contest: () => contest,
        edit: async (endAt: Date, notify = true) => {
            contest = { ...contest, endAt };
            if (notify) await emit('contest/edit', contest);
        },
        handshake: async (action: string, scope = tid) => {
            const h = handler('hcb_agent_handshake', '/hcb-agent', { body: { tid: scope, action }, agent: true });
            await emit('handler/create', h);
            await h.post();
            return h.response.body;
        },
        redeem: async (ticket: string) => {
            const h = handler('hcb_agent_capture', '/hcb-agent/capture', { body: { ticket } });
            await h.post();
            expect(h.response.body.path).toBe(capturePath);
            const [name, value, options] = h.context.cookies.set.mock.calls[0];
            expect(name).toBe('hcb_agent_window');
            expect(options).toEqual({ signed: false, httpOnly: true, secure: true, sameSite: 'strict', path: capturePath });
            return value as string;
        },
        window: async (cookie: string) => {
            const h = handler('', capturePath, { cookie });
            await emit('handler/create', h);
            return h as Handler;
        },
        submitInfo: async () => {
            const h = handler('xcpcio_submit_api', '/xcpcio-submit/info', { action: 'info', agent: true });
            await h.prepare();
            await h.get();
            return h.response.body;
        },
    };
}

describe('Agent authorization after a contest extension', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(at(-10000));
    });
    afterEach(() => vi.useRealTimers());

    it('keeps the original grant, Submit and the capture window active until the new deadline', async () => {
        const app = await setup();
        await app.agents.insertMany([
            { ...app.agent, _id: 'other-domain', domain: 'outside' },
            { ...app.agent, _id: 'other-contest', tid: otherTid },
            { ...app.agent, _id: 'old-entry', epoch: 4 },
            { ...app.agent, _id: 'expired', expires: at(-20000) },
            { _id: 'pending', domain, tid, epoch: 5, ip, code: '12345678', expires: at(10000) },
        ]);
        const { ticket } = await app.handshake('window');
        const cookie = await app.redeem(ticket);
        await expect(app.redeem(ticket)).rejects.toThrow();
        const oldWindow = await app.window(cookie);
        expect(isAgentWindow(oldWindow)).toBe(true);
        const nextTicket = (await app.handshake('window')).ticket;

        await app.edit(at(60000));
        expect((await app.agents.findOne({ _id: id }))?.expires).toEqual(at(60000));
        for (const _id of ['other-domain', 'other-contest', 'old-entry'])
            expect((await app.agents.findOne({ _id }))?.expires).toEqual(originalEnd);
        expect((await app.agents.findOne({ _id: 'expired' }))?.expires).toEqual(at(-20000));
        expect((await app.agents.findOne({ _id: 'pending' }))?.expires).toEqual(at(10000));

        vi.setSystemTime(at(5000));
        expect(await app.handshake('heartbeat')).toMatchObject({ active: true, tid, capture: true, account: 83 });
        await expect(app.handshake('heartbeat', otherTid)).rejects.toThrow();
        expect((await app.submitInfo()).contests).toMatchObject([{ tid }]);
        const reopened = await app.window(cookie);
        expect(isAgentWindow(reopened)).toBe(true);
        expect(await ownsMachine(app.ctx, oldWindow, app.contest(), team)).toBe(true);
        expect(await ownsMachine(app.ctx, reopened, app.contest(), team + 1)).toBe(false);
        const freshCookie = await app.redeem(nextTicket);
        expect(isAgentWindow(await app.window(freshCookie))).toBe(true);
        await expect(app.window(cookie)).rejects.toThrow();
        expect(await ownsMachine(app.ctx, oldWindow, app.contest(), team)).toBe(false);

        vi.setSystemTime(at(60000));
        await expect(app.handshake('heartbeat')).rejects.toThrow();
        await expect(app.submitInfo()).rejects.toThrow('授权已失效');
        expect(isAgentWindow(await app.window(freshCookie))).toBe(false);
    });

    it('renews an approval that missed the edit event and still enforces the current machine and clock', async () => {
        const app = await setup();
        await app.edit(at(60000), false);
        expect((await app.agents.findOne({ _id: id }))?.expires).toEqual(originalEnd);
        await Promise.all([app.handshake('heartbeat'), app.submitInfo()]);
        expect((await app.agents.findOne({ _id: id }))?.expires).toEqual(at(60000));
        vi.setSystemTime(at(5000));
        expect(await app.handshake('heartbeat')).toMatchObject({ active: true, tid });
        await app.edit(at(5000), false);
        await expect(app.handshake('heartbeat')).rejects.toThrow();
        await expect(app.submitInfo()).rejects.toThrow('授权已失效');
        await app.edit(at(60000), false);
        await app.machines.updateOne({ _id: app.machine._id }, { $inc: { revision: 1 } });
        await expect(app.handshake('heartbeat')).rejects.toThrow();
        await expect(app.submitInfo()).rejects.toThrow('授权已失效');
    });
});
