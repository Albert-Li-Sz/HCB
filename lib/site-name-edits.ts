import { isDeepStrictEqual } from 'node:util';
import type { Context } from 'hydrooj';
import { copyDigest } from './contest-copy';
import type { SiteAction, SitePlan, SiteScope } from './contest-sites';
import { visibleSection } from './site-planning';

const scopedSites = (plan: SitePlan, scope: SiteScope) =>
    scope.contest ? plan.sites : plan.sites.filter(s => scope.siteIds.includes(s.id));
const labelFields = new Set(['action', 'revision', 'settingsKey', 'sites', 'admins', 'onlineGroups', 'onlineUids']);

/** A snapshot of settings visible to this operator, independent of the roster.
 * Include the original names so concurrent renames still require review. */
export function siteSettingsKey(plan: SitePlan, scope: SiteScope) {
    return copyDigest([plan._id, scope, scopedSites(plan, scope), plan.ccDefaults,
        ...(scope.contest ? [plan.admins, plan.onlineGroups, plan.onlineUids, plan.registrationDeadline, plan.invitedTeams] : [])]);
}

/** A matching snapshot alone never authorizes a stale write. Rebuild the
 * visible settings with just the submitted labels and compare every field. */
export function isSiteNameEdit(plan: SitePlan, scope: SiteScope, input: SiteAction) {
    if (input.action !== 'save' || !input.settingsKey || !Array.isArray(input.sites)
        || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > plan.revision
        || Object.keys(input).some(key => !labelFields.has(key))
        || input.admins !== undefined && (!scope.contest || !isDeepStrictEqual(input.admins, plan.admins))
        || input.onlineGroups !== undefined && (!scope.contest || !isDeepStrictEqual(input.onlineGroups, plan.onlineGroups))
        || input.onlineUids !== undefined && (!scope.contest || !isDeepStrictEqual(input.onlineUids, plan.onlineUids || []))
        || input.settingsKey !== siteSettingsKey(plan, scope)) return false;
    let changed = false;
    const sites = scopedSites(plan, scope).map((site, i) => {
        const incoming = input.sites[i];
        if (site.name !== incoming?.name) changed = true;
        return { ...site, name: incoming?.name, sections: site.sections.map((section, j) => {
            const name = incoming?.sections?.[j]?.name;
            if (section.name !== name) changed = true;
            return { ...visibleSection(section), name };
        }) };
    });
    return changed && isDeepStrictEqual(sites, input.sites);
}

/** Validate names via editSitePlan first. Match the actual stored layout
 * (without hydrated legacy desks) and touch only the validated name fields.
 * Even a registration between validation and this write stays intact. */
export async function commitSiteNames(ctx: Context, before: SitePlan, next: SitePlan) {
    const names: Record<string, string> = {};
    const prior: Record<string, string> = {};
    const updated: Record<string, string> = {};
    before.sites.forEach((site, i) => {
        const after = next.sites[i];
        if (site.name !== after.name) {
            names['sites.' + i + '.name'] = after.name;
            prior['考点 ' + site.id] = site.name;
            updated['考点 ' + site.id] = after.name;
        }
        site.sections.forEach((section, j) => {
            const name = after.sections[j].name;
            if (section.name === name) return;
            names['sites.' + i + '.sections.' + j + '.name'] = name;
            const label = '分区 ' + site.id + '/' + section.code;
            prior[label] = section.name;
            updated[label] = name;
        });
    });
    const result = await ctx.db.collection('hcb.sites').findOneAndUpdate({
        _id: before._id, sites: before.sites, admins: before.admins,
        onlineGroups: before.onlineGroups, onlineUids: before.onlineUids ?? { $exists: false },
        ccDefaults: before.ccDefaults ?? { $exists: false },
        registrationDeadline: before.registrationDeadline ?? { $exists: false },
        invitedTeams: before.invitedTeams ?? { $exists: false },
        $or: [{ transferHold: { $exists: false } }, { $expr: { $lte: ['$transferHold.until', { $toLong: '$$NOW' }] } }],
    }, { $set: names, $inc: { revision: 1 } }, { returnDocument: 'after', projection: { transferHold: 0 } });
    if (!result) return null;
    ctx.broadcast('hcb/seats-changed', before._id);
    // An intervening signup belongs to its own operation, not this audit entry.
    return { plan: result, before: { revision: result.revision - 1, ...prior }, after: { revision: result.revision, ...updated } };
}
