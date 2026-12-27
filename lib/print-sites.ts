import { siteVenueKey, type SitePlan, type SiteScope } from './contest-sites';
import { PrintError } from './print';
import { deliverySites } from './teams';

/** Select one physical service queue. A legacy job grant is only for main.
 * Browser contest managers may explicitly view the aggregate balloon board. */
export function serviceSite(plan: SitePlan | null, scope: SiteScope, requested: unknown, legacyJob: boolean, allowAll = false) {
    if (!scope.contest && !scope.siteIds.length && !legacyJob) throw new PrintError('无权管理本场现场服务', 403);
    if (requested != null && typeof requested !== 'string') throw new PrintError('考点编号无效');
    if (!plan) {
        if (requested && requested !== 'main') throw new PrintError('考点不存在或未授权', 403);
        return { id: 'main', name: '', onsite: true };
    }
    if (!requested && allowAll && scope.contest) return { id: '', name: '全部考点', onsite: true };
    const allowed = plan.sites.filter(s => scope.contest || scope.siteIds.includes(s.id)
        || (!scope.siteIds.length && legacyJob && s.id === 'main'));
    const physical = (s: typeof allowed[number]) => s.sections.some(section => section.kind === 'onsite');
    const selected = requested ? allowed.find(s => s.id === requested) : allowed.find(physical) || allowed[0];
    if (!selected) throw new PrintError('考点不存在或未授权', 403);
    return { id: selected.id, name: selected.name, onsite: physical(selected) };
}

/** Hydro print tasks belong to a member account. Balloons belong to the
 * virtual team. An empty authorized set must produce $in:[] on both queues. */
export function serviceFilters(plan: SitePlan | null, siteId = '') {
    const locations = deliverySites(plan);
    if (!locations) return { documents: {}, receipts: {} };
    const owners: number[] = [];
    const teams: number[] = [];
    for (const [uid, location] of locations) {
        if (siteId && location.siteId !== siteId) continue;
        owners.push(uid);
        if (uid === location.team) teams.push(uid);
    }
    return { documents: { owner: { $in: owners } }, receipts: { uid: { $in: teams } } };
}

/** A printer bound to a contest before sites existed belongs to its first
 * site. A catch-all printer never receives a scoped contest by accident. */
export function siteStationKey(contest: string, siteId: string) {
    const [domain, tid] = contest.split('/');
    return siteVenueKey(domain, tid, siteId);
}

export function stationContest(key: string) {
    return key.split('/').slice(0, 2).join('/');
}
