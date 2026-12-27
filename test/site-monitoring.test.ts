import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import { applyPresence } from '../lib/presence-routes';
import { applyBeat, presenceSnapshot } from '../lib/presence';
import { hasRearCamera, observationRetained, observationScope, observedTeam } from '../lib/presence-scope';
import { readCaptureCoverage } from '../lib/live/capture-coverage';
import { cameraPolicy, effective, signature } from '../lib/live/capture-policy';
import { applyCapture } from '../lib/live/capture-routes';
import { defaultCaptureSettings, newCaptureSecret } from '../lib/live/capture';
import * as recordingStore from '../lib/recording-store';
import { type SitePlan } from '../lib/contest-sites';
import { markDesk, type Job } from '../lib/workstations';
import { previewDatabase } from '../preview/resolver-memory-db';

const hydro = vi.hoisted(() => ({ get: vi.fn(), statuses: vi.fn(), users: vi.fn() }));
vi.mock('hydrooj', () => {
    class Handler {
        domain = { _id: 'school' };
        user = { _id: 31, own: () => false, hasPerm: () => false, hasPriv: () => true };
        request = { method: 'GET', query: {}, body: {}, headers: {}, ip: '192.0.2.9' };
        response = { addHeader: vi.fn() };
        args = {};
        limitRate = vi.fn();
        checkPriv() {}
        checkPerm() { throw Error('Forbidden'); }
        send = vi.fn();
        close = vi.fn();
    }
    return {
        Handler, ConnectionHandler: class extends Handler {}, ForbiddenError: class extends Error {},
        NotFoundError: class extends Error {}, ObjectId: class {}, Types: { Boolean: [Boolean] },
        param: () => () => {}, PERM: {}, PRIV: {}, RecordModel: {}, ProblemModel: {},
        ContestModel: { get: hydro.get, getMultiStatus: hydro.statuses }, UserModel: { getList: hydro.users },
    };
});
const tid = '65e120101234567890123456';
const key = 'school/' + tid;
const sites = (): SitePlan => ({
    _id: key, domain: 'school', tid, admins: [], onlineGroups: [], revision: 5,
    sites: [
        { id: 'main', name: '东校区', groups: [], admins: [31], sections: [
            { code: 'A', name: '第一机房', kind: 'onsite', policy: 'web', capacity: 2 },
            { code: 'B', name: '第二机房', kind: 'onsite', policy: 'cc', capacity: 3 },
        ] },
        { id: 'west', name: '西校区', groups: [], admins: [32], sections: [
            { code: 'A', name: '第一机房', kind: 'onsite', policy: 'agent', capacity: 2 },
        ] },
        { id: 'remote', name: '网络考点', groups: [], admins: [33], sections: [
            { code: 'R', name: '远程', kind: 'online', policy: 'cc', capacity: 2, rear: true },
        ] },
    ],
    assignments: [
        { uid: 2, siteId: 'main', section: 'A', kind: 'onsite', version: 2 },
        { uid: 3, siteId: 'main', section: 'B', kind: 'onsite', version: 2 },
        { uid: 4, siteId: 'west', section: 'A', kind: 'onsite', version: 2 },
        { uid: -5, members: [15, 16], siteId: 'remote', section: 'R', kind: 'online', version: 3 },
        { uid: 6, siteId: 'west', section: '', kind: 'onsite', version: 5 },
        { uid: 7, siteId: 'main', section: 'A', kind: 'onsite', version: 5, lease: 'pending' },
    ],
});

const dispose: (() => unknown)[] = [];
afterEach(async () => {
    for (const release of dispose.splice(0).reverse()) await release();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

async function fixture() {
    const plan = sites();
    const { db, tables } = previewDatabase();
    const base = db.collection.bind(db) as (name: string) => any;
    db.collection = ((name: string) => {
        const coll = base(name);
        coll.distinct = async (field: string, filter: object) =>
            [...new Set((await coll.find(filter).toArray()).map((r: any) => r[field]))];
        return coll;
    }) as typeof db.collection;
    const tdoc = { domainId: 'school', docId: tid, rule: 'ioi', title: '春季赛', allowTeam: true, owner: 30,
        beginAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 60000), hcbEntry: { mode: 'web', revision: 2 } } as unknown as Tdoc;
    hydro.get.mockResolvedValue(tdoc);
    const entries = plan.assignments.filter(a => !a.lease).map(a => ({ uid: a.uid, members: a.members, attend: 1, displayName: 'Team ' + a.uid }));
    hydro.statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => entries }) }));
    hydro.users.mockImplementation(async (_domain, ids) => Object.fromEntries(ids.map((uid: number) => [uid, { _id: uid, uname: 'Team ' + uid }])));
    const routes = new Map<string, new () => any>();
    const route = (name: string, _url: string, handler: new () => any) => routes.set(name, handler);
    const ctx = {
        db, on: vi.fn(), Route: route, Connection: route, i18n: { load: vi.fn() }, broadcast: vi.fn(),
        effect(start: () => () => void) { dispose.push(start()); },
    } as unknown as Context;
    applyPresence(ctx, { add: vi.fn() } as any);
    applyCapture(ctx, {
        contestBase: () => '/contest/' + tid, key: () => key, checkAdmin: async () => tdoc, stunPort: 0, codeBase: '/static',
        currentToken: async () => null, sameSecret: () => false, checkToken: async () => ({ tdoc, doc: { token: '' } }),
    });
    await base('hcb.sites').insertOne(plan);
    const seats = (uid: number, zone: string) => ({ uid, room: '机房', zone, host: '', ip: '', seat: zone + '-01' });
    await base('hcb.venues').insertMany([
        { _id: key, seats: [seats(2, 'A'), seats(3, 'B')] },
        { _id: key + '/site/west', seats: [seats(4, 'A')] },
    ]);
    const ccGrants = plan.assignments.filter(r => [3, -5].includes(r.uid)).map(r => ({
        _id: 'machine' + r.uid, ref: (r.uid === 3 ? 'a' : 'b').repeat(24), domain: 'school', tid, version: 2,
        siteId: r.siteId, section: r.section, siteVersion: r.version, uid: r.members?.[0] || r.uid, team: r.uid,
        lastSeen: new Date(), expires: new Date(Date.now() + 120000), ip: '192.0.2.' + Math.abs(r.uid), machine: 1,
    }));
    await base('hcb.cc.grants').insertMany(ccGrants);
    await base('hcb.machines').insertMany(ccGrants.map(g => ({
        _id: 'station' + g.team, key: g.team === 3 ? key : key + '/site/remote', device: g._id,
        team: g.team, uid: g.uid, revision: g.machine, siteVersion: g.siteVersion,
    })));
    const settings = { ...defaultCaptureSettings(), enabled: true };
    await base('xcpcio.live.capture.config').insertOne({ _id: key, settings });
    await base('xcpcio.live.capture').insertMany([
        { _id: 'cameraA', teamUid: 2, siteId: 'main', siteVersion: 2 },
        { _id: 'cameraAold', teamUid: 2, siteId: 'main', siteVersion: 1 },
        { _id: 'cameraB', teamUid: null, recordingTeam: 4, siteId: 'west', siteVersion: 2 },
        { _id: 'cameraR', teamUid: null, ccRearTeam: -5, siteId: 'remote', siteVersion: 3 },
        { _id: 'unknown', teamUid: null },
    ].map(row => ({ ...row, contestKey: key, lastSeen: new Date(), secret: 'staff-only', connection: 'active',
        streams: ['screen', 'webcam'], seat: 'A-01', name: 'untrusted-label' })));
    const make = (routeName: string, uid: number, jobs?: Job[], siteIds?: string[]) => {
        const h = new (routes.get('contest_xcpcio_' + routeName)!);
        h.user._id = uid;
        h.user.own = () => uid === 30;
        if (jobs) markDesk(h, tid, jobs, 'receipt', async () => true, siteIds);
        return h;
    };
    return { ctx, tdoc, make, plan, base, tables };
}

describe('按考点管理机位、监考、录像', () => {
    it('isolates campuses even with equal seat labels, private IPs and stale role grants', () => {
        const plan = sites();
        const read = (ids: string[], selected?: string) => observationScope(plan, { contest: false, siteIds: ids }, true, ids, selected);
        expect(read(['main']).uids).toEqual([2, 3]);
        expect(read(['main', 'west'], 'west').uids).toEqual([4]);
        expect(() => read(['main'], 'west')).toThrow('监考权限');
        expect(() => observationScope(plan, { contest: false, siteIds: [] }, true, ['west'], undefined)).toThrow('监考权限');
        expect(observationScope(plan, { contest: false, siteIds: [] }, true, undefined, undefined).uids).toEqual([2, 3]);
        expect(observationRetained(read(['main', 'west']), read(['main']))).toBe(false);
        expect(observedTeam(read(['remote']), { ccRearTeam: -5, siteId: 'remote', siteVersion: 3 })?.uid).toBe(-5);
        expect(observedTeam(read(['remote']), { ccRearTeam: -5 })).toBeUndefined();
        expect(observedTeam(read(['main']), { ccRearTeam: 3, siteId: 'main', siteVersion: 2 })).toBeUndefined();
        expect(hasRearCamera({} as Tdoc, plan)).toBe(true);
        const beat = (uid: number, siteId: string) => ({ uid, member: uid, contest: key, ip: '10.0.0.1', ua: 'Web', siteId, siteVersion: 1 });
        const east = applyBeat(null, beat(2, 'main'), new Date())!;
        const west = applyBeat(null, beat(4, 'west'), new Date())!;
        const moved = applyBeat(east, { ...beat(2, 'west'), ip: '10.0.0.2' }, new Date())!;
        expect(moved.ips.map(r => r.ip)).toEqual(['10.0.0.2']);
        const view = presenceSnapshot([east, west].map(({ siteId, uid }) => ({ uid, siteId, seat: 'A-01', mapped: [],
            members: [], capture: null, name: '队' + uid })), [east, west], { beginAt: new Date(), endAt: new Date(Date.now() + 3000) }, Date.now());
        expect(view.alerts).toEqual([]);
    });

    it('drops a former member’s Web heartbeat even while Hydro membership is cached', async () => {
        const { make, tables } = await fixture();
        const row = tables.get('hcb.sites')!.get(key)!.assignments.find((r: { uid: number }) => r.uid === -5);
        Object.assign(row, { kind: 'onsite', siteId: 'main', section: 'A' });
        const beat = async () => {
            const h = make('presence_beat', 15);
            await h.post('school', tid);
            return h.response.body.ok;
        };
        expect(await beat()).toBe(true);
        row.members = [16];
        expect(await beat()).toBe(false);
    });

    it('merges Web and CC beats, isolates cached responses and scopes CC reviews by version', async () => {
        const { make, tables } = await fixture();
        for (const uid of [2, 3, 4, 6, 15]) {
            const h = make('presence_beat', uid);
            await h.post('school', tid);
            expect(h.response.body.ok).toBe([2, 4].includes(uid));
        }
        const read = async (uid: number, siteId?: string) => {
            const h = make('presence_data', uid);
            h.request.query = { siteId };
            await h.prepare('school', tid);
            await h.get();
            return h.response.body;
        };
        const all = await read(30);
        expect(all.reports.map((r: any) => r.uid).sort()).toEqual([-5, 3]);
        expect(all.unverified).toBe(0);
        const east = await read(31);
        expect(east.total).toBe(2);
        expect(east.counts.online).toBe(2);
        expect(east.reports).toMatchObject([{ uid: 3 }]);
        expect(JSON.stringify(east)).toContain('东校区 · A-01');
        expect(JSON.stringify(east)).not.toMatch(/西校区|网络考点|Team 4|Team -5/);
        expect((await read(32)).total).toBe(1);
        await expect(read(31, 'remote')).rejects.toThrow('监考权限');
        const review = async (ref: string) => {
            const h = make('presence_data', 31, ['presence'], ['main']);
            h.request.method = 'POST';
            h.request.body = { action: 'review', siteId: 'main', ref, done: true, previous: 0, text: '核对完成' };
            await h.prepare('school', tid);
            await h.post();
            return h.response.body;
        };
        await expect(review('b'.repeat(24))).rejects.toThrow('处理权限');
        expect(await review('a'.repeat(24))).toEqual({ ok: true });
        expect((await read(31)).reports[0].review.done).toBe(true);
        tables.get('hcb.cc.grants')!.get('machine3')!.siteVersion = 1;
        await expect(review('a'.repeat(24))).rejects.toThrow('处理权限');
    });

    it('counts every admitted team once, including an absent device, in both local monitoring endpoints', async () => {
        const { make, tables, base } = await fixture();
        const devices = tables.get('xcpcio.live.capture')!;
        await base('xcpcio.live.capture').insertOne({ ...devices.get('cameraA'), _id: 'duplicate' });
        const read = async (watch: boolean, since = '') => {
            const h = watch ? make('live_capture_data', 31, ['watch'], ['main']) : make('presence_data', 31);
            h.request.query = watch ? { view: 'watch', since } : {};
            await h.prepare('school', tid);
            await h.get();
            return h.response.body;
        };
        const before = await read(true);
        expect(before.coverage).toMatchObject({ total: 2, online: 1, missing: [
            { uid: 3, siteId: 'main', connected: false, missing: ['screen', 'webcam'] },
        ] });
        expect(JSON.stringify(before.coverage)).not.toMatch(/remote|west|staff-only|machine3|cameraA/);
        const presence = await read(false);
        expect(presence.coverage).toEqual(before.coverage);
        expect(presence.alerts.filter((r: any) => r.kind === 'noCapture')).toMatchObject([
            { uid: 3, text: expect.stringContaining('主裁') },
        ]);
        expect(await read(true, before.revision)).toEqual({ unchanged: true, revision: before.revision });
        // Only the requirements changed. A feed-only revision would hide this.
        tables.get('xcpcio.live.capture.config')!.get(key)!.settings.webcam = false;
        const after = await read(true, before.revision);
        expect(after.coverage.missing[0].missing).toEqual(['screen']);
        expect(after.revision).not.toBe(before.revision);
    });

    it('requires current CC channels and consent, rejects stalled or stale feeds, and clears recovered alerts', async () => {
        const { ctx, tdoc, tables, base } = await fixture();
        const now = Date.now();
        const read = async () => (await readCaptureCoverage(ctx, tdoc, now)).teams.find(t => t.uid === -5);
        const settings = tables.get('xcpcio.live.capture.config')!.get(key)!.settings;
        settings.webcam = false;
        const consent = signature(cameraPolicy(tdoc, effective(settings, tdoc), true));
        const cameras = base('hcb.cc.cameras');
        const rear = tables.get('xcpcio.live.capture')!.get('cameraR')!;
        await base('xcpcio.live.capture').insertOne({ ...rear, _id: 'mainR', ccRearTeam: undefined, teamUid: -5 });
        expect((await read())?.missing).toEqual(['screen', 'rear']);
        for (const slot of ['main', 'rear']) await cameras.insertOne({
            _id: 'machine-5/' + slot, team: -5, grant: 'machine-5', contest: key, slot, consent, channel: 'valid',
            device: slot === 'main' ? 'mainR' : 'cameraR', streams: ['screen', 'webcam'],
            readyAt: new Date(now), expires: new Date(now + 50_000),
        });
        expect(await read()).toMatchObject({ required: ['screen', 'rear'], missing: [] });
        const back = tables.get('hcb.cc.cameras')!.get('machine-5/rear')!;
        back.health = { webcam: 'stalled' };
        expect((await read())?.missing).toEqual(['rear']);
        back.health.webcam = 'sending';
        expect((await read())?.missing).toEqual([]);
        back.readyAt = new Date(now - 30_001);
        expect((await read())?.missing).toEqual(['rear']);
        back.readyAt = new Date(now);
        tables.get('hcb.cc.grants')!.get('machine-5')!.siteVersion--;
        expect((await read())?.missing).toEqual(['screen', 'rear']);
        tables.get('hcb.cc.grants')!.get('machine-5')!.siteVersion++;
        settings.webcam = true;
        expect((await read())?.missing).toEqual(['screen', 'webcam', 'rear']);
    });

    it('excludes previews, stale assignments, withdrawn teams and deadlines, and respects capture switches', async () => {
        const { ctx, tdoc, tables } = await fixture();
        const now = Date.now();
        const read = (at = now) => readCaptureCoverage(ctx, tdoc, at);
        expect((await read(+tdoc.beginAt - 1)).total).toBe(0);
        expect((await read(+tdoc.endAt)).total).toBe(0);
        const assignments = tables.get('hcb.sites')!.get(key)!.assignments;
        assignments.find((r: any) => r.uid === 3).entered = true;
        assignments.find((r: any) => r.uid === 2).version++;
        tables.get('hcb.machines')!.clear();
        hydro.statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => [
            { uid: 2, attend: 1 }, { uid: 3, attend: 1 }, { uid: 4, attend: 0 },
            { uid: -5, attend: 1 }, { uid: 6, attend: 1 }, { uid: 7, attend: 1 },
        ] }) }));
        expect(await read()).toMatchObject({ total: 1, online: 0, missing: [{ uid: 3 }] });
        tables.get('xcpcio.live.capture.config')!.get(key)!.settings.enabled = false;
        expect((await read()).total).toBe(0);
        tables.get('xcpcio.live.capture.config')!.get(key)!.settings.enabled = true;
        hydro.statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => [
            { uid: 3, attend: 1, endAt: new Date(now) },
        ] }) }));
        expect((await read()).total).toBe(0);
    });

    it('uses the individual clock and current machine epoch for contests without a site plan', async () => {
        const { ctx, tdoc, tables, base } = await fixture();
        const now = Date.now();
        tables.get('hcb.sites')!.delete(key);
        Object.assign(tdoc, { duration: 1, hcbEntry: { mode: 'web', revision: 7, epoch: 7 } });
        hydro.statuses.mockImplementation(() => ({ project: () => ({ toArray: async () => [
            { uid: 2, attend: 1, startAt: new Date(now - 50_000) },
            { uid: 3, attend: 1, startAt: new Date(now - 3_600_000) },
            { uid: 4, attend: 1 }, { uid: 5, attend: 1 },
        ] }) }));
        for (const uid of [4, 5]) await base('hcb.machines').insertOne({
            _id: key + '/' + uid, key, uid, team: uid, device: 'current', revision: 1, epoch: uid === 4 ? 7 : 6,
        });
        const read = () => readCaptureCoverage(ctx, tdoc, now);
        expect(await read()).toMatchObject({ total: 2, online: 0, missing: [{ uid: 2 }, { uid: 4 }] });
        const devices = tables.get('xcpcio.live.capture')!;
        await base('xcpcio.live.capture').insertOne({ _id: 'web', contestKey: key, recordingTeam: 2, streams: ['screen', 'webcam'],
            lastSeen: new Date(now), connection: 'active' });
        expect((await read()).online).toBe(1);
        devices.get('web')!.lastSeen = new Date(now - 45_000);
        expect((await read()).online).toBe(0);
        Object.assign(tdoc, { xcpcioProfile: { features: { capture: false } } });
        expect((await read()).total).toBe(0);
    });

    it('filters the watch catalogue and blocks direct subscriptions, including after a grant is revoked', async () => {
        const { make, tables } = await fixture();
        const list = async (uid: number, siteId: string, view = 'watch') => {
            const h = make('live_capture_data', uid, ['watch'], [siteId]);
            h.request.query = { siteId, view };
            await h.prepare('school', tid);
            await h.get();
            return h.response.body;
        };
        const feeds = await list(31, 'main');
        expect(feeds.devices.map((d: any) => d.id)).toEqual(['cameraA']);
        expect(JSON.stringify(feeds)).not.toMatch(/secret|untrusted-label/);
        expect((await list(32, 'west')).devices.map((d: any) => d.id)).toEqual(['cameraB']);
        expect((await list(33, 'remote')).devices[0].name).toContain('后置机位');
        await expect(list(31, 'main', 'settings')).rejects.toThrow('比赛管理员');
        const viewer = make('live_capture_staff_ws', 31, ['watch'], ['main']);
        await viewer.prepare('school', tid);
        dispose.push(() => viewer.cleanup());
        const watch = (device: string) => viewer.message({ type: 'watch', device, stream: 'screen', sdp: 'offer', session: device });
        await watch('cameraB');
        expect(viewer.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', session: 'cameraB' }));
        viewer.send.mockClear();
        await watch('cameraA');
        expect(viewer.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
        tables.get('hcb.sites')!.get(key)!.sites[0].admins = [];
        await viewer.message({ type: 'watch', device: 'cameraA', stream: 'screen', sdp: 'offer', session: 'revoked' });
        expect(viewer.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', session: 'revoked' }));
    });

    it('rechecks direct capture links on the page and socket when a team moves to CC', async () => {
        const { make, base, tables } = await fixture();
        const id = '0'.repeat(24), secret = newCaptureSecret();
        await base('xcpcio.live.capture').insertOne({ _id: id, contestKey: key, secret, teamUid: 2, seat: 'A-01', name: '机位' });
        const page = make('live_capture_page', 2);
        await page.get('school', tid, id, secret);
        expect(page.response.template).toBe('xcpcio_live_capture_device.html');
        Object.assign(tables.get('hcb.sites')!.get(key)!.assignments[0], { section: 'B', version: 3 });
        await expect(make('live_capture_page', 2).get('school', tid, id, secret)).rejects.toThrow('CC');
        await expect(make('live_capture_device_ws', 2).prepare('school', tid, id, secret)).rejects.toThrow('CC');
    });

    it('limits replay pagination, scoped integrity and raw media reads to the same authorized teams', async () => {
        const { tdoc, make, base } = await fixture();
        await base('xcpcio.recording.segments').insertMany([
            { _id: 'east', teamUid: 2, siteId: 'main' },
            { _id: 'west', teamUid: 4, siteId: 'west' },
            { _id: 'moved', teamUid: 2, siteId: 'west' },
            { _id: 'legacy', teamUid: 2 },
        ].map(row => ({ ...row, contestKey: key, kind: 'archive', stream: 'screen', bytes: 17, path: 'private',
            startAt: +tdoc.beginAt, endAt: +tdoc.endAt, createdAt: +tdoc.beginAt })));
        const read = async (view: string, teamUid?: number) => {
            const h = make('recordings_data', 31, ['replay'], ['main']);
            h.args = h.request.query = { view, teamUid };
            await h.prepare('school', tid);
            await h.get();
            return h.response.body;
        };
        const result = await read('replay');
        expect(result.teamUids).toEqual([2]);
        expect(result.segments.map((s: any) => s.id)).toEqual(['east']);
        await expect(read('replay', 4)).rejects.toThrow('无权');
        await expect(read('settings')).rejects.toThrow('本考点');
        tdoc.endAt = new Date();
        const report = await read('integrity');
        expect(report.integrity.map((r: any) => r.teamUid)).toEqual([2]);
        const serve = vi.spyOn(recordingStore, 'serveRecordingMedia').mockResolvedValue(undefined);
        const media = make('recording_media', 31, ['replay'], ['main']);
        await media.prepare('school', tid);
        await expect(media.get('school', 'west')).rejects.toThrow('找不到');
        await expect(media.get('school', 'moved')).rejects.toThrow('找不到');
        await expect(media.get('school', 'legacy')).rejects.toThrow('找不到');
        await media.get('school', 'east');
        expect(serve).toHaveBeenCalledTimes(1);
        const manager = make('recording_media', 30, ['replay']);
        await manager.prepare('school', tid);
        await manager.get('school', 'legacy');
        expect(serve).toHaveBeenCalledTimes(2);
    });

    it('keeps pre-partition and other-site segments out of newly assembled clips', async () => {
        const { ctx, base } = await fixture();
        const store = new recordingStore.RecordingStore(ctx);
        const segment = { contestKey: key, teamUid: 2, kind: 'clip' as const, device: 'cameraA', stream: 'screen' as const,
            startAt: 10, endAt: 20 };
        const origins = [{}, { siteId: 'main', siteVersion: 2 }, { siteId: 'west', siteVersion: 2 }, { siteId: 'main', siteVersion: 1 }];
        const segments = origins.map(origin => ({ ...segment, ...origin, _id: recordingStore.segmentId({ ...segment, ...origin }) }));
        expect(new Set(segments.map(s => s._id)).size).toBe(origins.length);
        await base('xcpcio.recording.segments').insertMany(segments);
        const clip: recordingStore.Clip = {
            _id: 'local', contestKey: key, siteId: 'main', siteVersion: 2, teamUid: 2, rid: 'record', pid: 1, status: 1,
            firstSolve: false, priority: 1, state: 'requested', windowStart: 10, windowEnd: 20, submittedAt: 15, judgedAt: 17,
            device: 'cameraA', requestedAt: 17, streams: { screen: { segments: [], missing: [] } },
        };
        await store.clips.insertOne(clip);
        await store.finishClip(clip, 'offline');
        expect((await store.clips.findOne({ _id: 'local' })).streams.screen.segments).toEqual([segments[1]._id]);
    });
});
