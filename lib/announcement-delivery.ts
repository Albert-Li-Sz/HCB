import {
    ContestModel, DocumentModel, Handler, MessageModel, ObjectId, PERM, PRIV, Types, param,
    type Context, type Tdoc,
} from 'hydrooj';
import { clarificationId, markNoticeRead } from './cc-services';
import { isDeskWrite, ClarificationDeskError } from './clarification-desk';
import { enabled } from './contest-features';
import { entryOf } from './contest-entry';
import { isTeamEntry, loadSeats, type TeamEntry } from './teams';
import { seatOf } from './print';

export type Notice = { docId: unknown; content: string; owner: number; hcbRevision?: string; hcbEditedAt?: number; hcbLive?: boolean };
const base = (t: Tdoc) => `/d/${encodeURIComponent(t.domainId)}/contest/${t.docId}`;
const recipients = (team: TeamEntry) => isTeamEntry(team) ? team.members : [team.uid];
async function roster(t: Tdoc) {
    return (await ContestModel.getMultiStatus(t.domainId, { docId: t.docId })
        .project<TeamEntry & { attend?: number }>({ uid: 1, displayName: 1, members: 1, attend: 1 }).toArray())
        .filter(team => team.attend);
}

// Delivery to a Hydro inbox is not a team acknowledgement. Unsubscribed entrants
// are included for important announcements, while routine broadcasts stay opt-in.
export async function notifyTeams(t: Tdoc, content: string, important: boolean, targets?: TeamEntry[]) {
    try {
        const teams = targets ?? (important ? await roster(t) :
            await ContestModel.getMultiStatus(t.domainId, { docId: t.docId, subscribe: 1 })
                .project<TeamEntry>({ uid: 1, members: 1 }).toArray());
        const ids = [...new Set(teams.flatMap(recipients))];
        if (ids.length) await MessageModel.send(1, ids, JSON.stringify({
            message: 'Broadcast message from contest {0}:\n{1}', params: [t.title, content], url: base(t) + '/problems',
        }), (ContestModel.isOngoing(t) ? MessageModel.FLAG_ALERT : MessageModel.FLAG_UNREAD) | MessageModel.FLAG_I18N);
        return {};
    } catch {
        return { warning: '比赛页已更新，Hydro 站内通知发送失败。请核对未确认队伍并补告。' };
    }
}

export function noticeDelivery(ctx: Context) {
    const reads = ctx.db.collection('hcb.cc.read');
    const documents = ctx.db.collection('document');
    const selector = (t: Tdoc) => ({
        domainId: t.domainId, docType: DocumentModel.TYPE_CONTEST_CLARIFICATION,
        parentType: DocumentModel.TYPE_CONTEST, parentId: t.docId, owner: 0, hcbRevision: { $exists: true },
    });
    async function coverage(t: Tdoc, docs: Notice[]) {
        const important = docs.filter(d => !d.owner && d.hcbRevision);
        if (!important.length || Date.now() >= +t.endAt + 86400000) return new Map();
        const teams = await roster(t);
        const key = (uid: number) => `${t.domainId}/${t.docId}/${uid}`;
        const [seats, states] = await Promise.all([
            loadSeats(ctx.db, teams.flatMap(team => [team.uid, ...recipients(team)]), t),
            reads.find({ _id: { $in: teams.map(team => key(team.uid)) } }).toArray(),
        ]);
        const cc = entryOf(t).mode === 'cc';
        const seen = new Map(states.map(row => [row._id, new Set([...(row.seen || []), ...(cc ? row.delivered || [] : [])])]));
        const acknowledged = new Map(states.map(row => [row._id, new Set(row.seen)]));
        return new Map(important.map(doc => {
            const version = clarificationId(doc);
            const pending = teams.filter(team => !seen.get(key(team.uid))?.has(version));
            const missing = pending.map(team => ({
                uid: team.uid, name: team.displayName || '#' + team.uid,
                seat: seatOf(seats, team.uid, isTeamEntry(team) ? team.members : []),
            }));
            const confirmed = teams.filter(team => acknowledged.get(key(team.uid))?.has(version)).length;
            return [String(doc.docId), { pending, status: { version, total: teams.length, confirmed, missing,
                ...(cc ? { delivered: teams.length - missing.length } : {}) } }];
        }));
    }

    async function remind(t: Tdoc, id: ObjectId, version: unknown) {
        if (entryOf(t).mode === 'cc') throw new ClarificationDeskError('CC 自动显示新公告，请先核对未送达队伍的连接');
        const filter = { ...selector(t), docId: id };
        const doc = await documents.findOne(filter) as unknown as Notice | null;
        if (!doc || Date.now() >= +t.endAt + 86400000 || clarificationId(doc) !== version) throw new ClarificationDeskError('公告已更新，请刷新后重试', 409);
        const pending = (await coverage(t, [doc])).get(String(id))!.pending;
        if (!pending.length) return { count: 0 };
        const claimed = await documents.updateOne({ ...filter, hcbRevision: doc.hcbRevision,
            $or: [{ hcbReminded: { $exists: false } }, { hcbReminded: { $lt: Date.now() - 60000 } }] },
        { $set: { hcbReminded: Date.now() } });
        if (!claimed.matchedCount) throw new ClarificationDeskError('公告已变更或刚刚提醒过，请稍后刷新', 409);
        return { count: pending.length, ...await notifyTeams(t, '【请确认】' + doc.content, true, pending) };
    }

    ctx.on('handler/after', (h: Handler) => {
        const t: Tdoc | undefined = h.response.body?.tdoc;
        if (!t?.docId || !h.UiContext || !h.user?._id || !h.response.template || t.rule !== 'acm' ||
            !enabled(t, 'desk') || entryOf(t).mode === 'cc' || !h.response.body.tsdoc?.attend ||
            (h as { xcpcioPerspective?: unknown }).xcpcioPerspective || h.user.own(t) || h.user.hasPerm(PERM.PERM_EDIT_CONTEST)) return;
        h.UiContext.hcbNotices = base(t) + '/team-notices';
    });

    class TeamNoticeHandler extends Handler {
        notUsage = true;
        @param('tid', Types.ObjectId)
        async post(domainId: string, tid: ObjectId) {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            this.response.addHeader('Cache-Control', 'private, no-store');
            const t = await ContestModel.get(domainId, tid);
            if (!t || t.rule !== 'acm' || !enabled(t, 'desk') || entryOf(t).mode === 'cc' ||
                !isDeskWrite(this.request.host, this.request.headers) || this.user.own(t) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST) ||
                (this as { xcpcioPerspective?: unknown }).xcpcioPerspective) return this.deny();
            const uid = this.user._id;
            const team = (t.allowTeam && await ContestModel.getTeamVid(domainId, tid, uid)) || uid;
            const ts = await ContestModel.getStatus(domainId, tid, team);
            if (!ts?.attend || !ContestModel.isOngoing(t, ts)) return this.deny();
            await this.limitRate('hcb_team_notices', 60, 40, '{{user}}');
            const docs = await documents.find(selector(t)).sort({ _id: -1 }).toArray() as unknown as Notice[];
            const key = `${domainId}/${tid}/${team}`;
            const id = this.request.body.id;
            if (id) {
                if (!docs.some(doc => clarificationId(doc) === id)) return this.deny(409);
                await markNoticeRead(ctx, t, key, id);
            }
            const seen = new Set((await reads.findOne({ _id: key }))?.seen);
            this.response.body = { items: docs.map(doc => ({ id: clarificationId(doc), text: doc.content, correctedAt: doc.hcbEditedAt })).filter(doc => !seen.has(doc.id)) };
        }
        deny(status = 403) {
            this.response.status = status;
            this.response.body = { error: '请刷新后核对当前比赛和公告' };
        }
    }
    ctx.Route('contest_hcb_team_notices', '/contest/:tid/team-notices', TeamNoticeHandler, PERM.PERM_VIEW_CONTEST);
    return { coverage, remind };
}
