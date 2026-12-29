import { randomUUID } from 'node:crypto';
import {
    ContestModel, type Context, DocumentModel, ForbiddenError, Handler, NotFoundError, ObjectId, PERM, PRIV, ProblemModel,
    type Tdoc, UserModel, param, Types,
} from 'hydrooj';
import { entryOf, entryMatch } from './contest-entry';
import type { CCCamera } from './cc-camera';
import { enabled } from './contest-features';
import { contestHistory } from './contest-ops';
import { siteCCOptions, supportedRule, type SiteAction, type SiteData, SiteError, SiteNotInitialized, type SitePlan, type SiteScope } from './contest-sites';
import { editSitePlan, siteText, visibleSection } from './site-planning';
import { commitSiteNames, isSiteNameEdit, siteSettingsKey } from './site-name-edits';
import { bindSiteHost, defaultSitePlan, readSitePlan, recoverSiteReservations, siteScope } from './site-store';
import { siteTransfer } from './site-transfer';
import { admissionActions, admissionUntil, siteAdmission } from './site-admission';
import { reservationData } from './site-reservations';
import { checkSiteSeats, withLegacyDesks } from './lab-site-seats';
import { resolverCodeBase } from './resolver-data';
import { deskGrant } from './workstations';
import { registrationFor } from './registration-service';
import { siteProfiles } from './site-profiles';
import pkg from '../package.json';

const conflict = () => new SiteError('报名、权限或考点设置已更新，请核对后再保存', 409);
const noAccess = () => new SiteError('没有本场比赛或考点的管理权限', 403);
const reference = (t: Tdoc) => ({ domainId: t.domainId, docType: DocumentModel.TYPE_CONTEST, docId: t.docId });
const locked = (t: Tdoc, plan: SitePlan | null) => plan ? plan.assignments.some(a => a.entered) : !!entryOf(t).locked;
const actions = { save: '考点与权限', assign: '安排分区', auto: '自动排区', enableTeam: '开启团队报名',
    ...admissionActions,
    'preview-transfer': '预览应急调区', transfer: '应急调区',
    'save-template': '保存考点模板', 'remove-template': '移除考点模板' };

async function managementPlan(ctx: Context, t: Tdoc, actor: Handler['user'], team?: number) {
    try {
        return await readSitePlan(ctx, t, team);
    } catch (error) {
        // Full contest administrators can manage a partially initialized contest.
        if (!(error instanceof SiteNotInitialized) || !(await siteScope(ctx, t, actor, null)).contest) throw error;
        return null;
    }
}

async function participants(t: Tdoc, plan: SitePlan, scope: SiteScope) {
    const candidates = scope.contest ? undefined : plan.assignments
        .filter(a => !a.lease && scope.siteIds.includes(a.siteId)).map(a => a.uid);
    if (candidates && !candidates.length) return [];
    return ContestModel.getMultiStatus(t.domainId,
        { docId: t.docId, attend: 1, ...(candidates ? { uid: { $in: candidates } } : {}) })
        .project<{ uid: number; members?: number[]; displayName?: string }>({ uid: 1, members: 1, displayName: 1 }).toArray();
}

async function data(ctx: Context, t: Tdoc, plan: SitePlan | null, scope: SiteScope, actor: Handler['user']): Promise<SiteData> {
    const current = plan || defaultSitePlan(t);
    const [groups, templates, entrants, physical] = await Promise.all([
        ctx.db.collection('user.group').find({ domainId: t.domainId }).project<{ name: string }>({ name: 1 }).sort({ name: 1 }).toArray(),
        scope.contest ? ctx.db.collection('hcb.site.templates').find({ domain: t.domainId })
            .sort({ name: 1 }).toArray() : [],
        participants(t, current, scope),
        withLegacyDesks(ctx, current),
    ]);
    const names = await UserModel.getList(t.domainId, entrants.filter(r => !r.displayName).map(r => r.uid));
    const byUid = new Map(current.assignments.map(a => [a.uid, a]));
    const sites = physical.sites.filter(s => scope.contest || scope.siteIds.includes(s.id))
        .map(site => ({ ...site, sections: site.sections.map(visibleSection) }));
    return {
        title: t.title, rule: t.rule, revision: current.revision, scope, sites, enabled: !!plan,
        ...(plan ? { settingsKey: siteSettingsKey(physical, scope) } : {}),
        ...reservationData(current, scope),
        ...(scope.contest && plan && t.allowTeam ? { admissionUntil: admissionUntil(t) } : {}),
        ...(registrationFor(ctx) && (scope.contest || scope.siteIds.length) ? { canViewProfiles: true } : {}),
        ...(scope.contest ? { registrationDeadline: current.registrationDeadline || 0, invitedTeams: current.invitedTeams || [] } : {}),
        ccDefaults: siteCCOptions(current, {}, entryOf(t)),
        locked: locked(t, plan), allowTeam: !!t.allowTeam, groups: groups.map(g => g.name),
        services: { presence: enabled(t, 'presence'), submit: enabled(t, 'submit'), capture: enabled(t, 'capture'),
            print: enabled(t, 'print'), balloons: enabled(t, 'balloons') },
        admins: scope.contest ? current.admins : [], onlineGroups: scope.contest ? current.onlineGroups : [],
        onlineUids: scope.contest ? current.onlineUids || [] : [],
        templates: templates.map(({ id, name, sites, owner }) => ({ id, name, sites,
            canRemove: owner === actor._id || actor.hasPerm(PERM.PERM_EDIT_CONTEST) || actor.hasPriv(PRIV.PRIV_EDIT_SYSTEM) })),
        roster: entrants.flatMap(r => {
            const a = byUid.get(r.uid);
            if (a?.lease) return [];
            return [{ uid: r.uid, name: r.displayName || names[r.uid]?.uname || ('UID ' + r.uid),
                siteId: a?.siteId || '', section: a?.section || '', kind: a?.kind, entered: !!a?.entered }];
        }),
    };
}

/** Save only the physical room layout. Team identifiers, fixed assignments,
 * operators, login settings and machine addresses are private to this contest. */
async function templateSites(ctx: Context, plan: SitePlan) {
    const physical = await withLegacyDesks(ctx, plan);
    return physical.sites.map(({ name, sections }) => ({
        name, sections: sections.map(visibleSection),
    }));
}

async function validateChanges(ctx: Context, t: Tdoc, before: SitePlan, next: SitePlan, scope: SiteScope) {
    if (scope.contest && next.registrationDeadline && next.registrationDeadline > t.endAt.getTime())
        throw new SiteError('报名截止时间不能晚于比赛结束');
    if (scope.contest && next.invitedTeams?.length) {
        if (!t.allowTeam) throw new SiteError('请先开启团队报名');
        for (const id of next.invitedTeams) {
            if (!before.invitedTeams?.includes(id) && !(await UserModel.getVuserById(id))?.members?.length)
                throw new SiteError('找不到该队伍或队伍没有成员 ' + id);
        }
    }
    const warmups = new Set<number>();
    if (scope.contest && next.ccDefaults?.warmup) warmups.add(next.ccDefaults.warmup);
    for (const site of next.sites) {
        if (!scope.contest && !scope.siteIds.includes(site.id)) continue;
        if (site.sections.some(s => s.policy === 'cc')) {
            const { warmup } = siteCCOptions(next, site, entryOf(t));
            if (warmup) warmups.add(warmup);
        }
    }
    if (warmups.size) {
        const problems = await ProblemModel.getList(t.domainId, [...warmups], false, false,
            ['docId', 'hidden', 'reference', 'config'], true);
        for (const id of warmups) {
            const task = problems[id];
            if (!task || task.docId !== id || t.pids.includes(id) || task.hidden || task.reference ||
                typeof task.config !== 'object' || task.config?.type !== 'default')
                throw new SiteError('请单独准备一道非本场、公开且可运行的普通编程题用于自测');
        }
    }
    const knownUsers = new Set(before.onlineUids);
    const newcomers = next.onlineUids?.filter(uid => !knownUsers.has(uid));
    if (newcomers?.length) {
        const active = await UserModel.getMulti({ _id: { $in: newcomers },
            priv: { $bitsAllSet: PRIV.PRIV_USER_PROFILE } }, ['_id']).toArray();
        const found = new Set(active.map(user => user._id));
        const missing = newcomers.filter(uid => !found.has(uid));
        if (missing.length) throw new SiteError('线上名单有 ' + missing.length + ' 个账号不可用，请核对 UID ' +
            missing.slice(0, 5).join('、') + (missing.length > 5 ? ' 等' : ''));
    }
    const groupNames = (plan: SitePlan) => new Set([...plan.onlineGroups, ...plan.sites.flatMap(s => s.groups)]);
    const known = groupNames(before);
    const pending = [...groupNames(next)].filter(name => !known.has(name));
    if (pending.length && await ctx.db.collection('user.group').countDocuments({ domainId: t.domainId, name: { $in: pending } }) !== pending.length)
        throw new SiteError('用户组已变更，请核对后再保存');
    const people = (plan: SitePlan) => new Set([...plan.admins, ...plan.sites.flatMap(s => s.admins)]);
    const previous = people(before);
    const added = [...people(next)].filter(id => !previous.has(id));
    if (added.length) {
        const users = await UserModel.getList(t.domainId, added);
        for (const id of added) {
            const user = users[id];
            if (!user || user._id !== id || !user.hasPriv(PRIV.PRIV_USER_PROFILE) || user.role === 'guest')
                throw new SiteError('请核对管理员 UID ' + id + '，该账号不可用');
        }
    }
    const removed = before.sites.filter(s => !next.sites.some(n => n.id === s.id)).map(s => s.id);
    if (removed.length && await ctx.db.collection('hcb.venues').findOne({
        domain: t.domainId, tid: String(t.docId),
        $or: [{ siteId: { $in: removed } }, ...(removed.includes('main') ? [{ _id: before._id }] : [])],
        $and: [{ $or: [{ labPublished: true }, { 'lab.devices.0': { $exists: true } }, { 'lab.assets.0': { $exists: true } },
            { 'lab.draft.teams.0': { $exists: true } }, { 'seats.0': { $exists: true } },
            // The original venue retains contest-wide jobs even after removal of the main site.
            { _id: { $ne: before._id }, 'staff.0': { $exists: true } }] }],
    }, { projection: { _id: 1 } })) throw new SiteError('考点仍有人员、配机或机位，请先撤销相关配置');
}

/** Hydro maintains contest administrators as maintainers. Never promote a site administrator to a Hydro role. */
async function commit(ctx: Context, t: Tdoc, before: SitePlan, after: SitePlan) {
    const plans = ctx.db.collection('hcb.sites');
    const docs = ctx.db.collection('document');
    const first = before.revision === 0;
    const repairing = first && !!(t as Tdoc & { hcbSitesRequired?: boolean }).hcbSitesRequired;
    const grants = before.admins.join(',') !== after.admins.join(',');
    if (first && entryOf(t).locked) throw new SiteError('已有选手正式入场，不能直接启用分区参赛', 409);
    if (first) {
        const bound = await ctx.db.collection('hcb.venues').findOne({ _id: before._id, $or: [
            { labPublished: true }, { 'lab.devices.0': { $exists: true } }, { 'labImport.until': { $gt: new Date() } },
        ] }, { projection: { _id: 1 } });
        if (bound) throw new SiteError('已有机房配机或已发布座位，请在机房管理中核对并撤销后再启用分区', 409);
        // Compete with the first legacy login on the same Hydro document.
        const marked = await docs.updateOne({ ...reference(t), ...entryMatch(t), ...(repairing ? { hcbSitesRequired: true } : {}),
            owner: t.owner, maintainer: t.maintainer ?? null, rule: t.rule },
            { $set: { hcbSitesRequired: true } });
        if (!marked.matchedCount) throw conflict();
    }
    try {
        if (first) await plans.insertOne(after);
        else if (!(await plans.replaceOne({ _id: before._id, revision: before.revision }, after)).matchedCount) throw conflict();
    } catch (error) {
        if (first && !repairing && !await plans.findOne({ _id: before._id }, { projection: { _id: 1 } }))
            await docs.updateOne({ ...reference(t), hcbSitesRequired: true }, { $unset: { hcbSitesRequired: '' } });
        if ((error as { code?: number }).code === 11000) throw conflict();
        throw error;
    }
    if (grants) {
        const written = await docs.updateOne({ ...reference(t), maintainer: t.maintainer ?? null, owner: t.owner },
            { $set: { maintainer: after.admins } });
        if (!written.matchedCount) {
            // A simultaneous native edit won. Roll back our part only if nobody has
            // used the new configuration in the meantime. Keep admissions guarded.
            const match = { _id: after._id, revision: after.revision };
            if (first) await plans.deleteOne(match);
            else await plans.replaceOne(match, { ...before, revision: after.revision + 1 });
            throw conflict();
        }
        t.maintainer = after.admins;
    }
    ctx.broadcast('hcb/seats-changed', before._id);
}

export function applySites(ctx: Context, camera?: Pick<CCCamera, 'close'>) {
    bindSiteHost(ctx, { PERM, PRIV, ContestModel });
    const plans = ctx.db.collection('hcb.sites');
    const templates = ctx.db.collection('hcb.site.templates');
    const history = contestHistory(ctx);
    const codeBase = resolverCodeBase(pkg.version);
    ctx.on('app/started', async () => {
        await plans.createIndex({ domain: 1, 'sites.admins': 1 });
        await templates.createIndex({ domain: 1, name: 1 }, { unique: true });
    });
    ctx.on('contest/del', async (domain, tid) => { await plans.deleteOne({ domain, tid: String(tid) }); });
    ctx.on('contest/edit', async t => {
        // Invalidate stale open forms when Hydro's own edit page changed the administrators.
        const admins = t.maintainer || [];
        await plans.updateOne({ _id: t.domainId + '/' + t.docId, admins: { $ne: admins } },
            { $set: { admins }, $inc: { revision: 1 } });
    });
    ctx.on('domain/delete', async domain => { await Promise.all([plans.deleteMany({ domain }), templates.deleteMany({ domain })]); });

    class SiteHandler extends Handler {
        t!: Tdoc;
        plan!: SitePlan | null;
        scope!: SiteScope;
        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('X-Frame-Options', 'SAMEORIGIN');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (this.request.headers.origin && this.request.headers.origin !== this.context.origin)
                throw new ForbiddenError('请在当前站点管理考点');
            const t = await ContestModel.get(domainId, tid);
            if (!t || !supportedRule(t.rule)) throw new NotFoundError('找不到这场比赛');
            this.t = t;
            const plan = await managementPlan(ctx, t, this.user);
            this.scope = await siteScope(ctx, t, this.user, plan);
            if (!this.scope.contest && !this.scope.siteIds.length) throw noAccess();
            this.plan = plan ? await recoverSiteReservations(ctx, t, plan) : null;
            if (this.plan !== plan) this.scope = await siteScope(ctx, t, this.user, this.plan);
            if (!this.scope.contest && !this.scope.siteIds.length) throw noAccess();
        }
        async get() {
            const t = this.t;
            this.response.template = 'hcb_sites.html';
            this.response.body = { tdoc: { title: t.title, docId: t.docId, domainId: t.domainId },
                base: '/d/' + encodeURIComponent(t.domainId) + '/contest/' + t.docId, codeBase };
        }
        async post() {
            if (this.request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
                || this.request.body.operation !== undefined) throw new SiteError('请在考点页面提交设置');
            const input = this.request.body as SiteAction;
            if (!input || !Object.hasOwn(actions, input.action)) throw new SiteError('请核对本次考点操作');
            const t = this.t;
            const previous = this.plan || defaultSitePlan(t);
            if (input.revision !== previous.revision && input.action !== 'save') throw conflict();
            const grant = deskGrant(this);
            if (grant && !await grant.valid()) throw noAccess();
            if (input.action === 'preview-admission' || input.action === 'reserve-team'
                || input.action === 'admit-team' || input.action === 'cancel-reservation') {
                if (!this.plan) throw new SiteError('请先保存考点设置');
                const { plan, admission, warning } = await siteAdmission(ctx, t, this.plan, this.scope, this.user, input, grant?.valid);
                this.response.body = { ...await data(ctx, t, plan, this.scope, this.user), admission, warning };
                return;
            }
            if (input.action === 'preview-transfer' || input.action === 'transfer') {
                if (!this.plan) throw new SiteError('请先保存考点设置');
                const roster = await participants(t, previous, this.scope);
                const { plan, transfer, warning } = await siteTransfer(ctx, t, previous, this.scope, this.user._id, input,
                    new Map(roster.map(r => [r.uid, r.members || []])), camera);
                this.response.body = { ...await data(ctx, t, plan, this.scope, this.user), transfer, warning };
                return;
            }
            if (input.action === 'enableTeam') {
                if (!this.scope.contest) throw noAccess();
                if (!t.allowTeam) {
                    await ContestModel.edit(t.domainId, t.docId, { allowTeam: true });
                    t.allowTeam = true;
                    await history.write(t, this.user._id, actions.enableTeam, '考点与分区', { 团队报名: false }, { 团队报名: true });
                }
            } else if (input.action === 'save-template' || input.action === 'remove-template') {
                if (!this.scope.contest || !this.plan) throw noAccess();
                if (input.action === 'save-template') {
                    const id = randomUUID();
                    const name = siteText(input.name, '考点模板名称');
                    const sites = await templateSites(ctx, previous);
                    try {
                        await templates.insertOne({ _id: id, id, name, domain: t.domainId, sites, owner: this.user._id });
                    } catch (error) {
                        if ((error as { code?: number }).code === 11000) throw new SiteError('域内已有同名考点模板，请换一个名称');
                        throw error;
                    }
                } else {
                    if (typeof input.id !== 'string') throw new SiteError('请选择考点模板');
                    const elevated = this.user.hasPerm(PERM.PERM_EDIT_CONTEST) || this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
                    const result = await templates.deleteOne({ _id: input.id, domain: t.domainId, ...(!elevated ? { owner: this.user._id } : {}) });
                    if (!result.deletedCount) throw new SiteError('仅模板创建者或域管理员可以移除此模板', 403);
                }
            } else {
                if (!this.plan && input.action !== 'save') throw new SiteError('请先保存考点设置');
                const roster = input.action === 'assign' ? await participants(t, previous, this.scope) : [];
                const physical = await withLegacyDesks(ctx, previous);
                const namesOnly = isSiteNameEdit(physical, this.scope, input);
                if (!namesOnly && input.revision !== previous.revision) throw conflict();
                let next = editSitePlan(physical, this.scope, namesOnly ? { ...input, revision: previous.revision } : input,
                    new Map(roster.map(r => [r.uid, r.members || []])), entryOf(t));
                if (input.action === 'save') {
                    // A scoped save must leave other sites' legacy layouts untouched.
                    if (!this.scope.contest) next.sites = next.sites.map((site, i) =>
                        site === physical.sites[i] ? previous.sites[i] : site);
                    await validateChanges(ctx, t, previous, next, this.scope);
                    if (namesOnly) {
                        const saved = await commitSiteNames(ctx, previous, next);
                        if (!saved) throw conflict();
                        next = saved.plan;
                        await history.write(t, this.user._id, actions.save, '考点与分区', saved.before, saved.after);
                    } else await checkSiteSeats(ctx, previous, next, () => commit(ctx, t, previous, next));
                } else {
                    next.sites = previous.sites;
                    await commit(ctx, t, previous, next);
                }
                const redeemed = input.action === 'assign' && next.reservations !== previous.reservations
                    ? previous.reservations?.map(item => item.uid).filter(uid => input.uids.includes(uid)) : undefined;
                if (!namesOnly) await history.write(t, this.user._id, actions[input.action], '考点与分区',
                    { revision: previous.revision, 考点数量: previous.sites.length, 报名截止: previous.registrationDeadline || 0,
                        受邀队伍: previous.invitedTeams || [], 已排区: previous.assignments.filter(a => a.section).length },
                    { revision: next.revision, 考点数量: next.sites.length, 报名截止: next.registrationDeadline || 0,
                        受邀队伍: next.invitedTeams || [], 已排区: next.assignments.filter(a => a.section).length,
                        ...(redeemed?.length ? { 已兑现考点预留: redeemed } : {}) });
                this.plan = next;
                this.scope = await siteScope(ctx, t, this.user, next);
                if (!this.scope.contest && !this.scope.siteIds.length) {
                    this.response.body = { accessEnded: true, revision: next.revision };
                    return;
                }
            }
            this.response.body = await data(ctx, t, this.plan, this.scope, this.user);
        }
        async onerror(error: Parameters<Handler['onerror']>[0]) {
            if (!(error instanceof SiteError)) return super.onerror(error);
            this.response.status = error.status;
            this.response.body = { error: error.message };
        }
    }
    class SiteDataHandler extends SiteHandler {
        notUsage = true;
        async get() {
            const profile = this.request.query?.profile;
            if (profile === undefined) {
                this.response.body = await data(ctx, this.t, this.plan, this.scope, this.user);
                return;
            }
            const service = registrationFor(ctx);
            if (!service) throw noAccess();
            const { domainId, docId } = this.t;
            const grant = deskGrant(this);
            this.response.body = await siteProfiles(profile, async uid => {
                const [t, actor, registration, valid] = await Promise.all([
                    ContestModel.get(domainId, docId),
                    UserModel.getById(domainId, this.user._id, this.user.scope),
                    ContestModel.getMultiStatus(domainId, { docId, uid, attend: 1 })
                        .project<{ uid: number; attend: number; members?: number[] }>({ uid: 1, attend: 1, members: 1 }).next(),
                    grant ? grant.valid() : true,
                ]);
                if (!valid || !t || !supportedRule(t.rule) || !actor?.hasPriv(PRIV.PRIV_USER_PROFILE)) throw noAccess();
                const plan = await managementPlan(ctx, t, actor, uid);
                const scope = await siteScope(ctx, t, actor, plan);
                const assignment = plan?.assignments[0];
                if (registrationFor(ctx) !== service) throw noAccess();
                // A fresh lookup must not broaden the requesting session's original scope.
                if (!this.scope.contest && (scope.contest || !assignment || !this.scope.siteIds.includes(assignment.siteId)))
                    throw noAccess();
                return { scope, assignment, registration };
            }, ids => service.load(domainId, ids));
        }
        async post() { throw new SiteError('请使用考点设置接口', 405); }
    }
    ctx.Route('contest_hcb_sites', '/contest/:tid/sites', SiteHandler);
    ctx.Route('contest_hcb_sites_data', '/contest/:tid/sites/data', SiteDataHandler);
    ctx.i18n.load('zh', { contest_hcb_sites: '考点与分区', contest_hcb_sites_data: '考点与分区' });
}
