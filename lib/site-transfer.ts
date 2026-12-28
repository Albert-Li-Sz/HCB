import { randomUUID } from 'node:crypto';
import type { Context, Tdoc } from 'hydrooj';
import type { CCCamera } from './cc-camera';
import { copyDigest } from './contest-copy';
import { currentEpoch, entryOf, stagedContest } from './contest-entry';
import { contestHistory } from './contest-ops';
import {
    resolveSiteEntry, SiteError, siteVenueKey, type SiteAction, type SiteEntry,
    type SitePlan, type SiteScope, type SiteTransferPreview,
} from './contest-sites';
import { editSitePlan, siteText } from './site-planning';
import { withLegacyDesks } from './lab-site-seats';
import { memberships } from './site-store';

type Transfer = Extract<SiteAction, { action: 'preview-transfer' | 'transfer' }>;
const changed = () => new SiteError('调区预览已过期或影响范围有变化，请重新预览', 409);
const pendingError = () => new SiteError('本队有未确认的提交，请核对回执后再调区', 409);
const labels = { web: 'Web', agent: 'Web + Agent', cc: 'CC' };
const describe = (site: SiteEntry) => [site.siteName, site.section + ' 区', labels[site.policy]].join(' · ');

export function planTransfer(previous: SitePlan, scope: SiteScope, input: Transfer, roster: ReadonlyMap<number, number[]>) {
    const { uid, siteId, section } = input;
    if (!Number.isSafeInteger(uid) || !uid || !section || typeof section !== 'string' || typeof siteId !== 'string')
        throw new SiteError('请选择一支已入场的队伍和目标分区');
    const row = previous.assignments.find(a => a.uid === uid);
    if (!scope.contest && (!scope.siteIds.includes(siteId) || row?.siteId !== siteId))
        throw new SiteError('考点管理员只能在本考点内调区', 403);
    if (!row?.entered || row.lease) throw new SiteError('应急调区仅用于已经入场的队伍');
    if (row.siteId === siteId && row.section === section) throw new SiteError('请另选一个分区');
    const members = roster.get(uid);
    if (!members || members.length !== (row.members?.length || 0) || !members.every(id => row.members?.includes(id)))
        throw new SiteError('报名或队员有变化，请先核对参赛名单', 409);
    // Only the selected row is eligible for this exceptional move. Retain all
    // normal checks on modality, capacity and scope, plus the fresh row version.
    const source = { ...previous, assignments: previous.assignments.map(a => a === row ? { ...row, entered: false } : a) };
    return editSitePlan(source, scope, { action: 'assign', revision: input.revision, uids: [uid], siteId, section }, roster);
}

/** Check AFTER inserting the pending receipt. A simultaneous transfer must either
 * see that receipt or have placed its hold before this read. */
export async function mayForwardSiteSubmission(ctx: Context, t: Tdoc, team: number, version: number) {
    return !!await ctx.db.collection('hcb.sites').findOne({
        _id: siteVenueKey(t.domainId, String(t.docId)), assignments: { $elemMatch: { uid: team, version, entered: true } },
        $or: [{ 'transferHold.uid': { $ne: team } }, { $expr: { $lte: ['$transferHold.until', { $toLong: '$$NOW' }] } }],
    }, { projection: { _id: 1 } });
}

async function move(ctx: Context, previous: SitePlan, next: SitePlan, uid: number, expires: number) {
    const plans = ctx.db.collection('hcb.sites');
    const match = { _id: previous._id, revision: previous.revision };
    const hold = { id: randomUUID(), uid, until: Math.min(expires, Date.now() + 15000) };
    // No Mongo replica set is required. A crashed worker only delays submissions
    // by this one team until the short hold expires. A newer plan wins the CAS.
    const reserved = await plans.updateOne({ ...match, $or: [
        { transferHold: { $exists: false } }, { $expr: { $lte: ['$transferHold.until', { $toLong: '$$NOW' }] } },
    ] }, { $set: { transferHold: hold } });
    if (!reserved.matchedCount) throw changed();
    const owned = { _id: previous._id, 'transferHold.id': hold.id };
    try {
        if (await ctx.db.collection('hcb.cc.receipts').findOne({
            domain: previous.domain, tid: previous.tid, team: uid, state: 'pending',
        }, { projection: { _id: 1 } })) throw pendingError();
        if (!(await plans.replaceOne({ ...owned, revision: previous.revision,
            $expr: { $gt: ['$transferHold.until', { $toLong: '$$NOW' }] } }, next))
            .matchedCount) throw changed();
    } catch (error) {
        await plans.updateOne(owned, { $unset: { transferHold: '' } });
        throw error;
    }
}

export async function siteTransfer(ctx: Context, t: Tdoc, previous: SitePlan, scope: SiteScope, actor: number,
    input: Transfer, roster: ReadonlyMap<number, number[]>, camera?: Pick<CCCamera, 'close'>)
    : Promise<{ plan: SitePlan; transfer?: SiteTransferPreview; warning?: string }> {
    if (stagedContest(t) || Date.now() >= +t.endAt) throw new SiteError('请核对比赛时间，当前不能调区', 409);
    const next = planTransfer(await withLegacyDesks(ctx, previous), scope, input, roster);
    next.sites = previous.sites; // Moving a team must not migrate the venue layout.
    const { siteId, uid, section } = input;
    const base = entryOf(t);
    const before = resolveSiteEntry(previous, base, uid);
    const after = resolveSiteEntry(next, base, uid);
    if (!before || !after) throw changed();
    const target = previous.sites.find(s => s.id === siteId)!;
    const members = roster.get(uid)!;
    if (before.siteId !== siteId && target.groups.length) {
        const groups = await memberships(ctx, previous, { uid, members });
        if (!groups.every(names => names.some(name => target.groups.includes(name))))
            throw new SiteError('队伍中有成员不符合目标考点的报名资格');
    }

    const { domain, tid } = previous;
    const now = new Date(), key = siteVenueKey(domain, tid, before.siteId);
    const old = { siteId: before.siteId, siteVersion: before.entry.revision };
    const team = { domain, tid, team: uid };
    const machine = { key, team: uid, siteVersion: old.siteVersion, ...currentEpoch(t) };
    const users = { $in: [uid, ...members] };
    const agent = { domain, tid, ...old, $or: [{ team: uid }, { team: { $exists: false }, uid: users }] };
    const grant = { ...team, ...old };
    const [pending, stations, sessions, grants] = await Promise.all([
        ctx.db.collection('hcb.cc.receipts').countDocuments({ ...team, state: 'pending' }),
        ctx.db.collection('hcb.machines').find({ ...machine, device: { $ne: '' } },
            { projection: { device: 1, revision: 1 } }).toArray(),
        ctx.db.collection('hcb.agents').find({ ...agent, expires: { $gt: now } },
            { projection: { revision: 1 } }).sort({ _id: 1 }).toArray(),
        ctx.db.collection('hcb.cc.grants').find({ ...grant, expires: { $gt: now } },
            { projection: { machine: 1 } }).sort({ _id: 1 }).toArray(),
    ]);
    const ids = grants.map(g => g._id);
    const feeds = ids.length ? await ctx.db.collection('hcb.cc.cameras').find({
        contest: previous._id, grant: { $in: ids }, expires: { $gt: now }, channel: { $exists: true },
    }, { projection: { slot: 1, 'health.backlog': 1 } }).sort({ _id: 1 }).toArray() : [];
    const queued = feeds.filter(f => (f.health?.backlog || 0) > 0);
    const expires = input.action === 'preview-transfer' ? Date.now() + 180000 : input.expires;
    const evidence = { uid, siteId, section, from: describe(before), to: describe(after), pending,
        machines: stations.length, agents: sessions.length, cameras: feeds.length, backlog: queued.length, expires };
    const version = copyDigest([previous._id, previous.revision, actor, t.beginAt, t.endAt, t.rule, base, old,
        evidence, stations, sessions, grants, feeds.map(f => f._id), queued.map(f => f._id)]);
    if (input.action === 'preview-transfer') return { plan: previous, transfer: { ...evidence, version } };
    if (input.confirm !== true) throw new SiteError('请确认本队需要重新入场');
    const reason = siteText(typeof input.reason === 'string' ? input.reason.trim() : input.reason, '调区原因', 160);
    if (pending) throw pendingError();
    if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 180000 || input.version !== version)
        throw changed();
    await move(ctx, previous, next, uid, Math.min(expires, +t.endAt));
    await contestHistory(ctx).write(t, actor, '应急调区', reason, { 分区: evidence.from, revision: previous.revision },
        { 队伍: uid, 分区: evidence.to, revision: next.revision, 设备: evidence.machines, 录像积压: evidence.backlog });
    for (const id of new Set([previous._id, key, siteVenueKey(domain, tid, siteId)])) ctx.broadcast('hcb/seats-changed', id);

    // The old entry version is already unusable. Never delete submission receipts,
    // past footage, records or any credential issued after the move.
    const results = await Promise.allSettled([
        ...(camera ? ids.map(id => camera.close(id)) : []),
        ctx.db.collection('hcb.cc.grants').deleteMany(grant),
        ctx.db.collection('hcb.agents').deleteMany(agent),
        ctx.db.collection('hcb.seat.codes').deleteMany({ key, uid: users, siteVersion: old.siteVersion }),
        ctx.db.collection('hcb.machines').deleteMany(machine),
    ]);
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) {
        ctx.logger('hcb').warn('应急调区已完成，旧授权清理未完成', failures);
        return { plan: next, warning: '调区已生效，旧授权已失效。请核对旧设备与监看状态，无需重复调区。' };
    }
    return { plan: next };
}
