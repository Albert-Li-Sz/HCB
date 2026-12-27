import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import { agentById, currentLoginVenues, ipLoginVenues } from '../lib/agent-session';
import { readZip } from '../lib/ccs/zip';
import { type SitePlan, siteVenueKey } from '../lib/contest-sites';
import { editSitePlan } from '../lib/site-planning';
import { type LabTeam, validateDraft } from '../lib/lab-seating';
import { checkSiteDraft, labSite, needsRepublish, restrictLab, roomAssignment, roomSite, siteDraft, sitePublication } from '../lib/lab-site';
import { editLab, labAccess, labLocks, newLab, type LabState } from '../lib/lab-state';
import { changeLab, type LabRoster } from '../lib/lab-store';
import { autoAccount, emptyVenue, loginPolicy } from '../lib/workstations';
import { submitDownload, submitDownloads } from '../lib/submit-download';

const tid = '68ea00000000000000000000';
const domain = 'demo';
function setup(): SitePlan {
    return {
        _id: domain + '/' + tid, domain, tid, revision: 3, admins: [51], onlineGroups: ['remote'],
        sites: [
            { id: 'main', name: '东校区', admins: [41], groups: [], sections: [
                { code: 'A', name: '东楼', kind: 'onsite', policy: 'agent', capacity: 20 },
                { code: 'B', name: '北楼', kind: 'onsite', policy: 'cc', capacity: 10 },
                { code: 'C', name: '南楼', kind: 'onsite', policy: 'web', capacity: 15 },
                { code: 'R', name: '线上', kind: 'online', policy: 'cc', capacity: 30 },
            ] },
            { id: 'west', name: '西校区', admins: [42], groups: [], sections: [
                { code: 'A', name: '西楼', kind: 'onsite', policy: 'agent', capacity: 40 },
            ] },
        ],
        assignments: [
            { uid: -101, members: [11, 12], siteId: 'main', section: 'A', kind: 'onsite', version: 3 },
            { uid: 13, siteId: 'main', section: 'B', kind: 'onsite', version: 2 },
            { uid: 14, siteId: 'main', section: 'C', kind: 'onsite', version: 2 },
            { uid: 15, siteId: 'main', section: 'R', kind: 'online', version: 1 },
            { uid: 16, siteId: 'west', section: 'A', kind: 'onsite', version: 1 },
            { uid: 17, siteId: 'main', section: 'A', kind: 'onsite', version: 1, lease: 'registering' },
        ],
    };
}

function team(uid: number, id = uid, seat = ''): LabTeam {
    return { uid, team: id, id: String(id), username: 'user' + uid, name: '队伍' + id, school: '', english: '',
        area: seat.split('-')[0], seat, fixed: !!seat };
}

describe('site-scoped lab assignments', () => {
    it('supports repeated seat labels across different sites and never guesses an ambiguous site', () => {
        const plan = setup();
        expect(siteVenueKey(domain, tid, 'main')).toBe(domain + '/' + tid);
        expect(siteVenueKey(domain, tid, 'west')).not.toEqual(siteVenueKey(domain, tid));
        expect(roomSite(null, undefined)).toBeUndefined();
        expect(() => roomSite(null, 'west')).toThrow();
        expect(() => roomSite(plan, undefined)).toThrow();
        expect(() => roomSite(plan, 'not-here')).toThrow();
        const east = roomSite(plan, 'main')!;
        const west = roomSite(plan, 'west')!;
        expect(east.agentAreas).toEqual(['A']);
        expect(roomAssignment(east, -101, 11, 'A-01')?.version).toBe(3);
        expect(roomAssignment(west, 16, 16, 'A-01')?.version).toBe(1);
        expect(() => roomAssignment(east, 16, 16, 'A-01')).toThrow();
        expect(() => roomAssignment(west, -101, 11, 'A-01')).toThrow();
        expect(() => roomAssignment(east, -101, 16, 'A-01')).toThrow();
        expect(() => roomAssignment(east, -101, 12, 'AA-01')).toThrow();
        expect(() => roomAssignment(east, 13, 13, 'B-01')).toThrow();
        expect(() => roomAssignment(east, 14, 14, 'C-01')).toThrow();
        expect(() => roomAssignment(east, 15, 15, 'R-01')).toThrow();
        expect(() => roomAssignment(east, 17, 17, 'A-02')).toThrow();
    });

    it('relabels anonymous template seats, validates ranges and preserves authoritative template positions', () => {
        const plan = setup();
        const online = plan.sites[0].sections.pop()!;
        plan.sites.push({ id: 'net', name: '网络考点', admins: [], groups: [], sections: [online] });
        plan.assignments.find(a => a.kind === 'online')!.siteId = 'net';
        for (const section of plan.sites[0].sections) section.policy = 'agent';
        const copy = structuredClone(plan.sites);
        const apply = () => editSitePlan(plan, { contest: true, siteIds: [] },
            { action: 'save', sites: copy, revision: plan.revision });
        const desks = { start: 8, count: 24, reserved: [9], disabled: [11] };
        copy[0].sections[1].desks = desks;
        copy[2].sections[0].desks = desks;
        const next = apply();
        expect(next.sites[2].sections[0].desks).toBeUndefined();
        const site = labSite(next, next.sites[0])!;
        const draft = validateDraft(siteDraft(site, { areas: [], teams: [] }));
        expect(draft.areas[1]).toMatchObject({ code: 'B', start: 8, count: 24, reserved: ['B-09'], disabled: ['B-11'] });
        draft.areas[1].reserved = ['B-13'];
        expect(siteDraft(site, draft).areas[1].reserved).toEqual(['B-09']);
        desks.disabled = [9];
        expect(apply).toThrow('不能重复');
        desks.disabled = [32];
        expect(apply).toThrow('范围');
    });

    it('derives rooms from offline sections, preserves spare seats and removes moved teams from drafts, undo and publication', () => {
        const plan = setup();
        const site = labSite(plan, plan.sites[0])!;
        const draft = siteDraft(site, { areas: [], teams: [team(11, -101), team(13), team(14), team(15), team(16), team(17)] });
        expect(draft.areas.map(s => [s.code, s.count])).toEqual([['A', 20], ['B', 10], ['C', 15]]);
        expect(draft.teams.map(t => [t.team, t.area])).toEqual([[-101, 'A'], [13, 'B'], [14, 'C']]);
        draft.areas[0].reserved = ['A-20'];
        draft.areas[1].disabled = ['B-09'];
        draft.teams[0] = team(11, -101, 'A-01');
        draft.teams[1] = team(13, 13, 'B-01');
        const checked = validateDraft(draft);
        expect(() => checkSiteDraft(site, checked)).not.toThrow();
        expect(needsRepublish(site, checked, sitePublication(site, checked))).toBe(true);
        const published = structuredClone(checked);
        for (const t of published.teams) t.siteVersion = site.placements.get(t.team)!.version;
        expect(needsRepublish(site, published, sitePublication(site, published))).toBe(false);
        const moved = structuredClone(plan);
        moved.assignments[0].siteId = 'west';
        moved.assignments[1].section = 'C';
        const updated = labSite(moved, moved.sites[0])!;
        expect(needsRepublish(updated, published, sitePublication(updated, published))).toBe(true);
        expect(() => checkSiteDraft(updated, checked)).toThrow('分区');
        const lab = restrictLab(updated, { ...newLab('测试'), draft: checked, undo: checked, published: checked });
        expect(lab.draft.teams).toHaveLength(2);
        expect(lab.draft.teams[0]).toMatchObject({ uid: 13, area: 'C', seat: '', fixed: false });
        expect(lab.undo?.teams).toEqual(lab.draft.teams);
        expect(lab.draft.areas[0].reserved).toEqual(['A-20']);
        expect(lab.draft.areas[1].disabled).toEqual(['B-09']);
        expect(sitePublication(updated, checked).teams.map(team => team.uid)).toEqual([14]);
        expect(checked.teams[0].seat).toBe('A-01');
    });

    it('keeps a replacement PC on the same allocation version', () => {
        const lab = newLab('测试');
        const device = { id: 'old', status: 'approved' as const, seat: 'A-01', host: 'PC', os: 'windows', uid: 16, team: 16,
            binding: 'old', siteVersion: 5, manual: false, override: '' as const, opened: true };
        lab.devices = [device, { id: 'spare', status: 'approved', host: 'PC2', os: 'windows', seat: '', manual: false, override: '', opened: false }];
        const next = editLab(lab, { action: 'replace', fromId: 'old', toId: 'spare' }, { now: 1, beginAt: 2, endAt: 3 });
        expect(next.devices[0].status).toBe('revoked');
        expect(next.devices[1]).toMatchObject({ id: 'spare', seat: 'A-01', uid: 16, team: 16, siteVersion: 5 });
        expect(next.devices[1].binding).not.toBe('old');
    });

    it('retires stale approvals and releases their seat locks without disturbing a different campus', async () => {
        const plan = setup();
        const west = labSite(plan, plan.sites[1])!;
        const venue = emptyVenue(domain, tid, west.id);
        const lab = newLab('测试');
        lab.draft = siteDraft(west, { areas: [], teams: [team(16, 16, 'A-01')] });
        lab.devices = [{ id: 'pc1', status: 'approved', seat: 'A-01', host: 'PC', os: 'windows', uid: 16, team: 16,
            binding: 'bind', session: 'session', siteVersion: 1, manual: false, override: '', opened: false }];
        venue.lab = lab;
        expect(labLocks(restrictLab(west, lab))).toEqual(['A-01']);
        plan.assignments.find(a => a.uid === 16)!.version++;
        const updated = labSite(plan, plan.sites[1])!;
        const writes = new Map<string, unknown>();
        let saved: LabState | undefined;
        const ctx = { db: { collection: (name: string) => ({
            updateOne: async (query: unknown, value: { $set: { lab: LabState } }) => {
                writes.set(name, query);
                saved = value.$set.lab;
                return { matchedCount: 1 };
            },
            deleteMany: async (query: unknown) => writes.set(name, query),
            updateMany: async (query: unknown) => writes.set(name, query),
        }) } } as unknown as Context;
        const t = { domainId: domain, docId: tid, title: '测试', rule: 'acm' } as unknown as Tdoc;
        const input = { action: 'manual', teamId: '16', seat: 'A-02', revision: venue.revision, siteRevision: updated.revision };
        await changeLab(ctx, t, venue, labAccess([], true, false, true), 42, input, {} as LabRoster, async () => {}, updated);
        expect(saved!.draft.teams[0].seat).toBe('A-02');
        expect(saved!.devices[0]).toMatchObject({ status: 'pending', seat: '' });
        expect(saved!.devices[0]).not.toHaveProperty('binding');
        expect(saved!.devices[0]).not.toHaveProperty('session');
        expect(writes.get('hcb.venues')).toMatchObject({ _id: siteVenueKey(domain, tid, 'west') });
        expect(writes.get('hcb.machines')).toMatchObject({ key: venue._id, device: { $in: ['session'] } });
        expect(writes.get('hcb.lab.sessions')).toMatchObject({ _id: { $in: ['session'] } });
        expect(writes.get('hcb.agents')).toMatchObject({ device: { $in: ['session'] } });
    });

    it('checks the site revision, administrator scope and section before making changes', async () => {
        const plan = setup();
        const site = labSite(plan, plan.sites[0])!;
        const venue = emptyVenue(domain, tid);
        venue.lab = newLab('测试');
        venue.lab.draft = siteDraft(site, { areas: [], teams: [team(11, -101, 'A-01'), team(13, 13, 'B-01')] });
        const ctx = { db: { collection: () => ({}) } } as unknown as Context;
        const t = { domainId: domain, docId: tid, title: '测试', rule: 'acm' } as unknown as Tdoc;
        const change = (input: Record<string, unknown>) => changeLab(ctx, t, venue, labAccess([], true, false, true), 41,
            { revision: venue.revision, siteRevision: site.revision, ...input }, {} as LabRoster, async () => {}, site);
        await expect(change({ action: 'manual', teamId: '-101', seat: 'A-02', siteRevision: 1 })).rejects.toMatchObject({ status: 409 });
        await expect(change({ action: 'manual', teamId: '-101', seat: 'B-02' })).rejects.toThrow('分区');
        await expect(change({ action: 'manual', teamId: '16', seat: 'A-02' })).rejects.toThrow('不存在');
        await expect(change({ action: 'devices', operation: 'approve', pairArea: 'B' })).rejects.toMatchObject({ status: 403 });
        await expect(change({ action: 'random-all' })).rejects.toMatchObject({ status: 409 });
        await expect(change({ action: 'roster-preview' })).rejects.toMatchObject({ status: 403 });
        expect(venue.lab.draft.teams.map(row => row.seat)).toEqual(['A-01', 'B-01']);
    });

    it('keeps local edits valid through check-ins and changes elsewhere, invalidating them on a local move', () => {
        const plan = setup();
        const local = () => labSite(plan, plan.sites[0])!.revision;
        const before = local();
        plan.revision++;
        plan.assignments[0].entered = true;
        plan.assignments.find(a => a.uid === 16)!.version++;
        plan.sites[1].name = '西校区新址';
        expect(local()).toBe(before);
        plan.assignments[1].section = 'C';
        expect(local()).not.toBe(before);
    });

    it('ignores stale IP overrides after a move without discarding a current match in another site', async () => {
        const plan = setup();
        const ip = '192.0.2.14';
        const main = emptyVenue(domain, tid);
        const west = emptyVenue(domain, tid, 'west');
        const desk = { ip, host: '', seat: 'A-01', zone: 'A', room: 'A', login: 'ip' as const, siteVersion: 1 };
        main.seats.push({ ...desk, uid: 14, team: 14 });
        west.seats.push({ ...desk, uid: 16, team: 16 });
        const ctx = { db: { collection: (name: string) => ({
            findOne: async () => {
                expect(name).toBe('hcb.sites');
                return plan;
            },
            find: () => ({ toArray: async () => [main, west] }),
        }) } } as unknown as Context;
        const [current] = await currentLoginVenues(ctx, plan, [main]);
        expect(loginPolicy(current, '192.0.2.15', 14)).toBe('manual');
        expect(autoAccount(current, ip, 0)).toBeNull();
        const anonymous = { ...plan, assignments: [] };
        expect(await ipLoginVenues(ctx, anonymous, ip)).toEqual([west]);
        main.seats[0] = { ...desk, uid: 11, team: -101, siteVersion: 3 };
        expect(await ipLoginVenues(ctx, anonymous, ip)).toEqual([main, west]);
        expect(loginPolicy((await currentLoginVenues(ctx, plan, [main]))[0], '192.0.2.15', 11)).toBe('ip');
    });

    it('checks site, section, membership and version on every IOI Agent request even after an ABA reassignment', async () => {
        const ip = '192.0.2.3';
        const contest = { domainId: domain, docId: tid, endAt: new Date(Date.now() + 360000), rule: 'strictioi',
            hcbEntry: { mode: 'cc', revision: 13 } } as unknown as Tdoc;
        const plan = setup();
        const auth = { _id: 'agent', domain, tid, uid: 16, team: 16, ip, revision: 2, expires: contest.endAt,
            siteId: 'west', siteVersion: 1, area: 'A', device: 'desk', labDevice: 'machine' };
        const ctx = { db: { collection: (name: string) => ({
            findOne: async (query: Record<string, unknown>) => {
                if (name === 'hcb.agents') return auth;
                if (name === 'hcb.sites') return plan;
                if (name === 'hcb.machines') {
                    expect(query).toMatchObject({ _id: siteVenueKey(domain, tid, 'west') + '/16', siteVersion: 1 });
                    return { _id: query._id };
                }
                if (name === 'hcb.venues') {
                    expect(query._id).toBe(siteVenueKey(domain, tid, 'west'));
                    return { policy: 'manual', seats: [], labPublished: true };
                }
                throw new Error(name);
            },
        }) } } as unknown as Context;
        const check = () => agentById(ctx, auth._id, domain, ip, contest);
        await expect(check()).resolves.toMatchObject({ auth });
        const assignment = plan.assignments.find(a => a.uid === 16)!;
        assignment.siteId = 'main';
        await expect(check()).resolves.toBeNull();
        assignment.siteId = 'west';
        assignment.version++;
        await expect(check()).resolves.toBeNull();
        assignment.version = 1;
        plan.sites[1].sections[0].policy = 'web';
        await expect(check()).resolves.toBeNull();
        plan.sites[1].sections[0].policy = 'agent';
        plan.sites[0].admins.push(16);
        await expect(check()).resolves.toBeNull();
    });

    it('includes the provisioned site in the download and cache key without changing legacy packages', async () => {
        const root = await mkdtemp(join(tmpdir(), 'hcb-test-site-'));
        const platform = 'windows-amd64.exe';
        const server = 'https://example.test/d/demo';
        try {
            await mkdir(join(root, 'hydro-submit-client'));
            await writeFile(join(root, 'hydro-submit-client', 'hydro-submit-' + platform), 'fixture');
            const read = async (siteId?: string) => {
                const bytes = await submitDownload(platform, server, root, tid, siteId);
                const entries = readZip(bytes, { maxFiles: 4, maxBytes: 4096 });
                return JSON.parse(entries.find(f => f.name === 'submit-server.json')!.data.toString());
            };
            const results = await Promise.all([read('main'), read('west'), read(), read('main')]);
            expect(results).toEqual([{ tid, server, siteId: 'main', room: true }, { tid, server, siteId: 'west', room: true }, { tid, server }, { tid, server, siteId: 'main', room: true }]);
            expect(submitDownloads('/agent', 'west').every(item => item.url.endsWith('?siteId=west'))).toBe(true);
            await expect(read('../other')).rejects.toThrow('考点');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
