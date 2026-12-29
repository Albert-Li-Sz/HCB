import { randomUUID } from 'node:crypto';
import type { Context, Handler, Tdoc } from 'hydrooj';
import { withLegacyDesks } from './lab-site-seats';
import { entryOf } from './contest-entry';
import { resolveSiteEntry, SiteError, SiteNotInitialized, type SiteAssignment, type SitePlan, type SiteScope, type SiteTemplate } from './contest-sites';
import { sectionCapacity, siteAvailability } from './site-planning';
import { sameMembers } from './site-reservations';

interface SiteTemplateDoc extends SiteTemplate { _id: string; domain: string; owner: number }
declare module 'hydrooj' {
    interface Collections {
        'hcb.sites': SitePlan & { transferHold?: { id: string; uid: number; until: number } };
        'hcb.site.templates': SiteTemplateDoc;
    }
}

type Ref = { domainId: string; docId: unknown };
type Actor = Pick<Handler['user'], '_id' | 'role' | 'hasPerm' | 'hasPriv' | 'own'>;
type Registration = { uid: number; members?: number[] };
type SiteRegistration = Registration & { siteId?: string };
const membership = (r: Registration) => r.members?.length ? [...r.members] : [r.uid];
const sameRegistration = (a: Registration, b: Registration) =>
    a.uid === b.uid && sameMembers(membership(a), membership(b));
const planKey = (t: Ref) => t.domainId + '/' + t.docId;
const changed = () => new SiteError('考点或报名名单已变化，请刷新后核对', 409);
const denied = () => new SiteError('无权管理该考点', 403);
const isMixed = (t: Ref) => (t as Ref & { xcpcioProfile?: { kind?: string } }).xcpcioProfile?.kind === 'mixed';
export const sitePlanRequired = (t: Ref) => isMixed(t) || !!(t as Ref & { hcbSitesRequired?: boolean }).hcbSitesRequired;

// Seat and Agent utilities can be used without booting Hydro. Bind host capabilities
// when the plugin is installed instead of loading another copy of the host here.
type Host = Pick<typeof import('hydrooj'), 'PERM' | 'PRIV' | 'ContestModel'>;
const hosts = new WeakMap<Context, Host>();
export function bindSiteHost(ctx: Context, host: Host) {
    hosts.set(ctx, host);
}

export function defaultSitePlan(t: Tdoc, mixed = isMixed(t)): SitePlan {
    const entry = entryOf(t);
    const online = entry.mode === 'cc' && !mixed;
    const agent = mixed || (t as Tdoc & { xcpcioProfile?: { kind?: string } }).xcpcioProfile?.kind === 'xcpc-onsite';
    const main: SitePlan['sites'][number] = {
        id: 'main', name: online ? '网络考点' : '主考点', admins: [], groups: [],
        sections: [{
            code: online ? 'R' : 'A', name: online ? '网络区' : 'A 机房', capacity: Math.max(100, Math.min(5000, t.attend || 0)),
            kind: online ? 'online' : 'onsite', policy: online ? 'cc' : agent ? 'agent' : 'web',
            ...(online && entry.rear ? { rear: true } : {}),
        }],
    };
    const sites = [main];
    if (mixed) sites.push({ id: 'online', name: '网络考点', admins: [], groups: [],
        sections: [{ code: 'R', name: '网络区', capacity: 100, kind: 'online', policy: 'cc' }] });
    return { _id: planKey(t), domain: t.domainId, tid: String(t.docId), revision: 0,
        admins: [...(t.maintainer || [])], onlineGroups: [], sites, assignments: [] };
}

/** Keep the roster out of Hydro's public contest document and out of heartbeat responses. */
export async function readSitePlan(ctx: Pick<Context, 'db'>, t: Ref, team?: number | number[]): Promise<SitePlan | null> {
    const fields = team === undefined ? { projection: { transferHold: 0 } } : { projection: team === 0
        ? { assignments: 0, reservations: 0, onlineGroups: 0, onlineUids: 0, transferHold: 0 }
        : { domain: 1, tid: 1, revision: 1, admins: 1, sites: 1, ccDefaults: 1,
            assignments: Array.isArray(team)
                ? { $filter: { input: '$assignments', as: 'a', cond: { $in: ['$$a.uid', { $literal: team }] } } }
                : { $elemMatch: { uid: team } } } };
    const doc = await ctx.db.collection('hcb.sites').findOne({ _id: planKey(t) }, fields);
    if (doc && !Array.isArray(doc.sites)) throw new SiteError('考点配置异常，请联系管理员检查考点数据', 409);
    if (!doc) {
        if (sitePlanRequired(t)) throw new SiteNotInitialized();
        return null;
    }
    // Hydro's own maintainer list is authoritative even after a native edit.
    return { ...doc, admins: 'owner' in t ? [...((t as Tdoc).maintainer || [])] : doc.admins,
        assignments: doc.assignments ?? [], onlineGroups: doc.onlineGroups ?? [] };
}

export async function initializeMixedSites(ctx: Context, t: Tdoc) {
    const plan = defaultSitePlan(t, true);
    plan.revision = 1;
    await ctx.db.collection('hcb.sites').updateOne({ _id: plan._id }, { $setOnInsert: plan }, { upsert: true });
}

export async function siteScope(ctx: Context, t: Tdoc, user: Actor, plan?: SitePlan | null): Promise<SiteScope> {
    if (!user?._id || user._id <= 1) return { contest: false, siteIds: [] };
    const host = hosts.get(ctx);
    const contest = user.role === 'root' || !!user.own?.(t) ||
        !!host && (!!user.hasPriv?.(host.PRIV.PRIV_EDIT_SYSTEM) || !!user.hasPerm?.(host.PERM.PERM_EDIT_CONTEST));
    const config = plan === undefined ? await readSitePlan(ctx, t, 0) : plan;
    return { contest, siteIds: (config?.sites || []).filter(s => contest || s.admins.includes(user._id)).map(s => s.id) };
}

export async function selectSite(ctx: Context, t: Tdoc, user: Actor, siteId: unknown) {
    const plan = await readSitePlan(ctx, t);
    const scope = await siteScope(ctx, t, user, plan);
    const id = siteId ?? scope.siteIds[0] ?? 'main';
    if (typeof id !== 'string') throw denied();
    const site = plan?.sites.find(s => s.id === id) ?? null;
    // A legacy job is still checked by the caller, and only works at the original site.
    if (plan && !site || !plan && id !== 'main' ||
        !scope.contest && !(scope.siteIds.length ? scope.siteIds.includes(id) : id === 'main')) throw denied();
    return { siteId: id, site, scope, plan };
}

export async function siteEntry(ctx: Context, t: Ref, team: number, plan?: SitePlan | null) {
    return resolveSiteEntry(plan === undefined ? await readSitePlan(ctx, t, team) : plan, entryOf(t), team);
}

export async function lockSiteEntry(ctx: Context, t: Ref, team: number, version: number) {
    const collection = ctx.db.collection('hcb.sites');
    const key = planKey(t);
    const match = { uid: team, version, section: { $ne: '' }, lease: { $exists: false } };
    const updated = await collection.updateOne({ _id: key,
        assignments: { $elemMatch: { ...match, entered: { $ne: true } } } },
    { $set: { 'assignments.$.entered': true }, $inc: { revision: 1 } });
    if (updated.matchedCount) return;
    if (!await collection.findOne({ _id: key, assignments: { $elemMatch: { ...match, entered: true } } },
        { projection: { _id: 1 } })) throw changed();
}

export async function memberships(ctx: Context, plan: SitePlan, registration: Registration) {
    const ids = membership(registration);
    const names = [...new Set([...plan.onlineGroups, ...plan.sites.flatMap(s => s.groups)])];
    if (!names.length) return ids.map(() => [] as string[]);
    const groups = await ctx.db.collection('user.group').find({
        domainId: plan.domain, name: { $in: names }, uids: { $in: ids },
    }).project<{ name: string; uids: number[] }>({ name: 1,
        uids: { $setIntersection: ['$uids', { $literal: ids }] } }).toArray();
    return ids.map(uid => groups.filter(g => g.uids.includes(uid)).map(g => g.name));
}

async function nativeStatus(ctx: Context, t: Tdoc, uid: number) {
    const { ContestModel } = hosts.get(ctx)!;
    return ContestModel.getMultiStatus(t.domainId, { docId: t.docId, uid, attend: 1 })
        .project<Registration>({ uid: 1, members: 1 }).next();
}

const closedMessage = '报名已截止，受邀队伍可切换到团队报名。';
function registrationClosed(plan: SitePlan, uid: number) {
    return !!plan.registrationDeadline && Date.now() >= plan.registrationDeadline && !plan.invitedTeams?.includes(uid)
        && !plan.reservations?.some(row => row.uid === uid && row.expires > Date.now());
}

export async function registrationSites(ctx: Context, t: Tdoc, registration: Registration, snapshot?: SitePlan | null) {
    const plan = snapshot === undefined ? await readSitePlan(ctx, t) : snapshot;
    if (!plan) return null;
    const row = plan.assignments.find(a => a.uid === registration.uid);
    if (row) {
        const site = plan.sites.find(s => s.id === row.siteId);
        const e = resolveSiteEntry(plan, entryOf(t), row.uid);
        return { sites: [], message: row.lease ? '正在确认报名，请稍后刷新。' : '已报名，请刷新查看安排。',
            current: { name: site?.name || '', section: e?.section || '', mode: e?.entry.mode ?? '' as const,
                ...(row.lease ? { pending: true } : {}) } };
    }
    if (registrationClosed(plan, registration.uid)) return { sites: [], message: closedMessage };
    const groups = await memberships(ctx, plan, registration);
    const { sites, message } = siteAvailability(await withLegacyDesks(ctx, plan), groups, membership(registration), registration.uid);
    const hold = plan.reservations?.find(row => row.uid === registration.uid && row.expires > Date.now());
    return { sites: sites.map(({ id, name, remaining }) => ({ id, name, remaining,
        ...(hold?.siteId === id ? { reservedUntil: hold.expires } : {}) })), message };
}

export async function releaseSite(ctx: Context, t: Ref, lease: string | null) {
    if (!lease) return;
    await ctx.db.collection('hcb.sites').updateOne({ _id: planKey(t), 'assignments.lease': lease },
        { $pull: { assignments: { lease } }, $inc: { revision: 1 } });
}

// A slow Hydro write can outlive its lease. Recovery may have committed it
// or already freed the last seat. Never try to take that seat a second time.
async function checkRecoveredSite(ctx: Context, t: Tdoc, expected?: SiteRegistration) {
    if (!expected) throw changed();
    const [status, plan] = await Promise.all([nativeStatus(ctx, t, expected.uid), readSitePlan(ctx, t, expected.uid)]);
    const assigned = plan?.assignments.find(a => a.uid === expected.uid);
    if (!status || !sameRegistration(status, expected))
        throw new SiteError('报名名单发生变化，请刷新比赛页并联系比赛管理员核对参赛队员。', 409);
    if (!assigned || assigned.lease || !sameRegistration(assigned, expected)
        || (expected.siteId && assigned.siteId !== expected.siteId))
        throw new SiteError('Hydro 已记录报名，考点尚未确认。请勿重复报名，请联系比赛管理员在「报名分配」核对考点。', 409);
}

export async function confirmSite(ctx: Context, t: Tdoc, lease: string | null,
    mode: 'attend' | 'recover' = 'attend', expected?: SiteRegistration) {
    if (!lease) return;
    const key = planKey(t);
    const collection = ctx.db.collection('hcb.sites');
    const row = (await collection.findOne({ _id: key, 'assignments.lease': lease },
        { projection: { assignments: { $elemMatch: { lease } } } }))?.assignments?.[0];
    if (!row) return mode === 'recover' ? undefined : checkRecoveredSite(ctx, t, expected);
    if (expected && (!sameRegistration(row, expected) || (expected.siteId && row.siteId !== expected.siteId))) throw changed();
    const status = await nativeStatus(ctx, t, row.uid);
    if (!status || !sameRegistration(status, row)) {
        await releaseSite(ctx, t, lease);
        // The visitor triggering recovery may be unrelated to this registration.
        if (mode === 'recover') return;
        throw new SiteError('队伍名单发生变化，请联系比赛管理员核对考点', 409);
    }
    const updated = await collection.updateOne({ _id: key, 'assignments.lease': lease },
        { $unset: { 'assignments.$.lease': '', 'assignments.$.expires': '' },
            $pull: { reservations: { uid: row.uid } }, $inc: { revision: 1 } });
    if (!updated.matchedCount && mode === 'attend') await checkRecoveredSite(ctx, t, row);
}

export async function removeSiteRegistration(ctx: Context, t: Tdoc, uid: number) {
    const key = planKey(t);
    const plan = await readSitePlan(ctx, t, uid);
    const row = plan?.assignments[0];
    if (!row || await nativeStatus(ctx, t, uid)) return;
    const updated = await ctx.db.collection('hcb.sites').updateOne({
        _id: key, assignments: { $elemMatch: { uid, version: row.version } },
    }, { $pull: { assignments: { uid, version: row.version } }, $inc: { revision: 1 } });
    if (updated.modifiedCount) ctx.broadcast('hcb/seats-changed', key);
}

/** Resolve interrupted reservations against Hydro, never on a timer alone. */
export async function recoverSiteReservations(ctx: Context, t: Tdoc, plan: SitePlan) {
    const now = Date.now();
    const expired = plan.assignments.filter(row => row.lease && (row.expires ?? Infinity) <= now);
    const expiredInvites = plan.reservations?.some(row => row.expires <= now);
    if (!expired.length && !expiredInvites) return plan;
    if (expiredInvites) await ctx.db.collection('hcb.sites').updateOne({
        _id: plan._id, 'reservations.expires': { $lte: now },
    }, { $pull: { reservations: { expires: { $lte: now } } }, $inc: { revision: 1 } });
    for (const row of expired) await confirmSite(ctx, t, row.lease!, 'recover');
    return await readSitePlan(ctx, t) || plan;
}

export async function reserveSite(ctx: Context, t: Tdoc, input: SiteRegistration, adminRevision?: number) {
    const original = await readSitePlan(ctx, t);
    if (!original) return null;
    const plan = await recoverSiteReservations(ctx, t, original);
    if (adminRevision !== undefined && plan.revision !== adminRevision) throw changed();
    if (adminRevision === undefined && registrationClosed(plan, input.uid)) throw new SiteError(closedMessage, 403);
    const memberIds = membership(input);
    const physical = await withLegacyDesks(ctx, plan);
    const { sites: options, message } = siteAvailability(physical, await memberships(ctx, plan, input), memberIds, input.uid);
    const selected = input.siteId ? options.find(s => s.id === input.siteId) : options.length === 1 ? options[0] : undefined;
    if (!selected) throw new SiteError(message || '请选择有资格报名且有余位的考点，若考点已满请联系主办方。', 409);
    const lease = randomUUID();
    const row: SiteAssignment = { uid: input.uid, ...(input.members?.length ? { members: memberIds } : {}),
        siteId: selected.id, kind: selected.kind, section: selected.section, version: plan.revision + 1,
        lease, expires: Date.now() + 120_000 };
    const capacity = physical.sites.find(s => s.id === selected.id)!.sections
        .filter(section => section.kind === selected.kind).reduce((n, section) => n + sectionCapacity(section), 0);
    // One atomic write reserves the slot and every team member. Concurrent registrations
    // need not contend on a contest-wide revision, but an administrator's edit invalidates the pick.
    const now = Date.now();
    if (adminRevision === undefined && registrationClosed(plan, input.uid)) throw new SiteError(closedMessage, 403);
    const held = plan.reservations?.filter(r => r.siteId === selected.id && r.kind === selected.kind && r.expires > now) || [];
    const own = held.find(r => r.uid === input.uid);
    const others = held.filter(r => r !== own).map(r => r.uid);
    // Count a holder only once, including when their lease is concurrently
    // released. A new or cancelled hold invalidates this snapshot.
    const quota = { $lt: [{ $size: { $filter: { input: '$assignments', cond: { $and: [
        { $eq: ['$$this.siteId', selected.id] }, { $eq: ['$$this.kind', selected.kind] },
        ...(others.length ? [{ $not: [{ $in: ['$$this.uid', { $literal: others }] }] }] : []),
    ] } } } }, capacity - others.length] };
    const until = own?.expires ?? (adminRevision === undefined && !plan.invitedTeams?.includes(input.uid) && plan.registrationDeadline);
    const update = await ctx.db.collection('hcb.sites').updateOne({
        ...(adminRevision !== undefined ? { revision: adminRevision } : {}),
        registrationDeadline: plan.registrationDeadline ?? { $exists: false },
        invitedTeams: plan.invitedTeams ?? { $exists: false },
        reservations: plan.reservations ?? { $exists: false },
        _id: plan._id, sites: plan.sites, onlineGroups: plan.onlineGroups,
        onlineUids: plan.onlineUids ?? { $exists: false },
        'assignments.uid': { $nin: [...memberIds, input.uid] }, 'assignments.members': { $nin: memberIds },
        $expr: until ? { $and: [quota, { $lt: [{ $toLong: '$$NOW' }, until] }] } : quota,
    }, { $push: { assignments: row }, $inc: { revision: 1 } });
    if (!update.matchedCount) throw new SiteError('名额或报名信息已变化，请刷新并确认队员没有重复报名。若考点已满请联系主办方。', 409);
    return lease;
}
