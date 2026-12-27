import type { Context, Tdoc } from 'hydrooj';
import { describe, expect, it, vi } from 'vitest';
import { siteProfiles } from '../lib/site-profiles';
import { defaultSitePlan, siteScope } from '../lib/site-store';
import { markDesk } from '../lib/workstations';

type Snapshot = Awaited<ReturnType<Parameters<typeof siteProfiles>[1]>>;
const team = { uid: -1001, members: [31, 32] };
const assignment = { ...team, siteId: 'east', section: 'A', kind: 'onsite' as const, version: 4 };
const registration = { ...team, attend: 1 };
const east = { contest: false, siteIds: ['east'] };
const manager = { contest: true, siteIds: [] };
const initial = { scope: east, assignment, registration };
const profile = (uid: number) => ({ uid, uname: 'u' + uid, displayName: '姓名', school: '大学',
    gender: 0, major: null, enrollmentYear: '2026', studentId: '000' + uid });

function fixture(first: Snapshot = initial, last = first) {
    const snapshot = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(last);
    const load = vi.fn(async (ids: number[]) => new Map([...ids, 58].map(uid => [uid,
        { ...profile(uid), locked: true, missing: ['major'], percent: 80, mail: 'private' }])));
    const read = (uid: unknown = '-1001') => siteProfiles(uid, snapshot, load);
    return { snapshot, load, read };
}

describe('site registration profile access', () => {
    it('returns only the requested team members and permitted fields, preserving zero and leading zeros', async () => {
        const { read, snapshot, load } = fixture();
        expect(await read()).toStrictEqual({ profiles: [profile(31), profile(32)] });
        expect(snapshot.mock.calls).toEqual([[-1001], [-1001]]);
        expect(load.mock.calls).toEqual([[[31, 32]]]);
    });

    it('uses native attendance for contest managers before site setup and for changed rosters', async () => {
        const solo = fixture({ scope: manager, registration: { uid: 41, attend: 1, members: [99] } });
        expect(await solo.read('41')).toEqual({ profiles: [profile(41)] });
        expect(solo.load).toHaveBeenCalledWith([41]);
        const updated = fixture({ ...initial, scope: manager, registration: { ...registration, members: [37] } });
        expect(await updated.read()).toEqual({ profiles: [profile(37)] });
    });

    it('does not turn a Desktop role or a different contest ownership into a site permission', async () => {
        const ctx = {} as Context;
        const t = { domainId: 'demo', docId: 'abc', owner: 91 } as unknown as Tdoc;
        const plan = defaultSitePlan(t);
        plan.sites[0].id = 'east';
        const actor = { _id: 83, own: (doc: Tdoc) => doc.owner === 83, role: 'default',
            hasPriv: () => false, hasPerm: () => false };
        const handler = { user: actor };
        markDesk(handler, 'abc', ['control'], 'desk', async () => true);
        const access = () => siteScope(ctx, t, handler.user, plan);
        const desk = fixture({ ...initial, scope: await access() });
        await expect(desk.read()).rejects.toMatchObject({ status: 403 });
        expect(desk.load).not.toHaveBeenCalled();
        plan.sites[0].admins = [83];
        const local = await access();
        expect(local).toEqual(east);
        expect(await fixture({ ...initial, scope: local }).read()).toHaveProperty('profiles');
        plan.sites[0].admins = [];
        await expect(fixture({ ...initial, scope: local }, { ...initial, scope: await access() }).read())
            .rejects.toMatchObject({ status: 403 });
    });

    it('grants local access to an individual assigned to this site', async () => {
        const { read } = fixture({ scope: east, registration: { uid: 31, attend: 1 },
            assignment: { ...assignment, uid: 31, members: undefined } });
        expect(await read('31')).toEqual({ profiles: [profile(31)] });
    });

    const denied: Record<string, Snapshot> = {
        'a job without management scope': { ...initial, scope: { contest: false, siteIds: [] } },
        'a reassigned team': { ...initial, assignment: { ...assignment, siteId: 'west' } },
        'an unassigned team': { scope: east, registration },
        'an expired roster': { ...initial, registration: { ...registration, members: [32, 44] } },
        'an unfinished reservation': { ...initial, assignment: { ...assignment, lease: 'pending' } },
        'a different registration': { ...initial, registration: { ...registration, uid: -1002 } },
        'a withdrawn team': { ...initial, registration: { ...registration, attend: 0 } },
        'a missing registration': { scope: manager, registration: null },
        'a virtual team without members': { scope: manager, registration: { ...registration, members: [] } },
        'a malformed membership': { scope: manager, registration: { ...registration, members: [-42] } },
    };
    it.each(Object.entries(denied))('rejects %s before loading and after concurrent changes', async (_, state) => {
        const before = fixture(state);
        await expect(before.read()).rejects.toMatchObject({ status: 403 });
        expect(before.load).not.toHaveBeenCalled();
        const during = fixture(initial, state);
        await expect(during.read()).rejects.toMatchObject({ status: 403 });
        expect(during.load).toHaveBeenCalledOnce();
    });

    it('rejects substitutions even when the caller still manages the new team', async () => {
        const { read } = fixture(initial, { scope: manager, registration: { ...registration, members: [32, 41] } });
        await expect(read()).rejects.toMatchObject({ status: 403 });
    });

    it('rejects malformed requests before any lookup', async () => {
        const { read, snapshot } = fixture();
        for (const raw of ['', '0', '3e4', ' 31', '1,2', ['-1001'], {}, '9007199254740992'])
            await expect(read(raw)).rejects.toMatchObject({ status: 400 });
        expect(snapshot).not.toHaveBeenCalled();
    });
});
