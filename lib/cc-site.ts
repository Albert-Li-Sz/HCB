import { entryOf } from './contest-entry';
import { type SiteEntry, type SitePlan } from './contest-sites';

// The anonymous handshake only creates a short-lived code. Its owner, site and
// section are always determined from the authenticated Hydro contestant.
export function hasCC(t: unknown, plan: SitePlan | null) {
    return plan ? plan.sites.some(s => s.sections.some(r => r.policy === 'cc')) : entryOf(t).mode === 'cc';
}

export interface CCBinding {
    siteId?: string;
    section?: string;
    siteVersion?: number;
}

export function ccBinding(site: SiteEntry | undefined): CCBinding {
    return site ? { siteId: site.siteId, section: site.section, siteVersion: site.entry.revision } : {};
}

// A team can move to another CC room or return to its previous one. Checking
// just the mode, or just the contest revision, would revive the old credential.
export function sameCCBinding(site: SiteEntry | null | undefined, grant: CCBinding) {
    if (site === null) return false;
    if (!site) return grant.siteId === undefined && grant.section === undefined && grant.siteVersion === undefined;
    return site.policy === 'cc' && site.entry.mode === 'cc' && site.entry.revision === grant.siteVersion
        && site.siteId === grant.siteId && site.section === grant.section;
}

export function ccLocation(site: SiteEntry | undefined, seat?: { room: string; zone: string; seat: string }) {
    if (!site) return seat ? [seat.room, seat.zone, seat.seat].filter(Boolean).join(' · ') : undefined;
    const location = site.kind === 'online' ? '线上' : '现场';
    return [site.siteName, site.section + ' 区', location, site.kind === 'onsite' && seat?.seat].filter(Boolean).join(' · ');
}

export function awaitingSection(t: unknown) {
    const contact = entryOf(t).contact;
    return '等待分区安排，请联系' + (contact || '比赛管理员') + '。';
}
