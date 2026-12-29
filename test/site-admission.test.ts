import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContestModel, type Context, type Handler, PERM, PRIV, type Tdoc } from 'hydrooj';
import { type SiteAdmissionAction, type SitePlan, type SiteReservation } from '../lib/contest-sites';
import { desktopMutation } from '../lib/desktop-access';
import { siteAdmission } from '../lib/site-admission';
import { editSitePlan, siteAvailability } from '../lib/site-planning';
import { reservationData } from '../lib/site-reservations';
import { bindSiteHost, recoverSiteReservations, registrationSites, reserveSite } from '../lib/site-store';

const mock = vi.hoisted(() => ({
    get: vi.fn(), team: vi.fn(), users: vi.fn(), actor: vi.fn(), status: vi.fn(), getStatus: vi.fn(), attend: vi.fn(), missing: vi.fn(),
}));
vi.mock('hydrooj', () => ({
    UserModel: { getVuserById: mock.team, getList: mock.users, getById: mock.actor },
    ContestModel: { get: mock.get, attend: mock.attend, getMultiStatus: mock.status, getStatus: mock.getStatus },
    PERM: { PERM_ATTEND_CONTEST: 1n, PERM_VIEW_HIDDEN_CONTEST: 2n }, PRIV: { PRIV_USER_PROFILE: 1 },
}));
vi.mock('../lib/registration-attendance', () => ({ incompleteParticipants: mock.missing, incompleteAccount: '参赛资料不完整' }));

const whole = { contest: true, siteIds: ['main'] };
const local = { contest: false, siteIds: ['main'] };
const actor = { _id: 5, role: 'root', hasPriv: () => true } as unknown as Handler['user'];
const team = { uid: -101, members: [31, 32] };
const hold = (): SiteReservation => ({ ...team, name: '星河队', id: 'hold-1', siteId: 'main', kind: 'onsite', expires: Date.now() + 60000 });
const account = (id: number) => ({ _id: id, hasPriv: () => true, hasPerm: (perm: bigint) => perm === 1n, group: ['校内'] });

function fixture() {
    const t = { domainId: 'demo', docId: 't', rule: 'acm', allowTeam: true, endAt: new Date(Date.now() + 3600000) } as unknown as Tdoc;
    const plan: SitePlan = {
        _id: 'demo/t', domain: 'demo', tid: 't', revision: 5, admins: [], onlineGroups: [], assignments: [],
        registrationDeadline: Date.now() - 60000, invitedTeams: [-202],
        sites: [{ id: 'main', name: '东校区', groups: [], admins: [], sections: [
            { name: 'A 机房', code: 'A', kind: 'onsite', policy: 'web', capacity: 4,
                desks: { start: 1, count: 3, reserved: [2], disabled: [3] } },
        ] }],
    };
    const vuser = { _id: team.uid, displayName: '星河队', members: team.members };
    const enrolled: { uid: number; members?: number[] }[] = [];
    mock.team.mockResolvedValue(vuser);
    mock.users.mockResolvedValue({ 31: account(31), 32: account(32), 33: account(33) });
    mock.actor.mockResolvedValue(actor);
    mock.missing.mockResolvedValue(new Set());
    mock.get.mockResolvedValue(t);
    mock.status.mockImplementation((_domain, query) => ({ project: () => ({
        next: async () => enrolled.find(row => !query.uid || row.uid === query.uid) || null,
    }) }));
    mock.getStatus.mockImplementation(async (_domain, _tid, uid) => {
        const status = enrolled.find(row => row.uid === uid);
        return status ? { ...status, attend: 1 } : null;
    });
    mock.attend.mockImplementation(async (_domain, _tid, uid, fields) => { enrolled.push({ uid, members: fields.members }); });
    const log = vi.fn();
    // Actual MongoDB filters are covered in sites-hydro.cjs. This small store
    // models interrupted writes and lets tests assert each atomic guard.
    const updateOne = vi.fn(async (filter, change) => {
        if (filter.revision !== undefined && filter.revision !== plan.revision) return { matchedCount: 0 };
        if (change.$push?.reservations) (plan.reservations ||= []).push(change.$push.reservations);
        if (change.$push?.assignments) plan.assignments.push(change.$push.assignments);
        if (change.$pull?.reservations) {
            const { id, uid, expires } = change.$pull.reservations;
            plan.reservations = plan.reservations?.filter(row => id ? row.id !== id : uid ? row.uid !== uid : row.expires > expires.$lte);
        }
        if (change.$pull?.assignments) plan.assignments = plan.assignments.filter(row => row.lease !== change.$pull.assignments.lease);
        if (change.$unset) {
            const row = plan.assignments.find(a => a.lease === filter['assignments.lease'])!;
            delete row.lease;
            delete row.expires;
        }
        plan.revision += change.$inc.revision;
        return { matchedCount: 1 };
    });
    const db = { collection: (name: string) => name === 'hcb.sites'
        ? { findOne: async () => structuredClone(plan), updateOne } : { insertOne: log } };
    const ctx = { db, on: vi.fn(), broadcast: vi.fn() } as unknown as Context;
    bindSiteHost(ctx, { ContestModel, PERM, PRIV });
    const run = (body: SiteAdmissionAction, scope = whole, valid?: () => Promise<boolean>) =>
        siteAdmission(ctx, t, structuredClone(plan), scope, actor, { ...body, revision: plan.revision }, valid);
    const preview = async () => (await run({ action: 'preview-admission', uid: team.uid })).admission!;
    const fields = async () => ({ siteId: 'main', uid: team.uid, confirm: true as const, reason: '赛务审核通过', version: (await preview()).version });
    return { ctx, t, plan, log, updateOne, preview, fields, run, enrolled, vuser };
}

describe('比赛管理员补录与邀请预留', () => {
    beforeEach(() => { vi.resetAllMocks(); });

    it('检查管理范围、比赛状态和 Hydro 队伍 ID，不向考点管理员暴露队伍信息', async () => {
        const { run, t, preview, plan } = fixture();
        await expect(run({ action: 'preview-admission', uid: team.uid }, local)).rejects.toMatchObject({ status: 403 });
        await expect(run({ action: 'preview-admission', uid: 31 })).rejects.toThrow('负数');
        t.allowTeam = false;
        await expect(preview()).rejects.toThrow('开启团队报名');
        Object.assign(t, { allowTeam: true, hcbDraft: 'draft', assign: ['draft'] });
        await expect(preview()).rejects.toThrow('草稿');
        t.assign = [];
        t.endAt = new Date(0);
        await expect(preview()).rejects.toThrow('已结束');
        expect(mock.team).not.toHaveBeenCalled();
        plan.reservations = [hold(), { ...hold(), uid: -99, siteId: 'other' }];
        expect(reservationData(plan, local)).toEqual({ reserved: [{ siteId: 'main', kind: 'onsite', count: 1 }] });
        expect(JSON.stringify(reservationData(plan, whole))).not.toContain('members');
    });

    it('拒绝资料未补齐、受限用户组、无效成员和已有个人或团队报名', async () => {
        const { preview, t, plan, enrolled } = fixture();
        mock.missing.mockResolvedValueOnce(new Set([31]));
        await expect(preview()).rejects.toThrow('资料不完整');
        mock.team.mockResolvedValueOnce({ _id: team.uid, members: [31, 31] });
        await expect(preview()).rejects.toThrow('成员无效');
        mock.users.mockResolvedValueOnce({ 31: account(31) });
        await expect(preview()).rejects.toThrow('账号不可用');
        t.assign = ['校外'];
        await expect(preview()).rejects.toThrow('指定用户组');
        t.assign = ['校内'];
        enrolled.push({ uid: -333, members: [32] });
        await expect(preview()).rejects.toThrow('已报名');
        expect(mock.status).toHaveBeenLastCalledWith('demo', { docId: 't', attend: 1,
            $or: [{ uid: { $in: [-101, 31, 32] } }, { members: { $in: [31, 32] } }] });
        enrolled.length = 0;
        plan.assignments.push({ uid: 31, siteId: 'main', section: 'A', kind: 'onsite', version: 4, lease: 'other' });
        await expect(preview()).rejects.toThrow('已报名');
        expect(mock.attend).not.toHaveBeenCalled();
    });

    it('按普通机位上限预留，旧邀请仍只豁免截止，持有队失败后名额自动恢复', async () => {
        const { ctx, t, plan, run, fields, log, updateOne } = fixture();
        const expires = Date.now() + 45000;
        const before = await fields();
        await run({ action: 'reserve-team', ...before, expires });
        expect(plan.invitedTeams).toEqual([-202]);
        expect(plan.assignments).toEqual([]);
        expect(plan.reservations).toMatchObject([{ ...team, siteId: 'main', expires }]);
        expect(log).toHaveBeenCalledWith(expect.objectContaining({ uid: 5, action: '预留考点名额', reason: before.reason }));
        expect((await registrationSites(ctx, t, team))?.sites).toEqual([{ id: 'main', name: '东校区', remaining: 1, reservedUntil: expires }]);
        expect((await registrationSites(ctx, t, { uid: -202, members: [33] }))?.message).toContain('已满');
        expect((await registrationSites(ctx, t, { uid: 33 }))?.message).toContain('截止');
        expect((await registrationSites(ctx, t, { uid: team.uid, members: [31, 33] }))?.message).toContain('预留名单');
        await expect(run({ action: 'reserve-team', ...await fields(), expires })).rejects.toThrow('已有考点预留');
        await expect(reserveSite(ctx, t, { ...team, siteId: 'other' })).rejects.toThrow('有资格');
        mock.attend.mockRejectedValueOnce(Error('failed'));
        await expect(run({ action: 'admit-team', ...await fields() })).rejects.toThrow('释放');
        expect(updateOne.mock.calls[1][0]).toMatchObject({ revision: 6, reservations: plan.reservations });
        expect(plan.assignments).toEqual([]);
        expect(plan.reservations).toHaveLength(1);
        expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ action: '补录参赛队伍', failed: true }));
        await run({ action: 'cancel-reservation', id: plan.reservations![0].id, confirm: true });
        expect(plan.reservations).toEqual([]);
        expect((await registrationSites(ctx, t, { uid: -202, members: [33] }))?.sites).toHaveLength(1);
        expect((await registrationSites(ctx, t, team))?.message).toContain('截止');
    });

    it('取消、并发写入和到期均不释放已写入的报名，或改变原有队伍', async () => {
        const { ctx, t, plan, fields, run, updateOne } = fixture();
        const before = await fields();
        await expect(run({ action: 'reserve-team', ...before, expires: Date.now() })).rejects.toThrow('到期时间');
        await expect(run({ action: 'reserve-team', ...before, expires: +t.endAt + 1 })).rejects.toThrow('到期时间');
        updateOne.mockResolvedValueOnce({ matchedCount: 0 });
        await expect(run({ action: 'reserve-team', ...before, expires: Date.now() + 5000 })).rejects.toMatchObject({ status: 409 });
        expect(plan.reservations).toBeUndefined();
        plan.reservations = [hold()];
        plan.assignments = [{ ...team, siteId: 'main', section: 'A', kind: 'onsite', version: 4, lease: 'enrolling' }];
        expect(siteAvailability(plan, [[]], [32]).message).toContain('预留');
        expect(siteAvailability(plan, [[], []], [31, 33], team.uid).message).toContain('预留名单');
        await expect(run({ action: 'cancel-reservation', id: 'hold-1', confirm: true })).rejects.toMatchObject({ status: 409 });
        plan.reservations[0].expires = Date.now() - 1;
        expect((await recoverSiteReservations(ctx, t, plan)).reservations).toEqual([]);
        expect(plan.assignments[0].lease).toBe('enrolling');
        expect(siteAvailability(plan, [[]]).sites).toEqual([]);
    });

    it('每项写入重新核对队伍、账号授权和版本，不接受预览以外的考点', async () => {
        const { fields, run, plan, vuser } = fixture();
        const before = await fields();
        await expect(run({ action: 'admit-team', ...before, siteId: 'elsewhere' })).rejects.toMatchObject({ status: 409 });
        mock.team.mockResolvedValueOnce({ ...vuser, members: [31, 33] });
        await expect(run({ action: 'admit-team', ...before })).rejects.toMatchObject({ status: 409 });
        await expect(run({ action: 'admit-team', ...before }, whole, async () => false)).rejects.toMatchObject({ status: 403 });
        expect(plan.assignments).toEqual([]);
        await expect(run({ action: 'admit-team', ...before })).rejects.toMatchObject({ status: 409 });
        expect(mock.attend).not.toHaveBeenCalled();
    });

    it.each([true, false])('原生报名已落库时确认考点并消费一次预留，原生计数异常 %s', async partial => {
        const { plan, fields, run, enrolled, log } = fixture();
        plan.reservations = [hold()];
        if (partial) mock.attend.mockImplementationOnce(async () => { enrolled.push(team); throw Error('counter unavailable'); });
        const result = await run({ action: 'admit-team', ...await fields() });
        expect(!!result.warning).toBe(partial);
        expect(mock.attend).toHaveBeenCalledWith('demo', 't', -101, { subscribe: 1, displayName: '星河队', members: [31, 32] });
        expect(result.plan.assignments).toEqual([{ ...team, siteId: 'main', section: 'A', kind: 'onsite', version: 6 }]);
        expect(result.plan.reservations).toEqual([]);
        expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: '补录参赛队伍', failed: false }));
        expect(JSON.stringify(log.mock.calls)).not.toContain('members');
        await expect(fields()).rejects.toThrow('已报名');
    });

    it('Hydro 报名结果暂不可读时保留预占，恢复后按队员快照对账', async () => {
        const { ctx, t, plan, run, fields, enrolled, log } = fixture();
        plan.reservations = [hold()];
        mock.attend.mockImplementationOnce(async () => { enrolled.push(team); throw Error('network'); });
        mock.getStatus.mockRejectedValueOnce(Error('unavailable'));
        await expect(run({ action: 'admit-team', ...await fields() })).rejects.toThrow('暂留');
        expect(plan.assignments[0].lease).toBeTruthy();
        expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ action: '补录参赛队伍', failed: true }));
        plan.assignments[0].expires = Date.now() - 1;
        const recovered = await recoverSiteReservations(ctx, t, plan);
        expect(recovered.reservations).toEqual([]);
        expect(recovered.assignments).toEqual([{ ...team, siteId: 'main', section: 'A', kind: 'onsite', version: 6 }]);
    });

    it('核对后到写入前变更队员会中止预留和补录，旧预留不会被同一队的新阵容使用', async () => {
        const { plan, run, fields, vuser } = fixture();
        const before = await fields();
        for (const action of ['reserve-team', 'admit-team'] as const) {
            mock.team.mockResolvedValueOnce(vuser).mockResolvedValueOnce({ ...vuser, members: [31, 33] });
            await expect(run({ ...before, action, expires: Date.now() + 45000 })).rejects.toMatchObject({ status: 409 });
        }
        expect(mock.attend).not.toHaveBeenCalled();
        expect(plan.reservations).toBeUndefined();
        expect(plan.assignments).toEqual([]);
    });

    it('预留不能挤走已报名队，缩容、手动分配和并发自助报名共用剩余名额', async () => {
        const { ctx, t, plan, updateOne } = fixture();
        plan.registrationDeadline = 0;
        plan.reservations = [hold()];
        const section = plan.sites[0].sections[0];
        section.capacity = section.desks!.count = 4;
        section.desks!.reserved = [];
        plan.assignments = [{ uid: 40, siteId: 'main', section: 'A', kind: 'onsite', version: 2, entered: true }];
        const shrink = structuredClone(plan.sites);
        shrink[0].sections[0].capacity = 1;
        expect(() => editSitePlan(plan, whole, { action: 'save', sites: shrink, revision: 5 })).toThrow('预留');
        expect(() => editSitePlan(plan, whole, { action: 'assign', uids: [41, 42], siteId: 'main', section: 'A', revision: 5 },
            new Map([[41, []], [42, []]]))).toThrow('预留');
        expect(siteAvailability(plan, [[]], [33]).sites[0].remaining).toBe(1);
        expect(siteAvailability(plan, [[]], [31]).message).toContain('预留');
        await reserveSite(ctx, t, { uid: 33 });
        const match = updateOne.mock.calls[0][0];
        expect(match.reservations).toEqual(plan.reservations);
        expect(match.$expr.$lt[1]).toBe(2);
        await expect(reserveSite(ctx, t, { uid: 34 })).rejects.toThrow('已满');
        expect(plan.assignments[0]).toMatchObject({ uid: 40, entered: true, version: 2 });
    });

    it('Hydro 晚到报名能按同一队员快照和预留考点排区，无需先让出最后一个名额', () => {
        const { plan } = fixture();
        plan.reservations = [hold()];
        const request = { action: 'assign' as const, revision: 5, siteId: 'main', section: 'A', uids: [team.uid] };
        expect(() => editSitePlan(plan, whole, request, new Map([[team.uid, [32, 33]]]))).toThrow('预留队员');
        const result = editSitePlan(plan, whole, request, new Map([[team.uid, [32, 31]]]));
        expect(result.assignments).toEqual([{ uid: team.uid, members: [32, 31], siteId: 'main', section: 'A', kind: 'onsite', version: 6 }]);
        expect(result.reservations).toEqual([]);
        expect(plan.reservations).toHaveLength(1);
    });

    it('Desktop 只允许确认过的补录和到期时间完整的预留请求', () => {
        const path = '/contest/' + 'a'.repeat(24) + '/sites';
        const valid = { action: 'admit-team', uid: -101, siteId: 'main', confirm: true, reason: '赛务核对',
            revision: 5, version: 'a'.repeat(64) };
        expect(desktopMutation(path, valid)).toBe(true);
        for (const body of [{ ...valid, uid: 31 }, { ...valid, confirm: false }, { ...valid, action: 'reserve-team' }])
            expect(desktopMutation(path, body)).toBe(false);
        expect(desktopMutation(path, { ...valid, action: 'reserve-team', expires: Date.now() + 60000 })).toBe(true);
    });
});
