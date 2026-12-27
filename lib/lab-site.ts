import { createHash } from 'node:crypto';
import { matchesDesks, saveSiteDesks } from './lab-site-seats';
import type { ContestSite, SiteAssignment, SitePlan, SiteSection } from './contest-sites';
import { LabSeatingError, type LabDraft, type LabTeam } from './lab-seating';
import { deviceIdentity, type LabDevice, type LabState } from './lab-state';

/** Scoped view for one operator request. Never return the plan or other sites' teams to the client. */
export interface LabSite {
    id: string;
    readonly revision: number;
    name: string;
    sections: Map<string, SiteSection>;
    agentAreas: string[];
    placements: Map<number, SiteAssignment>;
    managers: Set<number>;
    canImport: boolean;
    saveDesks: ReturnType<typeof saveSiteDesks>;
}

export function labSite(plan: SitePlan | null, site: ContestSite | null, canImport = false): LabSite | undefined {
    if (!plan) return;
    if (!site) throw new LabSeatingError('请从本场考点中选择机房', 403);
    const sections = new Map(site.sections.filter(s => s.kind === 'onsite').map(s => [s.code, s]));
    const agentAreas = [...sections.values()].filter(s => s.policy === 'agent').map(s => s.code);
    const placements = new Map(plan.assignments.filter(a => a.siteId === site.id && a.kind === 'onsite'
        && !a.lease && sections.has(a.section)).map(a => [a.uid, a]));
    const managers = new Set([...plan.admins, ...plan.sites.flatMap(s => s.admins)]);
    // The contest revision advances whenever a team enters, including other sites.
    // Only changes affecting this seating plan should invalidate a pending edit or export.
    // Keep the token exact in JSON/JS and avoid calculating it on Agent heartbeats.
    let revision: number | undefined;
    return { id: site.id, name: site.name, sections, agentAreas, placements, managers, canImport, saveDesks: saveSiteDesks(plan, site),
        get revision() {
            if (revision === undefined) {
                const roster = [...placements.values()].map(({ uid, section, version, members }) => [uid, section, version,
                    members, (members || [uid]).filter(member => managers.has(member))]);
                revision = createHash('sha256').update(JSON.stringify([site.id, site.name, [...sections.values()], roster]))
                    .digest().readUIntBE(0, 6);
            }
            return revision;
        } };
}

export function roomSite(plan: SitePlan | null, id: unknown) {
    // An omitted site must never silently pick the first of two physical labs.
    const site = id === undefined && plan?.sites.length === 1 && plan.sites[0].id === 'main'
        ? plan.sites[0] : plan?.sites.find(s => s.id === id);
    if (plan ? !site?.sections.some(s => s.kind === 'onsite' && s.policy === 'agent') : id !== undefined)
        throw new LabSeatingError('请使用本考点的机房安装包', 403);
    return labSite(plan, site ?? null);
}

export function labSiteFields(site?: LabSite) {
    return site ? { siteId: site.id, siteName: site.name, siteRevision: site.revision, agentAreas: site.agentAreas,
        managedAreas: true, canImport: site.canImport } : {};
}

function eligibleAgent(site: LabSite, team: number, uid: number, seat: string) {
    const row = site.placements.get(team);
    return row && !site.managers.has(uid) && site.sections.get(row.section)?.policy === 'agent'
        && seat.startsWith(row.section + '-') && (team < 0 ? row.members?.includes(uid) : uid === team) ? row : undefined;
}

export function roomAssignment(site: LabSite | undefined, team: number, uid: number, seat: string) {
    if (!site) return;
    const row = eligibleAgent(site, team, uid, seat);
    if (!row) throw new LabSeatingError('队伍未分配到本考点的 Agent 机房，请联系技术组核对座位', 403);
    return row;
}

export function currentApproval(site: LabSite, device: LabDevice) {
    if (device.status !== 'approved' || !site.agentAreas.length
        || (device.pairArea && !site.agentAreas.includes(device.pairArea))) return false;
    if (!device.seat) return true;
    return !!device.team && !!device.uid && device.siteVersion !== undefined
        && eligibleAgent(site, device.team, device.uid, device.seat)?.version === device.siteVersion;
}

function assigned(site: LabSite, team: LabTeam) {
    const row = site.placements.get(team.team);
    return row && !site.managers.has(team.uid) && (team.team > 0 ? team.team === team.uid : row.members?.includes(team.uid))
        ? row.section : '';
}

/** Preserve physical numbering and spare/disabled positions. A change to a
 * registration never moves the old desk with the team or grants a new device. */
export function siteDraft(site: LabSite, draft: LabDraft): LabDraft {
    const areas = new Map(draft.areas.map(a => [a.code, a]));
    return {
        areas: [...site.sections.values()].map(({ code, name, capacity, desks }) => {
            const saved = areas.get(code);
            if (saved && !desks) return { ...saved, name };
            if (!desks) return { code, name, start: 1, count: capacity, reserved: [], disabled: [] };
            const label = (n: number) => code + '-' + String(n).padStart(2, '0');
            return { code, name, start: desks.start, count: desks.count,
                reserved: desks.reserved.map(label), disabled: desks.disabled.map(label) };
        }),
        teams: siteTeams(site, draft.teams),
    };
}

export function siteTeams(site: LabSite, teams: LabTeam[]) {
    return teams.flatMap(team => {
        const area = assigned(site, team);
        if (!area) return [];
        return [team.area === area ? team : { ...team, area, seat: '', fixed: false }];
    });
}

/** The published view is a historical snapshot. Do not silently reassign its seats. */
export function sitePublication(site: LabSite, published: LabDraft): LabDraft {
    return { areas: published.areas.filter(a => site.sections.has(a.code)),
        teams: published.teams.filter(team => team.area && team.area === assigned(site, team)
            && (team.siteVersion === undefined || team.siteVersion === site.placements.get(team.team)?.version)) };
}

/** Older seat tables remain useful as a reference, but cannot confer access to a new assignment. */
export function needsRepublish(site: LabSite, published: LabDraft, visible: LabDraft) {
    return visible.teams.length !== published.teams.length || visible.teams.some(team => team.siteVersion === undefined)
        || visible.areas.length !== published.areas.length || visible.areas.length !== site.sections.size
        || visible.areas.some(area => !matchesDesks(site.sections.get(area.code), area));
}

export function restrictLab(site: LabSite, lab: LabState): LabState {
    // A seat lock outlives neither its admission policy nor its assignment.
    // Keep the device visible for a fresh approval without handing it to a new team.
    const devices = lab.devices.map(device => {
        if (device.status !== 'approved' || currentApproval(site, device)) return device;
        return deviceIdentity(device.id, device.host, device.os);
    });
    // An external template change retires the old undo snapshot. An ordinary
    // local layout edit can be undone through the same capacity checks as save.
    const undo = lab.undo && lab.draft.areas.length === site.sections.size
        && lab.draft.areas.every(area => matchesDesks(site.sections.get(area.code), area))
        ? { ...lab.undo, teams: siteTeams(site, lab.undo.teams) } : undefined;
    return { ...lab, devices, pairingUntil: site.agentAreas.length ? lab.pairingUntil : 0, draft: siteDraft(site, lab.draft),
        undo };
}

export function checkSiteDraft(site: LabSite, draft: LabDraft) {
    if (draft.areas.length !== site.sections.size || draft.areas.some(area => site.sections.get(area.code)?.name !== area.name))
        throw new LabSeatingError('机房编号和名称由考点分区统一管理，请先在考点中修改', 409);
    if (draft.teams.some(team => !team.area || team.area !== assigned(site, team)))
        throw new LabSeatingError('只能安排队伍所在分区的座位。如需调区，请先在考点中修改', 409);
}
