import type { Context } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { resolveSiteEntry, siteVenueKey, type SiteAssignment, type SitePlan, type SiteSection } from '../lib/contest-sites';
import { editSitePlan, sectionCapacity, siteAvailability, visibleSection } from '../lib/site-planning';
import { commitSiteNames, isSiteNameEdit, siteSettingsKey } from '../lib/site-name-edits';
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

function uniform(...assignments: SiteAssignment[]) {
    const plan = contest(...assignments);
    plan.sites[0].sections = [section('A', 'web', 1), section('B', 'web', 2)];
    plan.sites.push({ id: 'net', name: '网络', admins: [], groups: [], sections: [section('R', 'cc', 1, 'online')] });
    return plan;
}

describe('site labels during enrollment', () => {
    it('merges a scoped rename while preserving pending leases, entries and hidden limits', async () => {
        const plan = uniform(row(-1, 'A', { entered: true }));
        Object.assign(plan.sites[0].sections[1], {
            capacityLimit: 5, desks: { start: 1, count: 2, reserved: [], disabled: [] },
        });
        const input = { action: 'save' as const, revision: plan.revision, settingsKey: siteSettingsKey(plan, east),
            sites: [{ ...plan.sites[0], name: '城东', sections: plan.sites[0].sections.map(visibleSection) }] };
        input.sites[0].sections[1].name = '新机房';
        plan.assignments.push(row(-2, 'B', { lease: 'new' }));
        plan.revision++;
        expect(isSiteNameEdit(plan, east, input)).toBe(true);
        const next = editSitePlan(plan, east, { ...input, revision: plan.revision });
        expect(next.assignments).toEqual(plan.assignments);
        expect(next.sites[1]).toBe(plan.sites[1]);
        const latest = { ...next, revision: next.revision + 1, assignments: [...next.assignments, row(-3, 'B')] };
        const findOneAndUpdate = vi.fn().mockResolvedValue(latest);
        const ctx = { db: { collection: () => ({ findOneAndUpdate }) }, broadcast: vi.fn() } as unknown as Context;
        await expect(commitSiteNames(ctx, plan, next)).resolves.toEqual({ plan: latest,
            before: { revision: latest.revision - 1, '考点 east': '东校区', '分区 east/B': 'B' },
            after: { revision: latest.revision, '考点 east': '城东', '分区 east/B': '新机房' } });
        const [match, update] = findOneAndUpdate.mock.calls[0];
        expect(match).toMatchObject({ _id: plan._id, sites: plan.sites, admins: plan.admins });
        expect(match).not.toHaveProperty('revision');
        expect(update).toEqual({ $set: { 'sites.0.name': '城东', 'sites.0.sections.1.name': '新机房' }, $inc: { revision: 1 } });
        expect(ctx.broadcast).toHaveBeenCalledOnce();
        findOneAndUpdate.mockResolvedValueOnce(null);
        await expect(commitSiteNames(ctx, plan, next)).resolves.toBeNull();
        expect(ctx.broadcast).toHaveBeenCalledOnce();
    });

    it('requires the same visible configuration and permission scope and rejects sensitive changes', () => {
        const plan = uniform();
        const input = { action: 'save' as const, revision: plan.revision, settingsKey: siteSettingsKey(plan, manager),
            sites: structuredClone(plan.sites), admins: plan.admins, onlineGroups: plan.onlineGroups, onlineUids: [] };
        plan.revision++;
        input.sites[0].name = '城东';
        expect(isSiteNameEdit(plan, manager, input)).toBe(true);
        expect(isSiteNameEdit(plan, east, input)).toBe(false);
        for (const patch of [{ settingsKey: undefined }, { revision: 99 }, { admins: [99] }, { onlineGroups: [] },
            { registrationDeadline: 0 }, { invitedTeams: [-7] }, { ccDefaults: {} }, { onlineUids: [42] }])
            expect(isSiteNameEdit(plan, manager, { ...input, ...patch })).toBe(false);
        for (const patch of [{ capacity: 3 }, { code: 'X' }, { policy: 'agent' }]) {
            const changed = structuredClone(input);
            Object.assign(changed.sites[0].sections[0], patch);
            expect(isSiteNameEdit(plan, manager, changed)).toBe(false);
        }
        const duplicate = { ...input, sites: input.sites.map(site => ({ ...site, name: '重复名称' })) };
        expect(() => editSitePlan(plan, manager, { ...duplicate, revision: plan.revision })).toThrow('名称不能重复');
        plan.sites[0].name = '另一位管理员已修改';
        expect(isSiteNameEdit(plan, manager, input)).toBe(false);
    });
});

describe('site qualification and allocation', () => {
    it('protects invitations and deadlines while allowing different recording policies by site', () => {
        const plan = uniform(row(-10, 'A'));
        const sites = structuredClone(plan.sites);
        sites[0].recording = 'accepted';
        sites[2].recording = 'off';
        const input = { action: 'save', revision: 7, sites, registrationDeadline: 123456789, invitedTeams: [-11] } as const;
        const result = editSitePlan(plan, manager, { ...input, invitedTeams: [-11] });
        expect(resolveSiteEntry(result, entry, -10)?.recording).toBe('accepted');
        expect(result.sites[2].recording).toBe('off');
        const legacy = editSitePlan(result, manager, { action: 'save', revision: 8, sites: plan.sites });
        expect(legacy.sites[0].recording).toBe('accepted');
        expect(legacy.invitedTeams).toEqual([-11]);
        expect(legacy.registrationDeadline).toBe(123456789);
        expect(() => editSitePlan(plan, east, { ...input, invitedTeams: [], sites: sites.slice(0, 1) })).toThrow('授权');
        expect(() => editSitePlan(plan, manager, { ...input, invitedTeams: [12] })).toThrow('负数');
        expect(() => editSitePlan(plan, manager, { ...input, invitedTeams: [], registrationDeadline: -1 })).toThrow('截止');
        plan.assignments[0].entered = true;
        expect(() => editSitePlan(plan, manager, { ...input, invitedTeams: [] })).toThrow('入场');
    });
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
        const initial = uniform(row(5, 'A'));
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
        const plan = uniform();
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
        const plan = uniform(row(1, 'A'), row(2, 'B', { entered: true }), row(3, 'A', { siteId: 'west' }));
        plan.sites[0].sections[1].policy = 'cc';
        const sites = structuredClone(plan.sites);
        sites[0].sections[0].policy = 'cc';
        const update = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites });
        expect(update().assignments.map(a => a.version)).toEqual([8, 2, 2]);
        sites[0].sections[1].rear = true;
        expect(update).toThrow('已有队伍入场');
        expect(() => editSitePlan(plan, manager, { action: 'assign', revision: 7,
            siteId: 'west', section: 'A', uids: [2] }, new Map([[2, []]]))).toThrow('已经入场');
    });

    it('accepts matching room numbers in different sites but rejects ambiguous codes within one site', () => {
        const plan = uniform();
        const save = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites: plan.sites });
        expect(save().sites).toHaveLength(3);
        expect(siteVenueKey('school', '42', 'main')).toEqual('school/42');
        expect(siteVenueKey('school', '42', 'east')).not.toEqual(siteVenueKey('school', '42', 'west'));
        plan.sites[0].sections[1].code = 'a';
        expect(save).toThrow('重复');
        plan.sites[0].sections[1].code = 'B';
        plan.sites[2].sections[0].policy = 'agent';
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

describe('site-wide participation and admission settings', () => {
    it('keeps legacy access but requires a single policy and kind for every submitted site', () => {
        const plan = contest(row(1, 'A'));
        expect(resolveSiteEntry(plan, entry, 1)?.policy).toBe('web');
        const sites = structuredClone(plan.sites);
        const save = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites });
        expect(save).toThrow('同一考点');
        sites[0].sections[0].policy = 'cc';
        expect(save).toThrow('同一考点');
        sites[0].sections.pop();
        expect(save().sites[0].sections.map(s => s.policy)).toEqual(['cc', 'cc']);
    });

    it('uses one ordinary desk per team across signup, allocation, transfers and explicit caps', () => {
        const plan = uniform(row(-8, 'A', { members: [15, 16] }), row(2));
        const [a, b] = plan.sites[0].sections;
        a.policy = b.policy = 'agent';
        a.capacity = 4;
        a.desks = { start: 8, count: 3, reserved: [8], disabled: [9] };
        b.desks = { start: 1, count: 5, reserved: [], disabled: [] };
        expect(sectionCapacity(a)).toBe(1);
        expect(sectionCapacity(b)).toBe(2);
        expect(eligibleSites(plan, [[]])[0].remaining).toBe(1);
        const next = editSitePlan(plan, manager, { action: 'auto', revision: 7 });
        expect(next.assignments[1].section).toBe('B');
        expect(() => editSitePlan(plan, manager, { action: 'assign', revision: 7, siteId: 'east', section: 'A', uids: [2] },
            new Map([[2, []]]))).toThrow('名额不足');
        const sites = structuredClone(plan.sites);
        sites[0].sections[1].capacity = 6;
        expect(() => editSitePlan(plan, manager, { action: 'save', revision: 7, sites })).toThrow('可用机位');
        plan.assignments.push(row(3, '', { lease: 'lease' }));
        expect(siteAvailability(plan, [[]]).message).toContain('考点已满，请联系主办方');
        plan.assignments.push(row(4, 'A'));
        expect(editSitePlan(plan, manager, { action: 'save', revision: 7, sites: plan.sites }).assignments).toEqual(plan.assignments);
    });

    it('closes a templated room without offering a waitlist or dividing by zero', () => {
        const plan = uniform(row(4));
        const sites = structuredClone(plan.sites);
        const [a, b] = sites[0].sections;
        a.capacity = 0;
        const save = () => editSitePlan(plan, manager, { action: 'save', revision: 7, sites });
        expect(save).toThrow('1 至 5000');
        a.desks = { start: 1, count: 1, reserved: [1], disabled: [] };
        const next = save();
        expect(editSitePlan(next, manager, { action: 'auto', revision: 8 }).assignments[0].section).toBe('B');
        b.capacity = 0;
        b.desks = { ...a.desks };
        expect(save).toThrow('名额不足');
        plan.assignments = [];
        expect(siteAvailability(save(), [[]]).message).toContain('联系主办方');
        sites[2].sections[0].capacity = 0;
        expect(save).toThrow('1 至 5000');
    });

    it('resolves CC overrides by field, clears legacy defaults explicitly and enforces permissions', () => {
        const plan = uniform(row(1, 'A'), row(2, 'R', { siteId: 'net', kind: 'online' }), row(3, 'A', { siteId: 'west' }));
        const base = { ...entry, warmup: 11, retention: '旧期限' };
        for (const s of plan.sites[0].sections) s.policy = 'cc';
        expect(resolveSiteEntry(plan, base, 1)?.entry.warmup).toBe(11);
        const sites = structuredClone(plan.sites);
        sites[0].cc = { retention: '  一周  ' };
        sites[0].printEnabled = false;
        sites[2].printEnabled = true;
        const save = (ccDefaults: SitePlan['ccDefaults']) =>
            editSitePlan(plan, manager, { action: 'save', revision: 7, sites, ccDefaults }, new Map(), base);
        const saved = save({ warmup: 12, retention: '一月' });
        expect(saved.assignments.map(a => a.version)).toEqual([8, 8, 2]);
        expect(resolveSiteEntry(saved, base, 1)).toMatchObject({ printEnabled: false, entry: { warmup: 12, retention: '一周' } });
        expect(resolveSiteEntry(saved, base, 2)).toMatchObject({ printEnabled: false, entry: { warmup: 12, retention: '一月' } });
        expect(resolveSiteEntry(saved, base, 3)?.printEnabled).toBe(true);
        expect(resolveSiteEntry(saved, base, 3)?.entry).not.toHaveProperty('warmup');
        expect(resolveSiteEntry(save({}), base, 2)?.entry).not.toHaveProperty('warmup');
        expect(() => save({ warmup: 0 })).toThrow('自测题');
        expect(() => save({ retention: 'x'.repeat(161) })).toThrow('160');
        expect(() => editSitePlan(saved, east, { action: 'save', revision: 8, sites: [saved.sites[0]], ccDefaults: {} })).toThrow('授权');
        const cleared = editSitePlan(saved, east, { action: 'save', revision: 8, sites: [{ ...saved.sites[0], cc: {} }] });
        expect(resolveSiteEntry(cleared, base, 1)?.entry.retention).toBe('一月');
        plan.assignments[1].entered = true;
        expect(() => save({ warmup: 13 })).toThrow('已有队伍入场');
        expect(save({ warmup: 11, retention: '旧期限' }).assignments[1].version).toBe(2);
    });
});
