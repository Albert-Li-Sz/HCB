import type { Context, Tdoc } from 'hydrooj';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applySiteRegistration } from '../lib/site-registration';
import { createLabRoster } from '../lib/lab-roster';
import { incompleteParticipants } from '../lib/registration-attendance';

const mocks = vi.hoisted(() => ({
    load: vi.fn(), getVuserById: vi.fn(), readSitePlan: vi.fn(), recoverSiteReservations: vi.fn(), registrationSites: vi.fn(),
    reserveSite: vi.fn(), releaseSite: vi.fn(),
}));
vi.mock('../lib/registration-service', () => ({ registrationFor: () => ({ load: mocks.load }) }));
vi.mock('../lib/site-store', () => mocks);
vi.mock('hydrooj', () => ({
    ContestModel: { isDone: () => false },
    UserModel: { getVuserById: mocks.getVuserById },
    PERM: { PERM_ATTEND_CONTEST: 1n }, PRIV: { PRIV_USER_PROFILE: 1 },
    ValidationError: class extends Error {
        constructor(field: string, _: unknown, message?: string) { super(message || field); }
    },
}));

const team = { _id: -8, members: [21, 22] };
const complete = { missing: [] as string[] };
const partial = { missing: ['displayName'], school: 'private-school', studentId: 'private-number' };
const cursor = (values: unknown[]) => ({ project: () => ({ toArray: async () => values }), toArray: async () => values });

function fixture(rule = 'acm') {
    const t = { domainId: 'school', docId: 'cup', allowTeam: true, rule } as unknown as Tdoc;
    const hooks: Record<string, (h: unknown) => unknown> = {};
    const users = [
        { _id: 21, unameLower: 'team21', mail: 'fake@onsite.local', priv: 1, contestMode: 'elsewhere' },
        { _id: 22, unameLower: 'team22', mail: 'private@contest.invalid', priv: 1, contestMode: '' },
    ];
    const claims: Record<string, unknown>[] = [];
    const ctx = {
        on: (key: string, hook: (h: unknown) => unknown) => { hooks[key] = hook; },
        db: { collection: (name: string) => ({
            findOne: () => null,
            find: (q: Record<string, any>) => {
                if (name === 'user') return cursor(users.filter(u => !q._id || q._id.$in.includes(u._id)));
                if (name === 'hcb.lab.account-claims') return cursor(claims.filter(c => q._id.$in.includes(c._id)
                    && c.domain === q.domain && c.tid === q.tid && c.joined === q.joined));
                return cursor([]);
            },
        }) },
    } as unknown as Context;
    applySiteRegistration(ctx);
    const postAttend = vi.fn(), postAddUser = vi.fn();
    const h = {
        tdoc: t, user: { _id: 21, hasPriv: () => true, hasPerm: () => true }, checkPerm: vi.fn(),
        response: { body: { team_vdocs: [team, { _id: -9, members: [23] }] }, addHeader: vi.fn() },
        UiContext: {} as Record<string, unknown>, url: () => '/d/school/register-profile',
        postAttend, postAddUser,
    };
    hooks['handler/before-operation/ContestDetail'](h);
    hooks['handler/before-operation/ContestUser'](h);
    return { h, t, ctx, users, claims, postAttend, postAddUser, read: () => hooks['handler/after/ContestDetail#get'](h) };
}

describe('contest registration profiles', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.readSitePlan.mockResolvedValue({ sites: [] });
        mocks.recoverSiteReservations.mockImplementation(async (_ctx, _t, plan) => plan);
        mocks.registrationSites.mockResolvedValue(null);
        mocks.reserveSite.mockResolvedValue(null);
        mocks.getVuserById.mockResolvedValue(team);
        mocks.load.mockResolvedValue(new Map([[21, complete], [22, partial]]));
    });

    it.each(['acm', 'oi'])('leaves ordinary contests to Hydro, including team and manager registration (%s)', async rule => {
        mocks.readSitePlan.mockResolvedValue(null);
        const { h, read, postAttend, postAddUser } = fixture(rule);
        await read();
        expect(h.UiContext.hcbSiteRegistration).toBeUndefined();
        const teamArgs = { vuid: -8 };
        const adminArgs = { uids: [21, 22] };
        await h.postAttend(teamArgs);
        await h.postAddUser(adminArgs);
        expect(postAttend).toHaveBeenCalledWith(teamArgs);
        expect(postAddUser).toHaveBeenCalledWith(adminArgs);
        expect(mocks.load).not.toHaveBeenCalled();
        expect(mocks.reserveSite).not.toHaveBeenCalled();
    });

    it.each(['acm', 'ioi', 'strictioi'])('checks only own teams for managed contests and rechecks on submit (%s)', async rule => {
        const { h, read, postAttend } = fixture(rule);
        await read();
        expect(mocks.load).toHaveBeenCalledWith('school', [21, 22]);
        expect(h.UiContext.hcbSiteRegistration).toEqual({
            profile: { url: '/d/school/register-profile', teamMessages: { '-8': expect.stringContaining('队员') } },
        });
        expect(JSON.stringify(h.UiContext)).not.toMatch(/private|displayName|studentId/);
        await expect(h.postAttend({ vuid: -8 })).rejects.toThrow('队员');
        expect(mocks.reserveSite).not.toHaveBeenCalled();
        await h.postAttend({});
        mocks.load.mockResolvedValue(new Map([[21, complete], [22, complete]]));
        await h.postAttend({ vuid: '-8' });
        expect(postAttend).toHaveBeenCalledTimes(2);
    });

    it('fails closed on absent profiles, ignores unrelated teams and leaves enrolled readers alone', async () => {
        const { h, read } = fixture();
        mocks.load.mockResolvedValue(new Map());
        mocks.getVuserById.mockResolvedValue({ members: [23] });
        await expect(h.postAttend({ vuid: -9 })).rejects.toThrow('自己');
        Object.assign(h, { tsdoc: { attend: 1 } });
        await read();
        expect(mocks.load).not.toHaveBeenCalled();
        const fresh = fixture();
        await expect(fresh.h.postAttend({ uid: 22 })).rejects.toThrow('真实姓名');
        await fresh.read();
        expect(fresh.h.UiContext.hcbSiteRegistration).toMatchObject({ profile: { message: expect.stringContaining('学号') } });
    });

    it('limits exemptions to the marked domain and exact joined claim, rejecting UID reuse', async () => {
        const { t, ctx, claims, users } = fixture();
        mocks.load.mockResolvedValue(new Map([[21, partial], [22, partial]]));
        const missing = () => incompleteParticipants(ctx, t, [21, 22]);
        expect(await missing()).toEqual(new Set([21, 22]));
        users[0].contestMode = 'school';
        claims.push({ _id: 'school/cup/team22', domain: 'school', tid: 'other', joined: true, uid: 22, mail: users[1].mail });
        expect(await missing()).toEqual(new Set([22]));
        claims[0].tid = 'cup';
        expect(await missing()).toEqual(new Set());
        users[1].mail = 'different@contest.invalid';
        expect(await missing()).toEqual(new Set([22]));
    });

    it('checks a native administrator batch before passing any ID to Hydro', async () => {
        const { h, postAddUser } = fixture();
        await expect(h.postAddUser({ uids: '21,-8' })).rejects.toThrow('资料');
        await expect(h.postAddUser({ uids: [21, 22] })).rejects.toThrow('资料');
        expect(postAddUser).not.toHaveBeenCalled();
        await h.postAddUser({ uids: 21 });
        expect(postAddUser).toHaveBeenCalledOnce();
    });

    it('releases a site reservation if the team changed during reservation', async () => {
        const { h, postAttend } = fixture();
        mocks.load.mockResolvedValue(new Map([[21, complete], [22, complete]]));
        mocks.reserveSite.mockResolvedValue('lease');
        mocks.getVuserById.mockResolvedValueOnce(team).mockResolvedValueOnce({ members: [21, 22, 23] });
        await expect(h.postAttend({ vuid: -8 })).rejects.toThrow('成员已变化');
        expect(mocks.releaseSite).toHaveBeenCalledOnce();
        expect(postAttend).not.toHaveBeenCalled();
    });

    it('marks incomplete imports, protects the final write and leaves existing attendance usable', async () => {
        const { t, ctx } = fixture();
        const attend = vi.fn();
        const registrations: unknown[] = [];
        const flags = new Proxy({ PERM_DEFAULT: 1n, PRIV_USER_PROFILE: 1 }, {
            get: (target, key) => Reflect.get(target, key) ?? (String(key).startsWith('PERM_') ? 0n : 0),
        });
        const roster = createLabRoster({
            PERM: flags, PRIV: flags,
            ContestModel: { get: () => t, isDone: () => false, getMultiStatus: () => cursor(registrations), attend },
            DomainModel: { get: () => ({ _id: t.domainId }), getDomainUserMulti: () => cursor([{ uid: 22, join: true }]) },
        } as unknown as typeof import('hydrooj'), ctx);
        const input = [{ username: 'team22', account: 'existing', name: 'contest', members: ['fake'] }];
        const { rows } = await roster.preview(t, input);
        expect(rows[0]).toMatchObject({ action: 'conflict', message: expect.stringContaining('资料') });
        expect(JSON.stringify(rows)).not.toMatch(/private/);
        mocks.load.mockResolvedValueOnce(new Map([[22, complete]])).mockResolvedValueOnce(new Map([[22, complete]]));
        const { revision } = await roster.preview(t, input);
        const result = await roster.apply(t, input, { revision });
        expect(result.rows[0]).toMatchObject({ status: 'failed', message: expect.stringContaining('资料') });
        expect(attend).not.toHaveBeenCalled();
        registrations.push({ uid: 22, attend: 1 });
        expect((await roster.preview(t, input)).rows[0].action).toBe('associate');
    });
});
