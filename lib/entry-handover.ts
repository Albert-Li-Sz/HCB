import { type Context, DocumentModel, type Handler, type Tdoc } from 'hydrooj';
import type { CCCamera } from './cc-camera';
import { copyDigest } from './contest-copy';
import { contestClock, currentEpoch, emergencyEntry, entryOf, stagedContest, type Participation } from './contest-entry';
import { contestHistory } from './contest-ops';
import { canEditContest } from './contest-schedule';
import { SubmitError } from './submit';
import { venueKey } from './workstations';
import { siteVenueKey, supportedRule } from './contest-sites';
import { readSitePlan } from './site-store';

const label = (p: Participation) => p.mode === 'cc' ? 'HCB CC' : '浏览器';
const summary = (p: Participation) => ({
    mode: label(p), revision: p.revision, rear: !!p.rear,
});

// Only run when the organizer opens the incident panel. Match a CC heartbeat
// to the active device AND revision, so a replaced seat can never look current.
export async function incidentStatus(ctx: Context, t: Tdoc, showTeams: boolean) {
    const entry = entryOf(t), scope = { domain: t.domainId, tid: String(t.docId) };
    const now = new Date(), key = venueKey(scope.domain, scope.tid);
    const plan = await readSitePlan(ctx, t);
    const ccSites = plan?.sites.filter(s => s.sections.some(r => r.policy === 'cc'));
    const hasCC = ccSites ? ccSites.length > 0 : entry.mode === 'cc';
    const sections = new Set(ccSites?.flatMap(s => s.sections.filter(r => r.policy === 'cc').map(r => s.id + '/' + r.code)));
    const active = new Map(plan?.assignments.filter(a => !a.lease && sections.has(a.siteId + '/' + a.section)).map(a => [a.uid, a]));
    const [pending, received, machines, grants] = await Promise.all([
        ctx.db.collection('hcb.cc.receipts').countDocuments({ ...scope, state: 'pending' }),
        ctx.db.collection('hcb.cc.receipts').countDocuments({ ...scope, state: 'received' }),
        hasCC ? ctx.db.collection('hcb.machines').find({
            key: ccSites ? { $in: ccSites.map(s => siteVenueKey(scope.domain, scope.tid, s.id)) } : key,
            ...currentEpoch(t), device: { $ne: '' } },
            { projection: { device: 1, revision: 1, team: 1, key: 1, siteVersion: 1 } }).toArray() : [],
        hasCC ? ctx.db.collection('hcb.cc.grants').find({
            ...scope, version: entry.revision, machine: { $exists: true }, expires: { $gt: now },
        }, { projection: { machine: 1, lastSeen: 1, clockEcho: 1, team: 1, siteId: 1, siteVersion: 1 } }).toArray() : [],
    ]);
    const seats = plan ? machines.filter(m => {
        const row = active.get(m.team);
        return row && m.key === siteVenueKey(scope.domain, scope.tid, row.siteId) && m.siteVersion === row.version;
    }) : machines;
    const byDevice = new Map(grants.map(g => [g._id, g]));
    const attention: { team: number; seen?: number; offline: boolean }[] = [];
    const window = contestClock(t);
    let offline = 0, synced = 0;
    for (const seat of seats) {
        const g = byDevice.get(seat.device);
        const valid = g?.team === seat.team && g.machine === seat.revision &&
            (!plan || g.siteVersion === seat.siteVersion && g.siteId === active.get(seat.team)?.siteId);
        const seen = valid && g.lastSeen ? +g.lastSeen : undefined;
        const missing = !seen || +now - seen > 45000;
        if (missing) offline++;
        else if (g?.clockEcho === window) { synced++; continue; }
        if (showTeams) attention.push({ team: seat.team, seen, offline: missing });
    }
    attention.sort((a,b) => Number(b.offline) - Number(a.offline) || a.team - b.team);
    return {
        contest: scope.tid, at: +now, begin: +t.beginAt, end: +t.endAt, lock: t.lockAt && !t.unlocked ? +t.lockAt : null, mode: entry.mode,
        ...(plan ? { bySite: true, hasCC } : {}), pending, received, stations: seats.length, offline, synced, waiting: seats.length - synced - offline,
        attention: showTeams ? attention : null,
    };
}

// A change to an already occupied contest must not be an ordinary settings save.
// The contest document is the authority. Late cleanup cannot renew credentials
// or revoke an unrelated contest, or a later return to the same entry mode.
export async function handover(ctx: Context, t: Tdoc, user: Handler['user'], input: Record<string, unknown>,
    reason: string, camera?: Pick<CCCamera, 'close'>) {
    if (!canEditContest(user, t)) throw new SubmitError('请联系有本场编辑权限的主办方切换入口', 403);
    const before = entryOf(t);
    if (!supportedRule(t.rule) || stagedContest(t) || Date.now() >= +t.endAt || before.revision !== input.revision)
        throw new SubmitError('赛程或参赛入口已变化，请重新核对', 409);
    const next = emergencyEntry(before, input.mode, input);
    const scope = { domain: t.domainId, tid: String(t.docId) };
    const key = venueKey(scope.domain, scope.tid);
    const [machines, pending, agents, cameras] = await Promise.all([
        ctx.db.collection('hcb.machines').countDocuments({ key, ...currentEpoch(t), device: { $ne: '' } }),
        ctx.db.collection('hcb.cc.receipts').countDocuments({ ...scope, state: 'pending' }),
        ctx.db.collection('hcb.agents').countDocuments({ ...scope, ...currentEpoch(t), uid: { $exists: true }, expires: { $gt: new Date() } }),
        ctx.db.collection('hcb.cc.cameras').find({ contest: key, expires: { $gt: new Date() }, channel: { $exists: true } },
            { projection: { slot: 1, 'health.backlog': 1 } }).toArray(),
    ]);
    const backlog = cameras.filter(c => (c.health?.backlog || 0) > 0).length;
    const evidence = {
        from: before.mode, mode: next.mode, revision: before.revision, attend: t.attend || 0,
        machines, agents, pending, cameras: cameras.length, backlog,
        rear: !!next.rear,
    };
    // Re-preview on changed risks or schedule, without making a changing frame
    // count an obstacle for the organizer during a network failure.
    const expires = input.preview === true ? Date.now() + 180000 : Number(input.expires);
    const version = copyDigest([scope, user._id, t.beginAt, t.endAt, t.lockAt, before, evidence, expires]);
    if (input.preview === true) return { ...evidence, version, expires };
    if (!reason || input.confirm !== true) throw new SubmitError('请填写原因，通知全场并确认重新入场安排');
    if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 180000 || input.version !== version)
        throw new SubmitError('预览已过期或影响范围有变化，请重新预览后确认', 409);
    const history = contestHistory(ctx);
    const result = await ctx.db.collection('document').updateOne({
        domainId: t.domainId, docType: DocumentModel.TYPE_CONTEST, docId: t.docId, rule: t.rule, hcbSitesRequired: { $ne: true },
        beginAt: t.beginAt, endAt: { $eq: t.endAt, $gt: new Date() }, lockAt: t.lockAt ?? null,
        'hcbEntry.locked': true, 'hcbEntry.mode': before.mode, 'hcbEntry.revision': before.revision,
    }, { $set: { hcbEntry: next } });
    if (!result.matchedCount) {
        await history.write(t, user._id, '应急切换未生效', reason, summary(before), summary(next), true);
        throw new SubmitError('比赛或入口已变更，未重复切换。请刷新核对当前入口', 409);
    }
    await history.write(t, user._id, '应急切换参赛入口', reason, summary(before),
        { ...summary(next), machines, pending, cameras: cameras.length, backlog, agents });
    let warning = '';
    try {
        if (before.mode === 'cc') {
            const grants = ctx.db.collection('hcb.cc.grants');
            const retired = { ...scope, version: { $lt: next.revision } };
            // Close only sessions that actually have paired cameras. The old
            // revision already denies any late pairing and board refresh.
            if (camera) {
                const ids = await ctx.db.collection('hcb.cc.cameras').distinct('grant', { contest: key });
                const paired = await grants.find({ ...retired, _id: { $in: ids } }, { projection: { _id: 1 } }).toArray();
                for (let i = 0; i < paired.length; i += 12)
                    await Promise.all(paired.slice(i, i + 12).map(g => camera.close(g._id)));
            }
            await grants.deleteMany(retired);
        } else {
            const retired = { $or: [{ epoch: { $exists: false } }, { epoch: { $lt: next.revision } }] };
            await Promise.all([
                ctx.db.collection('hcb.agents').deleteMany({ ...scope, ...retired }),
                ctx.db.collection('hcb.seat.codes').deleteMany({ key, ...retired }),
            ]);
        }
    } catch (err) {
        console.warn('[hcb] 旧机位清理失败', key, err);
        warning = '入口已生效，部分旧连接清理延迟。请让选手退出旧端，核对监看状态，勿重复切换。';
        await history.write(t, user._id, '旧机位清理延迟', warning, {}, {}, true);
    }
    return { ok: true, mode: next.mode, revision: next.revision, warning };
}
