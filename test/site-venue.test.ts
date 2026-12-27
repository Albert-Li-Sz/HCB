import { describe, expect, it, vi } from 'vitest';
import type { Context, Handler, Tdoc } from 'hydrooj';
import type { SitePlan } from '../lib/contest-sites';
import { siteEntry } from '../lib/site-store';
import { assignedSeats, venueAccounts, visibleSeats } from '../lib/venue-sites';
import { applyVenue, currentMachine, ownsMachine } from '../lib/venue-routes';
import { editSeats, emptyVenue, importSeats } from '../lib/workstations';
import { previewDatabase } from '../preview/resolver-memory-db';

vi.mock('hydrooj', () => ({
    Handler: class {}, ObjectId: class {}, ForbiddenError: class extends Error {},
    ContestModel: {
        get: async () => contest,
        getMultiStatus: () => ({ project: () => ({ toArray: async () => [{ uid: -10, members: [90, 91], attend: 1 }] }) }),
    }, PERM: {}, PRIV: {}, UserModel: { getList: async () => ({}) }, RecordModel: {}, NotFoundError: class extends Error {},
}));

const domain = 'school';
const tid = '602221234567890abcdef001';
const base = domain + '/' + tid;
const contest = { domainId: domain, docId: tid, allowTeam: true, rule: 'ioi' } as unknown as Tdoc;
const plan = (): SitePlan => ({
    _id: base, tid, domain, admins: [], onlineGroups: [], revision: 5,
    sites: [
        { id: 'main', name: '东校区', admins: [82], groups: [], sections: [
            { code: 'A', name: '一号机房', kind: 'onsite', policy: 'web', capacity: 10 },
            { code: 'B', name: '二号机房', kind: 'onsite', policy: 'cc', capacity: 10 },
            { code: 'R', name: '远程', kind: 'online', policy: 'cc', capacity: 20 },
        ] },
        { id: 'west', name: '西校区', admins: [], groups: [], sections: [
            { code: 'A', name: '一号机房', kind: 'onsite', policy: 'agent', capacity: 8 },
        ] },
    ],
    assignments: [
        { uid: -10, members: [90, 91], siteId: 'main', section: 'A', kind: 'onsite', version: 3 },
        { uid: 92, siteId: 'main', section: 'B', kind: 'onsite', version: 3 },
        { uid: 93, siteId: 'main', section: 'R', kind: 'online', version: 4 },
        { uid: 94, siteId: 'west', section: 'A', kind: 'onsite', version: 5 },
        { uid: 95, siteId: 'main', section: '', kind: 'onsite', version: 5 },
        { uid: 96, siteId: 'main', section: 'A', kind: 'onsite', version: 5, lease: 'pending' },
    ],
});

describe('physical desks under contest sites', () => {
    const p = plan();
    const east = venueAccounts(p, p.sites[0]);
    const west = venueAccounts(p, p.sites[1]);
    const table = (rows: string) => ({ policy: 'manual' as const, seats: importSeats(rows) });
    it('keeps the original key, isolates two A-01s and stores the virtual team identity', () => {
        expect(emptyVenue(domain, tid, 'main')).toEqual(emptyVenue(domain, tid));
        expect(emptyVenue(domain, tid, 'west')).toMatchObject({ _id: base + '/site/west', siteId: 'west' });
        expect(assignedSeats(table('91,一号机房,,A-01'), east)[0]).toMatchObject({ team: -10, zone: 'A', siteVersion: 3 });
        expect(assignedSeats(table('94,一号机房,,A-01'), west)[0]).toMatchObject({ team: 94, zone: 'A', siteVersion: 5 });
        expect(() => assignedSeats(table('90,一号机房,,A-01\n91,一号机房,,A-02'), east)).toThrow(/只能分配一个/);
        expect(() => assignedSeats(table('90,二号机房,,B-01'), east)).toThrow(/A 区/);
        expect(() => assignedSeats(table('90,一号机房,B,A-01'), east)).toThrow(/A 区/);
    });
    it('rejects remote, unassigned, pending and other-site operators in the same bulk import', () => {
        for (const uid of [93, 94, 95, 96, 97]) {
            expect(() => assignedSeats(table('90,一号机房,,A-01\n' + uid + ',一号机房,,A-02'), east)).toThrow(/未分配/);
        }
        expect(assignedSeats(table('92,二号机房,,B-01'), east)[0].team).toBe(92);
        expect(() => assignedSeats(table('92,二号机房,,B-01,192.0.2.1,,ip'), east)).toThrow(/CC/);
        const legacy = table('92,二号机房,,B-01,192.0.2.1,,ip');
        expect(assignedSeats(legacy, undefined)).toBe(legacy.seats);
    });
    it('drops stale personal data immediately after an allocation is replaced', () => {
        const seats = assignedSeats(table('90,一号机房,,A-01,192.0.2.1'), east);
        const doc = { ...emptyVenue(domain, tid), seats };
        expect(visibleSeats(doc, west).seats).toEqual([]);
        const changed = plan();
        changed.assignments[0].version++;
        expect(visibleSeats(doc, venueAccounts(changed, changed.sites[0])).seats).toEqual([]);
        expect(visibleSeats(doc, east).seats).toEqual(seats);
    });
    it('applies the IP policy only to web seats when a mixed roster omits login methods', () => {
        const upload = (rows: string) => editSeats(emptyVenue(domain, tid),
            { action: 'venue', policy: 'ip', seats: rows }, seats => assignedSeats({ seats }, east));
        const mixed = upload('91,一号机房,,A-01,192.0.2.1\n92,二号机房,,B-01');
        expect(mixed.seats[0].login || mixed.policy).toBe('ip');
        expect(mixed.seats[1]).toMatchObject({ team: 92, siteVersion: 3, login: 'manual', ip: '' });
        expect(() => upload('91,一号机房,,A-01\n92,二号机房,,B-01')).toThrow(/唯一 IP/);
    });
});

describe('machine assignment under contest sites', () => {
    const actor = (uid: number) => ({
        user: { _id: uid }, request: { ip: '192.0.2.31', query: { siteId: 'west' } }, session: {},
    } as unknown as Handler);
    async function setup() {
        const { db } = previewDatabase();
        const on = vi.fn(), Route = vi.fn();
        const ctx = { db, i18n: { load: vi.fn() }, on, Route } as unknown as Context;
        const { bind } = applyVenue(ctx);
        await db.collection('hcb.sites').insertOne(plan());
        const create = async (h: unknown) => {
            for (const [name, run] of on.mock.calls) if (name === 'handler/create') await run(h);
        };
        return { ctx, bind, create, Route };
    }
    it('keeps global roles editable only by contest staff when the first site no longer exists', async () => {
        const { ctx, Route } = await setup();
        const west = { ...plan().sites[1], admins: [82] };
        await ctx.db.collection('hcb.sites').updateOne({ _id: base }, { $set: { sites: [west] } });
        await ctx.db.collection('hcb.venues').insertOne({ ...emptyVenue(domain, tid), revision: 7,
            staff: [{ uid: 100, jobs: ['presence'] }] });
        const open = async (admin: boolean) => {
            const VenueHandler = Route.mock.calls.find(([name]) => name === 'hcb_venue_data')![2];
            const h = Object.assign(new VenueHandler(), {
                checkPriv: () => {}, domain: { _id: domain }, user: { _id: 82, own: () => admin },
                request: { method: 'get', headers: {}, params: { tid }, path: '/contest/' + tid + '/workstations/data' },
                response: { addHeader: () => {} },
            });
            await h.prepare();
            await h.get();
            return h.response.body;
        };
        const local = await open(false);
        expect(local).toMatchObject({ siteId: 'west', revision: 0, canGrant: false });
        expect(local).not.toHaveProperty('staff');
        expect(local).not.toHaveProperty('staffRevision');
        expect(await open(true)).toMatchObject({ siteId: 'west', revision: 0, staffRevision: 7,
            staff: [{ uid: 100, jobs: ['presence'] }] });
    });
    it('skips machine ownership only for the authenticated read-only preview of this contest and user', async () => {
        const { ctx, create } = await setup();
        const preview = (target: string, uid: number) => ({
            context: {}, request: { headers: {}, path: '/contest/' + tid + '/problems', method: 'get', ip: '192.0.2.31' },
            domain: { _id: domain }, session: {}, user: { _id: 90, own: () => false, hasPerm: () => false },
            xcpcioPerspective: { tid: target, uid },
        });
        await create(preview(tid, 90));
        expect(await currentMachine(ctx, contest, -10)).toBeNull();
        await create(preview(tid, 91));
        expect(await currentMachine(ctx, contest, -10)).toMatchObject({ uid: 90 });
        await ctx.db.collection('hcb.machines').deleteMany({ key: base });
        await create(preview('602221234567890abcdef002', 90));
        expect(await currentMachine(ctx, contest, -10)).toMatchObject({ uid: 90 });
    });
    it('ignores a client-specified site and never binds a CC or pending team on the web', async () => {
        const { ctx, bind } = await setup();
        const h = actor(90);
        const web = (await siteEntry(ctx, contest, -10))!;
        const machine = await bind(h, contest, -10, undefined, undefined, web);
        expect(machine).toMatchObject({ key: base, _id: base + '/-10', siteVersion: 3, uid: 90 });
        expect(await ownsMachine(ctx, h, contest, -10)).toBe(true);
        for (const uid of [92, 93, 95, 96, 97]) {
            const site = await siteEntry(ctx, contest, uid);
            await expect(bind(actor(uid), contest, uid, undefined, undefined, site || undefined)).rejects.toThrow(/分区/);
            expect(await ownsMachine(ctx, actor(uid), contest, uid)).toBe(false);
        }
        await expect(bind(h, contest, -10, 0, 'cc-device', web)).rejects.toThrow(/分区/);
        const localCC = (await siteEntry(ctx, contest, 92))!;
        expect((await bind(actor(92), contest, 92, 0, 'cc-device', localCC)).device).toBe('cc-device');
    });
    it('invalidates a previous machine on reassignment, even at the same site', async () => {
        const { ctx, bind } = await setup();
        const h = actor(94);
        const original = (await siteEntry(ctx, contest, 94))!;
        const old = await bind(h, contest, 94, undefined, undefined, original);
        expect(old.key).toBe(base + '/site/west');
        expect((await currentMachine(ctx, contest, 94))?.device).toBe(old.device);
        const updated = plan();
        updated.assignments[3].version = ++updated.revision;
        await ctx.db.collection('hcb.sites').updateOne({ _id: base }, { $set: { assignments: updated.assignments } });
        expect(await currentMachine(ctx, contest, 94)).toBeNull();
        await expect(bind(h, contest, 94, 1, undefined, original)).rejects.toThrow(/分区/);
        const next = (await siteEntry(ctx, contest, 94))!;
        expect((await bind(actor(94), contest, 94, undefined, undefined, next)).siteVersion).toBe(6);
        expect(await ownsMachine(ctx, h, contest, 94)).toBe(false);
    });
});
