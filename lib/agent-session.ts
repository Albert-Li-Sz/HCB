import type { Context, Tdoc } from 'hydrooj';
import { entryOf, sameEntry } from './contest-entry';
import { desktopId, isSecret } from './desktop-access';
import { autoAccount, loginPolicy, venueKey } from './workstations';
import { enabled } from './contest-features';
import { normalizeIp } from './onsite';

// Never transfer an entire lab roster on a participant or heartbeat request.
// Keep all IP matches so that shared addresses still fail closed.
export function loginVenue(ctx: Context, key: string, address: string, spareUid?: number, withSeat = false) {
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
    return ctx.db.collection('hcb.venues').findOne({ _id: key }, {
        projection: {
            policy: 1, revision: 1, labPublished: 1, 'lab.epoch': 1,
            // A manual-only venue has no address bindings to evaluate on each heartbeat.
            // For mixed rooms only return the fields needed to choose an account.
            seats: { $map: {
                input: { $cond: [manual, withSeat && spareUid ? { $filter: { input: rows, cond: own } } : [],
                    { $filter: { input: rows, cond } }] },
                in: { uid: '$$this.uid', ip: '$$this.ip', login: '$$this.login', ...location },
            } },
        },
    });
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
    const key = venueKey(domain, auth.tid);
    const [machine, venue, current] = await Promise.all([
        ctx.db
            .collection('hcb.machines')
            .findOne({ _id: key + '/' + auth.team, revision: auth.revision, device: auth.device, uid: auth.uid,
                epoch: auth.epoch ?? { $exists: false } }, { projection: { _id: 1 } }),
        loginVenue(ctx, key, ip, auth.uid),
        typeof contest === 'function' ? contest(domain, auth.tid) : contest,
    ]);
    const now = new Date();
    if (!current || current.domainId !== domain || String(current.docId) !== auth.tid || current.rule !== 'acm'
        || entryOf(current).mode !== 'web' || !sameEntry(current, auth) || +current.endAt <= +now || +auth.expires <= +now) return null;
    if (!machine || (venue && loginPolicy(venue, ip, auth.uid) === 'ip' && autoAccount(venue, ip, 0) !== auth.uid)) return null;
    if (auth.labDevice) {
        if (!enabled(current, 'presence') || !venue?.labPublished || !await ctx.db.collection('hcb.venues').findOne({
            _id: key, labPublished: true, 'staff.uid': { $ne: auth.uid }, 'lab.epoch': entryOf(current).epoch || 0,
            'lab.devices': { $elemMatch: {
                id: auth.labDevice, status: 'approved', uid: auth.uid, team: auth.team, opened: true, session: auth.device,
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
    return { auth, contest: current };
}
