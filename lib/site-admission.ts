import { randomUUID } from 'node:crypto';
import { ContestModel, type Context, type Handler, PERM, PRIV, type Tdoc, UserModel } from 'hydrooj';
import { copyDigest } from './contest-copy';
import { stagedContest } from './contest-entry';
import { contestHistory } from './contest-ops';
import { SiteError, supportedRule, type SiteAdmissionAction, type SiteAdmissionPreview,
    type SitePlan, type SiteReservation, type SiteScope } from './contest-sites';
import { withLegacyDesks } from './lab-site-seats';
import { incompleteAccount, incompleteParticipants } from './registration-attendance';
import { siteAvailability, siteText } from './site-planning';
import { openReservations, sameMembers } from './site-reservations';
import { confirmSite, memberships, readSitePlan, releaseSite, reserveSite, siteScope } from './site-store';

export const admissionActions = {
    'preview-admission': '核对补录资格', 'reserve-team': '预留考点名额', 'cancel-reservation': '取消考点预留', 'admit-team': '补录参赛队伍',
};
const conflict = () => new SiteError('队伍、报名名单或考点已变化，请刷新后重新核对', 409);
const denied = () => new SiteError('仅比赛管理员可以办理考点预留与补录', 403);
const duplicate = () => new SiteError('队伍或队员已报名或正在报名，请先核对报名名单');
type Team = { uid: number; name: string; members: number[] };
type Status = { uid: number; members?: number[] };

export function admissionUntil(t: Tdoc) {
    return t.allowTeam && supportedRule(t.rule) && !stagedContest(t) && +t.endAt > Date.now() ? +t.endAt : 0;
}

async function activeTeam(uid: number): Promise<Team> {
    if (!Number.isSafeInteger(uid) || uid >= 0) throw new SiteError('请填写 Hydro 队伍的负数 ID');
    const team = await UserModel.getVuserById(uid);
    const members = team?.members;
    if (!team || team._id !== uid || !Array.isArray(members) || !members.length || new Set(members).size !== members.length ||
        members.some(id => !Number.isSafeInteger(id) || id <= 1)) throw new SiteError('找不到该队伍，或队伍成员无效');
    return { uid, name: team.displayName || team.uname || '队伍 ' + uid, members };
}

async function duplicateStatus(t: Tdoc, { uid, members }: Team) {
    return ContestModel.getMultiStatus(t.domainId, { docId: t.docId, attend: 1,
        $or: [{ uid: { $in: [uid, ...members] } }, { members: { $in: members } }],
    }).project<Status>({ uid: 1, members: 1 }).next();
}

async function inspect(ctx: Context, t: Tdoc, plan: SitePlan, actor: number, uid: number) {
    if (!t.allowTeam) throw new SiteError('请先开启团队报名');
    if (!admissionUntil(t)) throw new SiteError('请核对比赛状态，草稿或已结束的比赛不能预留或补录');
    const team = await activeTeam(uid);
    const { name, members } = team;
    const ids = new Set([uid, ...members]);
    if (plan.assignments.some(a => ids.has(a.uid) || a.members?.some(id => ids.has(id)))) throw duplicate();
    const [status, users, missing, physical, groups] = await Promise.all([
        duplicateStatus(t, team), UserModel.getList(t.domainId, members), incompleteParticipants(ctx, t, members),
        withLegacyDesks(ctx, plan), memberships(ctx, plan, team),
    ]);
    if (status) throw duplicate();
    for (const id of members) {
        const user = users[id];
        if (user?._id !== id || !user.hasPriv(PRIV.PRIV_USER_PROFILE) || !user.hasPerm(PERM.PERM_ATTEND_CONTEST))
            throw new SiteError('有队员账号不可用或没有报名权限，请先核对队员账号');
        if (t.assign?.length && id !== t.owner && !user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)
            && !t.assign.some(group => user.group?.includes(group)))
            throw new SiteError('有队员未获本场比赛的参赛资格，请核对比赛指定用户组');
    }
    if (missing.size) throw new SiteError(incompleteAccount);
    const { sites, message } = siteAvailability(physical, groups, members, uid);
    if (!sites.length) throw new SiteError(message);
    const version = copyDigest([plan._id, plan.revision, actor, t.rule, t.endAt, t.assign, team, sites]);
    const admission: SiteAdmissionPreview = { uid, name, memberCount: members.length, version,
        sites: sites.map(({ id, name, section, remaining }) => ({ id, name, section, remaining })) };
    return { team, sites, admission };
}

async function verifyTeam(t: Tdoc, team: Team, verify: () => Promise<void>) {
    const [current, status] = await Promise.all([activeTeam(team.uid), duplicateStatus(t, team), verify()]);
    if (status) throw duplicate();
    if (current.name !== team.name || !sameMembers(team.members, current.members) || !admissionUntil(t)) throw conflict();
}

async function enroll(ctx: Context, t: Tdoc, plan: SitePlan, team: Team, siteId: string, verify: () => Promise<void>) {
    const { uid, name, members } = team;
    const registration = { uid, members, siteId };
    const lease = await reserveSite(ctx, t, registration, plan.revision);
    if (!lease) throw conflict();
    try {
        await verifyTeam(t, team, verify);
    } catch (error) {
        await releaseSite(ctx, t, lease);
        throw error;
    }

    let warning: string | undefined;
    try {
        // Mirror Hydro's team attendance snapshot. No rank, subscription, or
        // member attributes can be supplied by the administrator's browser.
        await ContestModel.attend(t.domainId, t.docId, uid, { subscribe: 1, displayName: name, members });
    } catch {
        // Hydro can throw after writing the status (e.g. while updating its
        // counter). Never delete a committed signup or free its slot blindly.
        const status = await ContestModel.getStatus(t.domainId, t.docId, uid).catch(() => {
            throw new SiteError('未能确认 Hydro 报名结果，名额已暂留，请刷新核对后再操作', 409);
        });
        if (!status?.attend || status.uid !== uid || !sameMembers(members, status.members || [])) {
            await releaseSite(ctx, t, lease);
            throw new SiteError(status?.attend ? '队伍的实际报名名单已变化，请刷新核对' : 'Hydro 未完成报名，已释放本次补录预占，请核对后再试', 409);
        }
        warning = '已核实 Hydro 报名并安排考点。请核对 Hydro 参赛人数，无需重复补录。';
    }
    try {
        await confirmSite(ctx, t, lease, 'attend', registration);
    } catch (error) {
        if (error instanceof SiteError) throw error;
        throw new SiteError('Hydro 已报名，考点确认中断。请刷新名单核对考点，无需重复补录', 409);
    }
    return warning;
}

/** All changes start from an existing plan. Ordinary contests and the original
 * deadline exception list are independent of these administrator actions. */
export async function siteAdmission(ctx: Context, t: Tdoc, plan: SitePlan, scope: SiteScope, actor: Handler['user'],
    input: SiteAdmissionAction & { revision: number }, grantValid?: () => Promise<boolean>):
    Promise<{ plan: SitePlan; admission?: SiteAdmissionPreview; warning?: string }> {
    if (!scope.contest) throw denied();
    if (plan.revision !== input.revision) throw conflict();
    if (input.action === 'preview-admission') {
        const { admission } = await inspect(ctx, t, plan, actor._id, input.uid);
        return { plan, admission };
    }
    if (input.confirm !== true) throw new SiteError('请确认本次报名操作');
    const verify = async () => {
        const [current, user, granted] = await Promise.all([
            ContestModel.get(t.domainId, t.docId), UserModel.getById(t.domainId, actor._id, actor.scope),
            grantValid ? grantValid() : true,
        ]);
        if (!granted || !current || !user?.hasPriv(PRIV.PRIV_USER_PROFILE) || !(await siteScope(ctx, current, user, plan)).contest)
            throw denied();
        if (input.action !== 'cancel-reservation' && (!admissionUntil(current) || current.rule !== t.rule
            || +current.endAt !== +t.endAt || JSON.stringify(current.assign) !== JSON.stringify(t.assign))) throw conflict();
    };
    const plans = ctx.db.collection('hcb.sites');
    const match = { _id: plan._id, revision: plan.revision };
    const history = contestHistory(ctx);
    const action = admissionActions[input.action];
    const reason = input.action === 'cancel-reservation' ? '管理员取消预留' : siteText(input.reason, '办理原因', 160);
    if (!reason.replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, '')) throw new SiteError('请填写有效的办理原因');
    let warning: string | undefined;
    let detail: object = {};
    try {
        if (input.action === 'cancel-reservation') {
            const hold = openReservations(plan).find(row => row.id === input.id);
            if (!hold) throw new SiteError('预留已失效或队伍正在报名，请刷新名单核对', 409);
            detail = { 队伍: hold.uid, 考点: hold.siteId, 原预留到期: new Date(hold.expires).toISOString() };
            await verify();
            const result = await plans.updateOne({ ...match, 'reservations.id': hold.id },
                { $pull: { reservations: { id: hold.id } }, $inc: { revision: 1 } });
            if (!result.matchedCount) throw conflict();
        } else {
            if (Number.isSafeInteger(input.uid)) detail = { 队伍: input.uid, 考点: plan.sites.find(s => s.id === input.siteId)?.id };
            const { team, sites, admission } = await inspect(ctx, t, plan, actor._id, input.uid);
            const target = sites.find(site => site.id === input.siteId);
            if (!target || input.version !== admission.version) throw conflict();
            detail = { 队伍: team.uid, 考点: target.id, 考点名称: target.name, 人数: team.members.length };
            if (input.action === 'reserve-team') {
                if (plan.reservations?.some(row => row.uid === team.uid))
                    throw new SiteError('本队已有考点预留，请先取消原预留再更改');
                if (!Number.isSafeInteger(input.expires) || input.expires <= Date.now() || input.expires > +t.endAt)
                    throw new SiteError('预留到期时间须晚于当前时间，且不晚于比赛结束');
                const hold: SiteReservation = { ...team, id: randomUUID(), siteId: target.id, kind: target.kind, expires: input.expires };
                detail = { ...detail, 预留到期: new Date(hold.expires).toISOString() };
                await verifyTeam(t, team, verify);
                // Compete on the whole revision: a concurrent signup, move,
                // layout change or another reservation must be re-evaluated.
                const result = await plans.updateOne({ ...match, $expr: { $lt: [{ $toLong: '$$NOW' }, hold.expires] } },
                    { $push: { reservations: hold }, $inc: { revision: 1 } });
                if (!result.matchedCount) throw conflict();
            } else {
                warning = await enroll(ctx, t, plan, team, target.id, verify);
                detail = { ...detail, 分区: target.section || '待分区', ...(warning ? { 提示: warning } : {}) };
            }
        }
    } catch (error) {
        await history.write(t, actor._id, action, reason, { revision: plan.revision },
            { ...detail, 结果: error instanceof SiteError ? error.message : '未确认，请核对报名名单' }, true);
        throw error;
    }
    await history.write(t, actor._id, action, reason, {}, detail);
    ctx.broadcast('hcb/seats-changed', plan._id);
    const next = await readSitePlan(ctx, t);
    if (!next) throw conflict();
    return { plan: next, warning };
}
