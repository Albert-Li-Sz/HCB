import { describe, expect, it } from 'vitest';
import { resolveSiteEntry, siteVenueKey, type SiteAssignment, type SitePlan, type SiteSection } from '../lib/contest-sites';
import { editSitePlan, siteAvailability } from '../lib/site-planning';
import { desktopMutation } from '../lib/desktop-access';
import { planTransfer } from '../lib/site-transfer';

const manager = { contest: true, siteIds: ['east', 'west'] };
const eligibleSites = (...args: Parameters<typeof siteAvailability>) => siteAvailability(...args).sites;
const east = { contest: false, siteIds: ['east'] };
const entry = { mode: 'web', editor: 'both', revision: 8, epoch: 4, locked: true, rear: true } as const;
const section = (code: string, policy: SiteSection['policy'], capacity: number,
    kind: SiteSection['kind'] = 'onsite'): SiteSection => ({ code, name: code, policy, capacity, kind });
const row = (uid: number, code = '', patch: Partial<SiteAssignment> = {}): SiteAssignment =>
    ({ uid, siteId: 'east', section: code, kind: 'onsite', version: 2, ...patch });
function contest(...assignments: SiteAssignment[]): SitePlan {
    return {
        _id: 'school/42', domain: 'school', tid: '42', revision: 7, admins: [80], onlineGroups: ['remote'],
        sites: [
            { id: 'east', name: '东校区', admins: [81], groups: [], sections: [
                section('A', 'web', 1), section('B', 'cc', 2), section('R', 'cc', 1, 'online'),
            ] },
            { id: 'west', name: '西校区', admins: [82], groups: ['west'], sections: [section('A', 'agent', 2)] },
        ],
        assignments,
    };
}

describe('site qualification and allocation', () => {
    it('handles an admitted Hydro team separately, retaining its category, members and all other admissions', () => {
        const plan = contest(row(-3, 'B', { entered: true, members: [22, 23] }), row(8, 'B', { entered: true }));
        const roster = new Map([[-3, [23, 22]]]);
        const input = { action: 'preview-transfer', uid: -3, siteId: 'east', section: 'A', revision: 7 } as const;
        const next = planTransfer(plan, east, input, roster);
        expect(next.assignments[0]).toMatchObject({ uid: -3, section: 'A', version: 8, members: [23, 22], kind: 'onsite' });
        expect(next.assignments[0].entered).toBeFalsy();
        expect(next.assignments[1]).toEqual(plan.assignments[1]);
        expect(plan.assignments[0].entered).toBe(true);
        expect(() => planTransfer(plan, manager, { ...input, section: 'B' }, roster)).toThrow('另选');
        expect(() => planTransfer(plan, manager, { ...input, section: 'R' }, roster)).toThrow('原参赛类别');
        expect(() => planTransfer(plan, manager, input, new Map([[-3, [22]]]))).toThrow('队员');
        expect(() => planTransfer(plan, { ...east, siteIds: ['east', 'west'] }, { ...input, siteId: 'west' }, roster)).toThrow('本考点');
        expect(() => planTransfer(next, manager, { ...input, revision: 8, section: 'B' }, roster)).toThrow('已经入场');
        expect(() => planTransfer(contest(...plan.assignments, row(4, 'A')), manager, input, roster)).toThrow('名额');
        const path = '/contest/' + 'a'.repeat(24) + '/sites';
        expect(desktopMutation(path, input)).toBe(true);
        expect(desktopMutation(path, { ...input, action: 'transfer' })).toBe(false);
        expect(desktopMutation(path, { ...input, action: 'transfer', version: 'v', reason: '故障', expires: 1, confirm: true })).toBe(true);
    });

    it('decides the modality for every member and shows only places with capacity', () => {
        const plan = contest(row(10, 'A'));
        expect(eligibleSites(plan, [])).toEqual([]);
        expect(eligibleSites(plan, [['remote'], ['west']])).toEqual([]);
        expect(siteAvailability(plan, [['remote'], ['west']]).message).toContain('资格不一致');
        expect(eligibleSites(plan, [['remote'], ['west', 'remote']])).toEqual([
            { id: 'east', name: '东校区', remaining: 1, section: 'R', kind: 'online' },
        ]);
        expect(eligibleSites(plan, [[], ['west']])).toEqual([
            { id: 'east', name: '东校区', remaining: 2, section: '', kind: 'onsite' },
        ]);
        expect(eligibleSites(plan, [['west'], ['west']]).map(s => s.id)).toEqual(['east', 'west']);
        plan.assignments.push(row(11, 'R', { kind: 'online', lease: 'pending' }));
        expect(eligibleSites(plan, [['remote']])).toEqual([]);
        expect(siteAvailability(plan, [['remote']]).message).toContain('考点已满');
        plan.sites[0].groups = ['private'];
        expect(siteAvailability(plan, [['remote']]).message).toContain('核对资格');
    });

    it('mixes pasted participants and online groups without modifying the domain or old assignments', () => {
        const initial = contest(row(5, 'A'));
        const next = editSitePlan(initial, manager, { action: 'save', sites: initial.sites, revision: 7, onlineUids: [5, 7] });
        expect(eligibleSites(next, [[], ['remote']], [7, 8])[0].kind).toBe('online');
        expect(eligibleSites(next, [[], []], [7, 8])).toEqual([]);
        expect(resolveSiteEntry(next, entry, 5)?.kind).toBe('onsite');
        const preserved = editSitePlan(next, east, { action: 'save', sites: [next.sites[0]], revision: 8 });
        expect(preserved.onlineUids).toEqual([5, 7]);
        expect(() => editSitePlan(next, east, { action: 'save', sites: [next.sites[0]], revision: 8,
            onlineUids: [81] })).toThrow('授权');
        for (const ids of [[-8], [2, 2], [0], [1], [2.5]]) expect(() => editSitePlan(next, manager, { action: 'save',
            sites: next.sites, revision: 8, onlineUids: ids })).toThrow('UID');
        expect(editSitePlan(next, manager, { action: 'save', sites: next.sites, revision: 8, onlineUids: [] }).onlineUids).toEqual([]);
    });

    it('automatically matches the single kind of a pure online contest', () => {
        const plan = contest();
        plan.sites = [{ ...plan.sites[0], sections: [section('R', 'cc', 20, 'online')] }];
        plan.onlineGroups = [];
        expect(eligibleSites(plan, [[], []])[0]).toMatchObject({ section: 'R', kind: 'online', remaining: 20 });
    });

    it('keeps an old Web entry distinct from a pending, invalid or unconfirmed assignment', () => {
        expect(resolveSiteEntry(null, entry, 1)).toBeUndefined();
        const plan = contest(row(1), row(2, 'A', { lease: 'reserved' }), row(3, 'R'), row(4, 'B'), row(5, 'A', { entered: true }));
        for (const uid of [1, 2, 3, 6]) expect(resolveSiteEntry(plan, entry, uid)).toBeNull();
        expect(resolveSiteEntry(plan, entry, 4)).toMatchObject({ kind: 'onsite', policy: 'cc',
            entry: { mode: 'cc', editor: 'internal', locked: false, revision: 2, epoch: 4, rear: false } });
        expect(resolveSiteEntry(plan, entry, 5)?.entry).toMatchObject({ mode: 'web', locked: true, rear: false });
        Object.assign(plan.sites[0].sections[0], { policy: 'unknown' });
        expect(resolveSiteEntry(plan, entry, 5)).toBeNull();
    });

    it('preserves fixed sections, pending leases and other sites during local allocation', () => {
        const original = contest(row(1, 'A', { entered: true }), row(2), row(3, '', { kind: 'online' }),
            row(4, '', { siteId: 'west' }), row(5, '', { lease: 'pending' }));
        const next = editSitePlan(original, east, { action: 'auto', revision: 7 });
        expect(next.assignments.map(a => a.section)).toEqual(['A', 'B', 'R', '', '']);
        expect(next.assignments.map(a => a.version)).toEqual([2, 8, 8, 2, 2]);
        expect(original.assignments.map(a => a.section)).toEqual(['A', '', '', '', '']);
        expect(() => editSitePlan(original, east, { action: 'auto', revision: 7, siteId: 'west' })).toThrow('授权');
        expect(() => editSitePlan(next, manager, { action: 'auto', revision: 7 })).toThrow('刷新');
    });

    it('rejects a whole batch on overflow, category change or an unknown participant', () => {
        const plan = contest(row(2), row(3));
        const before = structuredClone(plan);
        const roster = new Map([[2, [6, 7]], [3, []], [-8, [10, 11]]]);
        const assign = (uids: number[], code: string) => editSitePlan(plan, manager,
            { action: 'assign', revision: 7, siteId: 'east', section: code, uids }, roster);
        expect(() => assign([2, 3], 'A')).toThrow('名额不足');
        expect(() => assign([2, 3], 'R')).toThrow('原参赛类别');
        expect(() => assign([2, 100], 'B')).toThrow('报名名单');
        expect(plan).toEqual(before);
        expect(assign([-8], 'B').assignments.at(-1)).toMatchObject({ uid: -8, members: [10, 11], version: 8 });
        expect(() => editSitePlan(plan, east, { action: 'assign', revision: 7, siteId: 'east',
            section: 'B', uids: [-8] }, roster)).toThrow('授权');
    });

    it('rejects changes to the wrong site or higher-level grants even in a partial save', () => {
        const plan = contest();
        const save = (sites: SitePlan['sites'], admins?: number[]) => editSitePlan(plan, east,
            { action: 'save', revision: 7, sites, admins });
        expect(() => save(plan.sites)).toThrow('授权');
        expect(() => save([{ ...plan.sites[0], admins: [83] }])).toThrow('授权');
        expect(() => save([plan.sites[0]], [81])).toThrow('授权');
        const next = save([{ ...plan.sites[0], name: '东校区一号楼' }]);
        expect(next.sites[1]).toEqual(plan.sites[1]);
        expect(next.admins).toEqual([80]);
        expect(next.onlineGroups).toEqual(['remote']);
    });

    it('only revokes affected credentials and never changes a section already in use', () => {
        const plan = contest(row(1, 'A'), row(2, 'B', { entered: true }), row(3, 'A', { siteId: 'west' }));
        const sites = structuredClone(plan.sites);
        sites[0].sections[0].policy = 'agent';
        const update = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites });
        expect(update().assignments.map(a => a.version)).toEqual([8, 2, 2]);
        sites[0].sections[1].rear = true;
        expect(update).toThrow('已有队伍入场');
        expect(() => editSitePlan(plan, manager, { action: 'assign', revision: 7,
            siteId: 'west', section: 'A', uids: [2] }, new Map([[2, []]]))).toThrow('已经入场');
    });

    it('accepts matching room numbers in different sites but rejects ambiguous codes within one site', () => {
        const plan = contest();
        const save = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites: plan.sites });
        expect(save().sites).toHaveLength(2);
        expect(siteVenueKey('school', '42', 'main')).toEqual('school/42');
        expect(siteVenueKey('school', '42', 'east')).not.toEqual(siteVenueKey('school', '42', 'west'));
        plan.sites[0].sections[1].code = 'a';
        expect(save).toThrow('重复');
        plan.sites[0].sections[1].code = 'B';
        plan.sites[0].sections[2].policy = 'agent';
        expect(save).toThrow('线上分区统一使用 CC');
    });

    it('accepts only the specific one-way team switch on Desktop', () => {
        const path = '/contest/' + 'a'.repeat(24) + '/sites';
        expect(desktopMutation(path, { action: 'enableTeam', revision: 0 })).toBe(true);
        expect(desktopMutation(path, { action: 'disableTeam', revision: 0 })).toBe(false);
        expect(desktopMutation(path, { action: 'enableTeam', revision: -1 })).toBe(false);
        expect(desktopMutation(path, { action: 'enableTeam', revision: 0, operation: 'change' })).toBe(false);
    });
});
