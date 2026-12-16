import { type Context, ContestModel, DocumentModel, ForbiddenError, ObjectId, PERM, RecordModel, type Handler, type ConnectionHandler, type Tdoc } from 'hydrooj';
import { contestantPath, entryMatch, entryOf, objectIdPattern } from './contest-entry';

export const ccPath = (t: Tdoc) => '/d/' + encodeURIComponent(t.domainId) + '/contest/' + t.docId + '/cc';

// First formal entry and an admin's change compete for the same document revision.
export async function lockEntry(ctx: Context, t: Tdoc) {
    const entry = entryOf(t);
    if (entry.locked) return;
    const changed = await ctx.db.collection('document').updateOne({
        domainId: t.domainId, docType: DocumentModel.TYPE_CONTEST, docId: t.docId, ...entryMatch(t),
    }, { $set: { hcbEntry: { ...entry, locked: true } } });
    if (!changed.matchedCount) {
        const current = entryOf(await ContestModel.get(t.domainId, t.docId));
        if (current.locked && current.mode === entry.mode && current.revision === entry.revision) return;
        throw new ForbiddenError('参赛方式已变更，请重新进入比赛');
    }
}

export function guardContestEntries(ctx: Context) {
    const check = async (h: Handler | ConnectionHandler) => {
        let path = h.context.originalPath || h.request.path;
        try { path = decodeURIComponent(path); } catch { return; }
        const id = h.args?.tid || h.request.query?.tid || h.request.body?.tid;
        let tid = contestantPath(path, id);
        if (h.request.method?.toLowerCase() === 'post' && /^early[_-]?end$/i.test(h.request.body?.operation || ''))
            tid ||= /\/contest\/([a-f0-9]{24})\/?$/i.exec(path)?.[1] || null;
        const record = /\/record\/([a-f0-9]{24})\/?$/i.exec(path);
        const rid = record?.[1] || (/\/record-detail-conn\/?$/i.test(path) && String(h.args?.rid || h.request.query?.rid || ''));
        if (rid && objectIdPattern.test(rid.toLowerCase())) {
            const doc = await RecordModel.getMulti(h.domain._id, { _id: new ObjectId(rid) }, { projection: { contest: 1 } }).next();
            if (!doc?.contest || /^0{23}/.test(String(doc.contest))) return;
            tid = String(doc.contest);
        }
        if (!tid) return;
        const t = await ContestModel.get(h.domain._id, new ObjectId(tid));
        if (!t || t.rule !== 'acm' || ContestModel.isDone(t)) return;
        const staff = h.user.role === 'root' || h.user.own(t) || h.user.hasPerm(PERM.PERM_EDIT_CONTEST);
        if (entryOf(t).mode === 'cc') {
            // Staff may inspect contest material and records but cannot submit as participants.
            if (staff && !/\/(?:submit|submit-client|agent|machine|live-capture|presence|print)(?:\/|$)/i.test(path)) return;
            if (/\/problems\/?$/i.test(path) && h.request.method.toLowerCase() === 'get' && !h.request.json) {
                return ccPath(t);
            }
            throw new ForbiddenError('本场请使用 HCB CC 参赛');
        }
        if (!staff && !entryOf(t).locked && ContestModel.isOngoing(t) && h.user._id &&
            (/\/problems\/?$/i.test(path) || /\/p\/[^/]+(?:\/submit)?\/?$/i.test(path))) {
            const team = t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, h.user._id);
            if ((await ContestModel.getStatus(t.domainId, t.docId, team || h.user._id))?.attend) await lockEntry(ctx, t);
        }
    };
    ctx.on('handler/before-prepare', async h => {
        const redirect = await check(h);
        if (redirect) {
            h.response.redirect = redirect;
            return 'cleanup';
        }
    });
    ctx.on('handler/create/ws', async h => { await check(h); });
}
