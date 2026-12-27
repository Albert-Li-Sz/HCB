import {
    ContestModel, DocumentModel, Handler, MessageModel, ObjectId, PERM, PRIV, Types, param,
    type Context, type Tdoc,
} from 'hydrooj';
import { clarificationId, markNoticeRead } from './cc-services';
import { isDeskWrite, ClarificationDeskError, noticeChannels } from './clarification-desk';
import { enabled } from './contest-features';
import { entryOf } from './contest-entry';
import { managesContest } from './contest-manager';
import { supportedRule } from './contest-sites';
import { readSitePlan, siteEntry } from './site-store';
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
        const [teams, plan] = await Promise.all([roster(t), readSitePlan(ctx, t)]);
        const key = (uid: number) => `${t.domainId}/${t.docId}/${uid}`;
        const [seats, states] = await Promise.all([
            loadSeats(ctx.db, teams.flatMap(team => [team.uid, ...recipients(team)]), t, undefined, plan),
            reads.find({ _id: { $in: teams.map(team => key(team.uid)) } }).toArray(),
        ]);
        const mode = entryOf(t).mode;
        const channelOf = noticeChannels(plan, mode);
        const receipts = new Map(states.map(row => [row._id, { seen: new Set(row.seen), delivered: new Set(row.delivered) }]));
        const counts = { web: 0, cc: 0, waiting: 0 };
        const audience = teams.map(team => {
            const channel = channelOf(team.uid);
            counts[channel]++;
            const item = { uid: team.uid, name: team.displayName || '#' + team.uid, channel,
                seat: seatOf(seats, team.uid, isTeamEntry(team) ? team.members : []) };
            return { team, item, receipt: receipts.get(key(team.uid)) };
        });
        const mixed = counts.waiting > 0 || (counts.web > 0 && counts.cc > 0);
        const cc = counts.cc > 0 || (!teams.length && !plan && mode === 'cc');
        return new Map(important.map(doc => {
            const version = clarificationId(doc);
            const pending: TeamEntry[] = [];
            const missing = [];
            const channels = { ...counts, webConfirmed: 0, ccDelivered: 0 };
            let confirmed = 0;
            for (const { team, item, receipt } of audience) {
                const { channel } = item;
                const seen = receipt?.seen.has(version);
                if (seen && channel !== 'waiting') confirmed++;
                if (channel === 'web' && seen) { channels.webConfirmed++; continue; }
                if (channel === 'cc' && (seen || receipt?.delivered.has(version))) { channels.ccDelivered++; continue; }
                // A CC delivery never counts as a Web acknowledgement after a reassignment.
                if (channel === 'web') pending.push(team);
                missing.push(item);
            }
            return [String(doc.docId), { pending, status: { version, total: teams.length, confirmed, missing,
                ...(mixed ? { channels } : cc ? { delivered: channels.ccDelivered } : {}) } }];
        }));
    }

    async function remind(t: Tdoc, id: ObjectId, version: unknown) {
        const filter = { ...selector(t), docId: id };
        const doc = await documents.findOne(filter) as unknown as Notice | null;
        if (!doc || Date.now() >= +t.endAt + 86400000 || clarificationId(doc) !== version) throw new ClarificationDeskError('公告已更新，请刷新后重试', 409);
        const progress = (await coverage(t, [doc])).get(String(id));
        if (!progress) throw new ClarificationDeskError('公告已过期，请刷新后重试', 409);
        if (progress.status.delivered != null) throw new ClarificationDeskError('CC 自动显示新公告，请先核对未送达队伍的连接');
        const pending = progress.pending;
        if (!pending.length) return { count: 0 };
        const claimed = await documents.updateOne({ ...filter, hcbRevision: doc.hcbRevision,
            $or: [{ hcbReminded: { $exists: false } }, { hcbReminded: { $lt: Date.now() - 60000 } }] },
        { $set: { hcbReminded: Date.now() } });
        if (!claimed.matchedCount) throw new ClarificationDeskError('公告已变更或刚刚提醒过，请稍后刷新', 409);
        return { count: pending.length, ...await notifyTeams(t, '【请确认】' + doc.content, true, pending) };
    }

    async function webTeam(t: Tdoc, uid: number) {
        const team = (t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, uid)) || uid;
        const site = await siteEntry(ctx, t, team);
        return site !== null && (site?.entry || entryOf(t)).mode === 'web' ? team : null;
    }

    ctx.on('handler/after', async (h: Handler) => {
        const t: Tdoc | undefined = h.response.body?.tdoc;
        if (!t?.docId || !h.UiContext || !h.user?._id || !h.response.template || !supportedRule(t.rule) ||
            !enabled(t, 'desk') || !h.response.body.tsdoc?.attend ||
            (h as { xcpcioPerspective?: unknown }).xcpcioPerspective || managesContest(h.user, t)) return;
        if (await webTeam(t, h.user._id) === null) return;
        h.UiContext.hcbNotices = base(t) + '/team-notices';
    });

    class TeamNoticeHandler extends Handler {
        notUsage = true;
        @param('tid', Types.ObjectId)
        async post(domainId: string, tid: ObjectId) {
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            this.response.addHeader('Cache-Control', 'private, no-store');
            const t = await ContestModel.get(domainId, tid);
            if (!t || !supportedRule(t.rule) || !enabled(t, 'desk') ||
                !isDeskWrite(this.request.host, this.request.headers) || managesContest(this.user, t) ||
                (this as { xcpcioPerspective?: unknown }).xcpcioPerspective) return this.deny();
            const team = await webTeam(t, this.user._id);
            if (team === null) return this.deny();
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
