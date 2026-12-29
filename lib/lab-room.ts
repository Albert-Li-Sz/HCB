import { type ConnectionHandler, type Context, ForbiddenError, type Handler, PERM, PRIV, type Tdoc, UserModel } from 'hydrooj';
import { appendAudit } from './audit-routes';
import { entryEpoch, entryOf, sameEntry } from './contest-entry';
import { desktopId, desktopSecret, isSecret } from './desktop-access';
import { checkDeployReceipt, deployApproval, deployClaim, enrollmentDenied, type DeployClaim } from './deploy-enrollment';
import { LabRosterError } from './lab-roster';
import { pollRoom, presenceWriter } from './lab-poll';
import { LabSeatingError, seatKey } from './lab-seating';
import { bindSeat, canCorrectSeat, canRecover, correctSeat, deviceIdentity, deviceState, roomGuard, type LabDevice, type LabState, unlockAt } from './lab-state';
import { labLogo } from './lab-emblems';
import { labActive, labClock, labConflict, labKey, type LabRoster, type LabSession } from './lab-store';
import { currentApproval, roomAssignment, roomSite, type LabSite } from './lab-site';
import { readSitePlan } from './site-store';
import { normalizeIp } from './onsite';

const denied = () => new LabSeatingError('本机未获准入场，请联系机房技术组', 403);
const cookieName = (tid: string) => 'hcb_lab_' + tid;
const scopedDevices = new WeakMap<object, string>();
export const roomDevice = (h: object) => scopedDevices.get(h);
export function roomSiteId(input: unknown) {
    if (input === undefined) return;
    if (typeof input !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(input)) throw denied();
    return input;
}
export const roomDeviceId = (t: Tdoc, secret: string, siteId?: string) =>
    desktopId('HCB room/' + labKey(t, siteId) + '/' + secret).slice(0, 24);
const current = (t: Tdoc, siteId?: string) => ({ _id: labKey(t, siteId), labPublished: true, 'lab.epoch': entryOf(t).epoch || 0 });

// Binding, login and enrollment always read their own documents independently.
// Large rosters, previous drafts and remote assets stay on the database server.
async function snapshot(ctx: Context, t: Tdoc, id: string, siteId?: string, label?: string, claim?: DeployClaim) {
    const filter = { $filter: { input: '$lab.devices', as: 'd', cond: { $eq: ['$$d.id', { $literal: id }] } } };
    const seat = label !== undefined ? { $literal: label } :
        { $let: { vars: { device: { $arrayElemAt: [filter, 0] } }, in: '$$device.seat' } };
    // Return at most one handover. Unbound Agents only need to know whether
    // a handover exists in their area until the volunteer types a seat code.
    const replacements = { $let: { vars: { device: { $arrayElemAt: [filter, 0] } }, in: { $slice: [{ $filter: {
        input: { $ifNull: ['$lab.replacements', []] }, as: 'r',
        cond: label !== undefined ? { $eq: ['$$r.seat', { $literal: label }] } : { $and: [
            { $eq: ['$$device.seat', ''] }, { $eq: ['$$device.status', 'approved'] },
            { $or: [{ $eq: [{ $ifNull: ['$$device.pairArea', ''] }, ''] },
                { $eq: [{ $arrayElemAt: [{ $split: ['$$r.seat', '-'] }, 0] }, '$$device.pairArea'] }] },
        ] },
    } }, 1] } } };
    const row = await ctx.db.collection('hcb.venues').findOne(current(t, siteId), {
        projection: {
            ...(claim ? { ['lab.deploy.' + claim.machineId]: 1 } : {}),
            'lab.settings': 1, 'lab.replacements': replacements, 'lab.pairingUntil': 1, 'lab.publishedVersion': 1, 'lab.devices': filter,
            'lab.published.teams': { $let: { vars: { seat }, in: { $filter: {
                input: '$lab.published.teams', as: 'team',
                cond: { $and: [{ $ne: ['$$seat', ''] }, { $eq: ['$$team.seat', '$$seat'] }] },
            } } } },
        },
    });
    const lab = row?.lab;
    return { lab, device: lab?.devices.find(d => d.id === id) };
}

// The room key identifies the installation. A MAC-derived inventory label, host
// or IP alone is never sufficient for approval. Check and consume on the same
// venue write so concurrent boots cannot claim a grant for different room keys.
async function enroll(ctx: Context, t: Tdoc, lab: LabState, site: LabSite | undefined, claim: DeployClaim,
    before: LabDevice | undefined, candidate: LabDevice) {
    const approved = deployApproval(lab, claim, candidate, labClock(t), site);
    const { machineId, digest } = claim;
    const path = 'lab.deploy.' + machineId;
    const now = Date.now();
    if (now >= +t.endAt) throw enrollmentDenied();
    const result = await ctx.db.collection('hcb.venues').updateOne({
        ...current(t, site?.id), 'lab.publishedVersion': lab.publishedVersion, 'lab.pairingUntil': { $gt: now },
        [path + '.digest']: digest, [path + '.expiresAt']: { $gt: now },
        'lab.devices.enrollment.machineId': { $ne: machineId },
        ...(before ? { 'lab.devices': { $elemMatch: { id: before.id, status: 'pending' as const, seat: '' } } }
            : { 'lab.devices.id': { $ne: candidate.id }, 'lab.devices.4999': { $exists: false } }),
    }, {
        $unset: { [path]: '' }, $inc: { revision: 1 },
        ...(before ? { $set: { 'lab.devices.$': approved } } : { $push: { 'lab.devices': approved } }),
    });
    if (!result.matchedCount) return;
    const grant = lab.deploy![machineId];
    await appendAudit(ctx, {
        domain: t.domainId, tid: String(t.docId), uid: grant.operator, device: 'Agent ' + approved.id,
        scope: 'seats', action: '使用装机凭据批准设备', target: grant.batchId + ' · ' + grant.pairArea, status: 200, outcome: 'ok',
    });
    return approved;
}

// Match the previously seen binding and its admission state, not a global
// revision. Two different desks can enter together without invalidating one another.
async function replaceDevice(ctx: Context, t: Tdoc, lab: LabState, before: LabDevice, after: LabDevice, siteId?: string, binding = false) {
    const recovery = binding && lab.replacements?.find(row => row.seat === after.seat);
    const fields = {
        id: before.id, status: before.status, seat: before.seat, override: before.override, opened: before.opened, manual: before.manual,
        pairArea: before.pairArea ?? { $exists: false },
        siteVersion: before.siteVersion ?? { $exists: false },
        binding: before.binding ?? { $exists: false }, session: before.session ?? { $exists: false },
    };
    const result = await ctx.db.collection('hcb.venues').updateOne({
        ...current(t, siteId), 'lab.publishedVersion': lab.publishedVersion, 'lab.devices': { $elemMatch: fields },
        'lab.settings.gate': lab.settings.gate, 'lab.settings.minutes': lab.settings.minutes, 'lab.settings.policy': lab.settings.policy,
        'lab.settings.kiosk': lab.settings.kiosk || { $ne: true },
        ...(binding ? {
            ...(recovery ? { 'lab.replacements': { $elemMatch: { id: recovery.id, manual: recovery.manual } } }
                : { 'lab.pairingUntil': { $gt: Date.now() }, 'lab.replacements.seat': { $ne: after.seat } }),
            'lab.devices.seat': { $ne: after.seat },
            'lab.devices.uid': { $ne: after.uid }, 'lab.devices.team': { $ne: after.team },
        } : {}),
    }, { $set: { 'lab.devices.$[selected]': after }, $inc: { revision: 1 },
        ...(recovery ? { $pull: { 'lab.replacements': { id: recovery.id } } } : {}) },
    { arrayFilters: [{ 'selected.id': before.id }] });
    if (!result.matchedCount) throw labConflict();
}

async function observe(ctx: Context, t: Tdoc, device: LabDevice, ip: string, input: Record<string, unknown>, siteId?: string,
    report = presenceWriter(ctx)) {
    const at = Date.now();
    const { id, session } = device;
    const _id = labKey(t, siteId) + '/' + id;
    // Only record advisory launch telemetry for the currently issued ticket.
    // It can never authenticate a user or count as an actual Hydro login.
    const stage = input.launch;
    const launch = input.action === 'status' && session && input.attempt === session
        && (stage === 'browser' || stage === 'desktop' || stage === 'failed') ? { session, stage } as const : null;
    // Expire stale network metadata independently of the contest seating plan.
    await report({ _id,
        domain: t.domainId, tid: String(t.docId), ...(siteId ? { siteId } : {}), id, ip, launch, lastSeen: new Date(at), expires: new Date(at + 86400000),
        guard: roomGuard(device.os, input.guard),
    });
}

async function issue(ctx: Context, t: Tdoc, roster: LabRoster, lab: LabState, d: LabDevice, ip: string, guarded: boolean, siteId?: string) {
    if (!d.binding || !d.uid || !d.team || !['released', 'opened'].includes(deviceState(d, lab.settings, labClock(t)))) throw denied();
    await roster.validateParticipants(t, [{ uid: d.uid, team: d.team }], siteId);
    if (Date.now() >= +t.endAt) throw denied();
    const ticket = desktopSecret();
    const proof = d.manual ? '' : desktopSecret();
    const record: LabSession = {
        _id: desktopId(ticket), domain: t.domainId, tid: String(t.docId), id: d.id, binding: d.binding, ip,
        uid: d.uid, team: d.team, seat: d.seat, manual: d.manual, guarded, ...entryEpoch(t),
        ...(siteId ? { siteId, siteVersion: d.siteVersion } : {}),
        until: new Date(Math.min(+t.endAt, Date.now() + 45000)), expires: t.endAt,
        ...(proof ? { grant: desktopId(proof) } : {}),
    };
    const sessions = ctx.db.collection('hcb.lab.sessions');
    await sessions.insertOne(record);
    try {
        await replaceDevice(ctx, t, lab, d, { ...d, session: record._id, opened: false, override: d.opened ? 'release' : d.override }, siteId);
    } catch (error) {
        await sessions.deleteOne({ _id: record._id });
        throw error;
    }
    if (d.session) await Promise.all([
        sessions.deleteOne({ _id: d.session }),
        ctx.db.collection('hcb.agents').deleteMany({ domain: t.domainId, tid: record.tid, device: d.session }),
    ]);
    return { ticket, ...(proof ? { proof } : {}) };
}

export async function roomRequest(ctx: Context, t: Tdoc, roster: LabRoster, input: Record<string, unknown>, secret: string, address: string,
    enrollment?: unknown) {
    const requestedSite = roomSiteId(input.siteId);
    const id = roomDeviceId(t, secret, requestedSite);
    const { action } = input;
    const clock = labClock(t);
    const ip = normalizeIp(address);
    const inactive = { id, ...(requestedSite ? { siteId: requestedSite } : {}), state: clock.now >= clock.endAt ? 'ended' : 'revoked',
        canBind: false, now: clock.now, beginAt: clock.beginAt };
    if (!isSecret(secret) || !ip) throw denied();
    if (input.observe !== undefined && (action !== 'status' || typeof input.observe !== 'boolean')) throw denied();
    const claim = deployClaim(labKey(t, requestedSite), input, enrollment, secret);
    const readOnly = action === 'status' && input.observe === false;
    const pairing = action === 'bind' || action === 'correct';
    const label = pairing && typeof input.seat === 'string' ? seatKey(input.seat) : undefined;
    const poll = action === 'status' ? await pollRoom(ctx, t, current(t, requestedSite), id) : undefined;
    let { lab, device } = poll || await snapshot(ctx, t, id, requestedSite, label, claim);
    if (pairing && device?.status !== 'approved') throw denied();
    // The public site ID only selects the physical machine namespace. The authenticated
    // device and its exact published seat determine the team checked against the plan.
    const occupant = lab?.published?.teams.find(row => row.seat === (label ?? device?.seat));
    // A correction must check the previous assignment as well as the target.
    const plan = poll ? poll.plan : await readSitePlan(ctx, t, action === 'correct' ? undefined : occupant?.team || 0);
    let site: ReturnType<typeof roomSite>;
    let bindingVersion: number | undefined;
    try {
        site = roomSite(plan, requestedSite);
        if (site && device?.status === 'approved' && !currentApproval(site, device)) throw denied();
        if (occupant) {
            bindingVersion = roomAssignment(site, occupant.team, occupant.uid, occupant.seat)?.version;
            if (bindingVersion !== occupant.siteVersion || (!pairing && device?.seat && bindingVersion !== device.siteVersion))
                throw new LabSeatingError('分区已调整，请技术组重新发布座位表并配机', 409);
        }
    } catch (error) {
        if (action === 'status' && error instanceof LabSeatingError) return inactive;
        throw error;
    }
    const siteId = site?.id;
    const display = site ? { siteId, ...(readOnly ? {} : { siteName: site.name }) } : {};
    if (clock.now >= clock.endAt || !labActive(t, site)) {
        if (claim) throw enrollmentDenied();
        if (action === 'status' || action === 'register') return inactive;
        throw denied();
    }
    if (!lab) {
        if (action === 'status') return inactive;
        throw denied();
    }
    if (claim) {
        if (!device || device.status === 'pending') {
            const candidate = device || deviceIdentity(id, input.host, input.os);
            device = await enroll(ctx, t, lab, site, claim, device, candidate);
            if (!device) {
                // A lost response or duplicate boot can acknowledge the same
                // approved key, but cannot approve another one or revive a revocation.
                ({ lab, device } = await snapshot(ctx, t, id, siteId));
                if (site && device?.seat) throw labConflict();
            }
        }
        checkDeployReceipt(device, claim);
    } else if (!device && action === 'register') {
        const candidate = deviceIdentity(id, input.host, input.os);
        const result = await ctx.db.collection('hcb.venues').updateOne({
            ...current(t, siteId), 'lab.pairingUntil': { $gt: Date.now() }, 'lab.devices.id': { $ne: id },
            'lab.devices.4999': { $exists: false },
        }, { $push: { 'lab.devices': candidate }, $inc: { revision: 1 } });
        if (result.matchedCount) device = candidate;
        else {
            ({ lab, device } = await snapshot(ctx, t, id, siteId));
            if (site && device?.seat) throw labConflict();
        }
    }
    if (!lab || !device) {
        if (action === 'status') return inactive;
        throw denied();
    }
    if (device.status === 'revoked') {
        // The Agent still polls to learn that it was retired. A request for a
        // fresh browser ticket must fail explicitly, even during a handover.
        if (action === 'status' || action === 'register') return inactive;
        throw denied();
    }
    const guarded = !!roomGuard(device.os, input.guard);
    const identity = device.enrollment ? { machineId: device.enrollment.machineId, ...(claim ? { enrolled: true } : {}) } : {};
    if (readOnly && (!device.enrollment || device.status !== 'approved')) throw denied();
    // Changing the requirement never dislodges a team that is already in Hydro.
    // Pairing and newly issued tickets must always satisfy the current setting.
    if (lab.settings.kiosk && !guarded && (!device.opened || pairing || action === 'enter')) {
        if (pairing || action === 'enter') throw new LabSeatingError('本场需要强制全屏候赛，请联系技术组重新启动机房会话', 403);
        if (readOnly) return { id, ...identity, ...display, state: 'pending', needsKiosk: true };
        await observe(ctx, t, device, ip, input, siteId, poll?.report);
        return { id, ...identity, ...display, state: 'pending', title: lab.settings.title || t.title, english: lab.settings.english, needsKiosk: true,
            canBind: false, canCorrect: false, now: clock.now, beginAt: clock.beginAt };
    }
    if (pairing) {
        if (action === 'correct' && (!device.binding || input.bindingRevision !== desktopId(device.binding))) throw labConflict();
        const next = action === 'correct' ? correctSeat(lab, device, label, labClock(t)) : bindSeat(lab, device, label, Date.now());
        if (site) {
            if (!occupant || bindingVersion === undefined || next.team !== occupant.team || next.uid !== occupant.uid) throw denied();
            next.siteVersion = bindingVersion;
        }
        await roster.validateParticipants(t, [{ uid: next.uid!, team: next.team! }], siteId);
        if (Date.now() >= +t.endAt || (action === 'correct' && !canCorrectSeat(lab, device, labClock(t)))) throw denied();
        await replaceDevice(ctx, t, lab, device, next, siteId, true);
        device = next;
    }
    const team = device.seat && lab.published?.teams.find(row => row.seat === device!.seat);
    if (device.seat && (!team || team.uid !== device.uid || team.team !== device.team)) throw denied();
    // A local network helper can check one live seat binding without forging
    // a heartbeat, changing the Agent IP or issuing a browser/CLI session.
    if (readOnly) return {
        id, ...identity, ...display, state: deviceState(device, lab.settings, clock),
        ...(team && device.binding ? { seat: team.seat, bindingRevision: desktopId(device.binding) } : {}),
    };
    const tokens = action === 'enter' ? await issue(ctx, t, roster, lab, device, ip, guarded, siteId) : {};
    await observe(ctx, t, device, ip, input, siteId, poll?.report);
    const replacementOnly = lab.pairingUntil <= clock.now && canRecover(lab, device);
    return {
        id, ...identity, ...display, state: deviceState(device, lab.settings, clock), title: lab.settings.title || t.title, english: lab.settings.english,
        beginAt: clock.beginAt, unlockAt: unlockAt(lab.settings, clock.beginAt), now: clock.now,
        canBind: replacementOnly || (device.status === 'approved' && !device.seat && lab.pairingUntil > clock.now),
        ...(replacementOnly ? { replacementOnly } : {}),
        canCorrect: canCorrectSeat(lab, device, clock), pairArea: device.pairArea || '',
        ...(team && device.binding ? {
            seat: team.seat, teamName: team.name, teamEnglish: team.english, school: team.school, logo: await labLogo(ctx, team.school, team.emblem),
            manualLogin: device.manual, override: device.override, bindingRevision: desktopId(device.binding),
        } : {}),
        ...tokens,
    };
}

async function verifyDevice(ctx: Context, t: Tdoc, record: LabSession) {
    if (!sameEntry(t, record) || Date.now() >= +t.endAt || Date.now() >= +record.expires) throw denied();
    const [{ device, lab }, plan] = await Promise.all([
        snapshot(ctx, t, record.id, record.siteId), readSitePlan(ctx, t, record.team),
    ]);
    const site = roomSite(plan, record.siteId);
    const row = roomAssignment(site, record.team, record.uid, record.seat);
    if (!labActive(t, site) || site?.id !== record.siteId || row?.version !== record.siteVersion
        || record.siteVersion !== device?.siteVersion) throw denied();
    if (site && !lab?.published?.teams.some(team => team.seat === record.seat && team.uid === record.uid
        && team.team === record.team && team.siteVersion === record.siteVersion)) throw denied();
    if (!device || !lab || device.binding !== record.binding || device.session !== record._id || device.seat !== record.seat
        || (lab.settings.kiosk && !device.opened && !record.guarded)
        || device.uid !== record.uid || device.team !== record.team || device.manual !== record.manual
        || !['released', 'opened'].includes(deviceState(device, lab.settings, labClock(t)))) throw denied();
    return { device, lab };
}

export async function roomExchange(
    ctx: Context, h: Handler, ticket: string, roster: LabRoster, contest: (domain: string, tid: string) => Promise<Tdoc>,
) {
    const domain = h.domain._id;
    const ip = normalizeIp(h.request.ip);
    const secret = desktopSecret();
    const now = new Date();
    const record = await ctx.db.collection('hcb.lab.sessions').findOneAndUpdate(
        { _id: desktopId(ticket), domain, ip, until: { $gt: now }, expires: { $gt: now }, browser: { $exists: false } },
        { $set: { browser: desktopId(secret) }, $unset: { until: '' } }, { returnDocument: 'after' },
    );
    if (!record) throw denied();
    const t = await contest(domain, record.tid);
    await verifyDevice(ctx, t, record);
    await roster.validateParticipants(t, [record], record.siteId);
    // One private cookie per contest. Hydro itself remains logged out in auto
    // mode: no global session UID, no password, no authority on unrelated routes.
    h.context.cookies.set(cookieName(record.tid), secret, {
        signed: false, httpOnly: true, secure: h.context.secure, sameSite: 'strict', path: '/',
    });
    return { path: '/d/' + encodeURIComponent(domain) + '/contest/' + record.tid, manualLogin: record.manual };
}

async function installSession(ctx: Context, t: Tdoc, record: LabSession, lab: LabState, device: LabDevice) {
    const key = labKey(t, record.siteId);
    const _id = key + '/' + record.team;
    const machines = ctx.db.collection('hcb.machines');
    const prev = await machines.findOne({ _id });
    if (prev && ((prev.epoch || 0) > (entryOf(t).epoch || 0)
        || sameEntry(t, prev) && (prev.siteVersion || 0) > (record.siteVersion || 0))) throw denied();
    if (prev?.device === record._id && prev.uid === record.uid && prev.siteVersion === record.siteVersion && sameEntry(t, prev) && device.opened) return;
    if (!device.opened) await replaceDevice(ctx, t, lab, device, { ...device, opened: true }, record.siteId);
    const { uid, team, ip, tid, domain } = record;
    const now = new Date();
    const machine = await machines.findOneAndUpdate(
        { _id, ...(prev ? { revision: prev.revision } : { revision: { $exists: false } }) },
        { $set: { key, device: record._id, uid, team, ip, host: device.host, updatedAt: now, ...entryEpoch(t),
            ...(record.siteId ? { siteVersion: record.siteVersion } : {}) },
            $inc: { revision: 1 }, $unset: { agentSeen: '', previousIp: '' } },
        { upsert: !prev, returnDocument: 'after' },
    ).catch((e: { code?: number }) => {
        if (e.code === 11000) throw labConflict();
        throw e;
    });
    if (!machine) throw labConflict();
    if (record.grant) {
        await ctx.db.collection('hcb.agents').updateOne({ _id: record.grant }, { $set: {
            domain, tid, ip, uid, team, host: device.host, device: record._id, revision: machine.revision,
            expires: t.endAt, ...entryEpoch(t), labDevice: device.id,
            ...(record.siteId ? { siteId: record.siteId, siteVersion: record.siteVersion, area: record.seat.split('-')[0] } : {}),
        } }, { upsert: true });
    }
    await verifyDevice(ctx, t, record);
}

export function conditionalRoomLogin(ctx: Context, roster: () => LabRoster) {
    return async (h: Handler | ConnectionHandler, t: Tdoc) => {
        const tid = String(t.docId);
        const secret = h.context.cookies.get(cookieName(tid), { signed: false });
        if (!isSecret(secret)) return false;
        const fail = () => new ForbiddenError('机房入场凭证已失效或账号不符，请联系技术组重新入场');
        const record = await ctx.db.collection('hcb.lab.sessions').findOne({
            tid, domain: t.domainId, browser: desktopId(secret), ip: normalizeIp(h.request.ip), expires: { $gt: new Date() },
        });
        const session = h.session as { ipLoggedIn?: string; sudoUid?: number } | undefined;
        if (!record || session?.ipLoggedIn || session?.sudoUid || ((record.manual || h.user._id) && h.user._id !== record.uid)) throw fail();
        try {
            const { device, lab } = await verifyDevice(ctx, t, record);
            const actor = await UserModel.getById(t.domainId, record.uid);
            if (!actor?.hasPriv(PRIV.PRIV_USER_PROFILE) || actor.own(t) || actor.role === 'root' || actor.hasPerm(PERM.PERM_EDIT_CONTEST)
                || actor.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) throw fail();
            await roster().validateParticipants(t, [record], record.siteId);
            await installSession(ctx, t, record, lab, device);
            h.user = await actor.private();
            scopedDevices.set(h, record._id);
            return true;
        } catch (error) {
            if (error instanceof LabSeatingError || error instanceof LabRosterError) throw fail();
            throw error;
        }
    };
}
