import type { Context } from 'hydrooj';
import { desktopId, isSecret } from './desktop-access';
import { autoAccount, loginPolicy, venueKey } from './workstations';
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
            policy: 1, revision: 1,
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

export async function agentSession(ctx: Context, proof: unknown, domain: string, ip: string) {
    if (!isSecret(proof)) return null;
    return agentById(ctx, desktopId(proof), domain, ip);
}

export async function agentById(ctx: Context, id: string, domain: string, ip: string) {
    const auth = await ctx.db.collection('hcb.agents').findOne({ _id: id, domain, expires: { $gt: new Date() } });
    if (!auth?.uid || !auth.team || !auth.device || auth.ip !== ip) return null;
    const key = venueKey(domain, auth.tid);
    const [machine, venue] = await Promise.all([
        ctx.db
            .collection('hcb.machines')
            .findOne({ _id: key + '/' + auth.team, revision: auth.revision, device: auth.device, uid: auth.uid,
                epoch: auth.epoch ?? { $exists: false } }, { projection: { _id: 1 } }),
        loginVenue(ctx, key, ip, auth.uid),
    ]);
    if (!machine || (venue && loginPolicy(venue, ip, auth.uid) === 'ip' && autoAccount(venue, ip, 0) !== auth.uid)) return null;
    return auth;
}
