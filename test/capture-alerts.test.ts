import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Context } from 'hydrooj';
import { previewDatabase } from '../preview/resolver-memory-db';
import { applyCaptureAlerts } from '../lib/live/capture-alerts';

const hydro = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn(), statuses: vi.fn(), users: vi.fn() }));
vi.mock('hydrooj', () => ({
    ContestModel: { get: hydro.get, getMultiStatus: hydro.statuses },
    DocumentModel: { TYPE_CONTEST: 30 }, MessageModel: { send: hydro.send, FLAG_UNREAD: 1, FLAG_I18N: 16 },
    UserModel: { getList: hydro.users }, PRIV: { PRIV_USER_PROFILE: 1 }, PERM: {}, ForbiddenError: Error,
}));

const tid = 'a'.repeat(24), key = 'example/' + tid;
beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-05T03:00:00Z'));
    hydro.send.mockReset().mockResolvedValue({});
});
afterEach(() => { vi.useRealTimers(); });

async function fixture() {
    const { db, tables } = previewDatabase();
    const raw = (name: string): any => db.collection(name as never);
    const warn = vi.fn();
    const start: (() => Promise<void>)[] = [], close: (() => void)[] = [];
    const ctx = {
        db, logger: () => ({ warn }),
        on: (event: string, run: () => Promise<void>) => { if (event === 'app/started') start.push(run); },
        effect: (init: () => () => void) => close.push(init()),
    } as unknown as Context;
    await raw('document').insertOne({ _id: key, domainId: 'example', docType: 30, docId: tid, owner: 88, rule: 'acm',
        title: 'PRIVATE', allowTeam: true, beginAt: new Date(Date.now() - 10000), endAt: new Date(Date.now() + 3600_000) });
    const t = tables.get('document')!.get(key)!;
    const sites = [
        { name: '东站', id: 'east', admins: [41, 41, 42, 43, 44], sections: [
            { code: 'A', kind: 'onsite', policy: 'agent' }, { code: 'B', kind: 'onsite', policy: 'web' }] },
        { name: '西站', id: 'west', admins: [51], sections: [{ code: 'A', kind: 'online', policy: 'cc', rear: true }] },
    ];
    const assignments = [21, 22, 23, 24, 25].map(uid => ({
        uid, siteId: uid === 23 ? 'west' : 'east', kind: uid === 23 ? 'online' : 'onsite',
        section: uid === 24 ? 'B' : 'A', version: 1, entered: uid !== 25,
    }));
    await raw('hcb.sites').insertOne({ _id: key, sites, assignments, revision: 1 });
    const plan = tables.get('hcb.sites')!.get(key)!;
    const entries = [...assignments.map(a => ({ uid: a.uid, displayName: 'SECRET', attend: 1 })), { uid: -1, members: [42], attend: 1 }];
    hydro.get.mockImplementation(async () => t);
    hydro.statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => entries }) }));
    hydro.users.mockImplementation(async (_d, ids: number[]) => Object.fromEntries(ids.map(uid =>
        [uid, { _id: uid, role: uid === 44 ? 'guest' : 'default', hasPriv: () => uid !== 43 }])));
    await raw('xcpcio.live.capture.config').insertOne({ _id: key, settings: { enabled: true, webcam: true } });
    const settings = tables.get('xcpcio.live.capture.config')!.get(key)!.settings;
    const workers = [applyCaptureAlerts(ctx), applyCaptureAlerts(ctx)];
    async function poll(ms = 3000) {
        vi.setSystemTime(Date.now() + ms);
        await Promise.all(workers.map(scan => scan()));
    }
    return { t, raw, plan, tables, poll, settings, warn, start, close };
}

it('merges a burst per site, keeps messaging scoped and suppresses duplicate workers and repeat scans', async () => {
    const { poll, warn } = await fixture();
    await poll(0);
    await poll();
    expect(hydro.send).not.toHaveBeenCalled();
    await poll();
    await poll(30_000);
    expect(warn).not.toHaveBeenCalled();
    expect(hydro.send).toHaveBeenCalledTimes(2);
    const messages = hydro.send.mock.calls.map(([from, to, body, flag]) => ({ from, to, ...JSON.parse(body), flag }));
    expect(messages[0]).toMatchObject({ from: 1, to: [41], flag: 17, url: '/d/example/contest/' + tid + '/presence?siteId=east' });
    expect(messages[0].params.slice(0, 5)).toEqual(['东站', 2, 2, 2, 0]);
    expect(messages[1].to).toEqual([51]);
    expect(messages[1].params.slice(0, 5)).toEqual(['西站', 1, 1, 1, 1]);
    expect(JSON.stringify(messages)).not.toMatch(/SECRET|PRIVATE|members|teamUid/);
    expect(JSON.stringify(messages[0])).not.toMatch(/西站|west/);
});

it('clears recovered streams and starts a fresh grace window on a new outage', async () => {
    const { plan, poll, raw, tables, settings } = await fixture();
    plan.assignments = [plan.assignments[0]];
    settings.webcam = false;
    const feed = { _id: 'device', contestKey: key, teamUid: 21, connection: 'live', lastSeen: new Date(),
        siteId: 'east', siteVersion: 1, streams: ['screen'] };
    await poll(0);
    await raw('xcpcio.live.capture').insertOne(feed);
    await poll(6000);
    expect(hydro.send).not.toHaveBeenCalled();
    const device = tables.get('xcpcio.live.capture')!.get('device')!;
    for (let i = 1; i <= 2; i++) {
        device.streams = [];
        await poll();
        expect(hydro.send).toHaveBeenCalledTimes(i - 1);
        await poll(6000);
        expect(hydro.send).toHaveBeenCalledTimes(i);
        device.streams = ['screen'];
        await poll();
    }
});

it('supports a legacy Agent, falls back to the owner and retries failed delivery without failing a scan', async () => {
    const { tables, raw, poll, warn } = await fixture();
    tables.get('hcb.sites')!.clear();
    await raw('hcb.machines').insertOne({ _id: key + '/21', key, team: 21, uid: 21, device: 'active', revision: 1, agentSeen: new Date() });
    hydro.send.mockRejectedValueOnce(Error('inbox unavailable'));
    await poll(0);
    await poll(6000);
    expect(warn).toHaveBeenCalledOnce();
    await poll();
    await poll();
    expect(hydro.send).toHaveBeenCalledTimes(2);
    expect(hydro.send.mock.calls[1][1]).toEqual([88]);
    expect(JSON.parse(hydro.send.mock.calls[1][2]).params.slice(0, 5)).toEqual(['本场比赛', 1, 1, 1, 0]);
});

it('honors membership and site revocation, disabled capture, deadlines and disposal', async () => {
    const { t, poll, plan, settings, close, start } = await fixture();
    await poll(0);
    hydro.users.mockImplementationOnce(async () => {
        plan.sites[0].admins = [42];
        plan.revision++;
        return { 41: { _id: 41, role: 'default', hasPriv: () => true } };
    });
    await poll(6000);
    expect(hydro.send).not.toHaveBeenCalled();
    settings.enabled = false;
    await poll();
    settings.enabled = true;
    plan.sites[1].admins = [];
    await poll();
    await poll(6000);
    expect(hydro.send).toHaveBeenCalledOnce();
    expect(hydro.send.mock.calls[0][1]).toEqual([88]);
    t.endAt = new Date();
    await Promise.all(start.map(run => run()));
    expect(vi.getTimerCount()).toBe(2);
    close.forEach(dispose => dispose());
    expect(vi.getTimerCount()).toBe(0);
    await poll(30000);
    expect(hydro.send).toHaveBeenCalledOnce();
});

it('continues with another campus after an inbox error and retries only the undelivered batch', async () => {
    const { poll, warn } = await fixture();
    hydro.send.mockRejectedValueOnce(Error('unavailable'));
    await poll(0);
    await poll(6000);
    expect(warn).toHaveBeenCalledOnce();
    await poll();
    expect(hydro.send.mock.calls.map(([, ids]) => ids)).toEqual([[41], [51], [41]]);
});

it('does not turn a partial Agent preview into an admission', async () => {
    const { plan, poll, raw } = await fixture();
    plan.assignments = [plan.assignments[4]];
    await raw('xcpcio.live.capture').insertOne({ _id: 'preview', contestKey: key, teamUid: 25, connection: 'live',
        lastSeen: new Date(), siteId: 'east', siteVersion: 1, streams: ['screen'] });
    await poll(0);
    await poll(6000);
    expect(hydro.send).not.toHaveBeenCalled();
});
