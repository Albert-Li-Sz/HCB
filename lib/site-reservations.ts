import type { SiteData, SitePlan, SiteReservation, SiteScope } from './contest-sites';

/** A pending signup borrows its own hold. Failure restores it by removing just
 * the lease. Confirmation removes the hold in the same write as the lease. */
export function openReservations(plan: SitePlan, now = Date.now()) {
    if (!plan.reservations?.length) return [];
    const assigned = new Set(plan.assignments.map(row => row.uid));
    return plan.reservations.filter(row => row.expires > now && !assigned.has(row.uid));
}

export function sameMembers(a: number[], b: number[]) {
    const ids = new Set(a);
    return ids.size === a.length && a.length === b.length && b.every(id => ids.delete(id));
}

export function reservationData(plan: SitePlan, scope: SiteScope): Pick<SiteData, 'reserved' | 'reservations'> {
    if (!plan.reservations?.length) return {};
    const visible: Omit<SiteReservation, 'members'>[] = [];
    const counts = new Map<string, NonNullable<SiteData['reserved']>[number]>();
    const pending = new Set(plan.assignments.filter(row => row.lease).map(row => row.uid));
    const now = Date.now();
    for (const row of plan.reservations) {
        if (row.expires <= now || !scope.contest && !scope.siteIds.includes(row.siteId)) continue;
        const { siteId, kind } = row;
        const key = siteId + ':' + kind;
        counts.set(key, { siteId, kind, count: (counts.get(key)?.count || 0) + 1 });
        if (scope.contest && !pending.has(row.uid)) {
            const { id, uid, name, expires } = row;
            visible.push({ id, uid, name, siteId, kind, expires });
        }
    }
    return { ...(counts.size ? { reserved: [...counts.values()] } : {}),
        ...(visible.length ? { reservations: visible } : {}) };
}
