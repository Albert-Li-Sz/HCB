import type { Context } from 'hydrooj';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteError } from '../lib/contest-sites';
import { applySiteRegistration } from '../lib/site-registration';

const store = vi.hoisted(() => ({
    readSitePlan: vi.fn(), recoverSiteReservations: vi.fn(),
    registrationSites: vi.fn(), reserveSite: vi.fn(), confirmSite: vi.fn(),
    releaseSite: vi.fn(), removeSiteRegistration: vi.fn(),
}));
const hydro = vi.hoisted(() => ({ team: vi.fn(), teams: vi.fn(), enrolled: vi.fn(), done: vi.fn(), status: vi.fn() }));
vi.mock('../lib/site-store', () => store);
vi.mock('hydrooj', () => ({
    ContestModel: { isDone: hydro.done, getTeamVid: hydro.enrolled, getStatus: hydro.status },
    UserModel: { getVuserById: hydro.team, getVusersByMember: hydro.teams },
    PERM: { PERM_ATTEND_CONTEST: 1n }, PRIV: { PRIV_USER_PROFILE: 1 },
    ValidationError: class extends Error {
        constructor(field: string, _: unknown, message?: string) { super(message || field); }
    },
}));

const east = { id: 'east', name: '东校区', remaining: 3 };
const remote = { id: 'remote', name: '网络考点', remaining: 2 };
const myTeam = { _id: -8, members: [21, 22] };
const plan = { revision: 6 };
function fixture(rule = 'acm') {
    const hooks: Record<string, (h: unknown) => unknown> = {};
    const ctx = { logger: () => ({ warn: vi.fn() }),
        on: (name: string, callback: (h: unknown) => unknown) => { hooks[name] = callback; } } as unknown as Context;
    applySiteRegistration(ctx);
    const tdoc = { domainId: 'school', docId: 'contest', allowTeam: true, rule };
    const postAttend = vi.fn().mockResolvedValue('native response');
    const postRemoveUser = vi.fn().mockResolvedValue('removed');
    const h = {
        tdoc, user: { _id: 21, hasPerm: vi.fn(() => true), hasPriv: vi.fn(() => true) },
        checkPerm: vi.fn(), UiContext: {} as Record<string, unknown>,
        response: { body: { team_vdocs: [myTeam, { _id: -11, members: [25] }] }, addHeader: vi.fn() },
        postAttend, postRemoveUser,
    };
    hooks['handler/before-operation/ContestDetail'](h);
    hooks['handler/before-operation/ContestUser'](h);
    const read = () => hooks['handler/after/ContestDetail#get'](h);
    return { h, ctx, tdoc, read, postAttend, postRemoveUser, hooks };
}

describe('Hydro native registration with contest sites', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        hydro.team.mockResolvedValue(myTeam);
        hydro.status.mockResolvedValue(null);
        store.readSitePlan.mockResolvedValue({ revision: 5 });
        store.recoverSiteReservations.mockResolvedValue(plan);
        store.registrationSites.mockResolvedValue({ sites: [east] });
        store.reserveSite.mockResolvedValue('lease');
        store.confirmSite.mockResolvedValue(undefined);
        store.releaseSite.mockResolvedValue(undefined);
        store.removeSiteRegistration.mockResolvedValue(undefined);
    });

    it('shows personal and team choices without querying unrelated virtual users', async () => {
        const { h, read, ctx, tdoc } = fixture();
        store.registrationSites.mockResolvedValueOnce({ sites: [remote] });
        await read();
        expect(store.readSitePlan).toHaveBeenCalledTimes(1);
        expect(store.registrationSites.mock.calls).toEqual([
            [ctx, tdoc, { uid: 21 }, plan], [ctx, tdoc, { uid: -8, members: myTeam.members }, plan],
        ]);
        expect(h.UiContext.hcbSiteRegistration).toEqual({ sites: [remote], teams: { '-8': [east] } });
        expect(h.response.body).toHaveProperty('hcbSiteRegistration', h.UiContext.hcbSiteRegistration);
        expect(h.response.addHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    });

    it('reads the enrolled team snapshot rather than offering another choice', async () => {
        const { h, read, ctx, tdoc } = fixture();
        Object.assign(h, { team: -8, tsdoc: { attend: 1, members: [21, 24] } });
        const current = { name: east.name, section: 'A', mode: 'web' };
        store.registrationSites.mockResolvedValue({ current, sites: [remote] });
        await read();
        expect(store.readSitePlan).toHaveBeenCalledWith(ctx, tdoc, -8);
        expect(store.registrationSites.mock.calls).toEqual([[ctx, tdoc, { uid: -8, members: [21, 24] }, plan]]);
        expect(h.UiContext.hcbSiteRegistration).toEqual({ current });
    });

    it('includes the same native team choices on a contest discussion sidebar', async () => {
        const { h, tdoc, hooks } = fixture();
        hydro.teams.mockResolvedValue([myTeam]);
        Object.assign(h, { args: { type: 'contest' } });
        Object.assign(h.response, { template: 'discussion_main_or_node.html', body: { vnode: tdoc } });
        await hooks['handler/after/DiscussionNode#get'](h);
        expect(h.UiContext.hcbSiteRegistration).toEqual({ sites: [east], teams: { '-8': [east] } });
        expect(h.response.body.team_vdocs).toEqual([myTeam]);
    });

    it('does not offer a personal signup to an already attending team on a discussion page', async () => {
        const { h, tdoc, hooks } = fixture();
        hydro.enrolled.mockResolvedValue(-8);
        Object.assign(h, { args: { type: 'contest' } });
        Object.assign(h.response, { template: 'discussion_main_or_node.html', body: { vnode: tdoc } });
        await hooks['handler/after/DiscussionNode#get'](h);
        expect(h.response.body).toHaveProperty('vnode.attend', 1);
        expect(store.registrationSites).not.toHaveBeenCalled();
        expect(tdoc).not.toHaveProperty('attend');
    });

    it.each(['acm', 'ioi', 'strictioi'])('passes the team identity and only the site to the store for %s', async rule => {
        const { h, ctx, tdoc, postAttend } = fixture(rule);
        const args = { vuid: '-8', operation: 'attend', code: 'invite', hcbSite: 'east', section: 'R', mode: 'cc', uid: 999 };
        await expect(h.postAttend(args)).resolves.toBe('native response');
        expect(hydro.team).toHaveBeenCalledWith(-8);
        expect(store.reserveSite).toHaveBeenCalledWith(ctx, tdoc, { uid: -8, members: [21, 22], siteId: 'east' });
        expect(postAttend).toHaveBeenCalledWith(args);
        expect(store.confirmSite).toHaveBeenCalledWith(ctx, tdoc, 'lease', 'attend', { uid: -8, members: [21, 22], siteId: 'east' });
        expect(store.releaseSite).not.toHaveBeenCalled();
    });

    it('does not allow an arbitrary team, user or site array to be submitted', async () => {
        const { h, postAttend } = fixture();
        hydro.team.mockResolvedValue({ _id: -11, members: [25] });
        await expect(h.postAttend({ vuid: -11 })).rejects.toThrow('自己');
        await expect(h.postAttend({ vuid: '27' })).rejects.toThrow('vuid');
        await expect(h.postAttend({ hcbSite: ['east', 'remote'] })).rejects.toThrow('考点');
        expect(postAttend).not.toHaveBeenCalled();
        expect(store.reserveSite).not.toHaveBeenCalled();
    });

    it('keeps rank, subscription, permissions and native invitation checks with Hydro', async () => {
        const { h, ctx, tdoc, postAttend } = fixture();
        h.checkPerm.mockImplementationOnce(() => { throw Error('denied'); });
        await expect(h.postAttend({})).rejects.toThrow('denied');
        expect(store.reserveSite).not.toHaveBeenCalled();
        postAttend.mockRejectedValueOnce(Error('invalid invitation'));
        await expect(h.postAttend({ code: 'wrong' })).rejects.toThrow('invalid invitation');
        expect(store.reserveSite).toHaveBeenCalledWith(ctx, tdoc, { uid: 21, siteId: undefined, members: undefined });
        expect(store.releaseSite).toHaveBeenCalledWith(ctx, tdoc, 'lease');
        expect(store.confirmSite).not.toHaveBeenCalled();
    });

    it('blocks a stale full site before native writes and retains a committed lease on storage failure', async () => {
        const { h, postAttend } = fixture();
        store.reserveSite.mockRejectedValueOnce(new SiteError('考点已满', 409));
        await expect(h.postAttend({ hcbSite: 'east' })).rejects.toThrow('考点已满');
        expect(postAttend).not.toHaveBeenCalled();
        store.confirmSite.mockRejectedValueOnce(Error('retry'));
        await expect(h.postAttend({ hcbSite: 'east' })).rejects.toThrow('考点确认中断');
        expect(postAttend).toHaveBeenCalledTimes(1);
        expect(store.releaseSite).not.toHaveBeenCalled();
    });

    it('keeps a native signup when Hydro throws after the attendance status write', async () => {
        const { h, ctx, tdoc, postAttend } = fixture();
        postAttend.mockRejectedValueOnce(Error('counter failed'));
        hydro.status.mockResolvedValueOnce({ attend: 1 });
        await expect(h.postAttend({ vuid: -8, hcbSite: 'east' })).rejects.toThrow('无需重复报名');
        expect(hydro.status).toHaveBeenCalledWith('school', 'contest', -8);
        expect(store.confirmSite).toHaveBeenCalledWith(ctx, tdoc, 'lease', 'attend', { uid: -8, members: [21, 22], siteId: 'east' });
        expect(store.releaseSite).not.toHaveBeenCalled();
    });

    it('leaves an uncertain result for recovery and never reserves again for an existing attendance', async () => {
        const { h, postAttend } = fixture();
        postAttend.mockRejectedValueOnce(Error('interrupted'));
        hydro.status.mockRejectedValueOnce(Error('offline'));
        await expect(h.postAttend({})).rejects.toThrow('无法核对报名结果');
        expect(store.releaseSite).not.toHaveBeenCalled();
        expect(store.confirmSite).not.toHaveBeenCalled();
        Object.assign(h, { tsdoc: { attend: 1 } });
        await expect(h.postAttend({})).rejects.toThrow('无需重复报名');
        expect(store.reserveSite).toHaveBeenCalledTimes(1);
    });

    it('frees the seat only when Hydro has accepted cancellation', async () => {
        const { h, ctx, tdoc, postRemoveUser } = fixture();
        postRemoveUser.mockRejectedValueOnce(Error('already started'));
        await expect(h.postRemoveUser({ uid: -8 })).rejects.toThrow('already started');
        expect(store.removeSiteRegistration).not.toHaveBeenCalled();
        await expect(h.postRemoveUser({ uid: '-8' })).resolves.toBe('removed');
        expect(store.removeSiteRegistration).toHaveBeenCalledWith(ctx, tdoc, -8);
    });

    it('preserves legacy registration and unrelated rules', async () => {
        const { h, read } = fixture();
        store.readSitePlan.mockResolvedValue(null);
        store.reserveSite.mockResolvedValue(null);
        await read();
        expect(h.UiContext).toEqual({});
        expect(store.registrationSites).not.toHaveBeenCalled();
        await expect(h.postAttend({})).resolves.toBe('native response');
        expect(store.confirmSite).not.toHaveBeenCalled();
        const homework = fixture('homework');
        expect(homework.h.postAttend).toBe(homework.postAttend);
        expect(homework.h.postRemoveUser).toBe(homework.postRemoveUser);
    });
});
