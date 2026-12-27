import { deskGrant, jobKeys, markDesk, permissions, requiredJobs, venueKey, type Venue, type Job } from './workstations';
import { readSitePlan } from './site-store';
import { deskSiteAccess } from './contest-sites';
import { ObjectId } from 'hydrooj';
import { ContestModel, type Context, ForbiddenError, Handler, PERM, PRIV, UserModel, ValidationError } from 'hydrooj';
import {
    allowedGrant,
    desktopCode,
    desktopConfiguration,
    desktopId,
    desktopRoute,
    desktopMutation,
    siteResource,
    desktopSecret,
    type DeskGrant,
    isSecret,
    requestTime,
    shiftTime,
} from './desktop-access';
import { auditDeskDenial } from './audit-routes';
import { resolverCodeBase } from './resolver-data';
import { toScriptJson } from './settings';
import { formatDateTime, zoneLabel } from './time-zone';
import { contestScenarios } from './contest-scenarios';
import pkg from '../package.json';

const localJobs: Job[] = ['documents', 'receipts', 'balloons', 'presence', 'watch', 'replay',
    'labPair', 'labRelease', 'labTerminal', 'labCommand', 'labDistribute', 'labCollect'];

interface Lens {
    contest: string;
    _id: string;
    owner: string;
    domain: string;
    expires: Date;
    live: boolean;
}
declare module 'hydrooj' {
    interface Collections {
        'hcb.venues': Venue;
        'xcpcio.desktop.grants': DeskGrant;
        'xcpcio.desktop.lenses': Lens;
        'xcpcio.desktop.confirmations': { _id: string; expires: Date };
    }
}

export async function ensureDesktopIndexes(ctx: Context) {
    const grants = ctx.db.collection('xcpcio.desktop.grants');
    const lenses = ctx.db.collection('xcpcio.desktop.lenses');
    await Promise.all([
        grants.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        lenses.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        ctx.db.collection('xcpcio.desktop.confirmations').createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        grants.createIndex({ code: 1 }, { sparse: true, unique: true }),
        grants.createIndex({ domain: 1, uid: 1, created: -1 }),
        lenses.createIndex({ owner: 1 }),
        ctx.db.collection('hcb.venues').createIndex({ domain: 1, 'staff.uid': 1 }),
    ]);
}

export function applyDesktop(ctx: Context) {
    const grants = ctx.db.collection('xcpcio.desktop.grants');
    const lenses = ctx.db.collection('xcpcio.desktop.lenses');
    const confirmations = ctx.db.collection('xcpcio.desktop.confirmations');
    const venues = ctx.db.collection('hcb.venues');
    const stopStation = (grant: string) =>
        ctx.db
            .collection('xcpcio.print.servers' as never)
            .updateMany(
                { desktopGrant: grant } as never,
                { $set: { enabled: false, tokenHash: '' }, $unset: { pairing: '' } } as never,
            );
    const cookie = 'hcb_media';
    const auth = '/hcb-desktop';
    const valid = () => ({ $gt: new Date() });
    const deny = () => new ForbiddenError('桌面授权已失效，请在浏览器中重新确认');
    ctx.on('app/started', () => ensureDesktopIndexes(ctx));

    // Set only the current HCB request's actor. Never create a Hydro login or
    // mutate the browser/session user, and always re-read current domain rights.
    ctx.on('handler/create', async (h, transport) => {
        const path = (h.context.originalPath || h.request.path).replace(/^\/d\/[^/]+/, '');
        const header = h.request.headers['x-hcb-desktop'];
        const read = !header && desktopRoute(path, 'GET', true);
        if (!header && !read) return;
        const key = header || h.context.cookies.get(cookie, { signed: false });
        if (!key) return;
        const method = transport === 'ws' ? 'GET' : h.request.method.toUpperCase();
        // /device uses the private proof to complete or close an authorization.
        if (path === auth + '/device') return;
        if (!isSecret(key) || !desktopRoute(path, method, read)) throw deny();
        if (method === 'POST' && (!desktopMutation(path, h.request.body)
            || ['operation', 'action', 'payload', 'siteId'].some(key => Object.hasOwn(h.request.query || {}, key)))) throw deny();
        const domain = h.domain._id;
        let id = desktopId(key);
        const lensId = read ? id : undefined;
        if (read) {
            const lens = await lenses.findOne({ _id: id, domain, live: true, expires: valid() });
            if (!lens || !path.startsWith('/contest/' + lens.contest + '/')) throw deny();
            id = lens.owner;
        }
        const grant = await grants.findOne({ _id: id, domain });
        if (!grant || !allowedGrant(grant, domain, Date.now())) throw deny();
        const actor = await UserModel.getById(domain, grant.uid!, grant.scope);
        if (!actor?.hasPriv(PRIV.PRIV_USER_PROFILE)) throw deny();
        const route = /^\/contest\/([0-9a-f]{24})\/(.+)$/.exec(path);
        let selectedSites: string[] | undefined;
        let contestGrant = false;
        const permitted = async (user: typeof actor, first = false): Promise<Job[]> => {
            if (!route || !user) return [];
            const plan = await readSitePlan(ctx, { domainId: domain, docId: route[1] }, 0);
            const doc =
                user.role === 'root' ? null : await venues.findOne({ _id: venueKey(domain, route[1]) }, { projection: { staff: 1 } });
            const canManage = user.role === 'root' || user.hasPerm(PERM.PERM_EDIT_CONTEST) || user.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
            const config = desktopConfiguration(route[2], method, h.request.body || {}, h.request.query?.view);
            const bundle = ['results/bundle','results/export/bundle'].includes(route[2]);
            // A disk probe can run during preflight without granting access to recordings.
            // A designated storage operator can also run it from the storage page.
            const probe = route[2] === 'live/capture/tests' && method === 'POST' && h.request.body?.operation === 'storage';
            const checkOwner = !!plan || config || bundle || probe || route[2] === 'control/checks'
                || /^(?:control\/data|station|presence|workstations|balloons\/dispatch)(?:\/|$)/.test(route[2]);
            const contest = !canManage && checkOwner && await ContestModel.get(domain, new ObjectId(route[1]));
            const manager = canManage || !!(contest && user.own(contest));
            // A long-lived socket must re-open under its new scope, even if the former
            // administrator still has the same operation through a narrower job.
            if (first) contestGrant = manager;
            else if (contestGrant !== manager) return [];
            if (plan) {
                if (manager) return jobKeys;
                const sites = plan.sites.filter(s => s.admins.includes(user._id)).map(s => s.id);
                if (sites.length || selectedSites) {
                    if (!sites.length || !siteResource(route[2], method, h.request.query?.view)) return [];
                    const choice = method === 'GET' ? h.request.query?.siteId : h.request.body?.siteId;
                    if (choice !== undefined && !sites.includes(choice)) return [];
                    if (!first && (!selectedSites || selectedSites.some(id => !sites.includes(id)))) return [];
                    if (first) selectedSites = sites;
                    return localJobs;
                }
            } else if (selectedSites) return [];
            const roles = permissions(doc, user._id, user.role, manager);
            if (config) return manager ? roles : [];
            if ((bundle || probe || route[2] === 'control/checks' || route[2] === 'workstations/lab') && manager) return roles;
            if (route[2] === 'live/capture/data') {
                // Never fall through to the unrestricted browser configuration response.
                const job = h.request.query?.view === 'relay' ? 'storage' : 'watch';
                return roles.includes(job) ? roles : [];
            }
            const needed = requiredJobs(route[2], method, h.request.body?.operation);
            return roles.some((role) => needed.includes(role)) ? roles : [];
        };
        if (route) {
            const roles = await permitted(actor, true);
            if (!roles.length) {
                // The normal handler hooks run after authentication. Only a verified
                // grant may attribute an early rejection to its actual operator.
                await auditDeskDenial(ctx, h, domain, route[1], route[2], actor._id, id);
                throw new ForbiddenError('没有本场比赛的岗位权限');
            }
            markDesk(h, route[1], roles, id, async (required) => {
                const [live, lens] = await Promise.all([
                    grants.findOne({ _id: id, domain, uid: grant.uid, active: true, expires: valid() }, { projection: { _id: 1 } }),
                    lensId ? lenses.findOne({ _id: lensId, domain, owner: id, contest: route[1], live: true, expires: valid() },
                        { projection: { _id: 1 } }) : true,
                ]);
                if (!live || !lens) return false;
                const current = await UserModel.getById(domain, grant.uid!, grant.scope);
                if (!current?.hasPriv(PRIV.PRIV_USER_PROFILE)) return false;
                const jobs = await permitted(current);
                return required ? jobs.includes(required) : !!jobs.length;
            }, selectedSites);
        }
        h.user = await actor.private();
        if (transport === 'ws' && 'close' in h) {
            h.ctx.interval(async () => {
                if (
                    !(await deskGrant(h)
                        ?.valid()
                        .catch(() => false))
                )
                    h.close(4003, '授权结束');
            }, 15000);
        }
    });

    abstract class DesktopBase extends Handler {
        noCheckPermView = true;
        protected readonly referrerPolicy: 'no-referrer' | 'same-origin' = 'no-referrer';
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', this.referrerPolicy);
            this.response.addHeader('X-Frame-Options', 'DENY');
        }
    }
    class DesktopConfirmHandler extends DesktopBase {
        // With no-referrer, Chrome posts Origin: null even to this page's own
        // host. Keep Hydro's origin check and the one-use confirmation below.
        protected override readonly referrerPolicy = 'same-origin';
        private get restriction() {
            if (this.session.sudoUid) return '当前正在代登录。请退出代登录，使用自己的工作人员账号登录后再授权。';
            if (this.session.ipLoggedIn) return '当前使用机位 IP 自动登录。请在未启用自动登录的浏览器或设备上使用自己的工作人员账号登录后再授权。';
            if (!this.session._id || this.session.uid !== this.user._id) return '登录状态已变化，请重新登录 Hydro 后再授权。';
            return '';
        }
        // Each tab has its own one-use form. Never write the nonce back into
        // Hydro's shared session, where another GET can overwrite it.
        private ticket(value: string) {
            return desktopId(JSON.stringify([this.session._id, this.domain._id, this.user._id, value]));
        }
        private async consume(value: string) {
            const result = await confirmations.deleteOne({ _id: this.ticket(value), expires: valid() });
            return result.deletedCount === 1;
        }
        private async finish(action: 'approved' | 'revoked') {
            await confirmations.updateOne(
                { _id: this.ticket(action) },
                { $set: { expires: new Date(Date.now() + 60_000) } },
                { upsert: true },
            );
            this.response.redirect = '/d/' + encodeURIComponent(this.domain._id) + auth + '?done=' + action;
        }
        private async receipt() {
            const action = this.request.query.done;
            if (action !== 'approved' && action !== 'revoked') return '';
            return await this.consume(action) ? action : '';
        }
        async get() {
            return this.renderPage();
        }
        private async renderPage(error = '') {
            const domain = this.domain._id;
            const page = '/d/' + encodeURIComponent(domain) + auth;
            const login = this.user._id ? '' : '/login?redirect=' + encodeURIComponent(page);
            const blocked = login ? '' : this.restriction;
            const nonce = login || blocked ? '' : desktopSecret();
            const [active, done] = nonce ? await Promise.all([
                grants.find({ domain, uid: this.user._id, expires: valid() }).sort({ created: -1 }).limit(50).toArray(),
                this.request.method === 'get' ? this.receipt() : '',
                confirmations.insertOne({ _id: this.ticket(nonce), expires: new Date(Date.now() + 10 * 60_000) }),
            ]) : [[], ''];
            this.response.template = 'xcpcio_desktop.html';
            this.response.body = {
                referrerPolicy: this.referrerPolicy,
                login,
                blocked,
                error,
                page,
                domain,
                nonce,
                user: this.user.uname,
                codeBase: resolverCodeBase(pkg.version), done,
                active: active.map((d) => ({
                    id: d._id,
                    ip: d.ip,
                    pending: !d.active,
                    created: d.created.toISOString(),
                    expires: d.expires.toISOString(),
                    createdLabel: formatDateTime(d.created) + ' ' + zoneLabel(d.created),
                    expiresLabel: formatDateTime(d.expires) + ' ' + zoneLabel(d.expires),
                })),
            };
        }
        async post() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user._id || this.restriction) {
                if (this.request.json) throw new ForbiddenError(this.restriction || '请先登录 Hydro');
                this.response.status = 403;
                return this.renderPage();
            }
            const uid = this.user._id;
            const domain = this.domain._id;
            const { revoke, code, nonce } = this.request.body;
            if (!isSecret(nonce) || !(await this.consume(nonce))) {
                const message = '此页面已失效。请核对当前账号和域，再重新操作。Desktop 上仍有效的授权码可以继续使用。';
                if (this.request.json) throw new ForbiddenError(message);
                this.response.status = 403;
                return this.renderPage(message);
            }
            if (isSecret(revoke)) {
                const removed = await grants.deleteOne({ _id: revoke, domain, uid });
                if (removed.deletedCount) await Promise.all([lenses.deleteMany({ owner: revoke }), stopStation(revoke)]);
                return this.finish('revoked');
            }
            await this.limitRate('hcb_desktop_confirm', 60, 8);
            const digits = String(code ?? '').replace(/[\s-]/g, '');
            if (!/^\d{8}$/.test(digits)) return this.invalidCode('请核对桌面端的八位数字');
            const updated = await grants.updateOne(
                { code: desktopId(digits), domain, uid: { $exists: false }, expires: valid() },
                { $set: { uid, scope: String(this.user.scope) }, $unset: { code: '' } },
            );
            if (!updated.matchedCount) return this.invalidCode('授权码错误或已过期，请在 Desktop 核对当前授权码，或重新发起授权。');
            return this.finish('approved');
        }
        private invalidCode(message: string) {
            const error = new ValidationError('code', message);
            if (this.request.json) throw error;
            this.response.status = error.code;
            return this.renderPage(message);
        }
    }
    class DesktopDeviceHandler extends DesktopBase {
        notUsage = true;
        async post() {
            const proof = this.request.headers['x-hcb-desktop'];
            if (!isSecret(proof)) throw deny();
            const domain = this.domain._id;
            const _id = desktopId(proof);
            const { action, contest } = this.request.body;
            const now = Date.now();
            if (action === 'start') {
                await this.limitRate('hcb_desktop_start', 60, 18);
                const code = desktopCode();
                const expires = new Date(now + requestTime);
                await grants.insertOne({ _id, domain, code: desktopId(code), created: new Date(now), ip: this.request.ip, expires });
                this.response.body = { code, expires: expires.getTime() };
            } else if (action === 'poll') {
                // Waiting and already active sessions only need a read. The first poll after
                // approval starts the shift exactly once, even when two polls overlap.
                let doc = await grants.findOne({ _id, domain, expires: valid() });
                if (doc?.uid && !doc.active) {
                    const approved = { _id, domain, uid: doc.uid };
                    doc = await grants.findOneAndUpdate(
                        { ...approved, expires: valid(), active: { $ne: true } },
                        { $set: { active: true, expires: new Date(now + shiftTime) } },
                        { returnDocument: 'after' },
                    ) ?? await grants.findOne({ ...approved, expires: valid(), active: true });
                }
                if (!doc) throw deny();
                const user = doc.active ? await UserModel.getById(domain, doc.uid!, doc.scope) : null;
                if (doc.active && !user?.hasPriv(PRIV.PRIV_USER_PROFILE)) throw deny();
                this.response.body = { active: !!user, user: user ? user.uname : '', expires: doc.expires.getTime() };
            } else if (action === 'end') {
                await grants.deleteOne({ _id, domain });
                await Promise.all([lenses.deleteMany({ owner: _id, domain }), stopStation(_id)]);
                this.response.body = { ok: true };
            } else if (action === 'lens' && /^[a-f\d]{24}$/.test(String(contest))) {
                if (typeof contest !== 'string' || !(await grants.findOne({ _id, domain, expires: valid(), active: true })))
                    throw deny();
                await this.limitRate('hcb_desktop_lens', 60, 40);
                const ticket = desktopSecret();
                await lenses.insertOne({
                    _id: desktopId(ticket),
                    domain,
                    contest,
                    owner: _id,
                    expires: new Date(now + 30000),
                    live: false,
                });
                this.response.body = { ticket };
            } else throw deny();
        }
    }
    class DesktopContestsHandler extends Handler {
        async get() {
            if (!this.request.headers['x-hcb-desktop']) throw deny();
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user._id) throw deny();
            const page = Math.min(10000, Math.max(1, Number.parseInt(this.args.page, 10) || 1));
            const domain = this.domain._id,
                uid = this.user._id;
            const root = this.user.role === 'root';
            const assigned = root
                ? []
                : await venues.find({ domain, 'staff.uid': uid }, { projection: { tid: 1, staff: 1 } }).toArray();
            const byId = new Map(assigned.map((v) => [v.tid, v]));
            const manager = root || this.user.hasPerm(PERM.PERM_EDIT_CONTEST) || this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
            const id = this.request.query?.tid;
            if (id != null && (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))) throw deny();
            const local = manager ? [] : await ctx.db.collection('hcb.sites').find({ domain, 'sites.admins': uid })
                .project<{ tid: string }>({ tid: 1 }).toArray();
            const access = manager ? {} : { $or: [{ owner: uid }, { maintainer: uid }, { docId: { $in: [...assigned, ...local].map((v) => new ObjectId(v.tid)) } }] };
            const list = await ContestModel.getMulti(this.domain._id, { rule: { $in: ['acm', 'ioi', 'strictioi'] }, ...access, ...(id ? {docId:new ObjectId(id)} : {}) })
                .sort({ beginAt: -1, docId: -1 })
                .skip(50 * (page - 1))
                .limit(51)
                .toArray();
            this.response.addHeader('Cache-Control', 'no-store');
            const canCreate = this.user.hasPerm(PERM.PERM_CREATE_CONTEST);
            const plans = await ctx.db.collection('hcb.sites').find({ domain, tid: { $in: list.slice(0, 50).map(t => String(t.docId)) } },
                { projection: { assignments: 0, onlineGroups: 0, onlineUids: 0 } }).toArray();
            const perContest = new Map(plans.map(plan => [plan.tid, plan]));
            this.response.body = {
                page,
                more: list.length > 50,
                canCreate,
                scenarios: canCreate ? contestScenarios : [],
                contests: list
                    .slice(0, 50)
                    .map(t => {
                        const plan = perContest.get(String(t.docId));
                        const admin = manager || this.user.own(t);
                        const info = deskSiteAccess(plan || null, uid, admin);
                        return {
                        id: String(t.docId),
                        manager: admin, rule: t.rule, ...info,
                        jobs: plan && admin ? jobKeys : info.siteManager ? localJobs
                            : permissions(byId.get(String(t.docId)) ?? null, uid, this.user.role, admin),
                        title: t.title,
                        beginAt: t.beginAt,
                        endAt: t.endAt,
                        count: t.attend,
                        };
                    }),
            };
        }
    }
    class DesktopPictureHandler extends DesktopBase {
        async get() {
            this.response.template = 'xcpcio_desktop_picture.html';
            this.response.body = { modulePath: toScriptJson(resolverCodeBase(pkg.version) + '/js/hydro-capture-viewer.js') };
        }
        async post() {
            const { ticket } = this.request.body;
            const domain = this.domain._id;
            if (!isSecret(ticket)) throw deny();
            const lens = await lenses.findOneAndDelete({ _id: desktopId(ticket), domain, live: false, expires: valid() });
            if (!lens) throw deny();
            const owner = await grants.findOne({ _id: lens.owner, domain, active: true, expires: valid() });
            if (!owner) throw deny();
            const token = desktopSecret();
            await lenses.insertOne({ ...lens, _id: desktopId(token), live: true, expires: owner.expires });
            this.context.cookies.set(cookie, token, {
                signed: false,
                httpOnly: true,
                sameSite: 'strict',
                secure: this.context.secure,
                path: '/',
                maxAge: owner.expires.getTime() - Date.now(),
            });
            this.response.body = { contest: lens.contest, domain };
        }
    }
    ctx.Route('hcb_desktop_confirm', auth, DesktopConfirmHandler);
    ctx.Route('hcb_desktop_device', auth + '/device', DesktopDeviceHandler);
    ctx.Route('hcb_desktop_contests', auth + '/contests', DesktopContestsHandler);
    ctx.Route('hcb_desktop_picture', auth + '/picture', DesktopPictureHandler);
}
