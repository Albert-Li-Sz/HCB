import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { defaultSitePlan, reserveSite, siteEntry } from '../lib/site-store';

function fixture() {
    const t = { domainId: 'demo', docId: 'abc' } as unknown as Tdoc;
    const plan = defaultSitePlan(t);
    const section = plan.sites[0].sections[0];
    section.policy = 'agent';
    section.desks = { start: 10, count: 3, reserved: [11], disabled: [12] };
    const findOne = vi.fn().mockResolvedValue(plan);
    const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
    const ctx = { db: { collection: () => ({ findOne, updateOne }) } } as unknown as Context;
    return { t, ctx, plan, findOne, updateOne, section };
}

describe('site admission store', () => {
    it('uses the available desk limit in the atomic write and returns organizer guidance when a concurrent signup wins', async () => {
        const { t, ctx, plan, updateOne } = fixture();
        const team = { uid: -9, members: [31, 32, 33] };
        const lease = await reserveSite(ctx, t, team);
        const [match, change] = updateOne.mock.calls[0];
        expect(match.$expr.$lt[1]).toBe(1);
        expect(match.sites).toEqual(plan.sites);
        expect(change.$push.assignments).toMatchObject({ ...team, lease, section: 'A' });
        updateOne.mockResolvedValueOnce({ matchedCount: 0 });
        await expect(reserveSite(ctx, t, { uid: 41 })).rejects.toThrow('联系主办方');
        plan.assignments.push(change.$push.assignments);
        await expect(reserveSite(ctx, t, { uid: 42 })).rejects.toThrow('考点已满');
        expect(updateOne).toHaveBeenCalledTimes(2);
    });

    it('loads defaults even for a team-only admission lookup', async () => {
        const { t, ctx, plan, findOne, section } = fixture();
        section.policy = 'cc';
        plan.ccDefaults = { warmup: 17 };
        plan.assignments.push({ uid: 9, section: 'A', kind: 'onsite', siteId: 'main', version: 3 });
        expect((await siteEntry(ctx, t, 9))?.entry.warmup).toBe(17);
        expect(findOne.mock.calls[0][1].projection).toMatchObject({ ccDefaults: 1, assignments: { $elemMatch: { uid: 9 } } });
    });
});
