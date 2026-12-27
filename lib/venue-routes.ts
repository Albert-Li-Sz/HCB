import { applyLab } from './lab-routes';
import { roomDevice } from './lab-room';
import { agentById, agentContestLoader, agentSession, loginVenue } from './agent-session';
import {
    type Context,
    ContestModel,
    ForbiddenError,
    Handler,
    NotFoundError,
    ObjectId,
    PERM,
    PRIV,
    UserModel,
    RecordModel,
    ValidationError,
    type Tdoc,
    type ConnectionHandler,
} from 'hydrooj';
import { desktopCode, desktopId, desktopSecret, isSecret } from './desktop-access';
import { autoAccount, emptyVenue, editSeats, seatChanges, loginPolicy, jobs, roleList, venueKey, type Venue, isDesk } from './workstations';
import { editLayout, floorPlan, layoutAfterEdit } from './venue-layout';
import { resolverCodeBase } from './resolver-data';
import { normalizeIp, validIp } from './onsite';
import { enabled } from './contest-features';
import { currentEpoch, entryEpoch, entryOf, sameEntry } from './contest-entry';
import pkg from '../package.json';

interface Machine {
    epoch?: number;
    _id: string;
    key: string;
    device: string;
    revision: number;
    uid: number;
    team: number;
    ip: string;
    host?: string;
    updatedAt: Date;
    agentSeen?: Date;
    previousIp?: string;
}
export interface AgentSession {
    labDevice?: string;
    epoch?: number;
    _id: string;
    domain: string;
    tid: string;
    expires: Date;
    code?: string;
    device?: string;
    ticket?: string;
    until?: Date;
    capture?: string;
    windowSeen?: Date;
    uid?: number;
    team?: number;
    revision?: number;
    ip: string;
    host?: string;
}
declare module 'hydrooj' {
    interface Collections {
        'hcb.machines': Machine;
        'hcb.agents': AgentSession;
        'hcb.seat.codes': { epoch?: number; _id: string; key: string; uid: number; expires: Date };
    }
}
const idFormat = /^[0-9a-f]{24}$/;
const session = (h: Handler | ConnectionHandler) =>
    h.session as { hcbDevice?: string; hcbApproval?: string; ipLoggedIn?: string; sudoUid?: number };
const machineKey = (key: string, team: number) => key + '/' + team;
const conflict = () => new ForbiddenError('本队已有参赛电脑，请在比赛页确认接替后重试');
const windows = new WeakMap<object, { auth: AgentSession; window: string }>();
export function isAgentWindow(h: object) {
    return windows.has(h);
}
const userDevice = (h: Handler | ConnectionHandler) => {
    const room = roomDevice(h);
    if (room) return room;
    const agent = windows.get(h);
    if (agent?.auth.device) return agent.auth.device;
    const s = session(h);
    if (!isSecret(s.hcbDevice)) s.hcbDevice = desktopSecret();
    return desktopId(s.hcbDevice);
};
async function teamOf(t: Tdoc, uid: number) {
    const rows = await ContestModel.getMultiStatus(t.domainId, { docId: t.docId, $or: [{ uid }, { members: uid }] })
        .project({ uid: 1, members: 1, attend: 1 })
        .toArray();
    return ((t.allowTeam && rows.find((r) => r.attend && r.members?.includes(uid))) || rows.find((r) => r.attend && r.uid === uid))
        ?.uid;
}
export async function currentMachine(ctx: Context, t: Tdoc, team: number) {
    return ctx.db.collection('hcb.machines').findOne({ _id: machineKey(venueKey(t.domainId, String(t.docId)), team), ...currentEpoch(t) });
}
export async function ownsMachine(ctx: Context, h: Handler | ConnectionHandler, t: Tdoc, team: number) {
    const window = windows.get(h);
    if (window) {
        if (window.auth.team !== team || !enabled(t, 'capture')) return false;
        const auth = (await agentById(ctx, window.auth._id, t.domainId, normalizeIp(h.request.ip), t))?.auth;
        return !!auth && auth.capture === window.window && !!auth.windowSeen && +auth.windowSeen >= Date.now() - 60000;
    }
    const current = await currentMachine(ctx, t, team);
    return current ? current.device === userDevice(h) : !t.allowTeam;
}
export function applyVenue(ctx: Context) {
    const venues = ctx.db.collection('hcb.venues'),
        machines = ctx.db.collection('hcb.machines');
    const agents = ctx.db.collection('hcb.agents'),
        codes = ctx.db.collection('hcb.seat.codes');
    const roomLogin = applyLab(ctx, invalidateSeats);
    const loadAgentContest = agentContestLoader({ ContestModel, ObjectId, NotFoundError });
    ctx.on('app/started', async () => {
        await Promise.all([
            machines.createIndex({ key: 1, uid: 1, ip: 1 }),
            agents.createIndex({ ticket: 1 }, { sparse: true, unique: true }),
            agents.createIndex({ capture: 1 }, { sparse: true, unique: true }),
            agents.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            agents.createIndex({ domain: 1, tid: 1, expires: 1 }),
            codes.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            agents.createIndex({ domain: 1, code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } }),
        ]);
    });
    ctx.on('domain/delete', async (domain) => {
        const docs = await venues.find({ domain }, { projection: { _id: 1 } }).toArray();
        const scoped = { key: { $in: docs.map((doc) => doc._id) } };
        await Promise.all([
            venues.deleteMany({ domain }),
            agents.deleteMany({ domain }),
            machines.deleteMany(scoped),
            codes.deleteMany(scoped),
        ]);
    });
    ctx.on('contest/del', async (domain, tid) => {
        const key = venueKey(domain, String(tid));
        await Promise.all([
            venues.deleteOne({ _id: key }),
            machines.deleteMany({ key }),
            agents.deleteMany({ domain, tid: String(tid) }),
            codes.deleteMany({ key }),
        ]);
    });
    ctx.on('contest/edit', async (t) => {
        const now = new Date();
        if (t.rule !== 'acm' || entryOf(t).mode !== 'web' || +t.endAt <= +now) return;
        // Approval codes and already expired grants keep their original lifetime.
        await agents.updateMany({
            domain: t.domainId, tid: String(t.docId), ...currentEpoch(t),
            uid: { $exists: true }, device: { $exists: true }, code: { $exists: false },
            expires: { $gt: now, $lt: t.endAt },
        }, { $set: { expires: t.endAt } }).catch((err: unknown) => {
            ctx.logger('hcb').warn('未能续期 Agent 授权 %s/%s %o', t.domainId, t.docId, err);
        });
    });
    const base = (domain: string, tid: string) => '/d/' + encodeURIComponent(domain) + '/contest/' + tid;
    function setWindowCookie(h: Handler, tid: string, secret: string) {
        // A schedule edit can move the deadline while Chromium is open. Let
        // the server enforce the current deadline and the live Agent heartbeat.
        h.context.cookies.set('hcb_agent_window', secret, {
            signed: false, httpOnly: true, secure: h.context.secure, sameSite: 'strict',
            path: base(h.domain._id, tid) + '/live-capture/me',
        });
    }
    const read = async (domain: string, tid: string) =>
        (await venues.findOne({ _id: venueKey(domain, tid) })) || emptyVenue(domain, tid);
    async function bind(h: Handler | ConnectionHandler, t: Tdoc, team: number, expected?: number, ccDevice?: string) {
        const key = venueKey(t.domainId, String(t.docId)),
            _id = machineKey(key, team);
        const device = ccDevice ?? userDevice(h),
            uid = h.user._id,
            ip = normalizeIp(h.request.ip);
        const old = await machines.findOne({ _id });
        if (old && (old.epoch || 0) > (entryOf(t).epoch || 0)) throw conflict();
        if (old?.device === device && old.uid === uid && sameEntry(t, old)) return old;
        const row = { _id, key, device, team, uid, ip, ...entryEpoch(t), updatedAt: new Date(), revision: 1 };
        if (!old) {
            try {
                await machines.insertOne(row);
                return row;
            } catch (e) {
                if ((e as { code?: number }).code !== 11000) throw e;
            }
            const other = await machines.findOne({ _id, device, uid, ...currentEpoch(t) });
            if (!other) throw conflict();
            return other;
        }
        if (sameEntry(t, old) && old.device !== device && expected !== old.revision) throw conflict();
        const next = await machines.findOneAndUpdate(
            { _id, revision: old.revision },
            {
                $set: { device, uid, ip, ...entryEpoch(t), updatedAt: new Date(), previousIp: old.ip },
                $inc: { revision: 1 },
                $unset: { host: '', agentSeen: '' },
            },
            { returnDocument: 'after' },
        );
        if (!next) throw conflict();
        return next;
    }
    // Restrict IP identity to participation pages. Never set a general Hydro login,
    // never map a contest-management account, and never select a team by an ambiguous IP.
    const participant = new WeakMap<object, { t: Tdoc; team: number; old?: Machine; needsCode?: boolean }>();
    ctx.on('handler/create', async (h) => {
        if (h.request.headers['x-hcb-desktop']) return;
        let path = (h.context.originalPath || h.request.path).replace(/^\/d\/[^/]+/, '');
        try { path = decodeURIComponent(path); } catch { return; }
        const route = /^\/contest\/([a-f0-9]{24})(?:\/(.*))?$/i.exec(path);
        const problem = /^\/p\/[^/]+(?:\/submit)?\/?$/i.test(path);
        const records = /^\/record(?:-conn)?\/?$/i.test(path);
        const detail = /^\/record\/([a-f0-9]{24})\/?$/i.exec(path)?.[1] ||
            (/^\/record-detail-conn\/?$/i.test(path) && String(h.args?.rid || h.request.query?.rid || ''));
        let tid = route?.[1] || (problem || records ? String(h.args?.tid || h.request.query?.tid || h.request.body?.tid || '') : '');
        if (detail && idFormat.test(detail.toLowerCase()) && h.request.headers.cookie?.includes('hcb_lab_')) {
            const record = await RecordModel.getMulti(h.domain._id, { _id: new ObjectId(detail) }, { projection: { contest: 1 } }).next();
            if (record?.contest) tid = String(record.contest);
        }
        tid = tid.toLowerCase();
        if (!idFormat.test(tid)) return;
        const section = (route?.[2] || '').toLowerCase();
        const roomOnly = !!(records || detail || /^(?:scoreboard|file|clarification)(?:\/|$)/.test(section));
        if (roomOnly && !h.request.headers.cookie?.includes('hcb_lab_')) return;
        if (!roomOnly && (
            section &&
            !/^(?:problems|problem|print|api\/printing\/team|presence\/beat|live-capture\/me|machine|agent|submit-client)(?:\/|$)/.test(
                section,
            )
        )) return;
        const domain = h.domain._id;
        const t = await ContestModel.get(domain, new ObjectId(tid));
        if (!t || t.rule !== 'acm' || Date.now() >= +t.endAt || entryOf(t).mode === 'cc') return;
        const rawWindow = /^live-capture\/me(?:\/|$)/.test(section) && h.context.cookies.get('hcb_agent_window', { signed: false });
        if (isSecret(rawWindow)) {
            const window = desktopId(rawWindow);
            const record = await agents.findOne({ domain, tid, capture: window, windowSeen: { $gte: new Date(Date.now() - 60000) } });
            const auth = record && (await agentById(ctx, record._id, domain, normalizeIp(h.request.ip), t))?.auth;
            if (!auth?.uid || !auth.team || auth.capture !== window || !enabled(t, 'capture')) throw conflict();
            const actor = await UserModel.getById(domain, auth.uid);
            if (!actor?.hasPriv(PRIV.PRIV_USER_PROFILE) || (await teamOf(t, auth.uid)) !== auth.team) throw conflict();
            h.user = await actor.private();
            windows.set(h, { auth, window });
            // Upgrade legacy fixed-expiry cookies during authenticated HTTP requests.
            if (h instanceof Handler) setWindowCookie(h, tid, rawWindow);
            return;
        }
        if (h.user._id && (h.user.own(t) || h.user.hasPerm(PERM.PERM_EDIT_CONTEST))) return;
        if (h.request.headers.cookie?.includes('hcb_lab_') && await roomLogin(h, t)) {
            if (/^(?:agent|machine)(?:\/|$)/.test(section)) throw new ForbiddenError('机房设备请由技术组在 Desktop 管理');
            return;
        }
        if (roomOnly) return;
        const venue = await loginVenue(ctx, venueKey(domain, tid), h.request.ip, h.user._id)
            ?? emptyVenue(domain, tid);
        if (venue.labPublished && venue.lab?.epoch === (entryOf(t).epoch || 0)) {
            if (h.user._id && await teamOf(t, h.user._id))
                throw new ForbiddenError('本场使用机房配机，请从获准的候赛电脑入场');
            return;
        }
        const auto = autoAccount(venue, h.request.ip, h.user._id);
        let needsCode = false;
        let autoTeam: number | undefined;
        if (auto) {
            const user = await UserModel.getById(domain, auto);
            if (
                !user ||
                user.own(t) ||
                user.role === 'root' ||
                user.hasPerm(PERM.PERM_EDIT_CONTEST) ||
                user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) ||
                !user.hasPriv(PRIV.PRIV_USER_PROFILE)
            )
                throw new ForbiddenError('机位未绑定有效参赛账号');
            autoTeam = await teamOf(t, auto);
            if (!autoTeam) throw new ForbiddenError('机位未绑定有效参赛账号');
            h.user = await user.private();
        } else if (loginPolicy(venue, h.request.ip, h.user._id) === 'ip') {
            // An unassigned spare PC can only change its IP after an authenticated
            // contestant supplies the one-use code issued for that exact account.
            if (
                section !== 'machine' ||
                !h.user._id ||
                session(h).ipLoggedIn ||
                session(h).sudoUid ||
                !venue.seats.some((s) => s.uid === h.user._id && (s.login || venue.policy) === 'ip') ||
                !validIp(normalizeIp(h.request.ip))
            )
                throw new ForbiddenError('当前 IP 未匹配机位。请登录后从机位确认入口输入工作人员提供的机位码。');
            needsCode = true;
        }
        if (!h.user._id || (!t.allowTeam && !venue.revision && !/^(?:machine|agent|live-capture)/.test(section))) return;
        const team = autoTeam ?? await teamOf(t, h.user._id);
        if (!team) return;
        const old = await currentMachine(ctx, t, team);
        if (needsCode) {
            participant.set(h, { t, team, old: old ?? undefined, needsCode });
            return;
        }
        if (old && old.device !== userDevice(h)) {
            participant.set(h, { t, team, old });
            if (section === 'machine') return;
            if (problem || /^live-capture|^presence|^api\/|^print/.test(section) || h.request.method.toLowerCase() !== 'get')
                throw conflict();
        } else {
            if (!old || old.uid !== h.user._id) await bind(h, t, team);
            participant.set(h, { t, team });
        }
    });
    ctx.on('handler/before-prepare', async (h: Handler) => {
        const state = participant.get(h);
        if (state?.old && !/\/machine\/?$/.test(h.request.path)) {
            h.response.redirect = base(state.t.domainId, String(state.t.docId)) + '/machine';
            return 'cleanup';
        }
    });
    class MachinePage extends Handler {
        async get() {
            const state = participant.get(this);
            if (!state) throw new ForbiddenError('请先登录本场参赛账号');
            const { t, old, team } = state;
            const nonce = desktopSecret();
            session(this).hcbApproval = desktopId(nonce);
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.template = 'hcb_machine.html';
            const seat = (await read(t.domainId, String(t.docId))).seats.find((s) => s.uid === this.user._id);
            this.response.body = {
                tdoc: t,
                old: old && { ip: old.ip, revision: old.revision, revoked: !old.device },
                team,
                nonce,
                codeBase: resolverCodeBase(pkg.version),
                account: this.user.uname,
                needsCode: state.needsCode,
                seat,
                ip: this.request.ip,
                contest: base(t.domainId, String(t.docId)),
            };
        }
        async post() {
            const state = participant.get(this);
            const { nonce, revision, code } = this.request.body;
            if (!state || !isSecret(nonce) || session(this).hcbApproval !== desktopId(nonce)) throw conflict();
            delete session(this).hcbApproval;
            const { t, team } = state;
            if (Number(revision) !== (state.old?.revision || 0)) throw conflict();
            if (state.needsCode && !code) throw new ForbiddenError('请填写本场机位码');
            if (code) {
                await this.limitRate('hcb_machine_code', 60, 8, '{{user}}');
                const result = await codes.findOneAndDelete({
                    _id: desktopId(String(code).trim()),
                    ...currentEpoch(t),
                    key: venueKey(t.domainId, String(t.docId)),
                    uid: this.user._id,
                    expires: { $gt: new Date() },
                });
                if (!result) throw new ForbiddenError('机位码错误、已使用或已过期');
            }
            if (state.needsCode) {
                const fresh = await read(t.domainId, String(t.docId));
                const ip = normalizeIp(this.request.ip);
                if ((fresh.seats.find((s) => s.uid === this.user._id)?.login || fresh.policy) !== 'ip' || fresh.seats.some((s) => s.ip === ip)) throw conflict();
                const updated = await venues.updateOne(
                    {
                        _id: fresh._id,
                        revision: fresh.revision,
                        'seats.uid': this.user._id,
                    },
                    { $set: { 'seats.$.ip': ip, updatedBy: this.user._id, updatedAt: new Date() }, $inc: { revision: 1 } },
                );
                if (!updated.matchedCount) throw conflict();
            }
            const active = await bind(this, t, team, Number(revision));
            if (code)
                await machines.updateOne(
                    { _id: active._id, revision: active.revision },
                    { $set: { ip: normalizeIp(this.request.ip), updatedAt: new Date() } },
                );
            this.response.redirect = base(t.domainId, String(t.docId)) + '/problems';
        }
    }
    async function invalidateSeats(t: Tdoc, doc: Venue, next: Venue) {
        const { affected, reassigned } = seatChanges(doc.seats, next.seats, doc.policy, next.policy);
        if (doc.policy !== next.policy) {
            // A manually logged-in team may not yet have an entry in the seating chart.
            const known = new Set([...doc.seats, ...next.seats].map(s => s.uid));
            const active = await machines.find({ key: doc._id, device: { $ne: '' }, ...currentEpoch(t) }, { projection: {uid: 1} }).toArray();
            for (const m of active) if (!known.has(m.uid)) affected.push(m.uid);
        }
        if (!affected.length) return;
        const teams = new Map(affected.map((uid) => [uid, uid]));
        if (t.allowTeam) {
            const members = await ContestModel.getMultiStatus(doc.domain, { docId: t.docId, attend: { $gt: 0 }, members: { $in: affected } })
                .project({ uid: 1, members: 1 }).toArray();
            for (const m of members) for (const uid of m.members || []) if (teams.has(uid)) teams.set(uid, m.uid);
        }
        const key = doc._id, updatedAt = new Date();
        const filter = { $or: [{ uid: { $in: affected } }, { team: { $in: [...new Set(teams.values())] } }] };
        // A missing row would permit automatic first login. Keep a revoked revision
        // so both browsers and Agent must go through a fresh machine confirmation.
        // Revoke an older row in the current epoch too. Otherwise a later
        // $setOnInsert would silently leave the new seat unprotected. Never
        // overwrite a machine or a grant created by a more recent handover.
        const epoch = entryOf(t).epoch;
        const prior = epoch ? { $or: [{ epoch: { $exists: false } }, { epoch: { $lte: epoch } }] } : currentEpoch(t);
        await machines.updateMany({ key, $and: [filter, prior] }, {
            $inc: { revision: 1 }, $set: { device: '', updatedAt, ...entryEpoch(t) }, $unset: { host: '', agentSeen: '' },
        });
        if (reassigned.length) await machines.bulkWrite(reassigned.map(({ uid, ip }) => {
            const team = teams.get(uid)!;
            return { updateOne: {
                filter: { _id: machineKey(key, team) },
                update: { $setOnInsert: { key, uid, ip, team, ...entryEpoch(t), revision: 1, device: '', updatedAt } },
                upsert: true,
            } };
        }));
        await Promise.all([
            agents.deleteMany({ domain: doc.domain, tid: doc.tid, $and: [filter, prior] }),
            codes.deleteMany({ key, uid: { $in: affected }, ...prior }),
        ]);
    }
    class VenueHandler extends Handler {
        contest!: Tdoc;
        canGrant = false;
        manager = false;
        staffOnly = false;
        mapOnly = false;
        seatsOnly = false;
        async onerror(error: Parameters<Handler['onerror']>[0]) {
            // Hydro formats field placeholders in its HTML error page. These two
            // JSON clients need the actual explanation supplied by the editor.
            if (error instanceof ValidationError && this.request.method.toLowerCase() === 'post') {
                const [field, reason] = error.params;
                this.response.status = field === 'revision' ? 409 : error.code;
                this.response.body = { error: typeof reason === 'string' ? reason : '请核对操作和输入内容', field };
                return;
            }
            return super.onerror(error);
        }
        async prepare() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const tid = String(this.request.params.tid);
            const contest = idFormat.test(tid) && await ContestModel.get(this.domain._id, new ObjectId(tid));
            if (!contest || contest.rule !== 'acm') throw new ForbiddenError('比赛不存在');
            this.contest = contest;
            this.canGrant = this.user.role === 'root' || this.user.hasPerm(PERM.PERM_EDIT_CONTEST);
            this.manager = this.canGrant || this.user.own(contest);
            this.staffOnly = this.request.path.endsWith('/staff');
            this.mapOnly = this.request.path.endsWith('/map');
            if (this.staffOnly && !this.canGrant) throw new ForbiddenError('仅域 root 和域比赛管理员可以分配岗位');
            if (!this.manager && !(this.mapOnly && this.request.method.toUpperCase() === 'GET' && isDesk(this, contest, 'presence')))
                throw new ForbiddenError('仅比赛管理员可以分配机位');
            this.seatsOnly = this.request.path.endsWith('/seats');
            this.response.addHeader('Cache-Control', 'private, no-store');
        }
        async get() {
            const tid = String(this.request.params.tid),
                domain = this.domain._id;
            if (!this.seatsOnly && !this.staffOnly && !this.mapOnly && !this.request.path.endsWith('/data')) {
                this.response.template = 'hcb_venue.html';
                this.response.body = { codeBase: resolverCodeBase(pkg.version), base: base(domain, tid) };
                return;
            }
            if (this.mapOnly) {
                // An unchanged seat plan is often thousands of rows. Scope this
                // shortcut to the *current* permission level as well as the revision.
                const version = (revision: number) => (this.manager ? 'm-' : 'p-') + revision;
                const known = this.request.query?.layout;
                if (typeof known === 'string' && /^[mp]-\d{1,15}$/.test(known)) {
                    const current = await venues.findOne({ _id: venueKey(domain,tid) }, { projection: {revision:1} });
                    if (known === version(current?.revision ?? 0)) {
                        this.response.body = {unchanged:true, layout:known};
                        return;
                    }
                }
                const venue = await read(domain,tid);
                this.response.body = { ...floorPlan(venue, this.manager), layout:version(venue.revision), labPublished: !!venue.labPublished };
                return;
            }
            const doc = await read(domain, tid);
            if (this.seatsOnly || !this.canGrant) {
                this.response.body = { policy: doc.policy, revision: doc.revision, seats: doc.seats, labPublished: !!doc.labPublished, canGrant: false };
                return;
            }
            const users = await UserModel.getList(
                domain,
                doc.staff.map((r) => r.uid),
            );
            this.response.body = {
                ...(this.staffOnly ? { revision: doc.revision } : {
                    revision: doc.revision, policy: doc.policy, seats: doc.seats, layout: doc.layout, labPublished: !!doc.labPublished,
                }),
                jobs,
                staff: doc.staff.map((s) => ({ ...s, name: users[s.uid]?.uname || String(s.uid) })),
            };
        }
        async post() {
            const domain = this.domain._id,
                tid = String(this.request.params.tid);
            const preview = this.seatsOnly && this.request.body.action === 'preview_seats';
            const doc = await read(domain, tid),
                input = preview ? { ...this.request.body, action: 'venue' } : this.request.body;
            if ((this.staffOnly && input.action !== 'grant') || (this.mapOnly && input.action !== 'layout'))
                throw new ValidationError('action', '请核对操作范围');
            if (input.revision !== doc.revision) throw new ValidationError('revision', '设置已变更，请刷新后重试');
            if (doc.labPublished && input.action !== 'grant' && !(input.action === 'layout' &&
                (input.mode === 'arrange' || (input.mode === 'move' && (input.name == null || input.name === input.seat)))))
                throw new ValidationError('action', '本场座位已由机房管理发布，请在 Desktop 的机房管理中修改并重新发布');
            if (doc.labImport && +doc.labImport.until > Date.now()) throw new ValidationError('revision', '正在导入名单，请稍后重试');
            const uid = Number(input.uid);
            const next: Venue = { ...doc, revision: doc.revision + 1, updatedAt: new Date(), updatedBy: this.user._id };
            if (input.action === 'grant') {
                if (!this.canGrant || this.seatsOnly) throw new ForbiddenError('无权管理工作站岗位');
                const actor = Number.isSafeInteger(uid) && uid > 1 && (await UserModel.getById(domain, uid));
                let roles: ReturnType<typeof roleList>;
                try {
                    roles = roleList(input.jobs);
                } catch {
                    throw new ValidationError('jobs', '请核对所选岗位');
                }
                next.staff = doc.staff.filter((row) => row.uid !== uid);
                if (!roles.length && next.staff.length === doc.staff.length) throw new ValidationError('uid', '未找到此授权');
                if (roles.length) {
                    if (!actor || !actor.hasPriv(PRIV.PRIV_USER_PROFILE) || actor.role === 'guest')
                        throw new ValidationError('uid', '请输入有效域用户 UID');
                    next.staff.push({ uid, jobs: roles });
                }
            } else if (input.action === 'layout' && this.mapOnly) {
                try { next.layout = editLayout(doc, input); }
                catch (e) { throw new ValidationError('layout', (e as Error).message); }
            } else if (['policy', 'assign', 'unassign', 'venue'].includes(input.action)) {
                try {
                    Object.assign(next, editSeats(doc, input));
                    const layout = layoutAfterEdit(doc, next, input);
                    if (layout) next.layout = layout;
                    next.hasLoginOverrides = next.seats.some((s) => !!s.login && s.login !== next.policy);
                } catch (e) {
                    throw new ValidationError('seats', (e as Error).message);
                }
                const verify = next.seats.filter(s => input.action === 'assign' ? s.uid === uid
                    : input.action === 'venue' || (input.action === 'policy' && !s.login && s.ip && next.policy !== 'manual'));
                // Bulk imports and policy changes must enforce the same restrictions as single-seat edits.
                for (let i = 0; i < verify.length; i += 32) {
                    const batch = verify.slice(i, i + 32);
                    const users = await UserModel.getList(domain, batch.map(s => s.uid));
                    for (const selected of batch) {
                        const actor = users[selected.uid];
                        if (!actor?.hasPriv(PRIV.PRIV_USER_PROFILE) || actor.role === 'guest')
                            throw new ValidationError('uid', '请输入有效的参赛账号 UID · ' + selected.uid);
                        if ((selected.login || next.policy) !== 'manual' && selected.ip && (actor.own(this.contest) || actor.role === 'root'
                            || actor.hasPerm(PERM.PERM_EDIT_CONTEST) || actor.hasPriv(PRIV.PRIV_EDIT_SYSTEM)))
                            throw new ValidationError('uid', '不能为管理账号绑定 IP 自动登录 · ' + selected.uid);
                    }
                }
                if (preview) {
                    const uids = new Set(doc.seats.map(s => s.uid));
                    const kept = next.seats.filter(s => uids.has(s.uid)).length;
                    const { affected } = seatChanges(doc.seats, next.seats, doc.policy, next.policy);
                    this.response.body = { total: next.seats.length, added: next.seats.length - kept,
                        removed: doc.seats.length - kept, affected: affected.length, preview: true };
                    return;
                }
            } else if (input.action === 'code' && doc.seats.some((s) => s.uid === uid)) {
                const code = desktopCode();
                await codes.insertOne({ _id: desktopId(code), ...entryEpoch(this.contest), uid, key: doc._id, expires: new Date(Date.now() + 600000) });
                this.response.body = { code };
                return;
            } else throw new ValidationError('action');
            const result = await venues
                .replaceOne({ _id: doc._id, revision: doc.revision,
                    $or: [{ labImport: { $exists: false } }, { 'labImport.until': { $lt: new Date() } }],
                }, next, { upsert: doc.revision === 0 })
                .catch((e) => {
                    if (e.code === 11000) throw new ValidationError('revision', '设置已变更，请刷新后重试');
                    throw e;
                });
            if (!result.matchedCount && !result.upsertedCount) throw new ValidationError('revision', '设置已变更，请刷新后重试');
            if (next.seats !== doc.seats) ctx.broadcast('hcb/seats-changed', doc._id);
            if (next.seats !== doc.seats || next.policy !== doc.policy) await invalidateSeats(this.contest, doc, next);
            this.response.body = { ok: true };
        }
    }
    ctx.i18n.load('zh', { contest_hcb_venue: '工作站与机位', hcb_machine: '本场机位', hcb_agent_access: '授权 HCB Agent' });
    ctx.i18n.load('en', { contest_hcb_venue: 'Workstations and seats', hcb_machine: 'Contest seat', hcb_agent_access: 'Authorize HCB Agent' });
    ctx.Route('hcb_venue', '/contest/:tid/workstations', VenueHandler);
    ctx.Route('hcb_venue_seats', '/contest/:tid/workstations/seats', VenueHandler);
    ctx.Route('hcb_venue_map', '/contest/:tid/workstations/map', VenueHandler);
    ctx.Route('hcb_venue_staff', '/contest/:tid/workstations/staff', VenueHandler);
    ctx.Route('hcb_venue_data', '/contest/:tid/workstations/data', VenueHandler);
    ctx.Route('hcb_machine', '/contest/:tid/machine', MachinePage);

    class AgentHandshake extends Handler {
        heartbeatGrant?: Awaited<ReturnType<typeof agentSession>>;
        noCheckPermView = true;
        async post() {
            const proof = this.request.headers['x-hcb-agent'];
            if (!isSecret(proof)) throw new ForbiddenError('无效的客户端');
            const _id = desktopId(proof),
                domain = this.domain._id,
                ip = normalizeIp(this.request.ip);
            const { action, tid, host } = this.request.body;
            this.response.addHeader('Cache-Control', 'no-store');
            if (action === 'start') {
                await this.limitRate('hcb_agent', 60, 600);
                if (!idFormat.test(tid)) throw new ValidationError('tid', '请用 --tid 指定比赛编号');
                const t = await ContestModel.get(domain, new ObjectId(tid));
                if (!t || t.rule !== 'acm' || entryOf(t).mode === 'cc')
                    throw new ForbiddenError('本场请使用 HCB CC 参赛');
                const code = desktopCode();
                await agents.insertOne({
                    ...entryEpoch(t),
                    _id,
                    domain,
                    tid,
                    ip,
                    host: String(host || '').slice(0, 90),
                    code,
                    expires: new Date(Date.now() + 180000),
                });
                this.response.body = { code };
            } else if (action === 'logout') {
                await agents.deleteOne({ _id, domain });
                this.response.body = { ok: true };
            } else {
                const authorization = this.heartbeatGrant === undefined
                    ? await agentSession(ctx, proof, domain, ip, loadAgentContest) : this.heartbeatGrant;
                if (!authorization) {
                    if (!(await agents.findOne({ _id, domain, code: { $exists: true }, expires: { $gt: new Date() } })))
                        throw conflict();
                    this.response.body = { active: false };
                    return;
                }
                const { auth: grant, contest: t } = authorization;
                if (!['heartbeat', 'poll', 'window', 'close'].includes(action) || (tid && tid !== grant.tid)) throw conflict();
                const key = venueKey(domain, grant.tid);
                const print = enabled(t, 'print') && !!t.allowPrint;
                if (!grant.uid || !grant.team || (!enabled(t, 'submit') && !print && !enabled(t, 'capture') && !enabled(t, 'presence')))
                    throw conflict();
                if (action === 'close') {
                    await agents.updateOne({ _id }, { $unset: { capture: '', ticket: '', until: '', windowSeen: '' } });
                    this.response.body = { ok: true };
                    return;
                }
                const config = enabled(t, 'capture')
                    ? ctx.db.collection('xcpcio.live.capture.config' as never)
                        .findOne({ _id: key } as never, { projection: { 'settings.enabled': 1 } }) as Promise<{ settings?: { enabled?: boolean } } | null>
                    : null;
                const now = new Date();
                const [live, assigned, heartbeat, machine] = await Promise.all([
                    config,
                    ctx.db.collection('hcb.venues').findOne({ _id: key },
                        { projection: { seats: { $elemMatch: { uid: grant.uid } } } }),
                    action === 'heartbeat' && agents.updateOne(
                        { _id, domain, revision: grant.revision, device: grant.device, expires: { $gt: now } },
                        { $set: { windowSeen: now } },
                    ),
                    action === 'heartbeat' && machines.updateOne(
                        { _id: machineKey(key, grant.team), revision: grant.revision, device: grant.device, uid: grant.uid },
                        { $set: { agentSeen: now, host: grant.host, ip } },
                    ),
                ]);
                if ((heartbeat && !heartbeat.matchedCount) || (machine && !machine.matchedCount)) throw conflict();
                if (action === 'window') {
                    if (!live || !live.settings?.enabled || grant.ip !== ip) throw conflict();
                    const existing = await ctx.db
                        .collection('xcpcio.live.capture' as never)
                        .findOne({
                            contestKey: key,
                            recordingTeam: grant.team,
                            connection: { $ne: null },
                            lastSeen: { $gte: new Date(Date.now() - 45000) },
                        } as never);
                    if (existing) {
                        this.response.body = { active: true, capture: true };
                        return;
                    }
                    const ticket = desktopSecret();
                    await agents.updateOne(
                        { _id },
                        { $set: { ticket: desktopId(ticket), until: new Date(Date.now() + 45000), windowSeen: new Date() } },
                    );
                    this.response.body = { active: true, ticket };
                    return;
                }
                const seat = assigned?.seats?.[0];
                this.response.body = {
                    active: true,
                    tid: grant.tid,
                    seat: seat ? [seat.room, seat.zone, seat.seat].filter(Boolean).join(' · ') : '',
                    submit: !!enabled(t, 'submit'),
                    print,
                    account: grant.uid,
                    team: grant.team,
                    title: t.title,
                    capture: !!(live && live.settings?.enabled),
                };
            }
        }
    }
    class AgentCapture extends Handler {
        noCheckPermView = true;
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
            this.response.addHeader('X-Frame-Options', 'DENY');
        }
        async get() {
            this.response.template = 'hcb_agent_capture.html';
            this.response.body = {};
        }
        async post() {
            const ticket = this.request.body.ticket,
                domain = this.domain._id,
                ip = normalizeIp(this.request.ip);
            if (!isSecret(ticket)) throw conflict();
            const secret = desktopSecret();
            const record = await agents.findOneAndUpdate(
                { domain, ip, ticket: desktopId(ticket), until: { $gt: new Date() }, expires: { $gt: new Date() } },
                { $set: { capture: desktopId(secret), windowSeen: new Date() }, $unset: { ticket: '', until: '' } },
                { returnDocument: 'after' },
            );
            if (!record) throw conflict();
            const authorization = await agentById(ctx, record._id, domain, ip, loadAgentContest);
            if (!authorization || !enabled(authorization.contest, 'capture') || authorization.auth.capture !== record.capture) throw conflict();
            const path = base(domain, record.tid) + '/live-capture/me';
            setWindowCookie(this, record.tid, secret);
            this.response.body = { path };
        }
    }
    ctx.Route('hcb_agent_capture', '/hcb-agent/capture', AgentCapture);
    class AgentConfirm extends Handler {
        async get() {
            const state = participant.get(this);
            if (!state) throw new ForbiddenError('请登录参赛账号并进入已报名的比赛');
            const nonce = desktopSecret();
            session(this).hcbApproval = desktopId(nonce);
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.template = 'hcb_machine.html';
            this.response.body = {
                tdoc: state.t,
                agent: true,
                nonce,
                codeBase: resolverCodeBase(pkg.version),
                account: this.user.uname,
                contest: base(this.domain._id, String(state.t.docId)),
                team: state.team,
                ip: this.request.ip,
            };
        }
        async post() {
            const state = participant.get(this);
            const { nonce, code } = this.request.body;
            await this.limitRate('hcb_agent_approve', 60, 8, '{{user}}');
            if (!state || state.old || !isSecret(nonce) || session(this).hcbApproval !== desktopId(nonce) || session(this).sudoUid)
                throw conflict();
            delete session(this).hcbApproval;
            const { t, team } = state;
            const current = await bind(this, t, team);
            const result = await agents.updateOne(
                {
                    domain: t.domainId,
                    tid: String(t.docId),
                    code: String(code).trim(),
                    ...currentEpoch(t),
                    ip: normalizeIp(this.request.ip),
                    expires: { $gt: new Date() },
                },
                {
                    $set: {
                        uid: this.user._id,
                        team,
                        device: current.device,
                        revision: current.revision,
                        expires: new Date(+t.endAt),
                    },
                    $unset: { code: '' },
                },
            );
            if (!result.matchedCount) throw new ForbiddenError('授权码无效、已过期或不在同一网络');
            this.response.redirect = base(t.domainId, String(t.docId)) + '/problems';
        }
    }
    // A lab can share one public address. Only a verified active machine gets
    // its own counter. Other requests retain Hydro's ordinary global limit.
    ctx.on('handler/create', async (h) => {
        if (!(h instanceof AgentHandshake) || h.request.method.toUpperCase() !== 'POST' || h.request.body?.action !== 'heartbeat') return;
        h.heartbeatGrant = await agentSession(ctx, h.request.headers['x-hcb-agent'], h.domain._id, normalizeIp(h.request.ip), loadAgentContest);
        const auth = h.heartbeatGrant?.auth;
        if (!auth || (h.request.body.tid && h.request.body.tid !== auth.tid)) return;
        await h.limitRate('hcb_agent_heartbeat', 60, 12, auth._id);
        h.notUsage = true;
    });
    ctx.Route('hcb_agent_handshake', '/hcb-agent', AgentHandshake);
    ctx.Route('hcb_agent_authorize', '/contest/:tid/agent', AgentConfirm);
    return { bind };
}
