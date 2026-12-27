import { ContestModel, ForbiddenError, PERM, type Context, type Handler, type Tdoc } from 'hydrooj';
import type { ContestDetailBaseHandler } from 'hydrooj/src/handler/contest';
import { supportedRule } from './contest-sites';
import { participantPrintEnabled, participantPrintStatus } from './participant-print-access';
import { siteEntry } from './site-store';

export function applyParticipantPrint(ctx: Context) {
    const manager = (h: Handler, t: Tdoc) => h.user.own(t) || h.user.hasPerm(PERM.PERM_EDIT_CONTEST);
    // Both /print and /api/printing/team use this handler. The latter can call
    // postPrint from post(), before Hydro dispatches a named operation.
    ctx.on('handler/before/ContestPrint', async (handler: Handler) => {
        const h = handler as ContestDetailBaseHandler;
        const t = h.tdoc;
        if (!t || !supportedRule(t.rule)) return;
        const post = h.request.method.toLowerCase() === 'post';
        const operation = h.request.body?.operation;
        if (manager(h, t) && (!post || ['get_print_task', 'allocate_print_task', 'update_print_task'].includes(operation))) return;
        const site = await siteEntry(ctx, t, h.team ?? h.user._id);
        if (post && operation === 'get_print_task' && participantPrintStatus(t, site)) return;
        if (!participantPrintEnabled(t, site)) throw new ForbiddenError('本考点暂未开放打印');
    });

    // Native contest navigation reads handler.tdoc, while sidebars read the
    // template document. Only replace request-local references, never the model.
    ctx.on('handler/after', async (handler: Handler) => {
        const h = handler as ContestDetailBaseHandler;
        if (h.request.json || !h.response.template || !h.response.body) return;
        const body = h.response.body;
        const discussion = h.response.template === 'discussion_main_or_node.html' && h.args.type === 'contest';
        const t: Tdoc | undefined = discussion ? body.vnode : h.tdoc;
        if (!t?.allowPrint || !supportedRule(t.rule) || !(discussion ? body.vnode.attend : h.tsdoc?.attend) || manager(h, t)) return;
        const team = discussion && t.allowTeam ? await ContestModel.getTeamVid(t.domainId, t.docId, h.user._id) : h.team;
        const site = await siteEntry(ctx, t, team || h.user._id);
        if (participantPrintEnabled(t, site)) return;
        h.response.addHeader('Cache-Control', 'private, no-store');
        if (discussion) body.vnode = { ...t, allowPrint: false };
        else {
            h.tdoc = { ...t, allowPrint: false };
            if (body.tdoc) body.tdoc = { ...body.tdoc, allowPrint: false };
        }
    });
}
