import type { SitePlan } from './contest-sites';

/** Summarize only currently registered teams. A stale assignment, a partial
 * registration or an unknown section must never count as an admission. */
export function attendanceBySite(plan: SitePlan, enrolled: Iterable<number>) {
    const assignments = new Map(plan.assignments.map(row => [row.uid, row]));
    const sections = new Map(plan.sites.map(site => [site.id, new Map(site.sections.map(section => [section.code, section]))]));
    const modes = plan.sites.flatMap(site => site.sections);
    const sites = new Map(plan.sites.map(site => [site.id, {
        name: site.name, onsite: 0, online: 0, pending: 0, entered: 0,
    }]));
    const totals = {
        count: sites.size, sections: modes.length,
        admins: new Set(plan.sites.flatMap(s => s.admins)).size,
        physical: modes.some(s => s.kind === 'onsite'), remote: modes.some(s => s.kind === 'online'),
        rear: modes.some(s => s.policy === 'cc' && s.rear),
        policies: { web: modes.some(s => s.policy === 'web'), agent: modes.some(s => s.policy === 'agent'),
            onsiteCC: modes.some(s => s.policy === 'cc' && s.kind === 'onsite') },
        onsite: 0, online: 0, pending: 0, noSite: 0, web: 0, agent: 0, onsiteCC: 0, onlineCC: 0, entered: 0,
    };
    for (const uid of enrolled) {
        const row = assignments.get(uid);
        const site = row && sites.get(row.siteId);
        const section = row && sections.get(row.siteId)?.get(row.section);
        if (!row?.section || row.lease || !site || !section || section.kind !== row.kind
            || (section.kind === 'online' && section.policy !== 'cc')) {
            totals.pending++;
            if (site) site.pending++;
            else totals.noSite++;
            continue;
        }
        totals[row.kind]++;
        site[row.kind]++;
        if (row.entered) {
            site.entered++;
            totals.entered++;
        }
        if (row.kind === 'online') totals.onlineCC++;
        else if (section.policy === 'cc') totals.onsiteCC++;
        else totals[section.policy]++;
    }
    return { ...totals, breakdown: [...sites.values()] };
}

export type SiteAttendance = ReturnType<typeof attendanceBySite>;
