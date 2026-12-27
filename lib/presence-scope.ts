import type { ConnectionHandler, Context, Handler, Tdoc } from 'hydrooj';
import { ForbiddenError, PERM } from 'hydrooj';
import { entryOf } from './contest-entry';
import { type SiteEntry, type SitePlan, type SiteScope, type SiteAssignment, type ContestSite } from './contest-sites';
import { readSitePlan, siteScope, siteEntry } from './site-store';
import { deskGrant, isDesk } from './workstations';

interface ObservedTeam extends SiteAssignment {
    cc: boolean;
    rear: boolean;
    siteName: string;
    sectionName: string;
}

/** A site filter can only narrow an existing grant. A missing filter means all
 * authorized sites, never all sites in the contest for a local administrator. */
export function observationScope(plan: SitePlan | null, scope: SiteScope, desk: boolean, grantSites: string[] | undefined, selected: unknown) {
    const denied = () => new ForbiddenError('没有此考点的监考权限');
    if (selected !== undefined && (typeof selected !== 'string' || !selected)) throw denied();
    if (!scope.contest && !desk && !scope.siteIds.length) throw denied();
    if (!plan && (grantSites || scope.siteIds.length && !scope.contest || selected && selected !== 'main')) throw denied();
    const authorized = (siteId: string) => {
        if (grantSites && !grantSites.includes(siteId)) return false;
        if (scope.contest) return true;
        if (scope.siteIds.length) return scope.siteIds.includes(siteId);
        // A pre-existing job is attached to the original room, not new campuses.
        return desk && !grantSites && siteId === 'main';
    };
    const restricted = !!plan && (!scope.contest || !!grantSites);
    const limited = restricted || !!plan && !!selected;
    const sites = new Map<string, ContestSite>();
    const available: { id: string; name: string }[] = [];
    const teams = new Map<number, ObservedTeam>();
    if (plan) {
        for (const s of plan.sites) {
            if (!authorized(s.id)) continue;
            available.push({ id: s.id, name: s.name });
            if (!selected || selected === s.id) sites.set(s.id, s);
        }
        if (!sites.size) throw denied();
        const sections = new Map([...sites].map(([id, s]) => [id, new Map(s.sections.map(r => [r.code, r]))]));
        for (const a of plan.assignments) {
            if (a.lease || !a.section) continue;
            const section = sections.get(a.siteId)?.get(a.section);
            if (!section || section.kind !== a.kind || a.kind === 'online' && section.policy !== 'cc') continue;
            teams.set(a.uid, { ...a, siteName: sites.get(a.siteId)!.name, sectionName: section.name,
                cc: section.policy === 'cc', rear: !!section.rear });
        }
    }
    const uids = limited ? [...teams.keys()] : null;
    return { plan, sites, available, teams, restricted, limited, uids, siteId: selected as string | undefined };
}
export type ObservationScope = ReturnType<typeof observationScope>;

export async function webSite(ctx: Context, t: Tdoc, team: number) {
    const site = await siteEntry(ctx, t, team);
    return site !== null && (site?.entry || entryOf(t)).mode === 'web' ? site : null;
}

export function captureLocation(site: SiteEntry | undefined) {
    return site ? { siteId: site.siteId, siteVersion: site.entry.revision } : {};
}

export function sameCaptureLocation(site: SiteEntry | null | undefined, stored: Pick<ObservedDevice, 'siteId' | 'siteVersion'>) {
    return site !== null && site?.siteId === stored.siteId && site?.entry.revision === stored.siteVersion;
}

export async function readObservation(ctx: Context, t: Tdoc, h: Handler | ConnectionHandler, team?: number) {
    const plan = await readSitePlan(ctx, t, team);
    const scope = await siteScope(ctx, t, h.user, plan);
    const selected = h.request.method?.toUpperCase() === 'POST' ? h.request.body?.siteId : h.request.query?.siteId;
    const desk = isDesk(h, t);
    if (!desk && !scope.contest && !scope.siteIds.length) h.checkPerm(PERM.PERM_EDIT_CONTEST);
    return observationScope(plan, scope, desk, desk ? deskGrant(h)?.siteIds : undefined, selected);
}

export function hasRearCamera(tdoc: Tdoc, plan: SitePlan | null) {
    if (plan) return plan.sites.some(site => site.sections.some(s => s.policy === 'cc' && s.rear));
    const entry = entryOf(tdoc);
    return entry.mode === 'cc' && !!entry.rear;
}

export interface ObservedDevice {
    teamUid?: number | null;
    ccRearTeam?: number;
    recordingTeam?: number | null;
    siteId?: string;
    siteVersion?: number;
}

/** An active stream is identified by the team resolved by the server on socket
 * open. Bare seat labels are not identities, especially across campuses. */
export function observedTeam(scope: ObservationScope, d: ObservedDevice) {
    const uid = d.ccRearTeam ?? d.recordingTeam ?? d.teamUid;
    if (uid == null || !scope.plan) return;
    const row = scope.teams.get(uid);
    if (!row || d.teamUid != null && d.teamUid !== uid) return;
    if (d.siteId !== row.siteId || d.siteVersion !== row.version) return;
    if (d.ccRearTeam != null && (!row.cc || !row.rear)) return;
    return row;
}

/** A newly added team can be watched without reconnecting. Losing a site or an
 * assignment on an open, restricted viewer invalidates existing streams too. */
export function observationRetained(before: ObservationScope, after: ObservationScope) {
    if (!before.limited) return !after.limited;
    for (const id of before.sites.keys()) if (!after.sites.has(id)) return false;
    for (const team of before.teams.values()) {
        const next = after.teams.get(team.uid);
        if (next?.siteId !== team.siteId || next.version !== team.version) return false;
    }
    return true;
}
