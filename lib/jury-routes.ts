import { enabled } from './contest-features';
import { managesContest } from './contest-manager';
import { copyDigest } from './contest-copy';
import { juryBatches } from './jury-batch';
import { isDesk } from './workstations';
/**
 * 裁判操作 page: 暂缓公布 and 人工改判, each recorded with its reason and operator (lib/jury.ts).
 */
import { randomUUID } from 'node:crypto';
import {
    ContestModel, type Context, ForbiddenError, getAlphabeticId, Handler, NotFoundError, ObjectId, param, PERM, PRIV, ProblemModel, RecordModel, type Tdoc, Types, UserModel, ValidationError,
} from 'hydrooj';
import type { BoardData } from './board';
import { emptyJury, JuryError, readHold, readReason, verdictChoices, type JuryState, type ProblemHold } from './jury';
import { resolverCodeBase } from './resolver-data';
import { displaySync } from './display-sync';
import { VERDICT_CHANGED, verdictChange } from './verdict-event';
import { toScriptJson } from './settings';
import pkg from '../package.json';

interface JuryDoc extends JuryState {
    _id: string; domainId: string; contestId: string;
    batchLease?: { hold: string; lease: string; until: Date };
}
interface Correction {
    _id: string; domainId: string; contestId: string; notice: ObjectId; by: number; at: Date;
}
export interface JuryLog {
    _id: ObjectId;
    domainId: string;
    contestId: string;
    action: 'hold' | 'release' | 'verdict' | 'review' | 'correction';
    text: string;
    reason: string;
    by: number;
    at: Date;
    rid?: string;
}
declare module 'hydrooj' {
    interface Collections {
        'xcpcio.jury': JuryDoc;
        'xcpcio.jury.log': JuryLog;
        'hcb.jury.corrections': Correction;
    }
}

const scopeFor = (tdoc: Pick<Tdoc, 'domainId' | 'docId'>) => ({ domainId: tdoc.domainId, contestId: String(tdoc.docId) });
const idFor = (scope: { domainId: string; contestId: string }) => `${scope.domainId}/${scope.contestId}`;
const baseFor = (tdoc: Pick<Tdoc, 'domainId' | 'docId'>) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;
const clock = (seconds: number) => `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

async function statementInfo(t: Tdoc, pid: number, user: Handler['user']) {
    const problem = await ProblemModel.get(t.domainId, pid);
    if (!problem) return { version: '', edit: null };
    const statements = await ProblemModel.getStatements(problem);
    // Older Hydro problems synthesize a new statement id on each read.
    const version = copyDigest([problem.title, statements.map(({ name, content, lang, file }) => [lang, name, file, content]), problem.additional_file]).slice(0, 12);
    const edit = user.hasPerm(PERM.PERM_EDIT_PROBLEM) || user.own(problem, PERM.PERM_EDIT_PROBLEM_SELF)
        ? '/d/' + encodeURIComponent(t.domainId) + '/p/' + pid + '/edit' : null;
    return { version, edit };
}

/** The jury's state of a contest, for the board data of every channel. */
export function juryStore(db: Context['db']) {
    const states = db.collection('xcpcio.jury');
    const logs = db.collection('xcpcio.jury.log');
    const load = async (tdoc: Pick<Tdoc, 'domainId' | 'docId'>): Promise<JuryState> => {
        const doc = await states.findOne({ _id: idFor(scopeFor(tdoc)) }, { projection: { holds: 1, revision: 1 } });
        return doc ? { holds: doc.holds || [], revision: doc.revision ?? 0 } : emptyJury();
    };
    async function addHold(tdoc: Tdoc, hold: ProblemHold) {
        const scope = scopeFor(tdoc);
        const _id = idFor(scope);
        await states.updateOne({ _id }, { $setOnInsert: scope, $push: { holds: hold }, $inc: { revision: 1 } }, { upsert: true });
    }
    async function removeHold(tdoc: Tdoc, id: string) {
        const before = await states.findOneAndUpdate(
            { _id: idFor(scopeFor(tdoc)), 'holds.id': id,
                $or: [{ 'batchLease.hold': { $ne: id } }, { 'batchLease.until': { $lte: new Date() } }] },
            { $pull: { holds: { id } }, $inc: { revision: 1 } },
            { returnDocument: 'before' },
        );
        return before?.holds.find((entry) => entry.id === id);
    }
    const log = async (tdoc: Pick<Tdoc, 'domainId' | 'docId'>, entry: Omit<JuryLog, '_id' | 'domainId' | 'contestId' | 'at'>) => {
        await logs.insertOne({ _id: new ObjectId(), ...scopeFor(tdoc), ...entry, at: new Date() });
    };
    return { load, addHold, removeHold, log, logs };
}

export function applyJuryRoutes(ctx: Context, dependencies: {
    store: ReturnType<typeof juryStore>;
    correct: (t: Tdoc, pid: number, text: string, ip: string, id: ObjectId) => Promise<{ warning?: string }>;
    /** Staff board data: real-time results, names and schools. */
    loadData: (tdoc: Tdoc) => Promise<BoardData>;
    /** Saves the current results as a snapshot before a verdict changes them (lib/results-routes.ts). */
    snapshot: (tdoc: Tdoc, label: string, operator: number) => Promise<string>;
}) {
    const { store } = dependencies;
    const displays = displaySync(ctx);
    const batches = juryBatches(ctx);
    const corrections = ctx.db.collection('hcb.jury.corrections');
    ctx.on('app/started', () => {
        void store.logs.createIndex({ domainId: 1, contestId: 1, at: -1 }).catch((error) => console.warn('[xcpcio] 裁判日志索引创建失败', error));
    });
    ctx.on('contest/del', (domainId, tid) => {
        const scope = { domainId, contestId: String(tid) };
        void Promise.all([
            ctx.db.collection('xcpcio.jury').deleteOne({ _id: idFor(scope) }),
            store.logs.deleteMany(scope), corrections.deleteMany(scope),
        ]).catch(() => null);
    });
    ctx.on('domain/delete', (domainId) => {
        void Promise.all([
            ctx.db.collection('xcpcio.jury').deleteMany({ domainId }),
            store.logs.deleteMany({ domainId }), corrections.deleteMany({ domainId }),
        ]).catch(() => null);
    });
    async function record(tdoc: Tdoc, entry: Parameters<typeof store.log>[1]) {
        const contest = idFor(scopeFor(tdoc));
        if (entry.action === 'hold' || entry.action === 'release') displays.publish(contest);
        await store.log(tdoc, entry);
        ctx.broadcast('xcpcio/ccs-touch', contest);
    }

    abstract class JuryBase extends Handler {
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc || tdoc.rule !== 'acm') throw new NotFoundError('此页仅支持 ACM 裁判操作。得分制比赛请在 Hydro 中重测，以保留各子任务分数。');
            if (!isDesk(this, tdoc, 'jury') && !managesContest(this.user, tdoc)) this.checkPerm(PERM.PERM_EDIT_CONTEST);
            this.tdoc = tdoc;
        }

        get canPublish() {
            return enabled(this.tdoc, 'desk') && (!isDesk(this, this.tdoc) || isDesk(this, this.tdoc, 'desk'));
        }

        async getHold(id: unknown) {
            const hold = (await store.load(this.tdoc)).holds.find(h => h.id === id);
            if (!hold || !this.tdoc.pids.includes(hold.pid)) throw new JuryError('暂缓或题单已变化，请刷新', 409);
            return hold;
        }

        get duration() { return Math.floor((this.tdoc.endAt.getTime() - this.tdoc.beginAt.getTime()) / 1000); }
        label(pid: number) { const index = this.tdoc.pids.indexOf(pid); return index >= 0 ? getAlphabeticId(index) : `#${pid}`; }

        payloadOf(input: string) {
            try {
                const value = JSON.parse(input);
                if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
            } catch { /* invalid input */ }
            throw new ValidationError('payload');
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | JuryError) {
            if (error instanceof JuryError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }

        async run<T>(work: () => Promise<T>) {
            try { return await work(); } catch (error) {
                if (!(error instanceof JuryError)) throw error;
                if (error.status === 403) throw new ForbiddenError(error.message);
                if (error.status !== 400) throw error;
                throw new ValidationError(error.message);
            }
        }
    }

    class JuryHandler extends JuryBase {
        async get() {
            const base = `${baseFor(this.tdoc)}/jury`;
            const canVerdict = this.user.hasPerm(PERM.PERM_REJUDGE);
            this.response.template = 'xcpcio_jury.html';
            this.response.body = {
                tdoc: this.tdoc, contestUrl: baseFor(this.tdoc), codeBase: resolverCodeBase(pkg.version), canVerdict,
                runtimeJson: toScriptJson({ base, dataUrl: `${base}/data`, recordBase: `/d/${encodeURIComponent(this.tdoc.domainId)}/record/`,
                    verdicts: verdictChoices, canVerdict }),
            };
        }

        @param('payload', Types.String)
        async postHold(_domainId: string, input: string) {
            await this.run(async () => {
                const hold = readHold(this.payloadOf(input), this.tdoc.pids, this.duration);
                const statement = await statementInfo(this.tdoc, hold.pid, this.user).catch(() => null);
                await store.addHold(this.tdoc, { id: randomUUID(), ...hold, by: this.user._id, at: Date.now(),
                    ...(statement?.version ? { statement: statement.version } : {}) });
                await record(this.tdoc, { action: 'hold', text: `${this.label(hold.pid)} 题自 ${clock(hold.since)} 起暂缓公布`, reason: hold.reason, by: this.user._id });
            });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postRelease(_domainId: string, input: string) {
            await this.run(async () => {
                const payload = this.payloadOf(input);
                const reason = readReason(payload.reason);
                const hold = await store.removeHold(this.tdoc, String(payload.id));
                if (!hold) throw new JuryError('这条暂缓已解除，或裁判正在送评。请刷新后核对', 409);
                await record(this.tdoc, { action: 'release', text: `${this.label(hold.pid)} 题解除暂缓`, reason, by: this.user._id });
            });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postReview(_domainId: string, input: string) {
            this.checkPerm(PERM.PERM_REJUDGE_PROBLEM);
            const payload = this.payloadOf(input);
            const hold = await this.getHold(payload.id);
            await this.limitRate('hcb_jury_review', 60, 40, '{{user}}');
            const name = this.label(hold.pid) + ' 题';
            this.response.body = await batches.execute(this.tdoc, hold, this.user._id, payload,
                () => dependencies.snapshot(this.tdoc, name + '重测前', this.user._id),
                (text, reason) => record(this.tdoc, { action: 'review', text: name + '重测 · ' + text, reason, by: this.user._id }));
        }

        @param('payload', Types.String)
        async postCorrection(_domainId: string, input: string) {
            if (!this.canPublish) throw new ForbiddenError('请联系本场答疑与公告负责人');
            const payload = this.payloadOf(input);
            const hold = await this.getHold(payload.id);
            const text = typeof payload.text === 'string' ? payload.text.trim() : '';
            if (!text || text.length > 1000 || payload.confirm !== true) throw new JuryError('请确认并填写 1 至 1000 字的更正');
            const info = await statementInfo(this.tdoc, hold.pid, this.user);
            if (!info.version || payload.version !== info.version) throw new JuryError('题面已变化，请刷新核对后再发布', 409);
            await this.limitRate('hcb_jury_correction', 60, 20, '{{user}}');
            const scope = scopeFor(this.tdoc);
            const _id = copyDigest([scope, hold.id, info.version, text]);
            const issued = await corrections.findOneAndUpdate({ _id }, { $setOnInsert: {
                ...scope, notice: new ObjectId(), by: this.user._id, at: new Date(),
            } }, { upsert: true, returnDocument: 'after' });
            if (!issued) throw new JuryError('请核对公告记录后重试');
            const label = this.label(hold.pid);
            const message = label + ' 题更正（题面 ' + info.version + '）\n' + text;
            const result = await dependencies.correct(this.tdoc, hold.pid, message, this.request.ip, issued.notice);
            await store.logs.updateOne({ _id: issued.notice }, { $setOnInsert: { ...scope, by: issued.by, at: issued.at,
                action: 'correction', text: label + ' 题全场更正 · 题面 ' + info.version, reason: text } }, { upsert: true });
            this.response.body = { ok: true, warning: result.warning, id: String(issued.notice) };
        }

        /** 人工改判: a result set by hand, confirmed with the operator's password and kept in the log. */
        @param('payload', Types.String)
        async postVerdict(_domainId: string, input: string) {
            if (!this.user.hasPerm(PERM.PERM_REJUDGE)) throw new ForbiddenError('没有人工改判权限');
            await this.limitRate('xcpcio_jury_verdict', 300, 20);
            await this.run(async () => {
                const payload = this.payloadOf(input);
                if (typeof payload.password !== 'string' || !payload.password) throw new JuryError('请输入当前账号的密码', 403);
                try {
                    await (this.user as unknown as { checkPassword: (value: string) => Promise<void> }).checkPassword(payload.password);
                } catch {
                    throw new JuryError('密码错误', 403);
                }
                const reason = readReason(payload.reason);
                const status = Number(payload.status);
                const choice = verdictChoices.find(([code]) => code === status);
                if (!choice) throw new JuryError('请选择改判结果');
                if (typeof payload.rid !== 'string' || !/^[a-f\d]{24}$/i.test(payload.rid)) throw new JuryError('提交编号无效');
                const rid = new ObjectId(payload.rid);
                const rdoc = await RecordModel.get(this.tdoc.domainId, rid);
                if (!rdoc || String(rdoc.contest) !== String(this.tdoc.docId)) throw new JuryError('这不是本场比赛的提交');
                const [owner] = await ContestModel.getMultiStatus(this.tdoc.domainId, { docId: this.tdoc.docId, 'journal.rid': rid }).project({ uid: 1 }).toArray() as { uid: number }[];
                if (!owner) throw new JuryError('找不到这条提交所属的队伍');
                const before = verdictChoices.find(([code]) => code === rdoc.status)?.[1] ?? String(rdoc.status);
                if (rdoc.status === status) throw new JuryError(`这条提交已经是 ${choice[1]}`);
                // The results before the change stay on the results page.
                await dependencies.snapshot(this.tdoc, `人工改判之前 · ${payload.rid.slice(-6)}`, this.user._id);
                const score = status === 1 ? 100 : 0;
                const judgeAt = rdoc.judgeAt || new Date();
                await RecordModel.update(this.tdoc.domainId, rid, { status, score, judgeAt });
                await ContestModel.updateStatus(this.tdoc.domainId, this.tdoc.docId, owner.uid, rid, rdoc.pid, { status, score, lang: rdoc.lang, subtasks: rdoc.subtasks });
                ctx.broadcast(VERDICT_CHANGED, verdictChange(rdoc, status, score));
                await record(this.tdoc, { action: 'verdict', text: `${this.label(rdoc.pid)} 题提交 ${payload.rid.slice(-6)}：${before} → ${choice[1]}`, reason, by: this.user._id, rid: payload.rid });
            });
            this.response.body = { ok: true };
        }
    }

    class JuryDataHandler extends JuryBase {
        async get() {
            const [state, data, entries, batchesByHold] = await Promise.all([
                store.load(this.tdoc), dependencies.loadData(this.tdoc),
                store.logs.find(scopeFor(this.tdoc)).sort({ at: -1 }).limit(200).toArray(), batches.list(this.tdoc),
            ]);
            const active = [...new Set(state.holds.map(h => h.pid))].filter(pid => this.tdoc.pids.includes(pid));
            const [versions, waiting] = await Promise.all([
                Promise.all(active.map(async pid => [pid, await statementInfo(this.tdoc, pid, this.user).catch(() => null)] as const)),
                active.length ? RecordModel.getMulti(this.tdoc.domainId, { contest: this.tdoc.docId,
                    pid: { $in: active }, status: { $in: [0, 20, 21, 22] } }, { projection: { pid: 1 } }).toArray() : [],
            ]);
            const revisions = new Map(versions);
            const names = new Map(data.teams.map((team) => [team.team_id, team.name]));
            const operators = new Map<number, string>();
            const users = await UserModel.getList(this.tdoc.domainId, [...new Set([...state.holds.map((item) => item.by), ...entries.map((item) => item.by)])]);
            for (const [uid, user] of Object.entries(users)) operators.set(Number(uid), (user as { uname?: string }).uname || uid);
            const who = (uid: number) => operators.get(uid) || String(uid);
            this.response.type = 'application/json';
            this.response.body = {
                duration: this.duration, canReview: this.user.hasPerm(PERM.PERM_REJUDGE_PROBLEM),
                canPublish: this.canPublish, frozen: ContestModel.isLocked(this.tdoc),
                problems: this.tdoc.pids.map((pid, index) => ({ pid, label: getAlphabeticId(index) })),
                holds: state.holds.map((hold) => ({ ...hold, current: revisions.get(hold.pid), batch: batchesByHold.get(hold.id),
                    waiting: waiting.filter(r => r.pid === hold.pid && (!hold.since || +r._id.getTimestamp() >= +this.tdoc.beginAt + hold.since * 1000)).length,
                    label: this.label(hold.pid), operator: who(hold.by) })),
                submissions: [...data.submissions].sort((a, b) => b.timestamp - a.timestamp).slice(0, 2000).map((run) => ({
                    rid: run.submission_id, team: names.get(run.team_id) || run.team_id, teamId: run.team_id,
                    label: getAlphabeticId(run.problem_id), time: Math.floor(run.timestamp / 1000), status: run.status,
                })),
                log: entries.map((entry) => ({ action: entry.action, text: entry.text, reason: entry.reason, operator: who(entry.by), at: entry.at, rid: entry.rid ?? null })),
            };
        }
    }

    ctx.Route('contest_xcpcio_jury', '/contest/:tid/jury', JuryHandler);
    ctx.Route('contest_xcpcio_jury_data', '/contest/:tid/jury/data', JuryDataHandler);
    ctx.i18n.load('zh', { contest_xcpcio_jury: '裁判操作' });
}
