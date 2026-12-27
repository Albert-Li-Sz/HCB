import {
    type Context, type Tdoc, ContestModel, ForbiddenError, Handler, NotFoundError, ObjectId,
    param, PERM, PRIV, STATUS, Types, ValidationError,
} from 'hydrooj';
import type { BoardData } from './board';
import type { RosterTeam } from './roster';
import { ghostStandings, nativeRanks, scoreData, qualificationChange, type Qualifications } from './qualification';
import { isPointsRule, supportedRule } from './contest-sites';
import { managesContest } from './contest-manager';

interface Decision { reason: string; by: number; at: Date }
interface Register {
    _id: string;
    domainId: string;
    revision: number;
    active: string[];
    decisions: Record<string, Decision>;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.qualification': Register }
}

export function applyQualification(ctx: Context, loadGhost: (t: Tdoc, identity: boolean) => Promise<BoardData>,
    loadRoster: (t: Tdoc) => Promise<RosterTeam[]>): Qualifications {
    const records = ctx.db.collection('hcb.qualification');
    const key = (t: { domainId: string; docId: unknown }) => `${t.domainId}/${t.docId}`;
    const read: Qualifications = async t => {
        const doc = await records.findOne({ _id: key(t) }, { projection: { revision: 1, active: 1 } });
        return { revision: doc?.revision ?? 0, excluded: new Set(doc?.active) };
    };

    class QualificationHandler extends Handler {
        contest!: Tdoc;
        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const contest = await ContestModel.get(domainId, tid);
            if (!contest || !supportedRule(contest.rule)) throw new NotFoundError('比赛不存在或不支持取消资格');
            if (!managesContest(this.user, contest)) throw new ForbiddenError('仅本场比赛管理员可以管理参赛资格');
            this.contest = contest;
        }

        async get() {
            const [doc, roster] = await Promise.all([
                records.findOne({ _id: key(this.contest) }),
                this.request.query?.view === 'desktop' ? loadRoster(this.contest) : undefined,
            ]);
            const teams = roster?.map(({ team_id, name, organization, username }) => ({ id: team_id, name, organization, username }));
            this.response.body = { revision: doc?.revision ?? 0, decisions: doc?.decisions ?? {}, ...(teams && { teams }) };
        }

        @param('uid', Types.Int)
        @param('action', Types.String)
        @param('revision', Types.Int)
        @param('reason', Types.String, true)
        async post(domainId: string, uid: number, action: string, revision: number, reason = '') {
            const change = qualificationChange(action, reason);
            if (!change) throw new ValidationError('reason', '请填写取消资格原因，最多 500 字');
            const status = await ContestModel.getStatus(domainId, this.contest.docId, uid);
            if (!uid || !status?.attend || status.uid !== uid) throw new ValidationError('uid', '请指定本场已参赛的选手或整支队伍');
            const _id = key(this.contest);
            const id = String(uid);
            const path = `decisions.${id}`;
            const stale = () => new ValidationError('revision', '资格已变更，请刷新选手列表后重试');
            if (revision < 0 || (!revision && change.restore)) throw stale();
            const decision = { reason: change.reason, by: this.user._id, at: new Date() };
            try {
                const result = await records.updateOne({ _id, revision, [path]: { $exists: change.restore } }, {
                    $inc: { revision: 1 }, $setOnInsert: { domainId },
                    ...change.restore ? { $unset: { [path]: '' }, $pull: { active: id } }
                        : { $set: { [path]: decision }, $addToSet: { active: id } },
                }, { upsert: revision === 0 });
                if (!result.matchedCount && !result.upsertedCount) throw stale();
            } catch (error) {
                if ((error as { code?: number }).code === 11000) throw stale();
                throw error;
            }
            ctx.broadcast('xcpcio/ccs-touch', _id);
            this.response.body = { revision: revision + 1, dq: !change.restore };
        }
    }
    ctx.Route('hcb_qualification', '/contest/:tid/qualification', QualificationHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('contest/del', (domainId, tid) => { void records.deleteOne({ _id: key({ domainId, docId: tid }) }); });
    ctx.on('domain/delete', domainId => { void records.deleteMany({ domainId }); });

    ctx.on('handler/after', async (h: Handler) => {
        const { tdoc, tsdoc, team } = h as Handler & { tdoc?: Tdoc; tsdoc?: { uid: number; attend?: number }; team?: number };
        if (!tdoc || !supportedRule(tdoc.rule)) return;
        // Ghost bypasses contest/scoreboard and exports the raw status collection.
        if (tdoc.rule === 'acm' && h.args?.view === 'ghost' && typeof h.response.body === 'string' && h.response.body.startsWith('@contest ')) {
            const state = await read(tdoc);
            if (state.excluded.size) {
                const raw = await loadGhost(tdoc, h.user.hasPerm(PERM.PERM_VIEW_USER_PRIVATE_INFO));
                h.response.body = ghostStandings(h.response.body, scoreData(raw, state));
            }
            return;
        }
        if (!h.UiContext || !h.response.template || !h.user?._id) return;
        if (h.response.template === 'contest_user.html') {
            if (managesContest(h.user, tdoc)) {
                h.UiContext.hcbQualification = `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}/qualification`;
                if (isPointsRule(tdoc.rule)) h.UiContext.hcbQualificationPoints = true;
            }
        } else if (tsdoc?.attend && (await read(tdoc)).excluded.has(String(team ?? tsdoc.uid))) {
            h.UiContext.hcbDQ = true;
        }
    });

    ctx.on('contest/scoreboard', async (tdoc, rows, _users, problems) => {
        if (!supportedRule(tdoc.rule)) return;
        const state = await read(tdoc);
        if (!state.excluded.size) return;
        nativeRanks(rows, state);
        // The native hook runs after accumulation and has no lockAt argument. Match the
        // visible counts (including repeated AC submissions) without revealing frozen runs.
        if (!rows[0]?.some(cell => cell.type === 'problem')) return;
        const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId })
            .project({ uid: 1, journal: 1 }).toArray();
        const stats = new Map(tdoc.pids.map(pid => [pid, { total: 0, submit: 0, accept: 0, frozenSubmit: 0, frozenAccept: 0 }]));
        for (const entry of entries) {
            const accepted = new Set<number>();
            const frozen = new Set<number>();
            for (const run of entry.journal || []) {
                const stat = stats.get(run.pid);
                if (!stat) continue;
                stat.total++;
                if (state.excluded.has(String(entry.uid))) continue;
                stat.submit++;
                if (run.status === STATUS.STATUS_ACCEPTED) accepted.add(run.pid);
                if (tdoc.lockAt && run.rid.getTimestamp() > tdoc.lockAt) continue;
                stat.frozenSubmit++;
                if (run.status === STATUS.STATUS_ACCEPTED) frozen.add(run.pid);
            }
            for (const pid of accepted) stats.get(pid)!.accept++;
            for (const pid of frozen) stats.get(pid)!.frozenAccept++;
        }
        for (const [pid, stat] of stats) {
            const problem = problems[pid];
            if (!problem) continue;
            const locked = !!tdoc.lockAt && problem.nSubmit !== stat.total;
            problem.nSubmit = locked ? stat.frozenSubmit : stat.submit;
            problem.nAccept = locked ? stat.frozenAccept : stat.accept;
        }
    });
    return read;
}
