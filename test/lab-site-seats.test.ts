import { describe, expect, it, vi } from 'vitest';
import type { Context, Tdoc } from 'hydrooj';
import type { SitePlan } from '../lib/contest-sites';
import { checkSiteSeats } from '../lib/lab-site-seats';
import { labSite, needsRepublish, restrictLab, siteDraft } from '../lib/lab-site';
import { labAccess, newLab } from '../lib/lab-state';
import { changeLab, type LabRoster } from '../lib/lab-store';
import { registrationSites, reserveSite } from '../lib/site-store';
import { editSitePlan, siteAvailability } from '../lib/site-planning';
import { emptyVenue } from '../lib/workstations';
import { previewDatabase } from '../preview/resolver-memory-db';

const area = { code: 'A', name: '一号机房', start: 8, count: 4, reserved: ['A-09'], disabled: ['A-10'] };
async function setup() {
    const { db } = previewDatabase();
    const ctx = { db } as Context;
    const plan: SitePlan = { domain: 'd', tid: 't', _id: 'd/t', revision: 8, admins: [], onlineGroups: [],
        sites: ['main', 'west'].map(id => ({ id, name: id, admins: [11], groups: [],
            sections: [{ code: 'A', name: area.name, capacity: 10, kind: 'onsite', policy: 'agent' }] })),
        assignments: [{ uid: 22, section: 'A', kind: 'onsite', siteId: 'west', entered: true, version: 3 },
            { uid: 23, section: '', kind: 'onsite', siteId: 'west', lease: 'pending', version: 4 }] };
    const venue = emptyVenue('d', 't', 'west');
    venue.lab = newLab('测试');
    venue.revision = 2;
    await db.collection('hcb.sites').insertOne(plan);
    await db.collection('hcb.venues').insertOne(venue);
    const read = async () => (await db.collection('hcb.sites').findOne({ _id: plan._id }))!;
    const room = async () => (await db.collection('hcb.venues').findOne({ _id: venue._id }))!;
    const change = async (input: Record<string, unknown>, snapshot: SitePlan = plan) => {
        const site = labSite(snapshot, snapshot.sites[1])!;
        const current = await room();
        return changeLab(ctx, { title: '测试', domainId: 'd', docId: 't' } as unknown as Tdoc, current,
            labAccess([], true, false, true), 11, { revision: current.revision, siteRevision: site.revision,
                action: 'areas', areas: [area], ...input }, {} as LabRoster, async () => {}, site);
    };
    return { ctx, plan, venue, read, room, change };
}

describe('机房与考点共用实体机位', () => {
    it('旧版机房保存前也按实际可用数限制报名，读取不改写考点', async () => {
        const { plan, ctx, venue, read } = await setup();
        const t = { domainId: 'd', docId: 't' } as unknown as Tdoc;
        await ctx.db.collection('hcb.venues').updateOne({ _id: venue._id }, { $set: { 'lab.draft.areas': [area] } });
        const options = await registrationSites(ctx, t, { uid: 77 });
        expect(options?.sites.map(s => s.id)).toEqual(['main']);
        await expect(reserveSite(ctx, t, { uid: 77, siteId: 'west' })).rejects.toThrow('联系主办方');
        expect(await read()).toEqual(plan);
    });

    it('扣除备用和停用后满额，保留已入场版本、待确认报名和异地同号机位，撤销时同步恢复', async () => {
        const { plan, change, read, room } = await setup();
        await change({});
        const saved = await read();
        expect(saved.revision).toBe(9);
        expect(saved.assignments).toEqual(plan.assignments);
        expect(saved.sites[0]).toEqual(plan.sites[0]);
        expect(saved.sites[1].sections[0]).toMatchObject({ capacity: 2, desks: { start: 8, count: 4, reserved: [9], disabled: [10] } });
        expect(siteAvailability(saved, [[]]).sites.map(s => s.id)).toEqual(['main']);
        expect((await room()).lab!.draft.areas).toEqual([area]);
        await change({ action: 'undo' }, saved);
        expect((await read()).sites[1].sections[0].capacity).toBe(10);
    });

    it('不允许减少已报名名额，拒绝过期修改并释放机房锁', async () => {
        const { plan, change, read, room, ctx } = await setup();
        await expect(change({ areas: [{ ...area, count: 3 }] })).rejects.toThrow('名额不足');
        await expect(change({ siteRevision: undefined })).rejects.toMatchObject({ status: 409 });
        await ctx.db.collection('hcb.sites').updateOne({ _id: plan._id }, { $inc: { revision: 1 } });
        await expect(change({})).rejects.toMatchObject({ status: 409 });
        expect((await read()).sites).toEqual(plan.sites);
        expect(await room()).not.toHaveProperty('labImport');
        expect((await room()).revision).toBe(2);
    });

    it.each([
        { limit: 3, count: 4 }, { limit: 3, count: 3 }, { limit: 3, count: 2 }, { limit: 0, count: 0 },
    ])('限报 $limit，普通机位变为 $count 后保存设置再撤销仍保留上限', async ({ limit, count }) => {
        const { plan, change, read, ctx } = await setup();
        const plans = ctx.db.collection('hcb.sites');
        const section = plan.sites[1].sections[0];
        section.capacity = limit;
        section.desks = { start: 1, count: 6, reserved: [], disabled: [] };
        plan.assignments = [];
        await plans.updateOne({ _id: plan._id }, { $set: { sites: plan.sites, assignments: [] } });
        await change({ areas: [{ ...area, start: 1, count: count || 1, reserved: count ? [] : ['A-01'], disabled: [] }] });
        const reduced = await read();
        expect(reduced.sites[1].sections[0].capacity).toBe(Math.min(limit, count));
        const sites = structuredClone(reduced.sites);
        sites[1].printEnabled = false;
        sites[1].sections[0].capacityLimit = 100; // Client-supplied hidden limits are ignored.
        const saved = editSitePlan(reduced, { contest: true, siteIds: [] }, { action: 'save', sites, revision: reduced.revision });
        await plans.updateOne({ _id: plan._id }, { $set: { sites: saved.sites, revision: saved.revision } });
        await change({ action: 'undo' }, saved);
        const restored = await read();
        expect(restored.sites[1].sections[0]).toEqual(section);
        expect(siteAvailability(restored, [[]]).sites.find(s => s.id === 'west')?.remaining ?? 0).toBe(limit);
    });

    it('旧机房首次修改机位时保留低于普通机位数的报名上限', async () => {
        const { plan, ctx, venue, change, read } = await setup();
        const full = { ...area, count: 6, reserved: [], disabled: [] };
        await ctx.db.collection('hcb.venues').updateOne({ _id: venue._id }, { $set: { 'lab.draft.areas': [full] } });
        plan.sites[1].sections[0].capacity = 3;
        await ctx.db.collection('hcb.sites').updateOne({ _id: plan._id }, { $set: { sites: plan.sites } });
        await change({ areas: [{ ...full, count: 5 }] });
        expect((await read()).sites[1].sections[0].capacity).toBe(3);
    });

    it('模板变更覆盖旧草稿、清除过期撤销，已发布快照保留并提示重新发布', async () => {
        const { plan, change, read, room, ctx } = await setup();
        await change({});
        const saved = await read(), next = structuredClone(saved);
        next.sites[1].sections[0].desks!.reserved = [11];
        const commit = vi.fn(async () => {});
        await checkSiteSeats(ctx, saved, next, commit);
        expect(commit).toHaveBeenCalledOnce();
        const site = labSite(next, next.sites[1])!;
        const lab = (await room()).lab!;
        const updated = restrictLab(site, { ...lab, published: lab.draft });
        expect(updated.draft.areas[0].reserved).toEqual(['A-11']);
        expect(updated.undo).toBeUndefined();
        expect(updated.published!.areas[0].reserved).toEqual(['A-09']);
        expect(needsRepublish(site, lab.draft, lab.draft)).toBe(true);
        expect(siteDraft(labSite(plan, plan.sites[1])!, lab.draft).areas).toEqual([area]);
    });

    it('从任一入口变更都无法停用已发布的机位', async () => {
        const { plan, ctx, venue, change, room } = await setup();
        const seats = [{ seat: 'A-09', uid: 22, team: 22, room: area.name, zone: 'A', ip: '', host: '' }];
        await ctx.db.collection('hcb.venues').updateOne({ _id: venue._id }, { $set: { seats } });
        await expect(change({})).rejects.toThrow('A-09');
        const next = structuredClone(plan);
        next.sites[1].sections[0].desks = { start: 1, count: 10, reserved: [], disabled: [9] };
        const commit = vi.fn(async () => {});
        await expect(checkSiteSeats(ctx, plan, next, commit)).rejects.toThrow('A-09');
        expect(commit).not.toHaveBeenCalled();
        expect(await room()).not.toHaveProperty('labImport');
    });
});
