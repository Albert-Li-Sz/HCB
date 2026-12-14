import { ContestModel, type Context, ForbiddenError, Handler, PERM, PRIV, UserModel, ValidationError } from 'hydrooj';
import {
    allowedGrant,
    desktopCode,
    desktopId,
    desktopRoute,
    desktopMutation,
    desktopSecret,
    type DeskGrant,
    isSecret,
    requestTime,
    shiftTime,
} from './desktop-access';
import { resolverCodeBase } from './resolver-data';
import { toScriptJson } from './settings';
import pkg from '../package.json';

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
        'xcpcio.desktop.grants': DeskGrant;
        'xcpcio.desktop.lenses': Lens;
    }
}

export async function ensureDesktopIndexes(ctx: Context) {
    const grants = ctx.db.collection('xcpcio.desktop.grants');
    const lenses = ctx.db.collection('xcpcio.desktop.lenses');
    await Promise.all([
        grants.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        lenses.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        grants.createIndex({ code: 1 }, { sparse: true, unique: true }),
        grants.createIndex({ domain: 1, uid: 1, created: -1 }),
        lenses.createIndex({ owner: 1 }),
    ]);
}

export function applyDesktop(ctx: Context) {
    const grants = ctx.db.collection('xcpcio.desktop.grants');
    const lenses = ctx.db.collection('xcpcio.desktop.lenses');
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
        if (method === 'POST' && !desktopMutation(path, h.request.body)) throw deny();
        const domain = h.domain._id;
        let id = desktopId(key);
        if (read) {
            const lens = await lenses.findOne({ _id: id, domain, live: true, expires: valid() });
            if (!lens || !path.startsWith('/contest/' + lens.contest + '/')) throw deny();
            id = lens.owner;
        }
        const grant = await grants.findOne({ _id: id, domain });
        if (!grant || !allowedGrant(grant, domain, Date.now())) throw deny();
        const actor = await UserModel.getById(domain, grant.uid!, grant.scope);
        if (!actor?.hasPriv(PRIV.PRIV_USER_PROFILE)) throw deny();
        h.user = await actor.private();
        if (transport === 'ws' && 'close' in h) {
            h.ctx.interval(async () => {
                if (!(await grants.findOne({ _id: id, domain, active: true, expires: valid() }).catch(() => null)))
                    h.close(4003, '授权结束');
            }, 15000);
        }
    });

    abstract class DesktopBase extends Handler {
        noCheckPermView = true;
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
            this.response.addHeader('X-Frame-Options', 'DENY');
        }
    }
    class DesktopConfirmHandler extends DesktopBase {
        async get() {
            const domain = this.domain._id;
            const page = '/d/' + encodeURIComponent(domain) + auth;
            const login = this.user._id ? '' : '/login?redirect=' + encodeURIComponent(page);
            const active = !login
                ? await grants.find({ domain, uid: this.user._id, expires: valid() }).sort({ created: -1 }).limit(50).toArray()
                : [];
            const nonce = desktopSecret();
            if (!login) Object.assign(this.session, { hcbConfirm: desktopId(nonce) });
            this.response.template = 'xcpcio_desktop.html';
            this.response.body = {
                login,
                page,
                domain,
                nonce,
                user: this.user.uname,
                done: this.args.done,
                active: active.map((d) => ({ id: d._id, ip: d.ip, created: d.created.toISOString(), expires: d.expires.toISOString() })),
            };
        }
        async post() {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user._id || this.session.sudoUid || (this.session as any).ipLoggedIn) throw deny();
            const uid = this.user._id;
            const domain = this.domain._id;
            const { revoke, code, nonce } = this.request.body;
            if (!isSecret(nonce) || (this.session as any).hcbConfirm !== desktopId(nonce)) throw deny();
            Object.assign(this.session, { hcbConfirm: null });
            const page = '/d/' + encodeURIComponent(domain) + auth;
            if (isSecret(revoke)) {
                const removed = await grants.deleteOne({ _id: revoke, domain, uid });
                if (removed.deletedCount) await lenses.deleteMany({ owner: revoke });
                this.response.redirect = page + '?done=revoked';
                return;
            }
            await this.limitRate('hcb_desktop_confirm', 60, 8);
            const digits = String(code ?? '').replace(/[\s-]/g, '');
            if (!/^\d{8}$/.test(digits)) throw new ValidationError('code', '请核对桌面端的八位数字');
            const updated = await grants.updateOne(
                { code: desktopId(digits), domain, uid: { $exists: false }, expires: valid() },
                { $set: { uid, scope: String(this.user.scope) }, $unset: { code: '' } },
            );
            if (!updated.matchedCount) throw new ValidationError('code', '授权码错误或已过期');
            this.response.redirect = page + '?done=approved';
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
                const expires = new Date(now + shiftTime);
                await grants.updateOne(
                    { _id, domain, uid: { $exists: true }, expires: valid(), active: { $ne: true } },
                    { $set: { active: true, expires } },
                );
                const doc = await grants.findOne({ _id, domain, expires: valid() });
                if (!doc) throw deny();
                const user = doc.active ? await UserModel.getById(domain, doc.uid!, doc.scope) : null;
                if (doc.active && !user?.hasPriv(PRIV.PRIV_USER_PROFILE)) throw deny();
                this.response.body = { active: !!user, user: user ? user.uname : '', expires: doc.expires.getTime() };
            } else if (action === 'end') {
                await grants.deleteOne({ _id, domain });
                await lenses.deleteMany({ owner: _id, domain });
                this.response.body = { ok: true };
            } else if (action === 'lens' && /^[a-f\d]{24}$/.test(String(contest))) {
                if (typeof contest !== 'string' || !(await grants.findOne({ _id, domain, expires: valid(), active: true }))) throw deny();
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
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user._id) throw deny();
            const page = Math.min(10000, Math.max(1, Number.parseInt(this.args.page, 10) || 1));
            const access = this.user.hasPerm(PERM.PERM_EDIT_CONTEST)
                ? {}
                : { $or: [{ owner: this.user._id }, { maintainer: this.user._id }] };
            const list = await ContestModel.getMulti(this.domain._id, { rule: 'acm', ...access })
                .sort({ beginAt: -1, docId: -1 })
                .skip(50 * (page - 1))
                .limit(51)
                .toArray();
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.body = {
                page,
                more: list.length > 50,
                contests: list
                    .slice(0, 50)
                    .filter((t) => this.user.own(t) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST))
                    .map((t) => ({ id: String(t.docId), title: t.title, beginAt: t.beginAt, endAt: t.endAt, count: t.attend })),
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
