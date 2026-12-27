import { markDesk } from '../lib/workstations';
import { buffer } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import { awardsFor, defaultSettings } from '../lib/settings';
import { defaultProfileFields } from '../lib/roster';
import { verdictFor } from '../lib/live/model';
import { ResolverSessions } from '../lib/resolver-sessions';
import { removeRetiredCertificates } from '../lib/retired-certificates';
import { previewDatabase } from '../preview/resolver-memory-db';

const state = vi.hoisted(() => ({ entries: [] as any[], users: {} as Record<number, any>, locked: false, ended: true, started: true, contest: null as any, director: null as any, records: [] as any[], judges: [] as any[] }));
vi.mock('hydrooj', async () => {
    // Use Hydro's real @param wrapper so boolean conversion and validation are exercised.
    const { createRequire } = await import('node:module');
    const { pathToFileURL } = await import('node:url');
    const pathMod = await import('node:path');
    const req = createRequire(import.meta.url);
    const fwPkg = createRequire(req.resolve('hydrooj/package.json')).resolve('@hydrooj/framework/package.json');
    const { param: realParam } = await import(pathToFileURL(pathMod.join(pathMod.dirname(fwPkg), 'decorators.ts')).href);
    class ObjectId {
        constructor(public value: string) {}
        getTimestamp() { return new Date(Number.parseInt(`${this.value}`.slice(0, 8), 16) * 1000); }
        toString() { return `${this.value}`; }
    }
    class Handler {
        domain = { _id: 'system' };
        user = { _id: 10, own: () => false, hasPerm: (_perm: bigint) => false };
        request = { json: false, headers: {} as Record<string, string> };
        response: any = { addHeader: vi.fn() };
        checkPerm(perm: bigint) { if (!this.user.hasPerm(perm)) throw new Error('Forbidden'); }
        checkPriv(_priv: number) { if (!this.user._id) throw new Error('PrivilegeError: login required'); }
        close = vi.fn();
        send = vi.fn();
    }
    class ConnectionHandler extends Handler {}
    const schema = () => new Proxy({}, { get: () => (..._args: any[]) => schema() });
    const names = ['ACCEPTED', 'WRONG_ANSWER', 'COMPILING', 'WAITING', 'JUDGING', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'RUNTIME_ERROR', 'SYSTEM_ERROR', 'COMPILE_ERROR', 'FETCHED', 'OUTPUT_LIMIT_EXCEEDED', 'ETC', 'CANCELED', 'HACKED', 'FORMAT_ERROR', 'IGNORED', 'HACK_SUCCESSFUL', 'HACK_UNSUCCESSFUL'];
    return {
        ObjectId, Handler, ConnectionHandler, Schema: { union: schema, object: schema, boolean: schema, number: schema, string: schema, array: schema },
        requireSudo: () => {},
        param: realParam,
        Types: { Int: [Number], ObjectId: [(value: any) => new ObjectId(value)], Boolean: [(value: unknown) => value === true || value === 'true'], String: [(value: unknown) => String(value)] },
        STATUS: Object.fromEntries(names.map((name, index) => [`STATUS_${name}`, index + 1])),
        PERM: { PERM_EDIT_CONTEST: 1n, PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD: 2n, PERM_VIEW_USER_PRIVATE_INFO: 4n, PERM_VIEW_CONTEST: 8n, PERM_READ_RECORD_CODE: 16n },
        PRIV: { PRIV_USER_PROFILE: 1, PRIV_READ_RECORD_CODE: 2 },
        BUILTIN_ROLES: {}, DocumentModel: {}, DomainModel: {}, ProblemModel: { getList: async () => ({}) }, StorageModel: { get: vi.fn() }, StorageService: { encodeRFC5987ValueChars: encodeURIComponent },
        SettingModel: { langs: {} }, SystemModel: { get: () => undefined },
        avatar: () => '/avatar.png', getAlphabeticId: (index: number) => String.fromCharCode(65 + index),
        NotFoundError: class extends Error {}, ValidationError: class extends Error {}, ForbiddenError: class extends Error {},
        ContestModel: {
            get: vi.fn(async (domainId: string, tid: any) => ({ ...state.contest, domainId, docId: tid })),
            getStatus: vi.fn(async (_domain: string, _tid: any, uid: number) => state.entries.find(entry => entry.uid === uid)),
            getMultiStatus: vi.fn(() => { const cursor: any = { project: () => cursor, toArray: async () => state.entries }; return cursor; }),
            getMultiBalloon: vi.fn(() => { const cursor: any = { project: () => cursor, toArray: async () => [] }; return cursor; }),
            canShowRecord: () => !state.locked, isDone: () => state.ended, isLocked: () => state.locked,
            canShowScoreboard(this: any, tdoc: any, allowPermOverride = true) { return state.started || (allowPermOverride && (this.user.own(tdoc) || this.user.hasPerm(2n))); },
        },
        RecordModel: { coll: { insertOne: vi.fn() }, getMulti: vi.fn(() => ({ toArray: async () => state.records })) },
        TaskModel: { count: vi.fn(async () => 2) },
        UserModel: { listGroup: async () => [{ name: 'assigned' }], getList: vi.fn(async (_domainId: string, uids: number[]) => Object.fromEntries(uids.filter((uid) => state.users[uid]).map((uid) => [uid, state.users[uid]]))), getById: vi.fn(async () => state.director) },
    };
});
import { ObjectId, RecordModel, STATUS, StorageModel, UserModel } from 'hydrooj';
import { apply, loadContestData, loadRoster } from '../index';
const registration = { enabled: false } as Parameters<typeof apply>[1]['registration'];
const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

function record(second: number, status = STATUS.STATUS_ACCEPTED, suffix = 1) {
    return { rid: `${Math.floor(second).toString(16)}${suffix.toString(16).padStart(16, '0')}`, pid: 100, status };
}

function setup(saved = new Map<string, any>(), config: Record<string, unknown> = {}, resolverDb = previewDatabase()) {
    const routes = new Map<string, any>();
    let view: any;
    let middleware: any;
    const collection = {
        distinct: async () => [],
        findOne: async ({ _id, 'sites.admins': uid }: { _id: string; 'sites.admins'?: number }) => {
            const row = saved.get(_id);
            if (uid !== undefined && !row?.sites?.some((s: { admins: number[] }) => s.admins.includes(uid))) return null;
            return row;
        },
        updateOne: async ({ _id }: { _id: string }, { $set }: any) => { saved.set(_id, { ...saved.get(_id), ...structuredClone($set) }); return { matchedCount: 1 }; },
        find: () => { const cursor: any = { project: () => cursor, sort: () => cursor, limit: () => cursor, toArray: async () => [] }; return cursor; },
        deleteOne: async () => {},
    };
    const siteCollection = { ...collection, async findOne(query: Parameters<typeof collection.findOne>[0]) {
        const row = await collection.findOne(query);
        return row?.sites ? row : null;
    } };
    const ctx: any = {
        db: { collection: (name: string) => (name === 'status' ? { find: () => ({ toArray: async () => state.judges }) }
            : name === 'hcb.sites' ? siteCollection
            : name === 'xcpcio.admission' || name === 'hcb.qualification' || name === 'hcb.relay.sessions' || name.startsWith('xcpcio.desktop.') || name.startsWith('xcpcio.resolver.') || name.startsWith('xcpcio.ccs.') || name.startsWith('xcpcio.screens') || name.startsWith('xcpcio.live')
            || name.startsWith('xcpcio.reactions.') || name.startsWith('xcpcio.results.') || name.startsWith('xcpcio.balloon.')
            || name === 'xcpcio.control.history' || name === 'xcpcio.presence' || name === 'iplogin' || name === 'user' || name === 'vuser' ? resolverDb.db.collection(name as any) : collection) },
        Route: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
        Connection: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
        withHandlerClass: vi.fn(),
        effect: vi.fn((factory: () => () => unknown) => { const stop = factory(); if (typeof stop === 'function') cleanup.push(stop); }),
        broadcast: vi.fn(),
        i18n: { load: vi.fn() },
        injectUI: vi.fn(),
        inject: (_deps: string[], callback: any) => callback({
            scoreboard: { addView: (_id: string, _name: string, args: any, next: any) => { view = { ...next, args }; } },
            server: { addHandlerLayer: (_name: string, handler: any) => { middleware = handler; } },
        }),
        on: vi.fn(),
    };
    return {
        saved,
        init: () => apply(ctx as Context, { registration, asDefault: true, publicByDefault: true, refreshInterval: 15000, resolverSessionDays: 0, live: true, liveCapture: true, liveCaptureStunPort: 0, timeZone: 'Asia/Shanghai', profileFields: defaultProfileFields, ...config }),
        settings: () => new (routes.get('contest_xcpcio_plus_settings'))(),
        publicBoard: () => new (routes.get('contest_xcpcio_plus_public'))(),
        middleware: () => middleware,
        view: () => view,
        resolver: (name = '') => new (routes.get(`contest_resolver${name}`))(),
        screens: (name = 's') => new (routes.get(`contest_xcpcio_screen${name}`))(),
        live: (name = '') => new (routes.get(`contest_xcpcio_live${name}`))(),
        monitor: (name = '') => new (routes.get(`contest_xcpcio_monitor${name}`))(),
        overview: (name = '') => new (routes.get(`contest_xcpcio_overview${name}`))(),
        presence: (name = '') => new (routes.get(`contest_xcpcio_presence${name}`))(),
        resolverTables: resolverDb.tables,
        hooks: ctx.on,
        injectUI: ctx.injectUI,
        broadcast: ctx.broadcast,
        route: (name: string) => new (routes.get(name))(),
        routeNames: () => [...routes.keys()],
    };
}

beforeEach(() => {
    state.contest = {
        domainId: 'system', docId: new ObjectId('68ea00000000000000000000'), title: '测试比赛', rule: 'acm',
        beginAt: new Date('2026-10-27T01:00:00Z'), endAt: new Date('2026-10-27T06:00:00Z'),
        lockAt: new Date('2026-10-27T05:00:00Z'), pids: [100], owner: 10,
    };
    const begin = state.contest.beginAt.getTime() / 1000;
    state.entries = [{ uid: 1, unrank: false, journal: [record(begin + 600)] }];
    state.users = { 1: { _id: 1, uname: '测试选手', school: '南京晓庄学院', avatar: '' } };
    state.locked = false; state.ended = true; state.started = true;
});

describe('Hydro 数据与权限', () => {
    it('keeps DQ at the bottom of both Desktop ranking paths, including after gaining export access', async () => {
        const app = setup();
        await app.init();
        state.entries[0].attend = 1;
        state.entries.push({ uid: 2, attend: 1, unrank: false, journal: [record(state.contest.beginAt.getTime() / 1000 + 800, STATUS.STATUS_ACCEPTED, 2)] });
        state.users[2] = { _id: 2, uname: '第二队' };
        const id = state.contest.docId;
        const admin = app.route('hcb_qualification');
        admin.user.own = () => true;
        await admin.prepare('system', id);
        const standings = async (route: string) => {
            const h = app.route(route);
            h.user.own = () => true;
            h.args = { desktop: '1' };
            await h.prepare?.('system', id);
            if (route === 'contest_hcb_desktop_board') await h.get('system', id);
            else await h.get('system');
            expect(JSON.stringify(h.response.body)).not.toContain('private reason');
            return h.response.body.rows;
        };
        await admin.post('system', 1, 'disqualify', 0, 'private reason');
        const dto = await standings('contest_hcb_desktop_board');
        expect(dto).toMatchObject([{ id: '2', rank: 1, solved: 1 }, { id: '1', dq: true }]);
        expect(await standings('contest_xcpcio_results')).toEqual(dto);
        await admin.post('system', 1, 'restore', 1);
        expect(await standings('contest_xcpcio_results')).toMatchObject([{ id: '1', rank: 1 }, { id: '2', rank: 2 }]);
    });

    it('restricts private DQ rulings, preserves the journal, and requires a current revision to restore', async () => {
        const app = setup(); await app.init();
        state.entries[0].attend = 1;
        const before = structuredClone(state.entries);
        const id = state.contest.docId;
        const handler = app.route('hcb_qualification');
        handler.user.hasPerm = (perm: bigint) => perm === 2n;
        await expect(handler.prepare('system', id)).rejects.toThrow();
        handler.user.own = () => true;
        await handler.prepare('system', id);
        await expect(handler.post('system', 1, 'disqualify', 0, '   ')).rejects.toThrow();
        await expect(handler.post('system', 19, 'disqualify', 0, 'wrong participant')).rejects.toThrow();
        await handler.post('system', 1, 'disqualify', 0, 'private note');
        await handler.get();
        expect(handler.response.body.decisions['1'].reason).toBe('private note');
        expect(handler.response.body).not.toHaveProperty('teams');
        const board = app.publicBoard();
        await board.prepare('system', id);
        await board.get('system', true);
        expect(JSON.stringify(board.response.body)).not.toContain('private note');
        expect(board.response.body.teams[0].dq).toBe(true);
        expect(board.response.body.submissions).toHaveLength(0);
        const root = app.route('hcb_qualification');
        root.user.role = 'root';
        await root.prepare('system', id);
        await expect(root.post('system', 1, 'restore', 0)).rejects.toThrow();
        await root.post('system', 1, 'restore', 1);
        expect(state.entries).toEqual(before);
        await root.get();
        expect(root.response.body.decisions).toEqual({});
        expect(app.broadcast).toHaveBeenCalledWith('xcpcio/ccs-touch', 'system/' + id);
    });
    it('loads detailed Live verdicts from Hydro journals and keeps scores, identity and frozen runs private', async () => {
        state.ended = false;
        state.locked = true;
        const freeze = state.contest.lockAt.getTime() / 1000;
        const statuses = [STATUS.STATUS_WRONG_ANSWER, STATUS.STATUS_TIME_LIMIT_EXCEEDED, STATUS.STATUS_MEMORY_LIMIT_EXCEEDED,
            STATUS.STATUS_OUTPUT_LIMIT_EXCEEDED, STATUS.STATUS_RUNTIME_ERROR, STATUS.STATUS_COMPILE_ERROR, STATUS.STATUS_SYSTEM_ERROR,
            STATUS.STATUS_IGNORED, STATUS.STATUS_CANCELED, STATUS.STATUS_FORMAT_ERROR, STATUS.STATUS_HACKED, STATUS.STATUS_ETC];
        const journal = statuses.map((status, index) => ({ ...record(freeze - statuses.length + index + 1, status), score: 83 }));
        state.entries[0].journal = [...journal, record(freeze + 1), record(freeze + 2, STATUS.STATUS_JUDGING)];
        const live = () => loadContestData(state.contest, false, false, 'live');
        const before = await live();
        expect(before.submissions.slice(0, statuses.length).map((r) => verdictFor(r.status)?.shortName))
            .toEqual(['WA', 'TLE', 'MLE', 'OLE', 'RE', 'CE', 'SE', 'IGN', 'CANCEL', 'FE', 'HK', 'UNK']);
        expect(before.submissions.slice(-2).map((r) => r.status)).toEqual(['FROZEN', 'FROZEN']);
        expect(JSON.stringify(before)).not.toMatch(/"score":|南京晓庄学院/);
        expect((await loadContestData(state.contest, false)).submissions[0].status).toBe('REJECTED');
        state.ended = true;
        expect((await live()).submissions.at(-2)?.status).toBe('FROZEN');
        state.locked = false;
        state.entries[0].journal.push({ ...journal[0], status: STATUS.STATUS_ACCEPTED });
        const after = await live();
        expect(after.submissions).toHaveLength(before.submissions.length);
        expect(after.submissions[0]).toMatchObject({ submission_id: journal[0].rid, status: 'CORRECT' });
        expect(after.submissions.slice(-2).map((r) => r.status)).toEqual(['CORRECT', 'PENDING']);
    });

    it('机位监控：参赛者的页面上报在线，工作人员与未报名者不上报，管理员看到座位图与告警', async () => {
        const now = Date.now();
        state.ended = false;
        state.contest.beginAt = new Date(now - 3600_000);
        state.contest.endAt = new Date(now + 3600_000);
        state.entries = [{ uid: 3, attend: 1, journal: [] }, { uid: 4, attend: 1, journal: [] }];
        state.users = { 3: { _id: 3, uname: 'a', displayName: '甲队' }, 4: { _id: 4, uname: 'b', displayName: '乙队' } };
        const app = setup();
        app.init();
        const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
        const beat = (user: any, hidden = false) => {
            const handler = app.presence('_beat');
            handler.user = { own: () => false, hasPerm: () => false, ...user };
            handler.request = { ip: '10.0.0.5', headers: { 'user-agent': ua } };
            handler.limitRate = vi.fn();
            return handler.post('system', state.contest.docId, hidden).then(() => handler.response.body);
        };
        expect(await beat({ _id: 3 }, true)).toEqual({ ok: true, interval: 20000 });
        expect(await beat({ _id: 10, own: () => true })).toEqual({ ok: false });
        state.entries = [{ uid: 3, attend: 1, journal: [] }];
        expect(await beat({ _id: 0 })).toEqual({ ok: false });
        expect(await beat({ _id: 9 })).toEqual({ ok: false });
        // A participant's contest page carries the reporting script.
        const after = app.hooks.mock.calls.filter(([name]: [string]) => name === 'handler/after').map(([, listener]: [string, any]) => listener);
        const page: any = { user: { _id: 3, own: () => false, hasPerm: () => false }, UiContext: {}, request: { ip: '10.0.0.5', headers: {} }, response: { body: { tdoc: state.contest } } };
        for (const listener of after) await listener(page);
        expect(page.UiContext.xcpcioPresence).toEqual({ url: `/d/system/contest/${state.contest.docId}/presence/beat`, interval: 20000 });
        state.entries = [{ uid: 3, attend: 1, journal: [] }, { uid: 4, attend: 1, journal: [] }];
        const data = app.presence('_data');
        data.user.own = () => true;
        await data.prepare('system', state.contest.docId);
        await data.get();
        // Old clients may still send hidden=true.
        expect(data.response.body.counts).toMatchObject({ online: 1, never: 1 });
        expect(data.response.body.alerts.map((alert: any) => `${alert.kind}:${alert.uid}`)).toEqual(['never:4']);
        const guest = app.presence('_data');
        await expect(guest.prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
    });

    it('机位监控：关闭 IP 收集时，enabled=false 能通过参数校验并保存', async () => {
        state.ended = false;
        state.entries = [{ uid: 3, attend: 1, journal: [] }];
        state.users = { 3: { _id: 3, uname: 'a', displayName: '甲队' } };
        const app = setup(); await app.init();
        const handler = app.presence();
        handler.user.own = () => true;
        await handler.prepare('system', state.contest.docId);
        // Invoke the decorated method the way Hydro's router does: one argument object.
        await (handler.post as any)({ domainId: 'system', enabled: false, networks: '10.0.0.0/8' });
        expect(handler.response.body).toMatchObject({ enabled: false, networks: ['10.0.0.0/8'] });
    });

    it('评测监控：只有比赛管理员可看，按队伍统计组队比赛的提交，实时跟踪每台评测机', async () => {
        state.contest.allowTeam = true;
        const begin = state.contest.beginAt.getTime() / 1000;
        state.entries = [{ uid: -1001, unrank: false, displayName: '星火队', members: [2, 3], journal: [] }];
        state.users = { [-1001]: { _id: -1001, uname: 'team:2:ab', displayName: '星火队' }, 2: { _id: 2, uname: 'lin', displayName: '林澈' }, 3: { _id: 3, uname: 'zhou' } };
        const rid = (second: number, n: number) => `${Math.floor(begin + second).toString(16)}${n.toString(16).padStart(16, '0')}`;
        state.records = [
            { _id: rid(600, 1), status: 1, uid: 2, pid: 100, lang: 'cc', judgeAt: new Date((begin + 610) * 1000) },
            { _id: rid(700, 2), status: 0 /* Hydro STATUS_WAITING (the mock numbers its STATUS differently) */, uid: 3, pid: 100, lang: 'py' },
        ];
        // judge-1 reports (status collection); judge-2 reported but is not connected now.
        state.judges = [
            { mid: 'mid-1', type: 'judge', updateAt: new Date(), memory: { total: 8, active: 2 }, load: { currentLoad: 35 }, osinfo: { hostname: 'judge-1' } },
            { mid: 'mid-2', type: 'judge', updateAt: new Date(Date.now() - 10 * 60_000), osinfo: { hostname: 'judge-2' } },
        ];
        const app = setup(); await app.init();
        const guest = app.monitor('_data'); guest.user._id = 0;
        await expect(guest.prepare('system', state.contest.docId)).rejects.toThrow('PrivilegeError');
        await expect(app.monitor('_data').prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
        const page = app.monitor(); page.user.own = () => true;
        await page.prepare('system', state.contest.docId); await page.get();
        expect(JSON.parse(page.response.body.runtimeJson).dataUrl).toBe(`/d/system/contest/${state.contest.docId}/monitor/data`);

        // A judge daemon connects: Hydro's JudgeConnectionHandler as the framework hands it over.
        const listener = (name: string) => app.hooks.mock.calls.filter(([event]: [string]) => event === name).map(([, handler]: [string, any]) => handler)[0];
        const seen: unknown[] = [];
        let finish = () => {};
        const daemon = {
            category: '#judge', user: { uname: 'judge' }, request: { ip: '10.0.0.2' },
            message: (msg: unknown) => { seen.push(msg); },
            newTask: (_task: Record<string, unknown>) => new Promise<void>((resolve) => { finish = resolve; }),
        };
        listener('connection/active')(daemon);
        daemon.message({ key: 'config', concurrency: 3 });
        daemon.message({ key: 'status', info: { mid: 'mid-1' } });
        const running = daemon.newTask({ rid: rid(700, 2), domainId: 'system', uid: 3, pid: 100, lang: 'py', contest: state.contest.docId, code: 'print(1)' });
        daemon.message({ key: 'next', rid: rid(700, 2), status: 20, case: { status: 1 } });
        expect(seen).toHaveLength(3); // Hydro still gets every message
        const data = app.monitor('_data'); data.user.own = () => true;
        await data.prepare('system', state.contest.docId); await data.get();
        const body = JSON.parse(data.response.body);
        expect(body.summary).toMatchObject({ total: 2, accepted: 1, pending: 1, queueLength: 2, judgesOnline: 1, activeTasks: 1, capacity: 3 });
        expect(body.pending[0]).toMatchObject({ team: '星火队', problem: 'A', lang: 'py' });
        expect(body.machines.map((machine: any) => [machine.name, machine.state, machine.account, machine.ip, machine.metrics?.cpu ?? null])).toEqual([
            ['judge-1', 'busy', 'judge', '10.0.0.2', 35], ['judge-2', 'offline', null, null, null],
        ]);
        expect(body.live).toEqual([expect.objectContaining({ judge: 'judge-1', inContest: true, team: '星火队', problem: 'A', status: '评测中', casesDone: 1 })]);
        expect(body.alerts.map((alert: any) => alert.text)).toContain('评测机 judge-2 没有连接到 Hydro（10 分钟前还有上报）');
        daemon.message({ key: 'end', rid: rid(700, 2), status: 1, time: 20, memory: 512 });
        finish(); await running;
        listener('connection/close')(daemon);

        // With the hydrojudge addon loaded, Hydro itself judges: listed online with this server's live numbers.
        const hydro = globalThis as { Hydro?: unknown };
        const previous = hydro.Hydro;
        hydro.Hydro = { version: { hydrojudge: '5.1.0' } };
        try {
            await new Promise((resolve) => setTimeout(resolve, 2100)); // past the shared 2 s cache
            const local = app.monitor('_data'); local.user.own = () => true;
            await local.prepare('system', state.contest.docId); await local.get();
            const machines = JSON.parse(local.response.body).machines;
            expect(machines[0]).toMatchObject({ kind: 'builtin', online: true, metrics: { live: true } });
            expect(machines.find((machine: any) => machine.name === 'judge-1')).toMatchObject({ state: 'offline', totalJudged: 1 });
        } finally {
            hydro.Hydro = previous;
        }
    }, 10_000);
    it('removes retired certificate, slideshow and integrity routes while preserving results and awards exports', async () => {
        const app = setup();
        await app.init();
        expect(app.routeNames().filter(name => /certificate|ceremony|integrity/.test(name))).toEqual([]);
        expect(app.routeNames()).toEqual(expect.arrayContaining([
            'contest_xcpcio_results', 'contest_xcpcio_results_export',
        ]));
    });

    it('clears legacy certificate records across domains without changing other collections, even on repeated startups', async () => {
        const { db, tables } = previewDatabase();
        const retired = ['xcpcio.certificates', 'xcpcio.certificates.issued', 'xcpcio.certificates.assets'];
        const retained = ['xcpcio.results.snapshots', 'xcpcio.results.chunks', 'xcpcio.ceremony', 'xcpcio.integrity.cases', 'xcpcio.certificates.archive'];
        const records = ['system', 'regional'].map(domainId => ({ _id: domainId + '/contest', domainId }));
        for (const name of [...retired, ...retained]) {
            tables.set(name, new Map(records.map(record => [record._id, { ...record }])));
        }

        await Promise.all([removeRetiredCertificates(db), removeRetiredCertificates(db)]);
        await removeRetiredCertificates(db);
        for (const name of retired) expect(tables.get(name)?.size, name).toBe(0);
        for (const name of retained) expect([...tables.get(name)!.values()], name).toEqual(records);
    });

    it('比赛管理员赛前选节点，赛中可换线，离线、并发覆盖和赛后修改均拒绝', async () => {
        const db = previewDatabase();
        const app = setup(new Map(), {}, db);
        await app.init();
        const { relayId, setRelayConnection } = await import('../lib/live/video-relay');
        const url = 'https://two.example.org', id = relayId(url);
        const first = 'https://one.example.org';
        setRelayConnection({ url: first, backend: first, key: 'a'.repeat(64), nodes: {
            [id]: { url, backend: url, key: 'b'.repeat(64) },
        } });
        const spy = vi.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ free: 1000 }));
        try {
            const t = state.contest;
            t.endAt = new Date(Date.now() + 360000);
            t.beginAt = new Date(Date.now() + 60000);
            const manager = app.live('_capture');
            await expect(manager.prepare('system', t.docId)).rejects.toThrow('Forbidden');
            manager.user.own = () => true;
            await manager.prepare('system', t.docId);
            const pick = (id: string, previous: string) => manager.postRelay('system', JSON.stringify({ id, previous }));
            await pick(id, 'default');
            const current = () => app.resolverTables.get('xcpcio.live.capture.config')!.get('system/' + t.docId);
            expect(current()).toMatchObject({ relayRequired: true, relayId: id });
            await expect(pick('default', 'default')).rejects.toMatchObject({ status: 409 });
            spy.mockRejectedValueOnce(Error('offline'));
            await expect(pick('default', id)).rejects.toMatchObject({ status: 503 });
            expect(current()?.relayId).toEqual(id);
            manager.tdoc.beginAt = new Date(Date.now() - 10000);
            await pick('default', id);
            expect(current()?.relayId).toBe('default');
            manager.tdoc.endAt = new Date(Date.now() - 1);
            await expect(pick(id, 'default')).rejects.toThrow('已结束');
        } finally { spy.mockRestore(); setRelayConnection(); }
    });

    it('分批预览只计算本场本节点，分片变化和比赛延期都会阻止对应清理', async () => {
        const { relayCleanup } = await import('../lib/live/relay-session');
        const db = previewDatabase();
        const segments = db.db.collection('xcpcio.recording.segments' as never);
        const key = 'system/' + state.contest.docId, id = 'd'.repeat(24);
        const make = (i: number, node = '', contestKey = key) => ({
            _id: i.toString(16).padStart(32, '0'), contestKey, bytes: 500,
            path: 'relay/' + node + i.toString(16).padStart(32, '0') + '/' + 'a'.repeat(64),
        });
        const docs = db.tables.get('xcpcio.recording.segments')!;
        for (let i = 0; i < 251; i++) docs.set(make(i)._id, make(i));
        for (const row of [make(251, id + '/'), make(252, '', 'another/contest')]) docs.set(row._id, row);
        const removeSegments = vi.fn(async (scope: { $or: any[] }) => ({ deleted: scope.$or.length }));
        const store = { segments, removeSegments } as unknown as Parameters<typeof relayCleanup>[0];
        expect(await relayCleanup(store, key, id)).toMatchObject({ bytes: 500, count: 1 });
        const preview = await relayCleanup(store, key, 'default');
        expect(preview).toMatchObject({ bytes: 125500, count: 251, changed: false });
        expect(preview.hashes).toHaveLength(2);
        state.contest.endAt = new Date(Date.now() + 60000);
        expect((await relayCleanup(store, key, 'default', preview.hashes)).changed).toBe(true);
        state.contest.endAt = new Date(Date.now() - 1);
        docs.get(make(1)._id)!.bytes++;
        expect((await relayCleanup(store, key, 'default', preview.hashes)).changed).toBe(true);
        expect(removeSegments).not.toHaveBeenCalled();
        docs.get(make(1)._id)!.bytes--;
        expect(await relayCleanup(store, key, 'default', preview.hashes)).toMatchObject({ deleted: 251, failed: 0, changed: false });
        expect(removeSegments.mock.calls.map(([scope]) => scope.$or.length)).toEqual([250, 1]);
    });

    it('节点管理只接受已登记的回调地址，权限收回后不能继续清理', async () => {
        const app = setup(); await app.init();
        const { relayId, setRelayConnection } = await import('../lib/live/video-relay');
        const url = 'https://relay.example.org', key = 'x'.repeat(64);
        setRelayConnection({ url, backend: url, key });
        const spy = vi.spyOn(global, 'fetch').mockImplementation(async () => Response.json({ code: 'c'.repeat(64) }));
        try {
            const admin = app.route('manage_hcb_relay');
            admin.request.query = { authorize: 'https://other.invalid', state: 'f'.repeat(64) };
            await admin.get();
            expect(admin.response.redirect).toBeUndefined();
            admin.request.query.authorize = relayId(url);
            await admin.get();
            expect(admin.response.redirect).toBe(url + '/admin/callback?code=' + 'c'.repeat(64));
            const grant = JSON.parse(spy.mock.calls.at(-1)![1]!.body as string).grant;
            expect(admin.response.redirect).not.toContain(grant);
            const api = app.route('hcb_relay_session');
            api.request.body = { action: 'verify' };
            api.request.headers['x-hcb-relay-grant'] = grant;
            const user = (await import('hydrooj')).UserModel;
            const actor = vi.mocked(user.getById);
            actor.mockResolvedValueOnce({ hasPriv: () => true } as never);
            await api.post();
            expect(api.response.body).toEqual({ ok: true });
            actor.mockResolvedValueOnce({ hasPriv: () => false } as never);
            api.request.body = { action: 'preview', key: 'system/' + state.contest.docId };
            await api.post();
            expect(api.response.status).toEqual(403);
        } finally { spy.mockRestore(); setRelayConnection(); }
    });

    it('Relay 仅站点管理员可操作，失败的配对不回显 Token', async () => {
        const app = setup(); await app.init();
        const admin = app.route('manage_hcb_relay');
        admin.user._id = 0;
        await expect(admin.prepare()).rejects.toThrow('PrivilegeError');
        admin.user._id = 10;
        await admin.prepare();
        admin.request.body = { token: 'secret-do-not-return' };
        await admin.post();
        expect(admin.response.status).toBe(400);
        expect(JSON.stringify(admin.response.body)).not.toContain(admin.request.body.token);
        expect(admin.response.body.error).toContain('配对');
    });

    it('只返回管理页所需的 Relay 指标，缺失值不冒充零，磁盘预留不足时提醒', async () => {
        const app = setup(); await app.init();
        const admin = app.route('manage_hcb_relay');
        const { setRelayConnection } = await import('../lib/live/video-relay');
        const url = 'https://node.example.org';
        setRelayConnection({ url, backend: url, key: 'x'.repeat(64) });
        const fetcher = vi.spyOn(global, 'fetch').mockResolvedValueOnce(Response.json({
            publishers: 500, viewers: 0, forwarded: 1048576, free: 42, reserve: 50,
            remote: true, pending: 5, secret: 'not-for-display', uploaded: 'not-for-display',
        })).mockRejectedValueOnce(new Error('unavailable'));
        try {
            await admin.get();
            const info = admin.response.body;
            expect(info.online).toBe(true);
            expect(info.metrics.streams.map((m: any) => m.value)).toEqual(['500', '0', '—', '1.0 MiB']);
            expect(info.metrics.low).toBe(true);
            expect(info.metrics.remote[0].value).toBe('5');
            expect(JSON.stringify(info)).not.toContain('not-for-display');
            await admin.get();
            expect(admin.response.body).toMatchObject({ enabled: true, online: false, metrics: null });
        } finally {
            setRelayConnection();
            fetcher.mockRestore();
        }
    });

    it('系统管理：用户配置排在“导入用户”下方，评测机控制保留，移除重测和计时补偿', async () => {
        const app = setup(); await app.init();
        expect(app.routeNames()).toEqual(expect.arrayContaining([
            'manage_xcpcio_onsite', 'manage_xcpcio_onsite_data', 'manage_xcpcio_logos', 'manage_xcpcio_logos_data', 'xcpcio_school_logo',
            'manage_xcpcio_users', 'manage_xcpcio_users_data', 'manage_xcpcio_judges', 'manage_xcpcio_judges_data', 'manage_xcpcio_printers', 'manage_xcpcio_printers_data', 'xcpcio_print_heartbeat', 'xcpcio_print_next', 'xcpcio_print_report',
        ]));
        const onsite = app.route('manage_xcpcio_onsite');
        expect(onsite.postSaveOnsite).toBeTypeOf('function');
        expect(onsite.postDeleteOnsite).toBeTypeOf('function');
        expect(onsite.postPreviewOnsite).toBeUndefined();
        expect(onsite.postImportOnsite).toBeUndefined();
        const calls = app.injectUI.mock.calls;
        expect(calls).toContainEqual(['ControlPanel', 'manage_xcpcio_users', { before: 'manage_user_priv' }, undefined]);
        expect(calls.map((call: unknown[]) => call[1])).toEqual(expect.arrayContaining(['manage_xcpcio_judges']));
        // 打印服务器管理 right below 评测机控制.
        expect(calls).toContainEqual(['ControlPanel', 'manage_xcpcio_printers', { after: 'manage_xcpcio_judges' }, undefined]);
        // Judge daemons are watched on connect so dispatch rules apply before they start taking tasks.
        expect(app.hooks.mock.calls.filter(([name]: [string]) => name === 'connection/active').length).toBeGreaterThanOrEqual(2);
        expect(app.routeNames().filter((name) => /rejudge/i.test(name))).toEqual([]);
        const jury = app.route('contest_xcpcio_jury');
        expect(jury.postCredit).toBeUndefined();
        expect(jury.postUncredit).toBeUndefined();
        expect(jury.postVerdict).toBeTypeOf('function');
    });
    it('赛况总览：只有比赛管理员可看，封榜期间也给实时数字', async () => {
        const begin = state.contest.beginAt.getTime() / 1000;
        state.locked = true; state.ended = false;
        state.entries = [
            { uid: 1, unrank: false, journal: [record(begin + 600)] },
            { uid: 2, unrank: true, journal: [record(begin + 4.5 * 3600, STATUS.STATUS_ACCEPTED, 2)] }, // after the freeze
        ];
        state.users[2] = { _id: 2, uname: '打星', school: '东南大学', avatar: '' };
        state.judges = [{ mid: 'judge-1', type: 'judge', updateAt: new Date(), memory: { total: 8, active: 2 }, load: { currentLoad: 20 } }];
        const app = setup(); await app.init();
        expect(app.routeNames()).toEqual(expect.arrayContaining(['contest_xcpcio_overview', 'contest_xcpcio_overview_data']));
        const guest = app.overview('_data'); guest.user._id = 0;
        await expect(guest.prepare('system', state.contest.docId)).rejects.toThrow('PrivilegeError');
        await expect(app.overview('_data').prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
        const scoped = app.overview('_data');
        markDesk(scoped, String(state.contest.docId), ['overview'], 'fixture', async () => true, ['main']);
        await expect(scoped.prepare('system', state.contest.docId)).rejects.toThrow('本考点');
        const other = app.overview('_data');
        markDesk(other, String(state.contest.docId), ['monitor'], 'fixture', async () => true);
        await expect(other.prepare('system', state.contest.docId)).rejects.toThrow('赛况总览权限');
        const page = app.overview(); page.user.own = () => true;
        await page.prepare('system', state.contest.docId); await page.get();
        expect(page.response.template).toBe('xcpcio_overview.html');
        expect(JSON.parse(page.response.body.runtimeJson).dataUrl).toBe(`/d/system/contest/${state.contest.docId}/overview/data`);
        const data = app.overview('_data'); data.user.hasPerm = () => true;
        await data.prepare('system', state.contest.docId); await data.get();
        const body = JSON.parse(data.response.body);
        expect(body).toMatchObject({ title: '测试比赛', teams: 2, officialTeams: 1, unofficialTeams: 1, schools: 2, submissions: 2, accepted: 2, solvedTeams: 2 });
        expect(body.topTeams).toEqual([{ rank: 1, name: '测试选手', school: '南京晓庄学院', solved: 1, penaltyMinutes: 10 }]);
        // Machine pressure: this server live, judges from Hydro's status collection, the whole judge queue.
        expect(body.system.host.cores).toBeGreaterThan(0);
        expect(body.system.queue).toBe(2);
        expect(body.system.judges.map((judge: { name: string }) => judge.name)).toEqual(['judge-1']);
        for (const rule of ['ioi', 'strictioi']) {
            state.contest.rule = rule;
            const points = app.overview('_data'); points.user.own = () => true;
            await points.prepare('system', state.contest.docId); await points.get();
            expect(JSON.parse(points.response.body)).toMatchObject({
                rule, teams: 2, submissions: 2, scoreVisible: false, visibleRecords: false,
                accepted: null, pending: null, topTeams: [], verdicts: [],
            });
        }
        state.contest.rule = 'oi';
        const oi = app.overview(); oi.user.own = () => true;
        await expect(oi.prepare('system', state.contest.docId)).rejects.toThrow('该赛制暂不支持赛况总览');
    });

    it('赛况总览：评测结果按详细状态分组（ignored / hack / ETC 不再混进未通过或系统错误）', async () => {
        state.ended = true;
        const begin = state.contest.beginAt.getTime() / 1000;
        state.entries = [{ uid: 1, unrank: false, journal: [
            record(begin + 60, STATUS.STATUS_IGNORED), record(begin + 120, STATUS.STATUS_ETC, 2), record(begin + 180, STATUS.STATUS_HACK_SUCCESSFUL, 3),
            record(begin + 240, STATUS.STATUS_ACCEPTED, 4),
        ] }];
        const app = setup(); await app.init();
        const data = app.overview('_data'); data.user.hasPerm = () => true;
        await data.prepare('system', state.contest.docId); await data.get();
        const body = JSON.parse(data.response.body);
        const count = (key: string) => body.verdicts.find((item: { key: string }) => item.key === key)?.count;
        expect(count('ignored')).toBe(1);
        expect(count('unknown')).toBe(1);
        expect(count('hackOk')).toBe(1);
        expect(count('ok')).toBe(1);
        expect(count('rejected')).toBe(0);
        expect(count('se')).toBe(0);
    });
    it('组队比赛：队伍用公开队名，队员显示显示名，单人参赛仍是一人一队', async () => {
        state.contest.allowTeam = true;
        const begin = state.contest.beginAt.getTime() / 1000;
        state.entries = [
            { uid: -1001, unrank: false, displayName: '星火队', members: [2, 3], journal: [record(begin + 600)] },
            { uid: 1, unrank: false, journal: [record(begin + 900, STATUS.STATUS_ACCEPTED, 2)] },
        ];
        state.users = {
            [-1001]: { _id: -1001, uname: 'team:2:ab12cd', displayName: '星火队' },
            1: { _id: 1, uname: '测试选手', school: '南京晓庄学院', avatar: '' },
            2: { _id: 2, uname: 'lin', displayName: '林澈', school: '东南大学' },
            3: { _id: 3, uname: 'zhou', displayName: '周宁', school: '东南大学' },
        };
        const pub = await loadContestData(state.contest as Tdoc, false);
        expect(pub.teams).toEqual([
            { team_id: '-1001', name: '星火队', organization: undefined, group: ['official'], school_key: 's1', members: ['林澈', '周宁'] },
            { team_id: '1', name: '测试选手', organization: undefined, group: ['official'], school_key: 's2' },
        ]);
        expect(pub.submissions.map((item) => item.team_id)).toEqual(['-1001', '1']);
        const full = await loadContestData(state.contest as Tdoc, false, true);
        expect(full.teams[0]).toMatchObject({ organization: '东南大学', members: ['林澈', '周宁'] });
        const roster = await loadRoster(state.contest as Tdoc);
        expect(roster[0]).toMatchObject({ team_id: '-1001', name: '星火队', organization: '东南大学', members: ['林澈', '周宁'] });
        // Not a team contest: members are not loaded, nobody gets a member list.
        state.contest.allowTeam = false;
        expect((await loadContestData(state.contest as Tdoc, false)).teams.every((team) => !team.members)).toBe(true);
    });
    it('匿名用户可访问公开 HTML 和 JSON，不需要域或比赛权限', async () => {
        const app = setup(); await app.init(); const handler = app.publicBoard();
        handler.user._id = 0;
        expect(handler.noCheckPermView).toBe(true);
        await handler.prepare('system', state.contest.docId);
        await handler.get('system', false, false);
        expect(handler.response.template).toBe('xcpcio_plus_board.html');
        expect(handler.response.body.settingsUrl).toBeNull();
        expect(JSON.parse(handler.response.body.runtimeJson).dataSource).toContain('/xcpcio-public?json=true');
        await handler.get('system', true, false);
        expect(handler.response.body.teams[0].team_id).toBe('1');
    });
    it('公开接口拒绝实时查询，封榜 JSON 不包含隐藏结果或管理资料', async () => {
        const app = setup(); await app.init(); const handler = app.publicBoard();
        state.locked = true; state.entries[0].journal = [record(state.contest.lockAt.getTime() / 1000 + 10)];
        state.users[1].group = ['内部用户组']; state.users[1].grade = '2026'; state.users[1].getFields = () => ['grade'];
        await handler.prepare('system', state.contest.docId);
        await expect(handler.get('system', true, true)).rejects.toThrow();
        await handler.get('system', true, false);
        expect(handler.response.body.submissions[0].status).toBe('FROZEN');
        expect(JSON.stringify(handler.response.body)).not.toContain('内部用户组');
        expect(handler.response.body.teams[0].fields).toBeUndefined();
        expect((await loadRoster(state.contest))[0].fields['profile:grade']).toEqual(['2026']);
    });
    it('关闭公开访问后匿名链接失效，管理权限仍受保护', async () => {
        const app = setup(); await app.init(); const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: false }));
        await expect(app.publicBoard().prepare('system', state.contest.docId)).rejects.toThrow();
        await expect(app.settings().prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
    });
    it('默认榜单在原生权限检查前跳转，保留查询和域', async () => {
        const app = setup(); await app.init(); const redirect = vi.fn(); const next = vi.fn(() => { throw new Error('Native checker reached'); });
        const response: any = { redirect: null };
        const context: any = { path: `/contest/${state.contest.docId}/scoreboard`, method: 'GET', querystring: 'group=official&json=true', HydroContext: { domain: { _id: 'private' }, args: { domainId: 'spoofed' }, response }, redirect };
        await app.middleware()(context, next);
        expect(next).not.toHaveBeenCalled();
        // Hydro's response layer sends the 302; a direct ctx.redirect() would be overwritten with `200 {}`.
        expect(redirect).not.toHaveBeenCalled();
        expect(response.redirect).toBe(`/d/private/contest/${state.contest.docId}/xcpcio-public?group=official&json=true`);
        expect(context.handler).toBeDefined();
    });
    it('非 ACM、其他视图、实时访问和关闭默认替换不接管', async () => {
        const app = setup(new Map(), { asDefault: false }); await app.init(); const next = vi.fn();
        const context = { path: `/contest/${state.contest.docId}/scoreboard`, method: 'GET', querystring: '', HydroContext: { domain: { _id: 'system' }, args: { domainId: 'system' } }, redirect: vi.fn() };
        await app.middleware()(context, next); expect(next).toHaveBeenCalledOnce();
        const enabled = setup(); await enabled.init();
        for (const change of [{ querystring: 'realtime=true' }, { method: 'POST' }, { path: `${context.path}/csv` }, { pendingError: new Error('Unknown domain') }]) {
            next.mockClear(); await enabled.middleware()({ ...context, ...change }, next); expect(next).toHaveBeenCalledOnce();
        }
        state.contest.rule = 'oi'; next.mockClear(); await enabled.middleware()(context, next); expect(next).toHaveBeenCalledOnce();
    });
    it('公开页不把受限比赛的分配信息带给浏览器', async () => {
        state.contest.assign = ['内部']; state.contest.content = '内部题面';
        const app = setup(); await app.init(); const handler = app.publicBoard();
        await handler.prepare('system', state.contest.docId); await handler.get('system');
        expect(handler.response.body.tdoc.assign).toBeUndefined();
        expect(handler.response.body.tdoc.content).toBeUndefined();
    });
    it('查询参数不能改变管理设置和公开入口所属的域', async () => {
        const app = setup(); await app.init();
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('spoofed', state.contest.docId);
        expect(admin.tdoc.domainId).toBe('system');
        const guest = app.publicBoard(); await guest.prepare('spoofed', state.contest.docId);
        expect(guest.tdoc.domainId).toBe('system');
    });
    it('每场比赛可关闭替换，或在不公开时跳转回受保护视图', async () => {
        const app = setup(); await app.init(); const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        const next = vi.fn(); const response: any = { redirect: null };
        const context = { path: `/contest/${state.contest.docId}/scoreboard`, method: 'GET', querystring: '', HydroContext: { domain: { _id: 'system' }, args: { domainId: 'system' }, response }, redirect: vi.fn() };
        await admin.post('system', JSON.stringify({ ...defaultSettings, replaceNative: false }));
        await app.middleware()(context, next); expect(next).toHaveBeenCalledOnce();
        await admin.get();
        await admin.post('system', JSON.stringify({ baseVersion: JSON.parse(admin.response.body.settingsJson).baseVersion, ...defaultSettings, publicAccess: false }));
        await app.middleware()(context, next);
        expect(response.redirect).toBe(`/d/system/contest/${state.contest.docId}/scoreboard/xcpcio-plus`);
    });
    it('封榜时隐藏边界之后的结果（边界当秒与 Hydro 一样可见），实时模式保留结果', async () => {
        const lock = state.contest.lockAt.getTime() / 1000;
        state.entries[0].journal = [record(lock), record(lock + 1, STATUS.STATUS_ACCEPTED, 2)];
        state.locked = true;
        expect((await loadContestData(state.contest as Tdoc, false)).submissions.map((record) => record.status)).toEqual(['CORRECT', 'FROZEN']);
        expect((await loadContestData(state.contest as Tdoc, true)).submissions.every((record) => record.status === 'CORRECT')).toBe(true);
    });
    it('重判使用最新记录，同一提交不重复计罚', async () => {
        const first = state.entries[0].journal[0];
        state.entries[0].journal.push({ ...first, status: STATUS.STATUS_WRONG_ANSWER });
        const result = await loadContestData(state.contest as Tdoc, false);
        expect(result.submissions).toHaveLength(1); expect(result.submissions[0].status).toBe('WRONG_ANSWER');
    });
    it('过滤赛前、结束边界和非本场题目的提交', async () => {
        const start = state.contest.beginAt.getTime() / 1000;
        const end = state.contest.endAt.getTime() / 1000;
        state.entries[0].journal.push(record(start - 1, STATUS.STATUS_ACCEPTED, 2), record(end, STATUS.STATUS_ACCEPTED, 3), { ...record(start + 100, STATUS.STATUS_ACCEPTED, 4), pid: 999 });
        expect((await loadContestData(state.contest as Tdoc, false)).submissions).toHaveLength(1);
    });
    it('未保存设置的比赛默认不公开，需在插件配置或比赛设置中开启', async () => {
        const app = setup(new Map(), { publicByDefault: false }); await app.init();
        await expect(app.publicBoard().prepare('system', state.contest.docId)).rejects.toThrow();
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: true }));
        await app.publicBoard().prepare('system', state.contest.docId);
    });
    it('与 Hydro 原生规则一致地计罚：系统错误与 Hack 计罚，格式错误不计', async () => {
        const begin = state.contest.beginAt.getTime() / 1000;
        state.entries[0].journal = [record(begin + 60, STATUS.STATUS_SYSTEM_ERROR, 2), record(begin + 70, STATUS.STATUS_HACKED, 3),
            record(begin + 80, STATUS.STATUS_FORMAT_ERROR, 4), record(begin + 90, STATUS.STATUS_ETC, 5)];
        expect((await loadContestData(state.contest as Tdoc, false)).submissions.map((item) => item.status))
            .toEqual(['JUDGEMENT_FAILED', 'HACKED', 'PRESENTATION_ERROR', 'JUDGEMENT_FAILED']);
        state.ended = false;
        expect((await loadContestData(state.contest as Tdoc, false)).submissions[1].status).toBe('REJECTED');
    });
    it('个人计时比赛与 Hydro 原生一致，从比赛开始时间计时', async () => {
        const begin = state.contest.beginAt.getTime() / 1000;
        state.contest.duration = 1;
        state.entries[0].startAt = new Date((begin + 3600) * 1000);
        state.entries[0].journal = [record(begin + 3600 + 600), record(begin + 3600 + 3700, STATUS.STATUS_ACCEPTED, 2)];
        const result = await loadContestData(state.contest as Tdoc, false);
        expect(result.submissions.map((item) => item.timestamp)).toEqual([4200000, 7300000]);
    });
    it('保存时移除已退出比赛的成员，而不是拒绝整份设置', async () => {
        const app = setup(); await app.init(); const handler = app.settings(); handler.user.own = () => true;
        await handler.prepare('system', state.contest.docId);
        await handler.post('system', JSON.stringify({ ...defaultSettings, manualBoards: [{ id: 'a', name: '甲', teamIds: ['1', '999'] }] }));
        expect([...app.saved.values()][0].settings.manualBoards[0].teamIds).toEqual(['1']);
    });
    it('公开 JSON 在短时间内复用计算结果，保存设置后立即失效', async () => {
        const app = setup(); await app.init(); const guest = app.publicBoard();
        await guest.prepare('system', state.contest.docId);
        const { UserModel } = await import('hydrooj');
        const before = vi.mocked(UserModel.getList).mock.calls.length;
        await guest.get('system', true, false); await guest.get('system', true, false);
        expect(vi.mocked(UserModel.getList).mock.calls.length).toBe(before + 1);
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: true, schoolBoards: false }));
        const after = vi.mocked(UserModel.getList).mock.calls.length;
        const fresh = app.publicBoard(); await fresh.prepare('system', state.contest.docId); await fresh.get('system', true, false);
        expect(vi.mocked(UserModel.getList).mock.calls.length).toBe(after + 1);
        expect(Object.values(fresh.response.body.contest.group)).not.toContain('南京晓庄学院榜');
    });
    it('选手名对所有观众显示显示名；学校默认只给有私有资料权限的用户，开启后才对所有观众显示', async () => {
        state.users[1].displayName = '张三';
        const saved = new Map([[`system/${state.contest.docId}`, { settings: { ...defaultSettings, publicAccess: true, schoolBoards: true } }]]);
        const app = setup(saved); await app.init(); const guest = app.publicBoard();
        await guest.prepare('system', state.contest.docId); await guest.get('system', true, false);
        expect(guest.response.body.teams[0].name).toBe('张三');
        expect(JSON.stringify(guest.response.body)).not.toMatch(/测试选手|南京晓庄学院/);
        expect(guest.response.body.contest.options.enable_organization).toBe(false);
        const member = app.settings();
        await app.view().display.call(member, { tdoc: state.contest, realtime: false, json: true });
        expect(member.response.body.teams[0].name).toBe('张三');
        expect(JSON.stringify(member.response.body)).not.toContain('南京晓庄学院');
        member.user.hasPerm = (perm: bigint) => perm === 4n;
        await app.view().display.call(member, { tdoc: state.contest, realtime: false, json: true });
        expect(member.response.body.teams[0].name).toBe('张三');
        expect(Object.values(member.response.body.contest.group)).toContain('南京晓庄学院榜');
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.get();
        const migrated = JSON.parse(admin.response.body.settingsJson);
        expect(migrated.settings.manualBoards[0]).toMatchObject({ name: '南京晓庄学院榜', teamIds: ['1'] });
        await admin.post('system', JSON.stringify({ ...migrated.settings, baseVersion: migrated.baseVersion, publicAccess: true, showIdentity: true }));
        const open = app.publicBoard(); await open.prepare('system', state.contest.docId); await open.get('system', true, false);
        expect(open.response.body.teams[0]).toMatchObject({ name: '张三', organization: '南京晓庄学院' });
    });
    it('公开 JSON 只在开启身份展示时发送虚拟队和单人账号的女队、教练与机位', async () => {
        state.contest.allowTeam = true;
        state.entries.push({ uid: -1001, unrank: true, members: [2], journal: [] });
        state.users[-1001] = { _id: -1001, uname: 'team:2:fixture', displayName: '参赛队' };
        state.users[2] = { _id: 2, uname: 'member' };
        const memory = previewDatabase();
        await memory.db.collection('user').insertOne({ _id: 1, isGirl: '是', coach: '教练甲', seat: 'B03' } as never);
        await memory.db.collection('vuser').insertOne({ _id: -1001, 女队: 1, seat: 'A01' } as never);
        const app = setup(new Map(), {}, memory);
        await app.init();
        const read = async () => {
            const guest = app.publicBoard();
            await guest.prepare('system', state.contest.docId);
            await guest.get('system', true, false);
            return guest.response.body;
        };
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: true, showIdentity: true }));
        const visible = await read();
        expect(visible.contest.group).not.toHaveProperty('girl');
        expect(visible.teams).toEqual(expect.arrayContaining([
            expect.objectContaining({ team_id: '1', girl: true, coaches: ['教练甲'], location: 'B03' }),
            expect.objectContaining({ team_id: '-1001', girl: true, members: ['member'], location: 'A01' }),
        ]));
        await admin.get();
        await admin.post('system', JSON.stringify({ baseVersion: JSON.parse(admin.response.body.settingsJson).baseVersion, ...defaultSettings, publicAccess: true, showIdentity: false }));
        const hidden = await read();
        expect(hidden.teams).toHaveLength(2);
        expect(JSON.stringify(hidden)).not.toMatch(/"girl"|"coaches"|"location"|教练甲|B03|A01/);
    });
    it('赛前公开榜、观众预览只展示参赛队，开赛后首次请求即展示成绩', async () => {
        vi.useFakeTimers();
        try {
            const begin = state.contest.beginAt.getTime();
            vi.setSystemTime(begin - 1000);
            state.started = state.ended = false;
            state.contest.balloon = { 100: { color: '#132435' } };
            state.entries[0].journal = [record(begin / 1000 + 1)];
            const app = setup(); await app.init();
            const guest = app.publicBoard();
            guest.user._id = 0;
            await guest.prepare('system', state.contest.docId);
            await guest.get('system', false);
            expect(guest.response.body).toMatchObject({ hideSubmissions: true, realtime: false, settingsUrl: null });
            await guest.get('system', true);
            expect(guest.response.body.teams).toHaveLength(1);
            expect(guest.response.body.contest.options.disable_pending_page).toBe(true);
            expect(guest.response.body.submissions).toEqual([]);
            expect(JSON.stringify(guest.response.body)).not.toMatch(/132435|南京晓庄学院|CORRECT/);
            const editor = app.route('contest_xcpcio_plus_audience');
            await expect(editor.get('system', state.contest.docId)).rejects.toThrow('Forbidden');
            editor.user.hasPerm = (permission: bigint) => permission === 1n;
            state.contest.assign = ['other'];
            await expect(editor.get('system', state.contest.docId)).rejects.toThrow('分组');
            state.contest.assign = ['assigned'];
            await editor.get('system', state.contest.docId);
            expect(editor.response.body).toMatchObject({ hideSubmissions: true, settingsUrl: null, realtime: false });
            await editor.get('system', state.contest.docId, true);
            expect(editor.response.body).toEqual(guest.response.body);
            await expect(guest.get('system', true, true)).rejects.toThrow('实时');
            vi.setSystemTime(begin + 1500);
            state.started = true;
            await guest.get('system', true);
            expect(guest.response.body.submissions).toMatchObject([{ timestamp: 1000 }]);
            await editor.get('system', state.contest.docId, true);
            expect(editor.response.body).toEqual(guest.response.body);
        } finally { vi.useRealTimers(); }
    });
    it('旧观众深链转到受保护的预览，关闭公开榜时也能赛前使用', async () => {
        const app = setup(new Map(), { publicByDefault: false, asDefault: false }); await app.init();
        state.started = state.ended = false;
        state.contest.beginAt = new Date(Date.now() + 60_000);
        const response = { redirect: '' };
        const path = '/contest/' + state.contest.docId + '/scoreboard/xcpcio-plus';
        await app.middleware()({ path, method: 'GET', querystring: 'view=audience&json=true&realtime=true',
            HydroContext: { domain: { _id: 'system' }, response } }, vi.fn());
        expect(response.redirect).toBe('/d/system/contest/' + state.contest.docId + '/xcpcio-audience?json=true');
        const owner = app.route('contest_xcpcio_plus_audience');
        owner.user.own = () => true;
        await owner.get('system', state.contest.docId, true);
        expect(owner.response.body.submissions).toEqual([]);
        await expect(app.publicBoard().prepare('system', state.contest.docId)).rejects.toThrow('disabled');
    });
    it('缺少公开与身份字段的旧设置按关闭处理', async () => {
        const { publicAccess, showIdentity, ...legacy } = defaultSettings;
        const app = setup(new Map([[`system/${state.contest.docId}`, { settings: legacy }]])); await app.init();
        await expect(app.publicBoard().prepare('system', state.contest.docId)).rejects.toThrow();
    });
    it('忽略与未知状态和 Hydro 一样计罚', async () => {
        const begin = state.contest.beginAt.getTime() / 1000;
        state.entries[0].journal = [record(begin + 60, STATUS.STATUS_IGNORED, 2), record(begin + 70, 999 as never, 3)];
        expect((await loadContestData(state.contest as Tdoc, false)).submissions.map((item) => item.status)).toEqual(['REJECTED', 'JUDGEMENT_FAILED']);
    });
    it('封榜期间只给有权限的用户显示实时榜入口，实时榜提供返回入口', async () => {
        const app = setup(); await app.init(); state.locked = true;
        const guest = app.publicBoard(); await guest.prepare('system', state.contest.docId); await guest.get('system');
        expect(guest.response.body.realtimeUrl).toBeNull();
        const owner = app.publicBoard(); owner.user.own = () => true;
        await owner.prepare('system', state.contest.docId); await owner.get('system');
        expect(owner.response.body.realtimeUrl).toContain('/scoreboard/xcpcio-plus?realtime=true');
        await app.view().display.call(owner, { tdoc: state.contest, realtime: true, json: false });
        expect(owner.response.body.realtimeUrl).toBeNull();
        expect(owner.response.body.frozenUrl).toContain('/scoreboard/xcpcio-plus');
        state.locked = false; await owner.get('system');
        expect(owner.response.body.realtimeUrl).toBeNull();
    });
    it('其他进程保存设置后，本进程的公开缓存随设置版本失效', async () => {
        const saved = new Map<string, any>();
        const first = setup(saved); await first.init(); const second = setup(saved); await second.init();
        const admin = second.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: true, manualBoards: [{ id: 'a', name: '甲组', teamIds: [] }] }));
        const before = first.publicBoard(); await before.prepare('system', state.contest.docId); await before.get('system', true, false);
        expect(Object.values(before.response.body.contest.group)).toContain('甲组');
        await new Promise((resolve) => { setTimeout(resolve, 5); });
        await admin.get();
        await admin.post('system', JSON.stringify({ baseVersion: JSON.parse(admin.response.body.settingsJson).baseVersion, ...defaultSettings, publicAccess: true, manualBoards: [{ id: 'a', name: '乙组', teamIds: [] }] }));
        const after = first.publicBoard(); await after.prepare('system', state.contest.docId); await after.get('system', true, false);
        expect(Object.values(after.response.body.contest.group)).toContain('乙组');
    });
    it('拒绝重复的手动分榜名称，允许复用已取消的自动分榜名称', async () => {
        const app = setup(); await app.init(); const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', state.contest.docId);
        const post = (names: string[], extra = {}) => admin.post('system', JSON.stringify({ ...defaultSettings, schoolBoards: true, participationBoards: true, ...extra,
            manualBoards: names.map((name, index) => ({ id: `b${index}`, name, teamIds: [] })) }));
        await expect(post(['新生榜', ' 新生榜'])).rejects.toThrow();
        await expect(post(['主榜'])).rejects.toThrow();
        await post(['南京晓庄学院榜', '正式参赛']);
        expect(app.saved.get(`system/${state.contest.docId}`).settings).toMatchObject({ schoolBoards: false, participationBoards: false, manualOnly: true });
        // Settings saved before the rule existed must still load.
        app.saved.set(`system/${state.contest.docId}`, { settings: { ...defaultSettings, manualBoards: [{ id: 'x', name: '同名', teamIds: [] }, { id: 'y', name: '同名', teamIds: [] }] } });
        await admin.get();
        expect(JSON.parse(admin.response.body.settingsJson).settings.manualBoards).toHaveLength(2);
    });
    it('题目颜色取自 Hydro 的气球颜色，未设置或无效时使用占位色', async () => {
        const { problemColor, UNSET_PROBLEM_COLOR } = await import('../lib/board');
        state.contest.pids = [100, 101, 102, 103];
        state.contest.balloon = { 100: { color: '#FF8800', name: '橙' }, 101: 'abc', 102: { color: 'not-a-colour', name: '' } };
        const colors = (await loadContestData(state.contest as Tdoc, false)).contest.balloon_color as { background_color: string }[];
        expect(colors.map((item) => item.background_color)).toEqual(['#ff8800', '#aabbcc', UNSET_PROBLEM_COLOR, UNSET_PROBLEM_COLOR]);
        expect(problemColor({ color: ' 1e90ff ' })).toBe('#1e90ff');
    });
    it('比赛进行中只有管理人员能看到提交页，结束后对所有人开放；榜单数据不含头像', async () => {
        const app = setup(); await app.init(); state.ended = false;
        const guest = app.publicBoard(); await guest.prepare('system', state.contest.docId); await guest.get('system');
        expect(guest.response.body.hideSubmissions).toBe(true);
        const owner = app.publicBoard(); owner.user.own = () => true;
        await owner.prepare('system', state.contest.docId); await owner.get('system');
        expect(owner.response.body.hideSubmissions).toBe(false);
        state.ended = true; await guest.get('system');
        expect(guest.response.body.hideSubmissions).toBe(false);
        const data = await loadContestData(state.contest as Tdoc, false, true);
        expect(data.teams[0].badge).toBeUndefined();
        expect(data.contest.badge).toBeUndefined();
    });
    it('普通参赛者不能修改设置或读取实时榜', async () => {
        const app = setup(); await app.init();
        const handler = app.settings();
        await expect(handler.prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
        await expect(app.view().display.call(handler, { tdoc: state.contest, realtime: true, json: true })).rejects.toThrow('Forbidden');
    });
    it('所有者可以保存设置，插件重新加载后仍然生效', async () => {
        const app = setup(); await app.init();
        const handler = app.settings(); handler.user.own = () => true;
        await handler.prepare('system', state.contest.docId);
        await handler.post('system', JSON.stringify({ ...defaultSettings, unofficialFirstSolve: true, medals: { gold: 0, silver: 1, bronze: 0 }, manualBoards: [{ id: 'new', name: '新生榜', teamIds: ['1'] }] }));
        const restarted = setup(app.saved); await restarted.init();
        await restarted.view().display.call(handler, { tdoc: state.contest, realtime: false, json: true });
        expect(handler.response.body.contest.group['manual-new']).toBe('新生榜');
        expect(handler.response.body.contest.medal.all).toMatchObject({ gold: 0, silver: 1, bronze: 0 });
        expect(handler.response.addHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
        const manager = restarted.settings(); manager.user.own = () => true;
        await manager.prepare('system', state.contest.docId); await manager.get();
        expect(JSON.parse(manager.response.body.settingsJson).settings.unofficialFirstSolve).toBe(true);
    });
    it('同 ID 比赛在不同域中使用各自设置', async () => {
        const app = setup(); await app.init();
        const handler = app.settings(); handler.user.own = () => true;
        await handler.prepare('system', state.contest.docId);
        await handler.post('system', JSON.stringify({ ...defaultSettings, schoolBoards: true }));
        handler.domain._id = 'another';
        await handler.prepare('another', state.contest.docId);
        await handler.get();
        expect(JSON.parse(handler.response.body.settingsJson).settings.schoolBoards).toBe(false);
    });
    it('HTML 输出使用正确的刷新变量，并保留实时权限标识', async () => {
        const app = setup(); await app.init(); const handler = app.settings(); handler.user.own = () => true;
        await app.view().display.call(handler, { tdoc: state.contest, realtime: true, json: false });
        expect(JSON.parse(handler.response.body.runtimeJson).dataSource).toContain('realtime=true');
        expect(handler.response.body.realtime).toBe(true);
    });
});

describe('Hydro Resolver routes', () => {
    const tid = () => state.contest.docId;
    const config = JSON.stringify({ freezeMode: 'custom', freezeAtSeconds: 3000 });
    it('serves a saved cover only from its contest, including after restoring the default', async () => {
        const app = setup(); await app.init();
        const upload = app.resolver('_opening_edit');
        upload.user.own = () => true;
        await upload.prepare('system', tid());
        const file = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBZkAAAAASUVORK5CYII=', 'base64');
        await upload.post('system', file.toString('base64'));
        const id = upload.response.body.url.split('/').pop();
        await upload.post('system');
        expect(upload.response.body.url).toBeNull();
        const view = app.resolver('_opening');
        await view.get('system', tid(), id);
        expect(view.response.type).toBe('image/png');
        expect(view.response.body).toEqual(file);
        await expect(view.get('other', tid(), id)).rejects.toThrow();
    });
    it('requires login and current ownership or edit permission, even with hidden-scoreboard permission', async () => {
        const app = setup(); await app.init();
        const anonymous = app.resolver(); anonymous.user._id = 0; anonymous.user.own = () => true;
        await expect(anonymous.prepare('system', tid())).rejects.toThrow('请登录');
        const viewer = app.resolver(); viewer.user.hasPerm = (perm: bigint) => perm === 2n;
        await expect(viewer.prepare('system', tid())).rejects.toThrow('Forbidden');
        const owner = app.resolver(); owner.user.own = () => true;
        await owner.prepare('spoofed', tid()); await owner.get();
        expect(JSON.parse(owner.response.body.runtimeJson).base).toBe(`/d/system/contest/${tid()}/resolver`);
        expect(owner.response.addHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
        const editor = app.resolver(); editor.user.hasPerm = (perm: bigint) => perm === 1n;
        await editor.prepare('system', tid());
        state.contest.rule = 'oi';
        await expect(owner.prepare('system', tid())).rejects.toThrow('ACM');
    });
    it('captures final staff verdicts during rehearsal while public data stays masked', async () => {
        state.ended = false; state.locked = true;
        state.entries[0].journal = [record(state.contest.lockAt.getTime() / 1000 + 20, STATUS.STATUS_HACKED)];
        const app = setup(); await app.init(); const preview = app.resolver('_preview'); preview.user.own = () => true;
        await preview.prepare('system', tid()); await preview.post('system', config);
        expect(preview.response.body.config.rehearsal).toBe(true);
        expect((await preview.payload(config)).snapshot.submissions[0]).toMatchObject({ status: 'failed', penalty: true });
        expect([...app.resolverTables.values()].every((table) => table.size === 0)).toBe(true);
        expect((await loadContestData(state.contest, false)).submissions[0].status).toBe('FROZEN');
    });
    it('starts directly and pins the verdicts at each start, including after a stale preview', async () => {
        const app = setup(); await app.init();
        const start = app.resolver('_sessions'); start.user.own = () => true;
        await start.prepare('system', tid());
        const saved = (id: string) => {
            const chunks = [...app.resolverTables.get('xcpcio.resolver.chunks')!.values()]
                .filter(c => c.sessionId === id).sort((a, b) => a.sequence - b.sequence);
            return JSON.parse(Buffer.concat(chunks.map(c => Buffer.from(c.data, 'base64'))).toString());
        };
        await start.post('system', config);
        const initial = start.response.body.id;
        const original = saved(initial);
        const preview = app.resolver('_preview'); preview.user.own = () => true;
        await preview.prepare('system', tid()); await preview.post('system', config);
        const { version } = preview.response.body;
        expect(version).toMatch(/^[a-f0-9]{64}$/);
        state.entries[0].journal = [record(state.contest.beginAt.getTime() / 1000 + 30, STATUS.STATUS_WRONG_ANSWER)];
        await start.post('system', config, version);
        const second = start.response.body.id;
        const pinned = saved(second);
        expect(second).not.toBe(initial);
        expect(pinned.version).not.toEqual(version);
        expect(pinned.snapshot.submissions[0]).toMatchObject({ status: 'failed' });
        state.entries[0].journal = [];
        expect(saved(initial)).toEqual(original);
        expect(saved(second)).toEqual(pinned);
    });
    it('checks ownership, domain, revoked permissions and control token on every session request', async () => {
        const app = setup(); await app.init(); const creator = app.resolver('_sessions'); creator.user.own = () => true;
        const preview = app.resolver('_preview'); preview.user = creator.user;
        await preview.prepare('system', tid()); await preview.post('system', config);
        await creator.prepare('system', tid()); await creator.post('system', config, preview.response.body.version);
        const sid = creator.response.body.id;
        const play = app.resolver('_play'); play.user.own = () => true;
        await play.prepare('system', tid(), sid); await play.get();
        const token = JSON.parse(play.response.body.runtimeJson).controlToken;
        const other = app.resolver('_data'); other.user._id = 11; other.user.own = () => true;
        await expect(other.prepare('system', tid(), sid)).rejects.toThrow('不属于');
        const foreign = app.resolver('_data'); foreign.domain._id = 'foreign'; foreign.user.own = () => true;
        await expect(foreign.prepare('system', tid(), sid)).rejects.toThrow('不属于');
        const revoked = app.resolver('_data'); revoked.request.headers['x-resolver-control'] = token;
        await expect(revoked.prepare('system', tid(), sid)).rejects.toThrow('Forbidden');
        const data = app.resolver('_data'); data.user.own = () => true;
        await data.prepare('system', tid(), sid);
        await expect(data.get()).rejects.toThrow('令牌');
        data.request.headers['x-resolver-control'] = token;
        await data.get(); expect(data.response.body.steps.length).toBeGreaterThan(0);
        const list = app.resolver('_sessions'); list.user.own = () => true;
        await list.prepare('system', tid()); await list.get();
        expect(JSON.stringify(list.response.body)).not.toContain(token);
        const remove = app.resolver('_delete'); remove.user.own = () => true;
        await remove.prepare('system', tid(), sid); await remove.post();
        expect([...app.resolverTables.values()].every((table) => table.size === 0)).toBe(true);
    });
    it('migrates fixed screens to one link per view and revokes them without changing screen settings', async () => {
        state.locked = true;
        state.entries[0].journal = [record(state.contest.lockAt.getTime() / 1000 + 20)];
        const app = setup(); await app.init();
        const legacy = '1'.repeat(48);
        const key = `system/${tid()}`;
        app.resolverTables.get('xcpcio.screens')!.set(key, { _id: key, token: legacy, config: { items: { message: { text: '原有設定' } } } });
        await expect(app.screens().prepare('system', tid())).rejects.toThrow('Forbidden');
        const admin = app.screens(); admin.user.own = () => true;
        await admin.prepare('system', tid()); await admin.get();
        const runtime = JSON.parse(admin.response.body.runtimeJson);
        expect(runtime.config.items.message.text).toBe('原有設定');
        expect(app.resolverTables.get('xcpcio.screens')!.get(key)).not.toHaveProperty('token');
        const token = runtime.links.scoreboard.split('/').at(-2);
        expect(runtime.links.scoreboard).toBe(`/d/system/contest/${tid()}/screen/${token}/scoreboard`);
        const again = app.screens(); again.user.own = () => true; await again.prepare('system', tid()); await again.get();
        expect(JSON.parse(again.response.body.runtimeJson).links).toEqual(runtime.links);
        await admin.post('system', JSON.stringify({ items: { message: { text: '封榜' } } }));
        expect(admin.response.body.config.items.message.text).toBe('封榜');

        const guest = app.screens('_data'); guest.user._id = 0;
        expect(guest.noCheckPermView).toBe(true);
        await expect(guest.prepare('system', tid(), legacy, 'scoreboard')).rejects.toThrow('作废');
        await expect(guest.prepare('system', tid(), token, 'queue')).rejects.toThrow('作废');
        await expect(guest.prepare('system', tid(), token, 'nope')).rejects.toThrow('作废');
        await guest.prepare('system', tid(), token, 'scoreboard'); await guest.get('system');
        const body = guest.response.body;
        expect(body.item).toEqual({ type: 'scoreboard' });
        expect(body.data.frozen).toBe(true);
        expect(body.data.results['1'][0].status).toBe('pending');
        expect(JSON.stringify(body)).not.toMatch(/张三|南京晓庄学院/);
        const queue = app.screens('_data'); await queue.prepare('system', tid(), runtime.links.queue.split('/').at(-2), 'queue'); await queue.get('system');
        expect(queue.response.body.item).toEqual({ type: 'queue', variant: 'queue' });
        expect(queue.response.body.data.contest.submissions[0]).toMatchObject({ teamId: '1', status: 'pending' });
        const message = app.screens('_data'); await message.prepare('system', tid(), runtime.links.message.split('/').at(-2), 'message'); await message.get('system');
        expect(message.response.body.item).toEqual({ type: 'message', text: '封榜' });

        state.started = false;
        state.contest.beginAt = new Date(Date.now() + 60_000);
        const early = app.screens('_data'); await early.prepare('system', tid(), token, 'scoreboard'); await early.get('system');
        expect(early.response.body.data.contest.submissions).toEqual([]);
        await queue.get('system');
        expect(queue.response.body.notice).toBe('比赛尚未开始');

        await admin.postResetToken();
        expect(admin.response.body.links.scoreboard).not.toContain(token);
        await expect(app.screens('_view').prepare('system', tid(), token, 'scoreboard')).rejects.toThrow('作废');
    });
    it('runs the live module: console for managers only, a revocable token for OBS, public data', async () => {
        state.locked = true;
        state.entries[0].journal = [record(state.contest.lockAt.getTime() / 1000 + 20)];
        const app = setup(); await app.init();
        const base = `/d/system/contest/${tid()}`;
        await expect(app.live().prepare('system', tid())).rejects.toThrow('Forbidden');
        const guest = app.live(); guest.user._id = 0;
        await expect(guest.prepare('system', tid())).rejects.toThrow('PrivilegeError');
        const admin = app.live(); admin.user.own = () => true;
        await admin.prepare('system', tid()); await admin.get();
        const runtime = JSON.parse(admin.response.body.runtimeJson);
        const token = runtime.overlay.split('/').pop();
        expect(runtime.overlay).toBe(`${base}/live-overlay/${token}`);
        expect(runtime.admin).toBeUndefined();

        const api = app.live('_admin_api'); api.user.own = () => true; api.user.uname = 'director';
        await api.prepare('system', tid());
        Object.assign(api.request, { method: 'POST', path: `/contest/${tid()}/live/api/admin/queue/show`, body: {}, query: {}, querystring: '' });
        await api.all();
        expect(JSON.parse(api.response.body)).toEqual({ status: 'ok', response: null });
        const info = app.live('_admin_api'); info.user.own = () => true;
        await info.prepare('system', tid());
        Object.assign(info.request, { method: 'GET', path: `/contest/${tid()}/live/api/admin/contestInfo`, body: {}, query: {}, querystring: '' });
        await info.all();
        const contest = JSON.parse(info.response.body);
        // Ended but not unlocked: over, still frozen.
        expect(contest.status).toMatchObject({ type: 'over', frozenAtUnixMs: state.contest.lockAt.getTime() });
        // Same identity rule as the public board: no private names or schools.
        expect(JSON.stringify(contest)).not.toMatch(/张三|南京晓庄学院/);
        await expect(app.live('_admin_api').prepare('system', tid())).rejects.toThrow('Forbidden');

        const overlay = app.live('_overlay_api'); overlay.user._id = 0;
        expect(overlay.noCheckPermView).toBe(true);
        await expect(overlay.get('system', tid(), 'x'.repeat(48))).rejects.toThrow('作废');
        overlay.request.path = `/contest/${tid()}/live-overlay/${token}/api/overlay/runs`;
        await overlay.get('system', tid(), token);
        // Frozen submission: in progress, its result not revealed.
        expect(JSON.parse(overlay.response.body)).toEqual([expect.objectContaining({ teamId: '1', result: { type: 'IN_PROGRESS', testedPart: 0, isAfterFirstOk: false, frozen: true } })]);
        const screen = app.live('_overlay_api'); screen.request.path = `/contest/${tid()}/live-overlay/${token}/api/overlay/mainScreen`;
        await screen.get('system', tid(), token);
        expect(JSON.parse(screen.response.body).widgets.map((item: any) => item.widget.type)).toEqual(['QueueWidget']);

        await admin.postResetToken();
        expect(admin.response.body.overlay).not.toContain(token);
        await expect(app.live('_overlay').get('system', tid(), token)).rejects.toThrow('作废');
        await expect(app.live('_media').get('system', tid(), 'wrong', 'awards-gold.svg')).rejects.toThrow('media');
    });
    it('bounds control sockets before registration and frees a slot on close', async () => {
        const app = setup(); await app.init();
        const admin = app.live(); admin.user.own = () => true;
        await admin.prepare('system', tid()); await admin.get();
        const token = JSON.parse(admin.response.body.runtimeJson).overlay.split('/').pop();
        const open = async () => {
            const socket = app.live('_overlay_ws');
            socket.request.path = `/contest/${tid()}/live-overlay/${token}/ws/overlay/hydroControl`;
            socket.request.ip = '192.0.2.15';
            await socket.prepare('system', tid(), token);
            return socket;
        };
        const active = [];
        try {
            for (let n = 0; n < 32; n++) active.push(await open());
            expect(active.every(socket => !!socket.endpoint)).toBe(true);
            const excess = await open();
            expect(excess.close).toHaveBeenCalledWith(4013, expect.any(String));
            expect(excess.endpoint).toBeUndefined();
            expect(excess.statusTimer).toBeUndefined();
            await excess.cleanup();
            await active.pop().cleanup();
            const retry = await open();
            active.push(retry);
            expect(retry.endpoint).toBeDefined();
        } finally { await Promise.all(active.map(socket => socket.cleanup())); }
    });

    it('keeps live overlays honest: revoked links disconnect, processes stay in sync, nothing before the start', async () => {
        const app = setup(); await app.init();
        const admin = app.live(); admin.user.own = () => true;
        await admin.prepare('system', tid()); await admin.get();
        const token = JSON.parse(admin.response.body.runtimeJson).overlay.split('/').pop();
        const contestKey = `system/${tid()}`;
        const doc = () => app.resolverTables.get('xcpcio.live')!.get(contestKey)!;

        // An overlay websocket already open is closed when its link is revoked, and told to other processes.
        const socket = app.live('_overlay_ws');
        socket.request.path = `/contest/${tid()}/live-overlay/${token}/ws/overlay/mainScreen`;
        await socket.prepare('system', tid(), token);
        expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'MainScreenSnapshot', widgets: [] }));
        const console_ = app.live('_admin_ws'); console_.user.own = () => true;
        console_.request.path = `/contest/${tid()}/live/ws/admin/adminActions`;
        markDesk(console_,String(tid()),['director'],'fixture',async()=>true);
        await console_.prepare('system', tid());

        // Another Hydro process saved a change: this one applies it without saving it again.
        const sync = app.hooks.mock.calls.find(([event]: [string]) => event === 'xcpcio/live-sync')![1];
        doc().stateEntries = { 'controller/queue': { settings: { horizontal: true }, showOrder: 7 } };
        doc().stateRevision = 1;
        await sync(contestKey, 'state', 'another-process', { patch: doc().stateEntries, revision: 1 });
        expect(socket.send).toHaveBeenLastCalledWith(expect.stringContaining('"type":"QueueWidget"'));
        expect(app.broadcast).not.toHaveBeenCalled();
        // A change made here is saved and announced.
        const api = app.live('_admin_api'); api.user.own = () => true; api.user.uname = 'director';
        await api.prepare('system', tid());
        Object.assign(api.request, { method: 'POST', path: `/contest/${tid()}/live/api/admin/queue/hide`, body: {}, query: {}, querystring: '' });
        await api.all();
        await new Promise((resolve) => setTimeout(resolve, 600));
        expect(doc().stateEntries['controller/queue'].showOrder).toBeNull();
        expect(app.broadcast).toHaveBeenCalledWith('xcpcio/live-sync', contestKey, 'state', expect.any(String), expect.objectContaining({ revision: 2, patch: { 'controller/queue': expect.objectContaining({ showOrder: null }) } }));

        await admin.postResetToken();
        expect(socket.close).toHaveBeenCalledWith(4004, '直播链接已作废');
        expect(app.broadcast).toHaveBeenCalledWith('xcpcio/live-sync', contestKey, 'token', expect.any(String), undefined);
        await socket.cleanup(); await console_.cleanup();

        // Media: built-in templates and uploads, served with the media key; Chinese names stay distinct.
        const file = path.join(os.tmpdir(), `live-upload-${Date.now()}.png`);
        fs.writeFileSync(file, 'png-bytes');
        const upload = app.live('_admin_api'); upload.user.own = () => true; upload.user.uname = 'director';
        await upload.prepare('system', tid());
        Object.assign(upload.request, { method: 'POST', path: `/contest/${tid()}/live/api/admin/media/upload`, body: {}, query: {}, querystring: '',
            files: { file: { filepath: file, originalFilename: '校徽.png', size: 9 } } });
        await upload.all();
        expect(JSON.parse(upload.response.body)).toEqual({ status: 'ok', response: ['校徽.png'] });
        const media = app.live('_media');
        await media.get('system', tid(), doc().mediaKey, '校徽.png');
        expect([media.response.type, Buffer.from(media.response.body).toString()]).toEqual(['image/png', 'png-bytes']);
        const builtin = app.live('_media');
        await builtin.get('system', tid(), doc().mediaKey, 'awards-gold.svg');
        expect(builtin.response.type).toBe('image/svg+xml');
        expect(builtin.response.addHeader).toHaveBeenCalledWith('Content-Security-Policy', expect.stringContaining('sandbox'));

        // The console page is the built ICPC Live admin, told where its backend is.
        const page = app.live('_admin_page'); page.user.own = () => true;
        await page.get('system', tid());
        expect(page.response.type).toBe('text/html');
        expect(page.response.body).toContain('/hydro-live/admin/assets/');
        expect(page.response.body).not.toMatch(/hydro-live-admin\.(?:css|js)|\/theme-[^"]+\.css/);
        expect(page.response.body).toContain(`"adminApi":"/d/system/contest/${tid()}/live/api/admin"`);
        // Its overlay preview does not depend on the OBS token.
        expect(page.response.body).toContain(`"overlay":"/d/system/contest/${tid()}/live/preview"`);
        expect(page.response.body).toContain("e.data==='ping'");

        // Before the start the overlay knows the clock, but no teams (like the public board);
        // the director still sees them, to prepare team views.
        state.started = false;
        const fresh = setup(); await fresh.init();
        const early = fresh.live('_admin_api'); early.user.own = () => true;
        await early.prepare('system', tid());
        Object.assign(early.request, { method: 'GET', path: `/contest/${tid()}/live/api/admin/contestInfo`, body: {}, query: {}, querystring: '' });
        await early.all();
        expect(JSON.parse(early.response.body).teams).toHaveLength(1);
        const owner = fresh.live(); owner.user.own = () => true;
        await owner.prepare('system', tid()); await owner.get();
        const freshToken = JSON.parse(owner.response.body.runtimeJson).overlay.split('/').pop();
        const publicInfo = fresh.live('_overlay_api'); publicInfo.request.path = `/contest/${tid()}/live-overlay/${freshToken}/api/overlay/contestInfo`;
        await publicInfo.get('system', tid(), freshToken);
        expect(JSON.parse(publicInfo.response.body)).toMatchObject({ teams: [], organizations: [] });
        // The console previews through its own login: the same overlay data, no token involved.
        const preview = fresh.live('_preview_api'); preview.user.own = () => true;
        preview.request.path = `/contest/${tid()}/live/api/overlay/contestInfo`;
        await expect(preview.get('system', tid())).rejects.toThrow('HCB Desktop');
        markDesk(preview, String(tid()), ['director'], 'fixture', async()=>true);
        await preview.get('system', tid());
        expect(JSON.parse(preview.response.body).teams).toEqual([]);
        const guestPreview = fresh.live('_preview_api'); guestPreview.user._id = 0;
        await expect(guestPreview.get('system', tid())).rejects.toThrow('PrivilegeError');
    });
    it('disconnects a director whose permission was revoked', async () => {
        vi.useFakeTimers();
        try {
            const app = setup(); await app.init();
            const socket = app.live('_admin_ws'); socket.user.own = () => true;
            socket.request.path = `/contest/${tid()}/live/ws/admin/adminActions`;
            await expect(socket.prepare('system',tid())).rejects.toThrow('HCB Desktop');
            markDesk(socket, String(tid()), ['director'], 'fixture', async()=>true);
            await socket.prepare('system', tid());
            state.director = { own: () => true, hasPerm: () => false };
            await vi.advanceTimersByTimeAsync(60_000);
            expect(socket.close).not.toHaveBeenCalled();
            state.director = { own: () => false, hasPerm: () => false };
            await vi.advanceTimersByTimeAsync(60_000);
            expect(socket.close).toHaveBeenCalledWith(4003, '直播导播权限已撤销');
            await socket.cleanup();
        } finally {
            vi.useRealTimers();
        }
    });
    it('merges concurrent directors per item, migrates legacy state and restores a new process', async () => {
        vi.useFakeTimers();
        const database = previewDatabase();
        const sharedSettings = new Map<string, any>();
        const apps = [setup(sharedSettings, {}, database), setup(sharedSettings, {}, database)];
        await Promise.all(apps.map((app) => app.init()));
        const contestKey = `system/${tid()}`;
        const table = database.tables.get('xcpcio.live')!;
        table.set(contestKey, {
            _id: contestKey, token: 'old-token', mediaKey: 'old-media', visualConfig: '{}',
            state: { presets: { picture: [{ id: 1, settings: { url: '/old.png', name: '旧图片' }, showOrder: null }] } },
        });
        const delivery: Promise<unknown>[] = [];
        for (const sender of apps) sender.broadcast.mockImplementation((event: string, ...args: any[]) => {
            for (const receiver of apps) {
                const hook = receiver.hooks.mock.calls.find(([name]: [string]) => name === event)?.[1];
                if (hook) delivery.push(hook(...args));
            }
        });
        const api = async (app: typeof apps[number], subpath: string, method = 'GET', body = {}, query = {}) => {
            const handler = app.live('_admin_api'); handler.user.own = () => true;
            await handler.prepare('system', tid());
            Object.assign(handler.request, { method, path: `/contest/${tid()}/live/api/admin/${subpath}`, body, query, querystring: '' });
            await handler.all();
            expect(handler.response.status).toBe(200);
            return JSON.parse(handler.response.body);
        };
        const settle = async (ms = 600) => {
            await vi.advanceTimersByTimeAsync(ms);
            await Promise.all(delivery.splice(0));
        };
        try {
            await Promise.all(apps.map((app) => api(app, 'picture')));
            expect(table.get(contestKey)!.state).toBeUndefined();
            expect(table.get(contestKey)!.stateEntries['preset/picture/1'].settings.name).toBe('旧图片');
            // Exact reported reproduction: different workers act 100 ms apart, before either save.
            await api(apps[0], 'queue/show', 'POST');
            await settle(100);
            const image = (await api(apps[1], 'picture', 'POST', { url: '/new.png', name: '新图片' })).response;
            await settle();
            for (const app of apps) {
                expect((await api(app, 'queue')).shown).toBe(true);
                expect((await api(app, 'picture')).map((item: any) => item.id)).toEqual(expect.arrayContaining([1, image]));
            }
            expect(table.get(contestKey)!.stateEntries[`preset/picture/${image}`]).toBeDefined();
            // Simultaneous creation in each list uses different IDs, including temporary commentary.
            const created = await Promise.all(apps.map(async (app, index) => ({
                picture: (await api(app, 'picture', 'POST', { url: `/p${index}.png`, name: `p${index}` })).response,
                title: (await api(app, 'title', 'POST', { preset: 'lower_third_icpc_left.svg', data: { text: `t${index}` } })).response,
                ticker: (await api(app, 'tickerMessage/create_and_show_with_ttl', 'POST', { type: 'text', part: 'long', periodMs: 1000, text: `tick${index}` }, { ttl: '3000' })).response,
                ad: (await api(app, 'advertisement/create_and_show_with_ttl', 'POST', { text: `ad${index}` }, { ttl: '3000' })).response,
            })));
            for (const group of ['picture', 'title', 'ticker', 'ad'] as const) expect(created[0][group]).not.toBe(created[1][group]);
            await settle();
            for (const group of ['picture', 'title', 'tickerMessage', 'advertisement']) {
                const sort = (items: any[]) => items.sort((a, b) => String(a.id).localeCompare(String(b.id)));
                expect(sort(await api(apps[0], group))).toEqual(sort(await api(apps[1], group)));
            }
            // Editing one image and deleting another cannot bring the deleted image back.
            await api(apps[0], 'picture/1', 'POST', { url: '/edited.png', name: '编辑旧图片' });
            await api(apps[1], `picture/${image}`, 'DELETE');
            await settle();
            for (const app of apps) {
                const pictures = await api(app, 'picture');
                expect(pictures.find((item: any) => item.id === 1).settings.name).toBe('编辑旧图片');
                expect(pictures.some((item: any) => item.id === image)).toBe(false);
            }
            const restarted = setup(sharedSettings, {}, database); await restarted.init();
            expect(await api(restarted, 'picture')).toEqual(expect.arrayContaining(await api(apps[0], 'picture')));
            await settle(3500);
            for (const app of apps) {
                expect(await api(app, 'tickerMessage')).toEqual([]);
                expect(await api(app, 'advertisement')).toEqual([]);
            }
            expect(Object.keys(table.get(contestKey)!.stateEntries).some((key) => key.startsWith('preset/tickerMessage/'))).toBe(false);
        } finally {
            vi.useRealTimers();
        }
    });

    it('offers 画面采集 with the live module, and leaves it out when its own setting is off', async () => {
        const on = setup(); await on.init();
        expect(on.routeNames()).toEqual(expect.arrayContaining(['contest_xcpcio_live_capture', 'contest_xcpcio_live_capture_page', 'contest_xcpcio_live_capture_device_ws', 'contest_xcpcio_live_capture_overlay_ws', 'contest_xcpcio_live_capture_own', 'contest_xcpcio_live_capture_own_ws']));
        const off = setup(new Map(), { liveCapture: false }); await off.init();
        expect(off.routeNames().some((name) => name.startsWith('contest_xcpcio_live_capture'))).toBe(false);
        expect(off.routeNames()).toContain('contest_xcpcio_live');
    });
    it('leaves the live module out when it is switched off', async () => {
        const app = setup(new Map(), { live: false }); await app.init();
        expect(app.routeNames().some((name) => name.startsWith('contest_xcpcio_live'))).toBe(false);
        expect(app.routeNames()).toContain('contest_xcpcio_screens');
    });
    it('shows a resolver session read-only to the audience screen, without future steps', async () => {
        const app = setup(); await app.init();
        const creator = app.resolver('_sessions'); creator.user.own = () => true;
        creator.user.hasPerm = (perm: bigint) => perm === 4n; // sees private identity
        const preview = app.resolver('_preview'); preview.user = creator.user;
        await preview.prepare('system', tid()); await preview.post('system', config);
        await creator.prepare('system', tid()); await creator.post('system', config, preview.response.body.version);
        const sid = creator.response.body.id;
        expect(JSON.stringify((await creator.payload(config)).snapshot.teams)).toContain('南京晓庄学院');
        const admin = app.screens(); admin.user.own = () => true; admin.user._id = 99;
        await admin.prepare('system', tid()); await admin.get();
        const audienceUrl = JSON.parse(admin.response.body.runtimeJson).links.resolver;
        const token = audienceUrl.split('/').at(-2);
        await admin.post('system', JSON.stringify({ items: { resolver: { sessionId: sid } } }));
        const screen = app.screens('_data'); await screen.prepare('system', tid(), token, 'resolver'); await screen.get('system');
        const { game, playback, session } = screen.response.body;
        expect(session).toBe(sid);
        expect(game.steps).toHaveLength(playback.index + 1);
        expect(game.contest.awards).toEqual([]);
        expect(JSON.stringify(screen.response.body)).not.toMatch(/controlToken|autoStopTeamId/);
        // The venue display shows the snapshot as the presenter sees it, identity included.
        expect(JSON.stringify(game.contest.teams)).toContain('南京晓庄学院');
        // A second audience screen at the same progress reuses the snapshot instead of rebuilding it.
        const { UserModel } = await import('hydrooj');
        const before = vi.mocked(UserModel.getList).mock.calls.length;
        const reads = vi.spyOn(ResolverSessions.prototype, 'read');
        const other = app.screens('_data'); await other.prepare('system', tid(), token, 'resolver'); await other.get('system');
        expect(other.response.body.game.steps).toHaveLength(game.steps.length);
        expect(vi.mocked(UserModel.getList).mock.calls.length).toBe(before);
        expect(reads).not.toHaveBeenCalled();
        reads.mockRestore();
        const poll = app.screens('_data'); await poll.prepare('system', tid(), token, 'resolver'); await poll.get('system', playback.revision, sid);
        expect(poll.response.body.game).toBeUndefined();
        expect(poll.response.body.playback).toEqual(playback);
        // A presenter may cast their own session, and a spectator with the matching baseline gets only new reveals.
        const presenter = app.screens(); presenter.user.own = () => true;
        await presenter.prepare('system', tid());
        presenter.request.body = { operation: 'bind_resolver', sessionId: sid };
        await presenter.post('system');
        await presenter.postBindResolver('system', sid);
        expect(presenter.response.body).toMatchObject({ sessionId: sid, audienceUrl });
        await expect(admin.postBindResolver('system', sid)).rejects.toThrow('不属于');
        const dbSession = [...app.resolverTables.get('xcpcio.resolver.sessions')!.values()][0] as any;
        const next = dbSession.actions.find((index: number) => index > playback.index);
        const host = app.resolver('_playback'); host.user.own = () => true;
        host.request.headers['x-resolver-control'] = dbSession.controlToken;
        await host.prepare('system', tid(), sid); await host.post('system', next, playback.revision);
        await poll.get('system', playback.revision, sid, playback.index);
        expect(poll.response.body.game).toBeUndefined();
        expect(poll.response.body.delta).toMatchObject({ from: playback.index, steps: expect.any(Array) });
        const delta = poll.response.body.delta;
        await poll.get('system', playback.revision, sid);
        expect([...game.steps, ...delta.steps]).toEqual(poll.response.body.game.steps);
        await poll.get('system', playback.revision, sid, next);
        expect(poll.response.body.game).toBeDefined();
    });
    it('asks a contestant (not contest staff) to open the capture window while 画面采集 is on and the contest has not ended', async () => {
        const db = previewDatabase();
        const app = setup(new Map(), {}, db); await app.init();
        const hooks = app.hooks.mock.calls.filter(([name]: string[]) => name === 'handler/after').map(([, hook]: any[]) => hook);
        const run = async (tdoc: any, user: any) => {
            const handler = app.resolver(); handler.UiContext = {}; handler.response.body = { tdoc }; handler.user = user;
            for (const hook of hooks) await hook(handler);
            return handler.UiContext.xcpcioCapture;
        };
        const tdoc = { ...state.contest, endAt: new Date(Date.now() + 3600_000) };
        const contestant = { _id: 12, own: () => false, hasPerm: () => false };
        state.entries = [{ uid: 12, attend: 1, journal: [] }];
        expect(await run(tdoc, contestant)).toBeUndefined();
        await db.db.collection('xcpcio.live.capture.config' as never).updateOne({ _id: `system/${tdoc.docId}` } as never, { $set: { settings: { enabled: true } } } as never, { upsert: true });
        vi.useFakeTimers({ now: Date.now() + 10_000, toFake: ['Date'] });
        try {
            expect(await run(tdoc, contestant)).toEqual({ agent: false, url: `/d/system/contest/${tdoc.docId}/live-capture/me`, channel: `xcpcio-capture-${tdoc.docId}`, contest: '测试比赛', screenPublic: true, webcam: true });
            // Contest staff, people who did not join, and a contest that is over get no prompt.
            expect(await run(tdoc, { ...contestant, own: () => true })).toBeUndefined();
            expect(await run({ ...tdoc, endAt: new Date(Date.now() - 1000) }, contestant)).toBeUndefined();
            state.entries = [{ uid: 12, journal: [] }];
            expect(await run(tdoc, contestant)).toBeUndefined();
        } finally { vi.useRealTimers(); }
    });
    it('uses the current capture-device assignment when a team opens its capture page', async () => {
        const app = setup(); await app.init();
        const page = (uid: number) => {
            state.entries = [{ uid, attend: 1, journal: [] }];
            const handler = app.live('_capture_own');
            handler.user._id = uid;
            return handler;
        };
        await page(12).get('system', tid());
        const [device] = app.resolverTables.get('xcpcio.live.capture')!.values();
        device.teamUid = 13;
        const current = page(13);
        await current.get('system', tid());
        expect(JSON.parse(current.response.body.runtimeJson).name).toBe(device.name);
        await expect(page(12).get('system', tid())).rejects.toMatchObject({ status: 403 });
        expect(device.teamUid).toBe(13);
    });
    it('only supplies the sidebar URL to managers of ACM contests', async () => {
        const app = setup(); await app.init();
        const after = async () => {
            for (const [name, hook] of app.hooks.mock.calls) if (name === 'handler/after') await hook(handler);
        };
        const handler = app.resolver(); handler.UiContext = {}; handler.response.body = { tdoc: state.contest };
        await after(); expect(handler.UiContext.xcpcioResolverUrl).toBeUndefined();
        handler.user.own = () => true; await after();
        expect(handler.UiContext.xcpcioResolverUrl).toContain(`/contest/${tid()}/resolver`);
        // 直播 and 画面采集 appear beside 大屏 for the same managers.
        expect(handler.UiContext).toMatchObject({ xcpcioLiveEnabled: true, xcpcioCaptureEnabled: true });
    });
    it('limits the Hydro detail shortcut to administrators of this site and keeps full IOI tools for contest staff', async () => {
        const app = setup(); await app.init();
        const base = `/d/system/contest/${tid()}`;
        app.saved.set(`system/${tid()}`, { sites: [{ admins: [33] }] });
        const visit = async (uid: number, template = 'contest_detail.html', domain = 'system') => {
            const handler = app.resolver();
            handler.UiContext = {};
            handler.user._id = uid;
            handler.user.own = () => uid === 10;
            handler.response.template = template;
            handler.response.body = { tdoc: { ...state.contest, rule: 'ioi', domainId: domain } };
            for (const [name, hook] of app.hooks.mock.calls) if (name === 'handler/after') await hook(handler);
            return handler.UiContext;
        };
        expect((await visit(32)).hcbSitesUrl).toBeUndefined();
        expect((await visit(33, 'contest_manage.html')).hcbSitesUrl).toBeUndefined();
        expect((await visit(33, 'contest_detail.html', 'other')).hcbSitesUrl).toBeUndefined();
        const local = await visit(33);
        expect(local.hcbSitesUrl).toBe(base + '/sites');
        expect(local.xcpcioResolverUrl).toBeUndefined();
        expect(local.xcpcioLiveEnabled).toBeUndefined();
        expect(await visit(10)).toMatchObject({
            hcbSitesUrl: base + '/sites', hcbContestRule: 'ioi', xcpcioResolverUrl: base + '/resolver',
        });
        state.contest.hcbEntry = { mode: 'cc', revision: 2 };
        expect((await visit(10)).xcpcioEntryMode).toBe('cc');
        state.contest.hcbSitesRequired = true;
        expect((await visit(10)).xcpcioEntryMode).toBe('sites');
    });
    it('inherits selected-board tiers and caps awards at the number of eligible solvers', async () => {
        const app = setup(); await app.init(); const settings = app.settings(); settings.user.own = () => true;
        await settings.prepare('system', tid());
        await settings.post('system', JSON.stringify({ ...defaultSettings, manualBoards: [{ id: 'one', name: '一组', teamIds: ['1'], medals: { gold: 0, silver: 3, bronze: 2 } }] }));
        const preview = app.resolver('_preview'); preview.user.own = () => true;
        await preview.prepare('system', tid());
        await preview.post('system', JSON.stringify({ boardId: 'manual-one' }));
        expect(preview.response.body.config).toMatchObject({ goldCount: 0, silverCount: 1, bronzeCount: 0 });
    });
    it('shares independently saved board rules with preview and new sessions while preserving snapshots', async () => {
        const app = setup(); await app.init();
        const admin = app.settings(); admin.user.own = () => true;
        await admin.prepare('system', tid());
        const rules = { ...awardsFor(defaultSettings, 'all'), medals: { gold: 0, silver: 1, bronze: 0 }, silverCitation: '分榜奖', firstSolve: true, unofficialFirstSolve: true, podiumEnabled: true, medalSameScore: false };
        const saved = { ...defaultSettings, manualBoards: [{ id: 'one', name: '一组', teamIds: ['1'] }], boardAwards: { 'manual-one': rules } };
        await admin.post('system', JSON.stringify(saved));
        const preview = app.resolver('_preview'); preview.user.own = () => true; await preview.prepare('system', tid());
        const chosen = JSON.stringify({ boardId: 'manual-one', goldCount: 99, firstSolve: false });
        await preview.post('system', chosen);
        expect(preview.response.body.config).toMatchObject({ goldCount: 0, silverCount: 1, silverCitation: '分榜奖', firstSolve: true, podiumEnabled: true, medalSameScore: false });
        const live = app.settings(); live.user.own = () => true;
        await app.view().display.call(live, { tdoc: state.contest, realtime: true, json: true });
        expect(live.response.body.contest.medal['manual-one'].hydroAwards).toEqual(rules);
        const creator = app.resolver('_sessions'); creator.user.own = () => true;
        await creator.prepare('system', tid()); await creator.post('system', chosen, preview.response.body.version);
        const sid = creator.response.body.id;
        const metadata = app.resolverTables.get('xcpcio.resolver.sessions')!.get(sid)!;
        metadata.updatedAt = new Date(0);
        const prune = vi.spyOn(ResolverSessions.prototype, 'prune');
        try {
            for (const [name, startup] of app.hooks.mock.calls) {
                if (name === 'app/started') await startup();
                if (prune.mock.calls.length) break;
            }
            expect(prune).toHaveBeenCalledWith(0);
        } finally {
            prune.mockRestore();
        }
        expect(app.resolverTables.get('xcpcio.resolver.sessions')!.has(sid)).toBe(true);
        await admin.get();
        await admin.post('system', JSON.stringify({ baseVersion: JSON.parse(admin.response.body.settingsJson).baseVersion, ...saved, boardAwards: {} }));
        await preview.post('system', chosen);
        expect(preview.response.body.config).toMatchObject({ goldCount: 0, silverCount: 0, bronzeCount: 0, firstSolve: false });
        expect(metadata.config).toMatchObject({ goldCount: 0, firstSolve: true });
    });

});

describe('闭幕式观众与设备路由', () => {
    it('限制观众视角为管理员，关闭公开榜也能访问，HTML 和 JSON 始终使用公开投影', async () => {
        state.locked = true; state.ended = false;
        state.entries[0].journal = [record(state.contest.lockAt.getTime() / 1000 + 10)];
        state.users[1].displayName = '张三';
        const app = setup(new Map(), { publicByDefault: false }); await app.init();
        const member = app.settings(), admin = app.settings();
        const display = (user: any, json = false, realtime = false) => app.view().display.call(user, { tdoc: state.contest, json, realtime });
        member.request.querystring = 'view=audience';
        await expect(display(member)).rejects.toThrow('Forbidden');
        member.user._id = 0;
        await expect(display(member, true)).rejects.toThrow('login');
        admin.user.hasPerm = () => true;
        admin.request.querystring = 'view=manager';
        await display(admin);
        expect(admin.response.body.audienceUrl).toContain('/xcpcio-audience');
        await display(admin, true, true);
        expect(JSON.stringify(admin.response.body)).toContain('南京晓庄学院');
        admin.request.querystring = 'json=true&view=audience&realtime=true';
        await display(admin, false, true);
        expect(admin.response.body).toMatchObject({ hideSubmissions: true, realtime: false, settingsUrl: null, realtimeUrl: null, unlock: null, audienceUrl: null });
        expect(admin.response.body.managerUrl).toContain('view=manager');
        expect(JSON.parse(admin.response.body.runtimeJson).dataSource).toMatch(/xcpcio-audience\?json=true#/);
        await display(admin, true, true);
        expect(admin.response.body.teams[0].name).toBe('张三');
        expect(JSON.stringify(admin.response.body)).not.toMatch(/南京晓庄学院|测试选手/);
        expect(admin.response.body.submissions[0].status).toBe('FROZEN');
        await admin.prepare('system', state.contest.docId);
        await admin.post('system', JSON.stringify({ ...defaultSettings, publicAccess: true, showIdentity: true }));
        const guest = app.publicBoard();
        await guest.prepare('system', state.contest.docId); await guest.get('system', true, false);
        await display(admin, true);
        expect(admin.response.body).toEqual(guest.response.body);
        expect(admin.response.body.teams[0].organization).toBe('南京晓庄学院');
        state.started = false;
        await expect(display(admin, true)).rejects.toThrow('暂未开放');
    });
    it('protects photo changes and serves opaque resolver photos anonymously', async () => {
        const app = setup(); await app.init();
        const tid = state.contest.docId;
        const owner = async (name: string) => {
            const h = app.route(name);
            await expect(h.prepare('system', tid)).rejects.toThrow('Forbidden');
            h.user.own = () => true; await h.prepare('system', tid);
            return h;
        };
        const logos = JSON.parse(fs.readFileSync(path.join(__dirname, '../logos/index.json'), 'utf8')).names;
        const image = fs.readFileSync(path.join(__dirname, '../logos/' + logos['南京晓庄学院'] + '.webp'));
        const edit = await owner('contest_resolver_photos');
        await expect(edit.post('system', 77, image.toString('base64'))).rejects.toThrow('未参加');
        state.entries[0].attend = 1;
        await edit.post('system', 1, image.toString('base64'));
        const file = edit.response.body.url.split('/').pop();
        const guest = app.route('contest_resolver_photo'); guest.user._id = 0;
        expect(guest.noCheckPermView).toBe(true); await guest.get('system', tid, file);
        expect(guest.response.body).toEqual(image);
        await edit.post('system', 1);
        await expect(guest.get('system', tid, file, true)).rejects.toThrow();
    });
    it('uses the same frozen board for fixed-token and cookie screens and isolates the two credentials', async () => {
        state.locked = true;
        const app = setup(); await app.init();
        const tid = state.contest.docId;
        const admin = app.screens(); admin.user.own = () => true;
        await admin.prepare('system', tid); await admin.get();
        const token = JSON.parse(admin.response.body.runtimeJson).links.scoreboard.split('/').at(-2);
        let cookie: string | undefined;
        const jar = { get: () => cookie, set: vi.fn((_key, value) => { cookie = value; }) };
        const pair = app.route('xcpcio_screen_pair');
        pair.context = { cookies: jar, secure: true }; pair.request.ip = '127.0.0.1';
        await pair.post();
        expect(jar.set).toHaveBeenCalledWith('xcpcio_screen', expect.stringMatching(/^[0-9a-f]{64}$/), expect.objectContaining({
            httpOnly: true, secure: true, path: '/xcpcio-screen', maxAge: 365 * 86400000,
        }));
        const devices = app.route('contest_xcpcio_screen_devices');
        await expect(devices.prepare('system', tid)).rejects.toThrow('Forbidden');
        devices.user.own = () => true;
        await devices.prepare('system', tid);
        await devices.post('system', JSON.stringify({ action: 'claim', code: pair.response.body.code, name: '大屏', type: 'scoreboard' }));
        const fixed = app.screens('_data'), bound = app.route('xcpcio_screen_data');
        bound.context = { cookies: jar }; bound.request.ip = '127.0.0.1'; bound.request.query = { client: '{"width":1920}' };
        await fixed.prepare('system', tid, token, 'scoreboard'); await fixed.get('system');
        await bound.get();
        const { serverTime: a, ...one } = fixed.response.body;
        const { serverTime: b, paired, device, ...two } = bound.response.body;
        expect(two).toEqual(one); expect(paired).toBe(true);
        expect(JSON.stringify(bound.response.body)).not.toContain(token);
        await devices.get();
        expect(devices.response.body.devices).toMatchObject([{ id: device.id, online: true, client: { width: 1920 } }]);
        await devices.post('system', JSON.stringify({ action: 'delete', id: device.id }));
        await bound.get(); expect(bound.response.body).toEqual({ paired: false });
        await fixed.prepare('system', tid, token, 'scoreboard'); await fixed.get('system');
        expect(fixed.response.body.type).toBe('scoreboard');
    });
    it('rejects non-ACM contests on presence management routes', async () => {
        const app = setup(); await app.init();
        const presence = app.presence(); presence.user.own = () => true;
        state.contest.rule = 'oi';
        await expect(presence.prepare('system', state.contest.docId)).rejects.toThrow('ACM');
    });
    it('retries concurrent control board patches via revision CAS without losing updates', async () => {
        const docs = new Map<string, any>();
        let reads = 0;
        let release!: () => void;
        const bothRead = new Promise<void>((resolve) => { release = resolve; });
        const settingsCol = {
            distinct: async () => [],
            findOne: async ({ _id }: { _id: string }) => {
                const snap = structuredClone(docs.get(_id) ?? null);
                reads++;
                if (reads === 2) release();
                if (reads <= 2) await bothRead;
                return snap;
            },
            insertOne: async (doc: any) => {
                if (docs.has(doc._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
                docs.set(doc._id, structuredClone(doc));
            },
            updateOne: async (filter: any, { $set }: any) => {
                const current = docs.get(filter._id);
                if (!current) return { matchedCount: 0, modifiedCount: 0 };
                if ('revision' in filter && typeof filter.revision === 'number' && current.revision !== filter.revision) return { matchedCount: 0, modifiedCount: 0 };
                docs.set(filter._id, { ...current, ...structuredClone($set) });
                return { matchedCount: 1, modifiedCount: 1 };
            },
            find: () => { const cursor: any = { project: () => cursor, sort: () => cursor, limit: () => cursor, toArray: async () => [] }; return cursor; },
            deleteOne: async () => {},
        };
        const resolverDb = previewDatabase();
        const routes = new Map<string, any>();
        const ctx: any = {
            db: { collection: (name: string) => (name === 'xcpcio.enhanced.settings' ? settingsCol : resolverDb.db.collection(name as any)) },
            Route: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
            Connection: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
            withHandlerClass: vi.fn(),
            effect: vi.fn((factory: () => () => unknown) => { const stop = factory(); if (typeof stop === 'function') cleanup.push(stop); }),
            broadcast: vi.fn(),
            i18n: { load: vi.fn() },
            injectUI: vi.fn(),
            inject: (_deps: string[], callback: any) => callback({ scoreboard: { addView: vi.fn() }, server: { addHandlerLayer: vi.fn() } }),
            on: vi.fn(),
        };
        await apply(ctx as Context, { registration, asDefault: true, publicByDefault: true, refreshInterval: 15000, resolverSessionDays: 0, live: true, liveCapture: true, liveCaptureStunPort: 0, timeZone: 'Asia/Shanghai', profileFields: defaultProfileFields });
        const Control = routes.get('contest_xcpcio_control');
        const first = new Control(); first.user.own = () => true;
        const second = new Control(); second.user.own = () => true;
        await first.prepare('system', state.contest.docId);
        await second.prepare('system', state.contest.docId);
        await Promise.all([
            first.postBoard('system', JSON.stringify({ publicAccess: false })),
            second.postBoard('system', JSON.stringify({ showIdentity: true })),
        ]);
        const saved = docs.get(`system/${state.contest.docId}`);
        expect(saved.revision).toBe(2);
        expect(saved.settings.publicAccess).toBe(false);
        expect(saved.settings.showIdentity).toBe(true);
    });
    it('excludes held balloons from receipt reprint', async () => {
        const resolverDb = previewDatabase();
        const routes = new Map<string, any>();
        const ctx: any = {
            db: { collection: (name: string) => resolverDb.db.collection(name as any) },
            Route: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
            Connection: (name: string, _path: string, handler: any) => { routes.set(name, handler); },
            withHandlerClass: vi.fn(),
            effect: vi.fn((factory: () => () => unknown) => { const stop = factory(); if (typeof stop === 'function') cleanup.push(stop); }),
            broadcast: vi.fn(),
            i18n: { load: vi.fn() },
            injectUI: vi.fn(),
            inject: (_deps: string[], callback: any) => callback({ scoreboard: { addView: vi.fn() }, server: { addHandlerLayer: vi.fn() } }),
            on: vi.fn(),
        };
        await apply(ctx as Context, { registration, asDefault: true, publicByDefault: true, refreshInterval: 15000, resolverSessionDays: 0, live: true, liveCapture: true, liveCaptureStunPort: 0, timeZone: 'Asia/Shanghai', profileFields: defaultProfileFields });
        const key = `system/${state.contest.docId}`;
        const balloonCol = (name: string): any => resolverDb.db.collection(name as any);
        await balloonCol('xcpcio.balloon.settings').insertOne({
            _id: key, token: 'tok', tokenAt: new Date(), revision: 1, seq: 2, seed: 'seed', settings: { enabled: true, tickets: { enabled: true } },
        });
        const heldId = '68ea00000000000000000001';
        const openId = '68ea00000000000000000002';
        await balloonCol('xcpcio.balloons').insertOne({
            _id: heldId, contest: key, uid: 1, pid: 100, seq: 1, state: 'active', held: true, delivered: null, ticket: { status: 'none', prints: 0, attempts: 0 },
        });
        await balloonCol('xcpcio.balloons').insertOne({
            _id: openId, contest: key, uid: 2, pid: 100, seq: 2, state: 'active', held: false, delivered: null, ticket: { status: 'none', prints: 0, attempts: 0 },
        });
        const Balloons = routes.get('contest_xcpcio_balloons');
        const handler = new Balloons(); handler.user.own = () => true;
        await handler.prepare('system', state.contest.docId);
        await expect(handler.postReprint('system', JSON.stringify({ all: true }))).rejects.toThrow('HCB Desktop');
        markDesk(handler, String(state.contest.docId), ['balloons'], 'fixture', async()=>true);
        await handler.postReprint('system', JSON.stringify({ ids: [openId, heldId] }));
        expect(handler.response.body).toEqual({ updated: 1 });
        await handler.postReprint('system', JSON.stringify({ ids: [heldId] }));
        expect(handler.response.body).toEqual({ updated: 0 });
        const docs = await balloonCol('xcpcio.balloons').find({ contest: key }).toArray();
        expect(docs.find((d: any) => d.uid === 1).ticket.status).toBe('none');
        expect(docs.find((d: any) => d.uid === 2).ticket.status).toBe('pending');
    });
    it('hides venue seats on floor and balloons screens when showIdentity is off', async () => {
        const resolverDb = previewDatabase();
        await (resolverDb.db.collection('user') as any).insertOne({ _id: 1, seat: 'A-01' });
        const app = setup(new Map(), {}, resolverDb); await app.init();
        const tid = state.contest.docId;
        const admin = app.screens(); admin.user.own = () => true;
        await admin.prepare('system', tid); await admin.get();
        const links = JSON.parse(admin.response.body.runtimeJson).links;
        const tokenOf = (type: string) => links[type].split('/').at(-2);
        const floor = app.screens('_data');
        await floor.prepare('system', tid, tokenOf('floor'), 'floor'); await floor.get('system');
        expect(floor.response.body.notice).toContain('向所有观众显示学校');
        expect(floor.response.body.data).toBeUndefined();
        const balloons = app.screens('_data');
        await balloons.prepare('system', tid, tokenOf('balloons'), 'balloons'); await balloons.get('system');
        expect(JSON.stringify(balloons.response.body)).not.toContain('A-01');
    });
    it('blocks enabling live public reactions from control center when CCPC hidden-labels mode is active', async () => {
        const resolverDb = previewDatabase();
        const key = `system/${state.contest.docId}`;
        await (resolverDb.db.collection('xcpcio.reactions.config') as any).insertOne({ _id: key, public: { enabled: false, timing: 'live' } });
        const saved = new Map<string, any>([[key, {
            settings: { ...defaultSettings, ccpcBoard: { enabled: true, reveal: 3, revealBasis: 'count' } },
            updatedAt: new Date(),
        }]]);
        const app = setup(saved, {}, resolverDb); await app.init();
        const control = app.route('contest_xcpcio_control'); control.user.own = () => true;
        await control.prepare('system', state.contest.docId);
        await expect(control.postReactions('system', JSON.stringify({ enabled: true }))).rejects.toThrow('CCPC');
    });
});

it('R06 rejects stale settings without reverting a new workbench setting', async () => {
    const app = setup();
    await app.init();
    const panel = app.route('contest_xcpcio_control');
    panel.user.own = () => true;
    const form = app.settings();
    form.user.own = () => true;
    await form.prepare('system', state.contest.docId);
    await panel.prepare('system', state.contest.docId);
    await form.get();
    const initial = JSON.parse(form.response.body.settingsJson);
    const key = 'system/' + state.contest.docId;
    await panel.postBoard('system', JSON.stringify({ autoUnfreezeMinutes: 30 }));
    expect(app.saved.get(key).settings.autoUnfreezeMinutes).toEqual(30);
    const edit = (page: any) => form.post('system', JSON.stringify({ ...page.settings, baseVersion: page.baseVersion, medals: { gold: 2, silver: 3, bronze: 4 } }));
    await expect(edit(initial)).rejects.toThrow('config');
    expect(app.saved.get(key).settings.autoUnfreezeMinutes).toEqual(30);
    await form.get();
    await edit(JSON.parse(form.response.body.settingsJson));
    expect(app.saved.get(key).settings).toMatchObject({ autoUnfreezeMinutes: 30, medals: { gold: 2 } });
});

describe('contest workbench changes', () => {
    it('compensates a failed preset and preserves a concurrent edit during rollback', async () => {
        for (const conflict of [false, true]) {
            const memory = previewDatabase();
            const collection = memory.db.collection.bind(memory.db);
            const saved = new Map<string, any>();
            const key = 'system/' + state.contest.docId;
            const original = collection('xcpcio.balloon.settings' as never) as any;
            memory.db.collection = ((name: never) => name === 'xcpcio.balloon.settings' ? {
                ...original,
                updateOne: async (filter: any, patch: any, options: any) => {
                    if (!patch.$set?.settings) return original.updateOne(filter, patch, options);
                    if (conflict) {
                        const latest = saved.get(key);
                        latest.settings.showIdentity = true;
                        latest.revision++;
                    }
                    throw new Error('storage unavailable');
                },
            } : collection(name)) as typeof memory.db.collection;
            const app = setup(saved, {}, memory);
            await app.init();
            const panel = app.route('contest_xcpcio_control');
            panel.user.own = () => true;
            await panel.prepare('system', state.contest.docId);
            const name = JSON.stringify({ id: 'ccpc', _reason: '演练切换' });
            await expect(panel.postPreset('system', name)).rejects.toThrow(conflict ? '未覆盖新修改' : '已回滚');
            const final = saved.get(key).settings;
            expect(final.tieBreak).toBe(conflict ? 'ccpc' : 'hydro');
            expect(final.showIdentity).toBe(conflict);
            const log = await collection('xcpcio.control.history').find({ contestId: String(state.contest.docId) }).toArray();
            expect(log.some(row => row.failed && row.reason.includes('演练切换'))).toBe(true);
            expect(log[0]).toMatchObject({ uid: 10, domainId: 'system' });
        }
    });

    it('applies training to new ACM contests only, rejects disabled HTTP and websocket paths and protects presets', async () => {
        const app = setup(); await app.init();
        const hook = (event: string) => app.hooks.mock.calls.find(([name]: string[]) => name === event)![1];
        hook('contest/before-add')(state.contest);
        expect(state.contest).toMatchObject({ xcpcioProfile: { kind: 'training', revision: 1 }, allowPrint: false });
        const other = { rule: 'oi' };
        hook('contest/before-add')(other);
        expect(other).not.toHaveProperty('xcpcioProfile');
        const access = (path: string, protocol = 'http') => hook('handler/create/' + protocol)({
            context: { originalPath: '/d/system/contest/' + state.contest.docId + '/' + path }, domain: { _id: 'system' },
        });
        await expect(access('balloons/data')).rejects.toThrow(/未启用/);
        await expect(access('live/ws/admin/actions', 'ws')).rejects.toThrow(/未启用/);
        await expect(access('resolver')).resolves.toBeUndefined();
        await expect(access('submit')).resolves.toBeUndefined();
        const panel = app.route('contest_xcpcio_control');
        panel.user.own = () => true;
        await panel.prepare('system', state.contest.docId);
        await expect(panel.postFeaturePreset('system', '{}')).rejects.toThrow('Forbidden');
        await expect(panel.postPrint('system', '{}')).rejects.toThrow(/未启用/);
        delete state.contest.xcpcioProfile;
        await expect(access('balloons/data')).resolves.toBeUndefined();
    });

    it('requires both manager status and the same access as Hydro contest code downloads', async () => {
        const app = setup(); await app.init();
        const h = app.route('contest_xcpcio_results_export');
        const grants = new Set([8n, 16n]);
        h.user.hasPerm = (perm: bigint) => grants.has(perm);
        h.user.hasPriv = () => false;
        await expect(h.prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
        grants.add(1n);
        await h.prepare('system', state.contest.docId);
        state.ended = true; state.locked = false;
        expect(h.canArchive()).toBe(true);
        grants.delete(16n);
        await expect(h.get('system', 'code')).rejects.toThrow('没有本场比赛代码下载权限');
        h.user.hasPriv = () => true;
        expect(h.canArchive()).toBe(true);
        state.ended = false;
        expect(h.canArchive()).toBe(false);
        h.user.own = () => true;
        expect(h.canArchive()).toBe(true);
        state.locked = true;
        expect(h.canArchive()).toBe(false);
        state.locked = false;
        grants.delete(8n);
        expect(h.canArchive()).toBe(false);
    });

    it('loads inline and file submissions using the contest and source version, reporting absent documents', async () => {
        const app = setup(); await app.init();
        const h = app.route('contest_xcpcio_results_export');
        h.user.hasPerm = () => true;
        h.user.own = () => true;
        h.limitRate = vi.fn();
        h.binary = (stream: Readable) => { h.zip = buffer(stream); };
        await h.prepare('system', state.contest.docId);
        const start = state.contest.beginAt.getTime() / 1000;
        const runs = [1, 2, 3, 4].map(i => record(start + i * 100, STATUS.STATUS_ACCEPTED, i));
        state.entries[0].journal = runs;
        const before = state.records;
        state.records = [
            { _id: runs[0].rid, pid: 100, lang: 'python3', code: 'print(1)' },
            { _id: runs[1].rid, pid: 100, lang: 'cc.cc17', files: { code: 'bucket/source#main.cpp' } },
            { _id: runs[2].rid, pid: 999, lang: 'cc.cc17', code: 'other problem' },
        ];
        vi.mocked(StorageModel.get).mockResolvedValueOnce(Readable.from([Buffer.from('int main() {}')]));
        const owner = { ...h.user, hasPriv: () => true };
        vi.mocked(UserModel.getById).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
        try {
            await h.get('system', 'code', 'all', 'current', 'all');
            const bytes = await h.zip;
            expect(h.limitRate).toHaveBeenCalledWith('contest_code', 60, 10);
            expect(RecordModel.getMulti).toHaveBeenCalledWith('system', expect.objectContaining({ contest: state.contest.docId,
                _id: { $in: runs.map(r => new ObjectId(r.rid)) } }), expect.objectContaining({ projection: expect.any(Object) }));
            expect(StorageModel.get).toHaveBeenCalledWith('submission/bucket/source');
            expect(h.response.type).toBe('application/zip');
            const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
            const entries = await zip.getEntries();
            const contents: string[] = [];
            for (const entry of entries) if (!entry.directory) contents.push(await entry.getData(new TextWriter()));
            await zip.close();
            expect(contents).toEqual(expect.arrayContaining(['print(1)', 'int main() {}', expect.stringContaining('缺失 2 份')]));
            expect(contents).not.toContain('other problem');
            // A previously authorized browser must stop before the next source read.
            const calls = vi.mocked(StorageModel.get).mock.calls.length;
            vi.mocked(UserModel.getById).mockResolvedValueOnce(owner)
                .mockResolvedValueOnce({ ...owner, hasPriv: () => false });
            await h.get('system', 'code', 'all', 'current', 'all');
            await expect(h.zip).rejects.toThrow('归档授权已结束');
            expect(vi.mocked(StorageModel.get).mock.calls).toHaveLength(calls);
        } finally { state.records = before; }
    });

    it('returns changed field names and rejects replaying a stale administrator edit', async () => {
        const app = setup(); await app.init();
        const panel = app.route('contest_xcpcio_control');
        const read = app.route('contest_xcpcio_control_data');
        for (const page of [panel, read]) {
            page.user.own = () => true; page.user.hasPriv = () => false;
            await page.prepare('system', state.contest.docId);
        }
        await read.get();
        const { versions: _versions, links, canVerdict } = read.response.body;
        // A contest owner can arrange its seats but cannot change domain-scoped jobs or system devices.
        expect(links).toMatchObject({ printers: null, judges: null, seats: '/d/system/contest/' + state.contest.docId + '/workstations' });
        expect(read.response.body).toMatchObject({manager:true,canGrant:false});
        expect(canVerdict).toBe(false);
        await panel.postBoard('system', JSON.stringify({ _versions, _reason: '赛前复核', unfreezePolicy: 'reviewed' }));
        await expect(panel.postBoard('system', JSON.stringify({ _versions, unfreezePolicy: 'judged' }))).rejects.toThrow('自动解封条件');
        await read.get();
        expect(read.response.body.board.unfreezePolicy).toBe('reviewed');
        const history = app.route('contest_xcpcio_control_history');
        history.user.own = () => true;
        await history.prepare('system', state.contest.docId);
        await history.get();
        expect(history.response.body.entries).toHaveLength(1);
        expect(history.response.body.entries[0]).toMatchObject({ uid: 10, reason: '赛前复核',
            changes: [{ label: '自动解封条件', before: '到时直接解封', after: '等待评测完成并解除所有暂缓公布' }] });
    });

    it('keeps results downloads, checks and operation history exclusive to contest managers', async () => {
        const app = setup(); await app.init();
        for (const id of ['results_export', 'control_checks', 'control_history']) {
            const page = app.route('contest_xcpcio_' + id);
            await expect(page.prepare('system', state.contest.docId)).rejects.toThrow('Forbidden');
            page.user._id = 0;
            await expect(page.prepare('system', state.contest.docId)).rejects.toThrow(/登录|login/);
        }
    });
});
