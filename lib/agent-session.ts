import type { Context, Tdoc } from 'hydrooj';
import { entryOf, sameEntry } from './contest-entry';
import { desktopId, isSecret } from './desktop-access';
import { autoAccount, loginPolicy, type Venue } from './workstations';
import { venueAccounts, visibleSeats } from './venue-sites';
import { type SitePlan, resolveSiteEntry, siteVenueKey, supportedRule } from './contest-sites';
import { readSitePlan } from './site-store';
import { enabled } from './contest-features';
import { normalizeIp } from './onsite';

// Never transfer an entire lab roster on a participant or heartbeat request.
// Keep all IP matches so that shared addresses still fail closed.
function loginProjection(address: string, spareUid?: number, withSeat = false) {
    const ip = normalizeIp(address);
    const match = { $eq: ['$$this.ip', { $literal: ip }] };
    const own = spareUid ? { $eq: ['$$this.uid', spareUid] } : false;
    const cond = spareUid ? { $or: [match, own] } : match;
    const manual = { $and: [{ $eq: ['$policy', 'manual'] }, { $eq: ['$hasLoginOverrides', false] }] };
    const rows = { $ifNull: ['$seats', []] };
    // Only a status reply needs a seat label. Return it with the policy check
    // from the same revision, even when hundreds of PCs share an address.
    const location = withSeat && spareUid ? {
        room: { $cond: [own, '$$this.room', '$$REMOVE'] },
        zone: { $cond: [own, '$$this.zone', '$$REMOVE'] },
        seat: { $cond: [own, '$$this.seat', '$$REMOVE'] },
    } : {};
    return {
        policy: 1, revision: 1, labPublished: 1, 'lab.epoch': 1,
        // A manual-only venue has no address bindings to evaluate on each heartbeat.
        // For mixed rooms only return the fields needed to choose an account.
        seats: { $map: {
            input: { $cond: [manual, withSeat && spareUid ? { $filter: { input: rows, cond: own } } : [],
                { $filter: { input: rows, cond } }] },
            in: { uid: '$$this.uid', team: '$$this.team', ip: '$$this.ip', login: '$$this.login', siteVersion: '$$this.siteVersion', ...location },
        } },
    };
}

export function loginVenue(ctx: Context, key: string, address: string, spareUid?: number, withSeat = false) {
    return ctx.db.collection('hcb.venues').findOne({ _id: key }, { projection: loginProjection(address, spareUid, withSeat) });
}

// A participant plan normally contains just the caller's team. For IP matches
// involving other accounts, fetch only their assignments before applying any overrides.
export async function currentLoginVenues(ctx: Context, plan: SitePlan, venues: Venue[]) {
    if (venues.every(venue => !venue.seats.length)) return venues;
    const known = new Set(plan.assignments.flatMap(row => [row.uid, ...(row.members || [])]));
    const ids = [...new Set(venues.flatMap(v => v.seats.map(s => s.uid)).filter(uid => !known.has(uid)))];
    if (ids.length) {
        const match = await ctx.db.collection('hcb.sites').findOne({ _id: plan._id }, { projection: {
            assignments: { $filter: { input: '$assignments', as: 'a', cond: { $or: [
                { $in: ['$$a.uid', ids] },
                { $gt: [{ $size: { $setIntersection: [{ $ifNull: ['$$a.members', []] }, ids] } }, 0] },
            ] } } },
        } });
        if (!match) return [];
        plan = { ...plan, assignments: [...plan.assignments, ...(match.assignments || [])] };
    }
    return venues.flatMap(venue => {
        const site = plan.sites.find(s => siteVenueKey(plan.domain, plan.tid, s.id) === venue._id);
        return site ? [visibleSeats(venue, venueAccounts(plan, site))] : [];
    });
}

export async function ipLoginVenues(ctx: Context, plan: SitePlan, ip: string) {
    const candidates = await ctx.db.collection('hcb.venues').find({ domain: plan.domain, tid: plan.tid, 'seats.ip': ip },
        { projection: loginProjection(ip) }).toArray();
    return (await currentLoginVenues(ctx, plan, candidates)).filter(venue => venue.seats.length);
}

export function agentContestLoader(host: Pick<typeof import('hydrooj'), 'ContestModel' | 'ObjectId' | 'NotFoundError'>) {
    return (domain: string, tid: string) => host.ContestModel.get(domain, new host.ObjectId(tid)).catch((err: unknown) => {
        if (err instanceof host.NotFoundError) return null;
        throw err;
    });
}
type AgentContestLoader = ReturnType<typeof agentContestLoader>;

export async function agentSession(ctx: Context, proof: unknown, domain: string, ip: string, loadContest: AgentContestLoader) {
    if (!isSecret(proof)) return null;
    return agentById(ctx, desktopId(proof), domain, ip, loadContest);
}

export async function agentById(ctx: Context, id: string, domain: string, ip: string, contest: Tdoc | AgentContestLoader) {
    const agents = ctx.db.collection('hcb.agents');
    const auth = await agents.findOne({ _id: id, domain, expires: { $gt: new Date() } });
    if (!auth?.uid || !auth.team || !auth.device || auth.ip !== ip) return null;
    const key = siteVenueKey(domain, auth.tid, auth.siteId);
    const [machine, venue, current] = await Promise.all([
        ctx.db
            .collection('hcb.machines')
            .findOne({ _id: key + '/' + auth.team, revision: auth.revision, device: auth.device, uid: auth.uid,
                siteVersion: auth.siteVersion ?? { $exists: false }, epoch: auth.epoch ?? { $exists: false } }, { projection: { _id: 1 } }),
        loginVenue(ctx, key, ip, auth.uid),
        typeof contest === 'function' ? contest(domain, auth.tid) : contest,
    ]);
    const now = new Date();
    if (!current || current.domainId !== domain || String(current.docId) !== auth.tid || !supportedRule(current.rule)
        || !sameEntry(current, auth) || +current.endAt <= +now || +auth.expires <= +now) return null;
    if (!machine) return null;
    const plan = await readSitePlan(ctx, current, auth.team);
    const site = resolveSiteEntry(plan, entryOf(current), auth.team);
    if (plan) {
        const member = plan.assignments.find(a => a.uid === auth.team);
        if (!site || site.policy !== 'agent' || site.kind !== 'onsite' || site.siteId !== auth.siteId
            || site.section !== auth.area || site.entry.revision !== auth.siteVersion
            || (auth.team < 0 ? !member?.members?.includes(auth.uid) : auth.team !== auth.uid)
            || plan.admins.includes(auth.uid) || plan.sites.some(s => s.admins.includes(auth.uid!))) return null;
    } else if (entryOf(current).mode !== 'web' || auth.siteId || auth.siteVersion !== undefined) return null;
    const login = plan && venue ? (await currentLoginVenues(ctx, plan, [venue]))[0] : venue;
    if (venue && (!login || (loginPolicy(login, ip, auth.uid) === 'ip' && autoAccount(login, ip, 0) !== auth.uid))) return null;
    if (auth.labDevice) {
        if (!enabled(current, 'presence') || !venue?.labPublished || !await ctx.db.collection('hcb.venues').findOne({
            _id: key, labPublished: true, 'staff.uid': { $ne: auth.uid }, 'lab.epoch': entryOf(current).epoch || 0,
            'lab.devices': { $elemMatch: {
                id: auth.labDevice, status: 'approved', uid: auth.uid, team: auth.team, opened: true, session: auth.device,
                siteVersion: auth.siteVersion ?? { $exists: false },
            } },
        }, { projection: { _id: 1 } })) return null;
    } else if (venue?.labPublished && venue.lab?.epoch === (entryOf(current).epoch || 0)) return null;
    // An approval can finish after the schedule listener ran. Catch it up while
    // its original authorization is still valid. Older readers cannot shorten it.
    if (+auth.expires < +current.endAt) {
        const update = await agents.updateOne({
            _id: id, domain, tid: auth.tid, revision: auth.revision, device: auth.device,
            expires: { $gt: now },
        }, { $max: { expires: current.endAt } });
        if (!update.matchedCount) return null;
    }
    return { auth, contest: current, site };
}
