import {
    type Context, type Handler, type Tdoc, ContestModel, PERM, PRIV, UserModel, ValidationError,
} from 'hydrooj';
import { attendanceMessage, incompleteAccount, incompleteParticipants } from './registration-attendance';
import { registrationFor } from './registration-service';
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
    postAddUser(args: Handler['args']): Promise<unknown>;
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
    const original = supportedRule(t.rule) && await readSitePlan(ctx, t, attended ? h.team ?? uid : undefined);
    if (!original) return;
    // Hydro's discussion sidebar only checks individual attendance. Avoid
    // offering a second registration to an already enrolled team member.
    if (h.response.body.vnode === t && t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, uid)) {
        h.response.body.vnode = { ...t, attend: 1 };
        return;
    }
    if (!attended && t.allowTeam && !h.response.body.team_vdocs) {
        h.response.body.team_vdocs = await UserModel.getVusersByMember(uid, { _id: 1, displayName: 1, members: 1 });
    }
    const teams: Team[] = !attended && t.allowTeam ? h.response.body.team_vdocs || [] : [];
    const eligible = teams.filter(v => v.members?.includes(uid));
    const missing = await incompleteParticipants(ctx, t, attended ? [] : [uid, ...eligible.flatMap(v => v.members || [])]);
    const profile = missing.size ? { profile: {
        url: h.url('registration_profile_mine'),
        ...(missing.has(uid) ? { message: attendanceMessage(missing, uid) } : {}),
        teamMessages: Object.fromEntries(eligible.flatMap(v => {
            const reason = attendanceMessage(missing, uid, v.members);
            return reason ? [[v._id, reason]] : [];
        })),
    } } : undefined;
    // Reconcile before displaying capacity. An interrupted reservation could
    // have taken the last slot, leaving no visible button to retry a POST.
    const plan = await recoverSiteReservations(ctx, t, original);
    const own = await registrationSites(ctx, t, attended
        ? { uid: h.team ?? uid, members: h.tsdoc?.members }
        : { uid }, plan);
    if (!own) return profile;
    if (attended) return { current: own.current || { name: '', section: '', mode: '' } };
    const teamMessages: Record<number, string> = {};
    const choices = await Promise.all(eligible.map(async v => {
        const options = await registrationSites(ctx, t, { uid: v._id, members: v.members }, plan);
        if (options?.message) teamMessages[v._id] = options.message;
        return [v._id, options?.sites || []] as const;
    }));
    const invited = eligible.filter(v => plan.invitedTeams?.includes(v._id)).map(v => v._id);
    return { ...profile, ...(plan.registrationDeadline ? { registrationDeadline: plan.registrationDeadline, invited } : {}),
        sites: own.sites, teams: Object.fromEntries(choices), ...(own.message ? { message: own.message } : {}),
        ...(Object.keys(teamMessages).length ? { teamMessages } : {}) };
}

/** Wrap just this request. Hydro still owns invitation codes, group checks,
 * duplicate members, team creation, attendance writes and the response. */
export function applySiteRegistration(ctx: Context) {
    async function decorate(h: NativeContest, t?: Tdoc) {
        if (!t || t.rule === 'homework' || !h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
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
        if (!t || t.rule === 'homework' || !supportedRule(t.rule) || typeof h.postAttend !== 'function') return;
        const attend = h.postAttend.bind(h);
        h.postAttend = async args => {
            if (!await readSitePlan(ctx, t, 0).catch(asValidation)) return attend(args);
            h.checkPerm(PERM.PERM_ATTEND_CONTEST);
            if (h.tsdoc?.attend) throw new ValidationError('考点', null, '已报名，请刷新比赛页核对考点，无需重复报名。');
            if (args.vuid != null && typeof args.vuid !== 'number' && typeof args.vuid !== 'string')
                throw new ValidationError('vuid');
            const vuid = args.vuid ? Number(args.vuid) : 0;
            if (!Number.isSafeInteger(vuid) || vuid > 0 || (vuid && !t.allowTeam))
                throw new ValidationError('vuid');
            const members = vuid ? (await UserModel.getVuserById(vuid))?.members : undefined;
            if (vuid && !members?.includes(h.user._id))
                throw new ValidationError('队伍', null, '请使用自己已加入的队伍报名');
            const missing = await incompleteParticipants(ctx, t, members || [h.user._id]);
            const message = attendanceMessage(missing, h.user._id, members);
            if (message) throw new ValidationError('参赛资料', null, message);
            const siteId = args.hcbSite ?? undefined;
            if (siteId !== undefined && typeof siteId !== 'string') throw new ValidationError('考点');
            const registration = { uid: vuid || h.user._id, members, siteId };
            const lease = await reserveSite(ctx, t, registration).catch(asValidation);
            const confirm = () => confirmSite(ctx, t, lease, 'attend', registration).catch(error => {
                if (error instanceof SiteError) asValidation(error);
                ctx.logger('hcb').warn('核对考点报名失败 %s/%s', t.domainId, t.docId, error);
                throw new ValidationError('考点', null, 'Hydro 已记录报名，考点确认中断。请勿重复报名，请稍后刷新并联系比赛管理员核对考点。');
            });
            let result;
            let attempted = false;
            try {
                if (members && registrationFor(ctx)) {
                    const current = (await UserModel.getVuserById(vuid))?.members;
                    if (!current || current.length !== members.length || members.some((id, i) => id !== current[i]))
                        throw new ValidationError('队伍', null, '队伍成员已变化，请刷新后重新报名');
                }
                attempted = true;
                result = await attend(args);
            } catch (error) {
                if (!lease) throw error;
                // Hydro writes the attendance status before updating its
                // counter. A failed counter update must not free a real seat.
                const status = attempted ? await ContestModel.getStatus(t.domainId, t.docId, registration.uid).catch(() => {
                    throw new ValidationError('考点', null, '暂时无法核对报名结果，请勿重复报名。请稍后刷新或联系比赛管理员核对。');
                }) : null;
                if (status?.attend) {
                    await confirm();
                    ctx.logger('hcb').warn('Hydro 已写入报名，请核对参赛人数 %s/%s', t.domainId, t.docId, error);
                    throw new ValidationError('考点', null, '已核对 Hydro 报名和考点，请刷新比赛页查看安排，无需重复报名。');
                }
                await releaseSite(ctx, t, lease);
                throw error;
            }
            // Hydro has committed. Leave the reservation for reconciliation if
            // confirmation is interrupted, so another team cannot take its seat.
            if (lease) await confirm();
            return result;
        };
    });

    ctx.on('handler/before-operation/ContestUser', (handler: Handler) => {
        const h = handler as NativeContest;
        const t = h.tdoc;
        if (!t || t.rule === 'homework') return;
        if (registrationFor(ctx) && typeof h.postAddUser === 'function') {
            const add = h.postAddUser.bind(h);
            h.postAddUser = async args => {
                if (!supportedRule(t.rule) || !await readSitePlan(ctx, t, 0).catch(asValidation)) return add(args);
                // Hydro's NumericArray accepts one ID, comma-separated IDs or an array.
                const raw = args.uids;
                const ids = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [raw]).map(Number);
                if (ids.some(id => !Number.isSafeInteger(id) || !id)) throw new ValidationError('uids');
                const participants = await Promise.all(ids.map(async id => {
                    if (id > 0) return [id];
                    const members = (await UserModel.getVuserById(id))?.members;
                    if (!members?.length) throw new ValidationError('队伍');
                    return members;
                }));
                if ((await incompleteParticipants(ctx, t, participants.flat())).size)
                    throw new ValidationError('参赛资料', null, incompleteAccount);
                return add(args);
            };
        }
        if (!supportedRule(t.rule) || typeof h.postRemoveUser !== 'function') return;
        const remove = h.postRemoveUser.bind(h);
        h.postRemoveUser = async args => {
            const result = await remove(args);
            await removeSiteRegistration(ctx, t, Number(args.uid)).catch(asValidation);
            return result;
        };
    });
}
