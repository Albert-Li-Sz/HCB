import { managesContest } from './contest-manager';
import { ContestModel, ForbiddenError, type Handler, PERM, type Tdoc, UserModel } from 'hydrooj';
import { enabled } from './contest-features';
import { isPointsRule } from './contest-sites';
import { deskGrant, isDesk } from './workstations';
import { pointsTable } from './points';
import { pointsReport } from './points-report';

/** This is a staff view of the native scoreboard. Never feed an IOI journal
 * to the ACM resolver or recompute points from verdicts after a rejudge. */
export async function readPoints(h: Handler, t: Tdoc, service: 'board' | 'results') {
    if (!isPointsRule(t.rule) || !enabled(t, service)) throw new ForbiddenError('本场未启用得分榜或成绩导出');
    const grant = deskGrant(h);
    const job = service === 'board' && isDesk(h, t, 'board') ? 'board' : 'exports';
    const canManage = (doc: Tdoc) => managesContest(h.user, doc);
    if (grant ? grant.siteIds || !isDesk(h, t, job) : !canManage(t))
        throw new ForbiddenError('请使用本场比赛的榜单或成绩导出权限');
    h.checkPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD);
    if (!h.user.own(t)) {
        if (ContestModel.isNotStarted(t)) throw new ForbiddenError('比赛尚未开始');
        if (t.assign?.length && !h.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)) {
            const groups = await UserModel.listGroup(t.domainId, h.user._id);
            if (!groups.some(g => t.assign!.includes(g.name))) throw new ForbiddenError('没有本场比赛的访问权限');
        }
    }
    if (!ContestModel.canShowScoreboard.call(h, t, true)) throw new ForbiddenError('Hydro 暂未向当前账号开放得分榜');
    const [current, rows, users] = await ContestModel.getScoreboard.call(h, t.domainId, t.docId, {
        isExport: false, showDisplayName: false, lockAt: t.unlocked ? undefined : t.lockAt,
    });
    // Hydro loads the contest again. A reschedule, assignment change or role
    // revocation while building a large board must invalidate the response.
    if (current.rule !== t.rule || !enabled(current, service) || current.lockAt?.getTime() !== t.lockAt?.getTime()
        || current.owner !== t.owner || JSON.stringify(current.assign) !== JSON.stringify(t.assign)
        || (!h.user.own(current) && ContestModel.isNotStarted(current))
        || current.unlocked !== t.unlocked || !ContestModel.canShowScoreboard.call(h, current, true)
        || (grant ? !await grant.valid(job) : !canManage(current)))
        throw new ForbiddenError('比赛设置或管理权限已变化，请刷新后重试');
    const base = `/d/${encodeURIComponent(current.domainId)}/contest/${current.docId}`;
    const exportable = enabled(current, 'results') && (!grant || isDesk(h, current, 'exports'));
    return {
        rule: current.rule, title: current.title, locked: ContestModel.isLocked(current),
        publicVisible: ContestModel.canShowScoreboard.call(h, current, false),
        links: { contest: base, scoreboard: base + '/scoreboard', results: base + '/results',
            ...(exportable ? { standings: base + '/results/export/standings' } : {}) },
        points: pointsReport(pointsTable(rows, users)),
    };
}
