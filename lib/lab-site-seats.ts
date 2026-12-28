import { randomUUID } from 'node:crypto';
import type { Context } from 'hydrooj';
import { SiteError, siteVenueKey, type ContestSite, type SitePlan, type SiteSection } from './contest-sites';
import { checkCapacity, manualLimit, ordinaryDesks } from './site-planning';
import type { LabArea } from './lab-seating';
import type { Venue } from './workstations';

const position = (label: string) => Number(label.slice(label.lastIndexOf('-') + 1));
export const deskNumbers = ({ start, count, reserved, disabled }: LabArea) =>
    ({ start, count, reserved: reserved.map(position), disabled: disabled.map(position) });

/** Legacy rooms stored their layout only in the venue. Resolve them read-only
 * for admission and placement until a layout edit persists desks in the plan. */
export async function withLegacyDesks(ctx: Context, plan: SitePlan): Promise<SitePlan> {
    const key = (id: string) => siteVenueKey(plan.domain, plan.tid, id);
    const missing = plan.sites.filter(site => site.sections.some(s => s.kind === 'onsite' && !s.desks));
    if (!missing.length) return plan;
    const sources = await ctx.db.collection('hcb.venues').find({ _id: { $in: missing.map(s => key(s.id)) } },
        { projection: { 'lab.draft.areas': 1 } }).toArray();
    const rooms = new Map(sources.map(v => [v._id, new Map(v.lab?.draft?.areas?.map(a => [a.code, a]))]));
    return { ...plan, sites: plan.sites.map(site => {
        const areas = rooms.get(key(site.id));
        if (!areas?.size) return site;
        return { ...site, sections: site.sections.map(section => {
            const area = section.kind === 'onsite' && !section.desks && areas.get(section.code);
            return area ? { ...section, desks: deskNumbers(area) } : section;
        }) };
    }) };
}

export function matchesDesks(section: SiteSection | undefined, area: LabArea) {
    return section?.name === area.name && (!section.desks || JSON.stringify(section.desks) === JSON.stringify(deskNumbers(area)));
}

function protectSeats(venue: Venue, changed: Map<string, SiteSection | undefined>) {
    const unavailable = new Map([...changed].map(([code, s]) =>
        [code, new Set([...(s?.desks?.disabled ?? []), ...(s?.desks?.reserved ?? [])])]));
    function check(label: string) {
        if (!label) return;
        const code = label.split('-')[0].toUpperCase();
        if (!changed.has(code)) return;
        const section = changed.get(code);
        const n = position(label), start = section?.desks?.start ?? 1;
        if (!section || n < start || n - start >= (section.desks?.count ?? section.capacity) || unavailable.get(code)?.has(n))
            throw new SiteError('座位 ' + label + ' 已排座、发布或配机，请先调整座位并核对配机记录', 409);
    }
    for (const seat of venue.seats ?? []) check(seat.seat);
    for (const team of venue.lab?.draft?.teams ?? []) check(team.seat);
    for (const team of venue.lab?.published?.teams ?? []) check(team.seat);
    for (const device of venue.lab?.devices ?? []) if (device.status === 'approved') check(device.seat);
}

const conflict = () => new SiteError('考点、机房或报名名单已变化，请刷新后核对', 409);

/** Only the selected site's physical sections are writable. The full roster,
 * including pending registrations and unallocated teams, stays server-side. */
export function saveSiteDesks(plan: SitePlan, site: ContestSite) {
    return async (ctx: Context, venue: Venue, areas: LabArea[]) => {
        const index = plan.sites.findIndex(s => s.id === site.id);
        if (index < 0 || venue._id !== siteVenueKey(plan.domain, plan.tid, site.id)) throw conflict();
        const physical = await withLegacyDesks(ctx, plan);
        const byCode = new Map(areas.map(a => [a.code, a]));
        const changed = new Map<string, SiteSection>();
        const sections = site.sections.map((section, i) => {
            if (section.kind !== 'onsite') return section;
            const area = byCode.get(section.code);
            if (!area) throw conflict();
            if (section.desks && matchesDesks(section, area)) return section;
            const desks = deskNumbers(area);
            const ordinary = ordinaryDesks(desks);
            const limit = manualLimit(physical.sites[index].sections[i]);
            const next = { ...section, desks, capacity: limit === undefined ? ordinary : Math.min(limit, ordinary) };
            // At equality a manual limit (including zero) would otherwise look
            // automatic on the next expansion or undo.
            if (limit !== undefined && limit >= ordinary) next.capacityLimit = limit;
            else delete next.capacityLimit;
            changed.set(section.code, next);
            return next;
        });
        if (!changed.size) return;
        protectSeats(venue, changed);
        const sites = physical.sites.slice();
        sites[index] = { ...site, sections };
        checkCapacity({ ...physical, sites }, physical);
        const result = await ctx.db.collection('hcb.sites').updateOne({ _id: plan._id, revision: plan.revision,
            $or: [{ transferHold: { $exists: false } }, { $expr: { $lte: ['$transferHold.until', { $toLong: '$$NOW' }] } }] },
        { $set: { [`sites.${index}.sections`]: sections }, $inc: { revision: 1 } });
        if (!result.matchedCount) throw conflict();
    };
}

/** Serialize a template change with roster imports, seating and publication.
 * A new site has no prior scoped assignments to protect. */
export async function checkSiteSeats(ctx: Context, before: SitePlan, after: SitePlan, commit: () => Promise<void>) {
    const changes = new Map<string, Map<string, SiteSection | undefined>>();
    for (const site of before.sites) {
        const next = after.sites.find(s => s.id === site.id);
        if (!next) continue; // Site removal is checked separately by the route.
        const changed = new Map<string, SiteSection | undefined>();
        for (const old of site.sections) {
            if (old.kind !== 'onsite') continue;
            const section = next.sections.find(s => s.code === old.code && s.kind === 'onsite');
            if (!section || JSON.stringify(old.desks) !== JSON.stringify(section.desks)
                || !section.desks && section.capacity !== old.capacity) changed.set(old.code, section);
        }
        if (changed.size) changes.set(siteVenueKey(before.domain, before.tid, site.id), changed);
    }
    if (!changes.size) return commit();
    const venues = ctx.db.collection('hcb.venues');
    const keys = { _id: { $in: [...changes.keys()] } };
    const labImport = { id: randomUUID(), until: new Date(Date.now() + 60000) };
    const owned = { ...keys, 'labImport.id': labImport.id };
    let committed = false;
    try {
        if (before.revision) await venues.updateMany({ ...keys, $or: [
            { labImport: { $exists: false } }, { 'labImport.until': { $lt: new Date() } },
        ] }, { $set: { labImport } });
        for (const venue of await venues.find(keys).toArray()) {
            if (before.revision && venue.labImport?.id !== labImport.id) throw conflict();
            protectSeats(venue, changes.get(venue._id)!);
        }
        await commit();
        committed = true;
    } finally {
        if (before.revision) await venues.updateMany(owned, { $unset: { labImport: '' }, ...(committed ? { $inc: { revision: 1 } } : {}) });
    }
}
