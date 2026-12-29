import * as hydro from 'hydrooj';
import { type Context, ContestModel, ForbiddenError, Handler, ObjectId, PERM, PRIV, type Tdoc } from 'hydrooj';
import { conditionalRoomLogin, roomDeviceId, roomExchange, roomRequest, roomSiteId } from './lab-room';
import { createLabRoster, LabRosterError } from './lab-roster';
import { LabSeatingError } from './lab-seating';
import { labAccess, type LabAccess } from './lab-state';
import { changeLab, type InvalidateSeats, labActive, labKey, labView, readLab } from './lab-store';
import { deskGrant, isDesk, jobKeys, permissions, type Venue } from './workstations';
import { currentEpoch, entryOf } from './contest-entry';
import { SiteError, supportedRule } from './contest-sites';
import { readSitePlan, selectSite } from './site-store';
import { labSite, labSiteFields, type LabSite } from './lab-site';
import { isSecret } from './desktop-access';

export function applyLab(ctx: Context, invalidateSeats: InvalidateSeats) {
    let service: ReturnType<typeof createLabRoster> | undefined;
    const roster = () => service ||= createLabRoster(hydro, ctx);
    const sessions = ctx.db.collection('hcb.lab.sessions');
    const presence = ctx.db.collection('hcb.lab.presence');
    const claims = ctx.db.collection('hcb.lab.account-claims');
    ctx.on('app/started', async () => {
        await Promise.all([
            sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            sessions.createIndex({ browser: 1 }, { unique: true, sparse: true }),
            sessions.createIndex({ domain: 1, tid: 1 }),
            presence.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            presence.createIndex({ domain: 1, tid: 1 }),
            claims.createIndex({ domain: 1, tid: 1 }),
            claims.createIndex({ domain: 1, uid: 1 }),
        ]);
    });
    async function cleanup(domain: string, tid?: string) {
        const filter = { domain, ...(tid ? { tid } : {}) };
        await Promise.all([sessions.deleteMany(filter), presence.deleteMany(filter), claims.deleteMany(filter)]);
    }
    ctx.on('domain/delete', domain => cleanup(domain));
    ctx.on('contest/del', (domain, tid) => cleanup(domain, String(tid)));
    ctx.on('contest/edit', async t => {
        if (!supportedRule(t.rule) || entryOf(t).mode !== 'web' && !await readSitePlan(ctx, t, 0)) return;
        const now = new Date();
        // The schedule controls session lifetime, never the one-use entry ticket.
        // Only current, unexpired sessions follow an extension or shortened contest.
        await sessions.updateMany({
            domain: t.domainId, tid: String(t.docId), ...currentEpoch(t),
            expires: { $gt: now, $ne: t.endAt },
        }, { $set: { expires: t.endAt } }).catch((err: unknown) => {
            ctx.logger('hcb').warn('未能更新机房入场时限 %s/%s %o', t.domainId, t.docId, err);
        });
    });

    async function contest(domain: string, tid: unknown) {
        if (typeof tid !== 'string' || !/^[a-f0-9]{24}$/.test(tid)) throw new ForbiddenError('请核对比赛编号');
        const t = await ContestModel.get(domain, new ObjectId(tid));
        if (!t || !supportedRule(t.rule)) throw new ForbiddenError('该场比赛不支持机房配机');
        return t;
    }

    abstract class LabHandler extends Handler {
        async onerror(error: Parameters<Handler['onerror']>[0]) {
            if (error instanceof LabRosterError || error instanceof LabSeatingError || error instanceof SiteError) {
                this.response.status = error.status;
                const details = (error as LabSeatingError).details;
                this.response.body = { error: error.message, ...details };
                return;
            }
            return super.onerror(error);
        }
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
            this.response.addHeader('X-Frame-Options', 'DENY');
            if (this.request.headers.origin && this.request.headers.origin !== this.context.origin)
                throw new ForbiddenError('机房接口不接受跨站请求');
        }
    }

    class LabConsole extends LabHandler {
        t!: Tdoc;
        venue!: Venue;
        access!: LabAccess;
        site?: LabSite;
        async prepare() {
            await super.prepare();
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            this.t = await contest(this.domain._id, this.request.params.tid);
            const read = this.request.method.toUpperCase() === 'GET';
            const selected = read ? this.request.query?.siteId : this.request.body?.siteId;
            const { scope, siteId, plan, site } = await selectSite(ctx, this.t, this.user, selected);
            if (!read && selected == null && scope.siteIds.length > 1)
                throw new LabSeatingError('请先选择本次要管理的考点', 409);
            const manager = plan ? scope.contest || scope.siteIds.includes(siteId)
                : this.user.role === 'root' || this.user.hasPerm(PERM.PERM_EDIT_CONTEST) || this.user.own(this.t);
            this.site = labSite(plan, site, scope.contest);
            this.venue = await readLab(ctx, this.t, read && this.request.query?.view === 'authorization', siteId);
            const roles = manager && plan ? jobKeys : permissions(this.venue, this.user._id, this.user.role, manager);
            const grant = deskGrant(this);
            if (this.request.headers['x-hcb-desktop'] && !isDesk(this, this.t)) throw new ForbiddenError('桌面授权无效');
            this.access = labAccess(roles.filter(role => !grant || grant.roles.includes(role)), manager,
                this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) && (!plan || scope.contest), labActive(this.t, this.site));
            if (!Object.values(this.access).some(Boolean)) throw new ForbiddenError('没有本场机房权限');
        }
        async get() {
            if (this.request.query?.view === 'authorization') {
                const p = this.access;
                const show = p.terminal || p.command || p.distribute || p.collect;
                const local = this.site ? this.site.sections.size > 0 : entryOf(this.t).mode === 'web';
                const version = p.manage && local && this.venue.labPublished
                    ? this.venue.lab?.publishedVersion : undefined;
                this.response.body = {
                    operator: this.user._id, permissions: p, assets: show ? this.venue.lab?.assets || [] : [], publishedVersion: version,
                    ...labSiteFields(this.site),
                };
                return;
            }
            this.response.body = await labView(ctx, this.t, this.venue, this.access, this.user._id, this.site);
        }
        async post() {
            const input = this.request.body;
            if (input.operation !== undefined) throw new LabSeatingError('不支持该机房操作');
            this.response.body = await changeLab(ctx, this.t, this.venue, this.access, this.user._id,
                { ...input, operation: input.deviceAction }, roster(), invalidateSeats, this.site);
        }
    }

    class AgentRoom extends LabHandler {
        noCheckPermView = true;
        verifiedContest?: Tdoc;
        async post() {
            const key = this.request.headers['x-hcb-room'];
            const { action, tid } = this.request.body;
            if (!isSecret(key) || this.request.headers.cookie || this.request.headers.authorization ||
                !['register', 'status', 'bind', 'correct', 'enter'].includes(action)) throw new ForbiddenError('无效的设备请求');
            if (action === 'register') await this.limitRate('hcb_room_register', 60, 1200);
            if (action === 'bind' || action === 'correct' || action === 'enter') await this.limitRate('hcb_room_binding', 60, 2400);
            const t = this.verifiedContest || await contest(this.domain._id, tid);
            this.response.body = await roomRequest(ctx, t, roster(), this.request.body, key, this.request.ip,
                this.request.headers['x-hcb-enrollment']);
        }
    }
    // A computer lab can share a single outbound IP. Match the private device
    // key to a previously approved workstation before giving it an individual
    // polling budget. Registration and unknown devices retain the global limit.
    ctx.on('handler/create', async h => {
        if (!(h instanceof AgentRoom) || h.request.method.toUpperCase() !== 'POST' || h.request.body?.action !== 'status') return;
        const key = h.request.headers['x-hcb-room'];
        const tid = h.request.body.tid;
        if (!isSecret(key) || h.request.headers.cookie || h.request.headers.authorization ||
            typeof tid !== 'string' || !/^[a-f0-9]{24}$/.test(tid)) return;
        const t = await ContestModel.get(h.domain._id, new ObjectId(tid));
        if (!t || !supportedRule(t.rule) || +t.endAt <= Date.now()) return;
        const siteId = roomSiteId(h.request.body.siteId);
        const id = roomDeviceId(t, key, siteId);
        const known = await ctx.db.collection('hcb.venues').findOne({
            _id: labKey(t, siteId), labPublished: true, 'lab.epoch': entryOf(t).epoch || 0,
            'lab.devices': { $elemMatch: { id, status: 'approved' } },
        }, { projection: { _id: 1 } });
        if (!known) return;
        await h.limitRate('hcb_room_status', 60, 60, id);
        h.notUsage = true;
        h.verifiedContest = t;
    });
    class AgentRoomEntry extends LabHandler {
        noCheckPermView = true;
        async get() {
            this.response.template = 'hcb_agent_room_entry.html';
            this.response.body = {};
        }
        async post() {
            const ticket = this.request.body.ticket;
            if (!isSecret(ticket)) throw new ForbiddenError('入场凭证已失效');
            this.response.body = await roomExchange(ctx, this, ticket, roster(), contest);
        }
    }
    ctx.Route('hcb_venue_lab', '/contest/:tid/workstations/lab', LabConsole);
    ctx.Route('hcb_agent_room', '/hcb-agent/room', AgentRoom);
    ctx.Route('hcb_agent_room_entry', '/hcb-agent/room/entry', AgentRoomEntry);
    return conditionalRoomLogin(ctx, roster);
}
