import { describe, expect, it } from 'vitest';
import { defaultBalloonSettings, firstBalloons, reconcile, ticketsForSite } from '../lib/balloons';
import type { SitePlan } from '../lib/contest-sites';
import { checkPrintRooms, printCoverage, sitePrintRoutes } from '../lib/print-coverage';
import { normalizePrinterPreference, ONLINE_MS, matchesSeatPrefix, seatOf, serverTakes, useSeatZone } from '../lib/print';
import { serviceFilters, serviceSite, siteStationKey } from '../lib/print-sites';
import { deliverySites, loadBoardProfiles, loadPrintSeats, loadSeats } from '../lib/teams';
import { previewDatabase } from '../preview/resolver-memory-db';

const contest = { domainId: 'trial', docId: 'one' };
const plan: SitePlan = {
    _id: 'trial/one', domain: 'trial', tid: 'one', revision: 4, admins: [], onlineGroups: [],
    sites: [
        { id: 'main', name: '东校区', admins: [71], groups: [], sections: [
            { code: 'A', name: '一机房', kind: 'onsite', policy: 'agent', capacity: 30 },
            { code: 'R', name: '远程', kind: 'online', policy: 'cc', capacity: 100 },
        ] },
        { id: 'west', name: '西校区', admins: [72], groups: [], sections: [
            { code: 'A', name: '西一机房', kind: 'onsite', policy: 'cc', capacity: 24 },
        ] },
    ],
    assignments: [
        { uid: -40, members: [10, 11], siteId: 'main', section: 'A', version: 1, kind: 'onsite' },
        { uid: 20, siteId: 'west', section: 'A', version: 2, kind: 'onsite' },
        { uid: 30, siteId: 'main', section: 'R', version: 3, kind: 'online' },
        { uid: 40, siteId: 'main', section: '', version: 4, kind: 'onsite' },
        { uid: 50, siteId: 'main', section: 'A', version: 5, kind: 'onsite', lease: 'pending' },
    ],
};

describe('多考点现场配送', () => {
    it('在队员、榜单、打印回执和队名上区分同号座位，忽略旧分区和旧账号座位', async () => {
        const { db } = previewDatabase();
        await db.collection('hcb.sites').insertOne(plan);
        await db.collection('hcb.venues').insertMany([
            { _id: 'trial/one', seats: [{ uid: 10, team: -40, zone: 'A', seat: 'A-01' }, { uid: 20, seat: 'A-39' }],
                labPublished: true, lab: { published: { teams: [{ uid: 10, team: -40, seat: 'A-01', school: '东校', name: '星火' }] } } },
            { _id: 'trial/one/site/west', seats: [{ uid: 20, seat: 'A-01' }, { uid: 20, seat: 'B-01' }, { uid: 10, team: -40, seat: 'A-88' }] },
        ] as never);
        const ids = [10, 11, -40, 20, 30, 40, 50];
        await db.collection('user').insertMany(ids.filter(id => id > 0).map(_id => ({ _id, seat: '旧座位' })) as never);
        await db.collection('vuser').insertOne({ _id: -40, seat: '旧队座位' } as never);
        const { seats, labels } = await loadPrintSeats(db, ids, contest);
        expect(seats.get(-40)).toBe('东校区 · A-01');
        expect(seats.get(20)).toBe('西校区 · A-01');
        expect(seats.locations?.get(11)).toMatchObject({ seat: 'A-01', team: -40, siteId: 'main', published: true });
        expect(labels.get(11)).toEqual({ school: '东校', name: '星火' });
        expect(labels.get(20)).toBeUndefined();
        const board = await loadBoardProfiles(db, ids, contest);
        expect(board.get(-40)?.location).toBe(seats.get(10));
        expect(board.get(20)?.location).toBe(seats.get(20));
        for (const uid of [30, 40, 50]) {
            expect(seatOf(seats, uid, [10])).toBe('');
            expect(board.get(uid)?.location).toBeUndefined();
        }
        expect([...await loadSeats(db, [11], contest)]).toEqual([[11, '东校区 · A-01']]);
        expect([...await loadSeats(db, [20], contest, Promise.resolve({ seats: [{ uid: 20, seat: 'A-39' }] }))])
            .toEqual([[20, '西校区 · A-01']]);
    });

    it('队伍转回原分区时旧机位和旧名单不会重新生效', async () => {
        const { db } = previewDatabase();
        await db.collection('hcb.sites').insertOne(plan);
        await db.collection('hcb.venues').insertOne({
            _id: 'trial/one', labPublished: true,
            seats: [{ uid: 10, team: -40, seat: 'A-01', siteVersion: 1 }],
            lab: { published: { teams: [{ uid: 10, team: -40, seat: 'A-01', name: '旧队名', siteVersion: 1 }] } },
        } as never);
        const revised = { ...plan, assignments: plan.assignments.map(r => ({ ...r, version: r.version + 5 })) };
        const { labels, seats } = await loadPrintSeats(db, [10, -40], contest, revised);
        expect(seats.size).toBe(0);
        expect(labels.size).toBe(0);
        expect(seats.locations?.get(10)).toMatchObject({ section: 'A', version: 6 });
        await db.collection('hcb.venues').updateOne({ _id: 'trial/one' }, {
            $set: { seats: [{ uid: 10, team: -40, seat: 'A-01', siteVersion: 6 }] },
        } as never);
        const sameSeat = await loadPrintSeats(db, [10, -40], contest, revised);
        expect(sameSeat.seats.get(10)).toBe('东校区 · A-01');
        expect(sameSeat.labels.size).toBe(0);
    });

    it('按考点授权并分别限制文档的个人账号和气球的团队 UID', () => {
        const west = { contest: false, siteIds: ['west'] };
        expect(serviceSite(plan, west, undefined, false).id).toBe('west');
        expect(() => serviceSite(plan, west, 'main', true)).toThrow('未授权');
        expect(() => serviceSite(plan, { contest: false, siteIds: [] }, 'west', true)).toThrow('未授权');
        expect(() => serviceSite(plan, { contest: false, siteIds: [] }, 'main', false)).toThrow('无权');
        expect(serviceSite(plan, { contest: true, siteIds: [] }, undefined, false, true).id).toBe('');
        expect(serviceFilters(plan, 'main')).toEqual({ documents: { owner: { $in: [-40, 10, 11] } }, receipts: { uid: { $in: [-40] } } });
        expect(serviceFilters(plan, 'missing')).toEqual({ documents: { owner: { $in: [] } }, receipts: { uid: { $in: [] } } });
        expect(serviceFilters(null)).toEqual({ documents: {}, receipts: {} });
    });

    it('跨考点相同座位前缀及旧的全场通配工作站均不能代收', () => {
        const east = { id: 'east', contests: [plan._id], seatPrefixes: ['A'] };
        const west = { id: 'west', contests: [siteStationKey(plan._id, 'west')], seatPrefixes: ['A'] };
        const old = { id: 'legacy', contests: [], seatPrefixes: ['*'] };
        const request = { contest: plan._id, seat: 'A-01', scoped: true, labPublished: true };
        expect(serverTakes(east, request, [west, old])).toBe(true);
        expect(serverTakes(west, request, [east])).toBe(false);
        expect(serverTakes(old, request, [east])).toBe(false);
        expect(serverTakes({ ...east, seatPrefixes: [] }, request, [west, old])).toBe(true);
        const seat = { ...deliverySites(plan)!.get(20)!, section: 'AA', seat: 'AA-01' };
        expect(matchesSeatPrefix(seat.seat, ['A'], useSeatZone(seat))).toBe(false);
        expect(matchesSeatPrefix(seat.seat, ['AA'], useSeatZone(seat))).toBe(true);
    });

    it('线上先解仍影响全场一血，现场 CC 小票按本站设置，未分区和未确认的报名都不派单', () => {
        const local = deliverySites(plan)!;
        const tickets = { ...defaultBalloonSettings().tickets, enabled: true };
        const overrides = [{ siteId: 'main', tickets: { ...tickets, enabled: false } }, { siteId: 'west', tickets }];
        const rows = [30, 20, -40, 40, 50].map((uid, i) => ({
            uid, pid: 1, key: String(uid), rid: String(uid), submittedAt: 1000 * (i + 1),
        }));
        const { inserts } = reconcile([], rows, { now: 10000, locked: false, lockAt: null, hold: false, hydroSent: new Set(),
            tickets: true, takesTickets: uid => local.has(uid) && ticketsForSite(tickets, overrides, local.get(uid)?.siteId).enabled });
        expect([...firstBalloons(inserts, () => true)]).toEqual(['30']);
        expect(inserts.filter(row => row.ticket.status === 'pending').map(row => row.uid)).toEqual([20]);
        expect(ticketsForSite(tickets, overrides, 'new').enabled).toBe(false);
    });
});

describe('按考点和机房检查文档打印', () => {
    const east = plan._id;
    const west = siteStationKey(east, 'west');
    const now = 1900000000000;
    const device = (name: string, status = 'idle') => ({ name, status });
    const host = (_id: string, contest = east) => ({
        _id, name: _id, contests: [contest], enabled: true, reportedAt: now, seatPrefixes: [] as string[],
        printers: [device('A4')], preferences: { A4: normalizePrinterPreference({}) },
    });
    const sites = structuredClone(plan.sites);
    sites[0].sections.push({ code: 'AA', name: '二机房', kind: 'onsite', policy: 'agent', capacity: 24 });

    it('一台共用主机不能覆盖另一个同名机房，未排座的空机房也检查，线上除外', () => {
        const shared = { ...host('大厅'), seatPrefixes: ['*'] };
        const legacy = { ...host('旧全场'), contests: [] };
        const coverage = printCoverage(east, sites, [shared, legacy], now);
        expect(coverage.available).toBe(1);
        expect(coverage.rooms.map(r => [r.siteId, r.section, r.available])).toEqual([
            ['main', 'A', 1], ['main', 'AA', 1], ['west', 'A', 0],
        ]);
        expect(printCoverage(east, undefined, [legacy, shared, host('西', west)], now)).toEqual({ available: 2, rooms: [] });
        expect(printCoverage(east, sites, [shared, host('西', west)], now).available).toBe(2);
        expect(printCoverage(east, [{ ...sites[0], printEnabled: false }], [shared], now))
            .toMatchObject({ available: 0, rooms: [{ enabled: false }, { enabled: false }] });
    });

    it('同一台主机上的专用、共用打印机各有范围，机房按报名分区精确匹配，允许人工接管', () => {
        const main = { ...host('东'), seatPrefixes: ['a-'], printers: [device('A4'), device('共享'), device('票据')],
            preferences: { A4: normalizePrinterPreference({}), 共享: normalizePrinterPreference({ sections: [] }),
                票据: normalizePrinterPreference({ kind: 'receipt' }) } };
        const hosts = [main, host('西', west), { ...host('备用'), seatPrefixes: ['*'] }];
        const routes = sitePrintRoutes(hosts, east, now);
        expect(routes.pick('东', 'A')).toBe('A4');
        expect(routes.pick('东', 'AA')).toBe('共享');
        expect(routes.pick('备用', 'A')).toBeUndefined();
        expect(routes.pick('备用', 'AA')).toBe('A4');
        expect(routes.pick('备用', 'A', true)).toBe('A4');
        expect(routes.pick('西', 'A', true)).toBeUndefined();
        expect(printCoverage(east, sites, hosts, now).rooms.map(r => [r.dedicated, r.available]))
            .toEqual([[true, 1], [false, 2], [false, 1]]);
    });

    it('专用机暂停、遗失、超时或禁用时持续保留范围并告警，普通轮询不能续设备报告', () => {
        const dedicated = { ...host('专用'), preferences: { A4: normalizePrinterPreference({ sections: ['A'] }) } };
        for (const bad of [
            { ...dedicated, paused: true }, { ...dedicated, enabled: false }, { ...dedicated, printers: [] },
            { ...dedicated, printers: [device('A4', 'offline')] },
            { ...dedicated, reportedAt: now - ONLINE_MS, lastSeen: now },
            { ...dedicated, preferences: { A4: normalizePrinterPreference({ sections: ['A'], enabled: false }) } },
        ]) {
            const hosts = [host('大厅'), bad];
            expect(sitePrintRoutes(hosts, east, now).pick('大厅', 'A')).toBeUndefined();
            expect(printCoverage(east, sites, hosts, now).rooms[0])
                .toMatchObject({ dedicated: true, offline: ['专用 / A4'], available: 0 });
        }
        const receipt = { ...dedicated, jobs: ['receipts'] };
        expect(sitePrintRoutes([host('大厅'), receipt], east, now).pick('大厅', 'A')).toBe('A4');
    });

    it('只能绑定本考点真实线下机房', () => {
        expect(() => checkPrintRooms(sites[0], ['A', 'AA'])).not.toThrow();
        expect(() => checkPrintRooms(sites[1], ['AA'])).toThrow('本考点');
        expect(() => checkPrintRooms(sites[0], ['R'])).toThrow('线下');
    });
});
