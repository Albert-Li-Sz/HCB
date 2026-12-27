import {
    type Context, type Handler, type Tdoc, ContestModel, PERM, PRIV, UserModel, ValidationError,
} from 'hydrooj';
import { SiteError, supportedRule } from './contest-sites';
import {
    confirmSite, readSitePlan, recoverSiteReservations, registrationSites, releaseSite, removeSiteRegistration, reserveSite,
} from './site-store';

type Team = { _id: number; members?: number[] };
type NativeContest = Handler & {
    tdoc?: Tdoc;
    team?: number;
    tsdoc?: { attend?: number; members?: number[] };
    postAttend(args: Handler['args']): Promise<unknown>;
    postRemoveUser(args: Handler['args']): Promise<unknown>;
};

function asValidation(error: unknown): never {
    if (error instanceof SiteError) throw new ValidationError('考点', null, error.message);
    throw error;
}

/** Only expose this viewer's own choices and those of their Hydro teams.
 * Use the original registration snapshot once a team has entered the contest. */
async function registrationView(ctx: Context, h: NativeContest, t: Tdoc) {
    const uid = h.user._id;
    const attended = !!h.tsdoc?.attend;
    if (!attended && (!h.user.hasPerm(PERM.PERM_ATTEND_CONTEST) || ContestModel.isDone(t))) return;
    const original = await readSitePlan(ctx, t, attended ? h.team ?? uid : undefined);
    if (!original) return;
    // Hydro's discussion sidebar only checks individual attendance. Avoid
    // offering a second registration to an already enrolled team member.
    if (h.response.body.vnode === t && t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, uid)) {
        h.response.body.vnode = { ...t, attend: 1 };
        return;
    }
    // Reconcile before displaying capacity. An interrupted reservation could
    // have taken the last slot, leaving no visible button to retry a POST.
    const plan = await recoverSiteReservations(ctx, t, original);
    const own = await registrationSites(ctx, t, attended
        ? { uid: h.team ?? uid, members: h.tsdoc?.members }
        : { uid }, plan);
    if (!own) return;
    if (attended) return { current: own.current || { name: '', section: '', mode: '' } };
    if (t.allowTeam && !h.response.body.team_vdocs) {
        h.response.body.team_vdocs = await UserModel.getVusersByMember(uid, { _id: 1, displayName: 1, members: 1 });
    }
    const teams: Team[] = t.allowTeam ? h.response.body.team_vdocs || [] : [];
    const eligible = teams.filter(v => v.members?.includes(uid));
    const teamMessages: Record<number, string> = {};
    const choices = await Promise.all(eligible.map(async v => {
        const options = await registrationSites(ctx, t, { uid: v._id, members: v.members }, plan);
        if (options?.message) teamMessages[v._id] = options.message;
        return [v._id, options?.sites || []] as const;
    }));
    return { sites: own.sites, teams: Object.fromEntries(choices), ...(own.message ? { message: own.message } : {}),
        ...(Object.keys(teamMessages).length ? { teamMessages } : {}) };
}

/** Wrap just this request. Hydro still owns invitation codes, group checks,
 * duplicate members, team creation, attendance writes and the response. */
export function applySiteRegistration(ctx: Context) {
    async function decorate(h: NativeContest, t?: Tdoc) {
        if (!t || !supportedRule(t.rule) || !h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
        const view = await registrationView(ctx, h, t).catch(asValidation);
        if (!view) return;
        h.response.addHeader('Cache-Control', 'private, no-store');
        h.response.body.hcbSiteRegistration = view;
        if (h.UiContext) h.UiContext.hcbSiteRegistration = view;
    }
    ctx.on('handler/after/ContestDetail#get', (h: Handler) => decorate(h as NativeContest, (h as NativeContest).tdoc));
    // These two native pages render the same sidebar outside contest_detail.
    ctx.on('handler/after/ContestPrint#get', async (handler: Handler) => {
        const h = handler as NativeContest;
        if (!h.tsdoc?.attend && h.response.template === 'contest_print.html') await decorate(h, h.tdoc);
    });
    ctx.on('handler/after/DiscussionNode#get', async (h: Handler) => {
        const t = h.response.body?.vnode as Tdoc | undefined;
        if (h.args.type !== 'contest' || !t || t.attend || h.response.template !== 'discussion_main_or_node.html') return;
        await decorate(h as NativeContest, t);
    });

    ctx.on('handler/before-operation/ContestDetail', (handler: Handler) => {
        const h = handler as NativeContest;
        const t = h.tdoc;
        if (!t || !supportedRule(t.rule) || typeof h.postAttend !== 'function') return;
        const attend = h.postAttend.bind(h);
        h.postAttend = async args => {
            h.checkPerm(PERM.PERM_ATTEND_CONTEST);
            if (args.vuid != null && typeof args.vuid !== 'number' && typeof args.vuid !== 'string')
                throw new ValidationError('vuid');
            const vuid = args.vuid ? Number(args.vuid) : 0;
            if (!Number.isSafeInteger(vuid) || vuid > 0 || (vuid && !t.allowTeam))
                throw new ValidationError('vuid');
            const members = vuid ? (await UserModel.getVuserById(vuid))?.members : undefined;
            if (vuid && !members?.includes(h.user._id))
                throw new ValidationError('队伍', null, '请使用自己已加入的队伍报名');
            const siteId = args.hcbSite;
            if (siteId != null && typeof siteId !== 'string') throw new ValidationError('考点');
            const lease = await reserveSite(ctx, t, { uid: vuid || h.user._id, members, siteId }).catch(asValidation);
            if (!lease) return attend(args);
            let result;
            try {
                result = await attend(args);
            } catch (error) {
                await releaseSite(ctx, t, lease);
                throw error;
            }
            // Hydro has committed. Leave the reservation for reconciliation if
            // confirmation is interrupted, so another team cannot take its seat.
            await confirmSite(ctx, t, lease).catch(asValidation);
            return result;
        };
    });

    ctx.on('handler/before-operation/ContestUser', (handler: Handler) => {
        const h = handler as NativeContest;
        const t = h.tdoc;
        if (!t || !supportedRule(t.rule) || typeof h.postRemoveUser !== 'function') return;
        const remove = h.postRemoveUser.bind(h);
        h.postRemoveUser = async args => {
            const result = await remove(args);
            await removeSiteRegistration(ctx, t, Number(args.uid)).catch(asValidation);
            return result;
        };
    });
}
