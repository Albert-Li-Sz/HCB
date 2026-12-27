import type { Participation } from './contest-entry';
import type { SiteKind, SitePolicy, SitePlan } from './contest-site-types';

export type * from './contest-site-types';

export interface SiteEntry {
    siteId: string;
    siteName: string;
    section: string;
    kind: SiteKind;
    policy: SitePolicy;
    entry: Participation;
    entered: boolean;
}

export class SiteError extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

export class SiteNotInitialized extends SiteError {
    constructor() { super('本场考点正在初始化，请稍后重试或联系管理员', 409); }
}

export function siteVenueKey(domain: string, tid: string, siteId = 'main') {
    return domain + '/' + tid + (siteId && siteId !== 'main' ? '/site/' + siteId : '');
}

export function supportedRule(rule: unknown) {
    return rule === 'acm' || rule === 'ioi' || rule === 'strictioi';
}

export function isPointsRule(rule: unknown) {
    return rule === 'ioi' || rule === 'strictioi';
}

/** undefined means a legacy contest, null means no admission yet. Never fall back from null to Web. */
export function resolveSiteEntry(plan: SitePlan | null, base: Participation, team: number): SiteEntry | null | undefined {
    if (!plan) return undefined;
    const row = plan.assignments.find(a => a.uid === team);
    if (!row?.section || row.lease) return null;
    const site = plan.sites.find(s => s.id === row.siteId);
    const section = site?.sections.find(s => s.code === row.section);
    if (!site || !section || row.kind !== section.kind || !['online', 'onsite'].includes(section.kind)
        || !['cc', 'web', 'agent'].includes(section.policy) || (section.kind === 'online' && section.policy !== 'cc')) return null;
    const cc = section.policy === 'cc';
    return {
        siteId: site.id, siteName: site.name, section: section.code,
        kind: section.kind, policy: section.policy, entered: !!row.entered,
        entry: { ...base, mode: cc ? 'cc' : 'web', editor: cc ? 'internal' : 'both', revision: row.version,
            locked: !!row.entered, rear: cc && !!section.rear },
    };
}

export function deskSiteAccess(plan: SitePlan | null, uid: number, manager: boolean) {
    if (!plan) return {};
    const siteAccess = plan.sites.filter(s => manager || s.admins.includes(uid)).map(({ id, name }) => ({ id, name }));
    return { siteManager: !manager && !!siteAccess.length, siteAccess };
}
