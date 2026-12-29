import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import type { SiteAssignment } from '../lib/contest-sites';
import { bindSiteHost, confirmSite, defaultSitePlan, recoverSiteReservations, registrationSites } from '../lib/site-store';

const team = { uid: -32, members: [44, 45], siteId: 'main' };
const assigned: SiteAssignment = { ...team, section: '', kind: 'onsite', version: 1 };
const pending = { ...assigned, lease: 'signup', expires: 1 };

function fixture() {
    const t = { domainId: 'school', docId: 'cup' } as unknown as Tdoc;
    const plan = defaultSitePlan(t);
    plan.assignments = [pending];
    const status = vi.fn().mockResolvedValue({ uid: team.uid, members: [45, 44] });
    const findOne = vi.fn(async (where: Record<string, unknown>) => {
        if (where['assignments.lease']) {
            const row = plan.assignments.find(a => a.lease === where['assignments.lease']);
            return row ? { assignments: [row] } : null;
        }
        return plan;
    });
    const updateOne = vi.fn(async (_where: unknown, update: { $unset?: unknown }) => {
        plan.assignments = update.$unset ? [assigned] : [];
        return { matchedCount: 1 };
    });
    const ctx = { db: { collection: () => ({ findOne, updateOne }) } } as unknown as Context;
    const host = { ContestModel: { getMultiStatus: () => ({ project: () => ({ next: status }) }) } };
    bindSiteHost(ctx, host as unknown as Parameters<typeof bindSiteHost>[1]);
    return { ctx, t, plan, status, updateOne, confirm: () => confirmSite(ctx, t, 'signup', 'attend', team) };
}

describe('Hydro attendance and site confirmation', () => {
    it('distinguishes an unconfirmed site from waiting for a section without exposing the lease', async () => {
        const { ctx, t, plan, confirm } = fixture();
        const view = async () => (await registrationSites(ctx, t, team, plan))?.current;
        expect(await view()).toEqual({ name: '主考点', section: '', mode: '', pending: true });
        await confirm();
        expect(await view()).toEqual({ name: '主考点', section: '', mode: '' });
    });

    it('reports a late Hydro write after recovery freed the last seat, without taking another seat', async () => {
        const { ctx, t, plan, status, confirm, updateOne } = fixture();
        status.mockResolvedValueOnce(null);
        await recoverSiteReservations(ctx, t, plan);
        expect(plan.assignments).toEqual([]);
        const winner = { ...assigned, uid: -33, members: [46, 47] };
        plan.assignments.push(winner);
        await expect(confirm()).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/勿重复报名.*报名分配/) });
        expect(plan.assignments).toEqual([winner]);
        expect(updateOne).toHaveBeenCalledOnce();
        expect(updateOne.mock.calls[0][1]).toMatchObject({ $pull: { assignments: { lease: 'signup' } } });
    });

    it('accepts the same team already recovered, consuming the invitation only once and allowing member reordering', async () => {
        const { ctx, t, plan, confirm, updateOne } = fixture();
        await recoverSiteReservations(ctx, t, plan);
        await confirm();
        await confirmSite(ctx, t, 'signup', 'recover');
        expect(updateOne).toHaveBeenCalledOnce();
        expect(updateOne.mock.calls[0][1]).toMatchObject({ $pull: { reservations: { uid: team.uid } },
            $unset: { 'assignments.$.lease': '', 'assignments.$.expires': '' } });
        expect(plan.assignments).toEqual([assigned]);
    });

    it.each([{ ...assigned, siteId: 'west' }, { ...assigned, members: [44, 46] }, { ...pending, lease: 'another' }])(
        'rejects a different or unconfirmed assignment after recovery', async row => {
            const { plan, confirm, updateOne } = fixture();
            plan.assignments = [row];
            await expect(confirm()).rejects.toThrow('考点尚未确认');
            expect(updateOne).not.toHaveBeenCalled();
        });

    it('checks the native status again even if the expected assignment is present', async () => {
        const { plan, confirm, status, updateOne } = fixture();
        plan.assignments = [assigned];
        status.mockResolvedValue(null);
        await expect(confirm()).rejects.toThrow('核对参赛队员');
        expect(updateOne).not.toHaveBeenCalled();
    });

    it.each([true, false])('rechecks a lease lost between the status read and update (confirmed=%s)', async confirmed => {
        const { plan, confirm, updateOne } = fixture();
        updateOne.mockImplementationOnce(async () => {
            plan.assignments = confirmed ? [assigned] : [];
            return { matchedCount: 0 };
        });
        if (confirmed) await confirm();
        else await expect(confirm()).rejects.toThrow('考点尚未确认');
        expect(updateOne).toHaveBeenCalledOnce();
    });
});
