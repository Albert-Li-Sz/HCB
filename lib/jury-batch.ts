import { randomUUID } from 'node:crypto';
import { type Context, ObjectId, ProblemModel, RecordModel, STATUS, type Tdoc, TaskModel } from 'hydrooj';
import { copyDigest } from './contest-copy';
import { JuryError, type ProblemHold, readReason } from './jury';

export const batchModes = { all: '全部已评测', failed: '仅未通过', accepted: '仅已通过' };
type Mode = keyof typeof batchModes;
type Work = { rid: ObjectId; previous: string };
interface Batch {
    _id: string; domainId: string; contestId: string; hold: string; pid: number;
    run: string; mode: Mode; at: Date; by: number; total: number; sent: number;
    items: Work[]; snapshot: string; skipped: number; done: boolean;
}

declare module 'hydrooj' {
    interface Collections { 'hcb.jury.batches': Batch }
}

const pending = new Set<number>([0, 20, 21, 22]);
const size = 100;
const leaseMs = 120000;
const error = (message: string): never => { throw new JuryError(message, 409); };
type Entry = { _id: ObjectId; status: number; uid: number; judgeAt?: Date | null; rejudged?: boolean; score: number };
const previous = (r: Entry) => [r.uid, r.status, r.score, r.judgeAt?.getTime()].join('/');
const projection = { _id: 1, uid: 1, status: 1, score: 1, judgeAt: 1, rejudged: 1 };
const scopeFor = (t: Tdoc) => ({ domainId: t.domainId, contestId: String(t.docId) });
const keyFor = (t: Tdoc) => t.domainId + '/' + t.docId;
const match = (t: Tdoc, pid: number) => ({ contest: t.docId, pid, 'files.hack': { $exists: false },
    status: { $ne: STATUS.STATUS_CANCELED } });

export function juryBatches(ctx: Context) {
    const batches = ctx.db.collection('hcb.jury.batches');
    const states = ctx.db.collection('xcpcio.jury');
    ctx.on('contest/del', async (domainId, tid) => { await batches.deleteMany({ domainId, contestId: String(tid) }); });
    ctx.on('domain/delete', async domainId => { await batches.deleteMany({ domainId }); });
    ctx.on('app/started', async () => { await batches.createIndex({ domainId: 1, contestId: 1 }); });

    async function list(t: Tdoc) {
        const docs = await batches.find(scopeFor(t), { projection: { hold: 1, total: 1, sent: 1, skipped: 1, done: 1, at: 1 } }).toArray();
        return new Map(docs.map(b => [b.hold, { total: b.total, sent: b.sent, skipped: b.skipped, done: b.done, at: b.at }]));
    }

    async function inspect(t: Tdoc, hold: ProblemHold, operator: number, input: Record<string, unknown>) {
        const pid = hold.pid;
        if (!t.pids.includes(pid)) return error('题单已变更，请刷新核对');
        const _id = keyFor(t) + '/' + hold.id;
        const [plan, problem] = await Promise.all([batches.findOne({ _id }), ProblemModel.get(t.domainId, pid)]);
        if (!problem?.config || typeof problem.config !== 'object') throw new JuryError('请先在 Hydro 修复本题的评测配置');
        const source = problem.reference ? await ProblemModel.get(problem.reference.domainId, problem.reference.pid) : problem;
        if (!source?.config || typeof source.config !== 'object') throw new JuryError('请核对引用题的评测配置');
        const resume = plan && !plan.done ? plan : null;
        const mode = (resume?.mode || input.mode || 'all') as Mode;
        if (typeof mode !== 'string' || !Object.hasOwn(batchModes, mode)) throw new JuryError('请选择重测范围');
        const since = +t.beginAt + hold.since * 1000;
        const through = input.through;
        if (through != null && (typeof through !== 'string' || !/^[a-f0-9]{24}$/.test(through)))
            throw new JuryError('请重新预览本题');
        // Use the same submission clock as the public hold. No latest-record
        // inference, discarded code, source files or pretests enter this query.
        const records = await RecordModel.getMulti(t.domainId, { ...match(t, pid),
            ...(through ? { _id: { $lte: new ObjectId(through) } } : {}) },
        { projection }).sort({ _id: 1 }).toArray() as Entry[];
        const inScope = records.filter(r => hold.since === 0 || +r._id.getTimestamp() >= since);
        const waiting = inScope.filter(r => pending.has(r.status)).length;
        const eligible = inScope.filter(r => !pending.has(r.status)
            && (mode === 'all' || (r.status === STATUS.STATUS_ACCEPTED) === (mode === 'accepted')));
        const items = resume?.items.slice(resume.sent) ?? eligible.map(r => ({ rid: r._id, previous: previous(r) }));
        const wanted = new Set(items.map(row => String(row.rid)));
        const selected = inScope.filter(r => wanted.has(String(r._id)));
        const overview = {
            mode, resuming: !!resume, sent: resume?.sent || 0, count: items.length, waiting, total: inScope.length,
            accounts: new Set(selected.map(r => r.uid)).size, accepted: selected.filter(r => r.status === STATUS.STATUS_ACCEPTED).length,
            through: records.length ? String(records[records.length - 1]._id) : null,
        };
        const version = copyDigest([_id, operator, t.pids, t.beginAt, t.endAt, hold.since, mode, plan?.run,
            source.domainId, source.docId, source.config, source.data, overview.through, items]);
        return { _id, items, resume, view: { ...overview, version } };
    }

    async function execute(t: Tdoc, hold: ProblemHold, by: number, input: Record<string, unknown>,
        snapshot: () => Promise<string>, report: (text: string, reason: string) => Promise<void>) {
        if (input.preview === true) return (await inspect(t, hold, by, input)).view;
        const reason = readReason(input.reason);
        if (!input.version || input.confirm !== true) throw new JuryError('请先预览并确认重测范围');
        const _id = keyFor(t), lease = randomUUID();
        const claim = await states.updateOne({ _id, 'holds.id': hold.id,
            $or: [{ batchLease: { $exists: false } }, { 'batchLease.until': { $lte: new Date() } }] },
        { $set: { batchLease: { lease, hold: hold.id, until: new Date(Date.now() + leaseMs) } } });
        if (!claim.matchedCount) return error('正在处理另一批提交或暂缓已解除，请刷新核对');
        let batch: Batch | null = null;
        try {
            const info = await inspect(t, hold, by, input);
            if (input.version !== info.view.version) return error('题目、记录或批次已变更，请重新预览');
            if (!info.items.length) throw new JuryError('此范围内没有可以重测的提交');
            const priority = await RecordModel.submissionPriority(by, -10050 - info.items.length * 5);
            if (info.resume) batch = info.resume;
            else {
                const next: Batch = {
                    _id: info._id, ...scopeFor(t), hold: hold.id, pid: hold.pid, run: randomUUID(),
                    mode: info.view.mode, at: new Date(), by, total: info.items.length, items: info.items, sent: 0,
                    skipped: 0, done: false, snapshot: await snapshot(),
                };
                await batches.replaceOne({ _id: info._id }, next, { upsert: true });
                batch = next;
            }
            while (batch.sent < batch.total) {
                const renewed = await states.updateOne({ _id, 'batchLease.lease': lease, 'holds.id': hold.id },
                    { $set: { 'batchLease.until': new Date(Date.now() + leaseMs) } });
                if (!renewed.matchedCount) return error('批次已由其他裁判接手，请刷新');
                const chunk = batch.items.slice(batch.sent, batch.sent + size);
                const ids = chunk.map(item => item.rid);
                const latest = await RecordModel.getMulti(t.domainId, { ...match(t, hold.pid), _id: { $in: ids } },
                    { projection }).toArray() as Entry[];
                const rows = new Map(latest.map(r => [String(r._id), r]));
                const reset: ObjectId[] = [], retry: ObjectId[] = [];
                let skipped = 0;
                for (const item of chunk) {
                    const row = rows.get(String(item.rid));
                    if (row && previous(row) === item.previous) reset.push(item.rid);
                    // A worker can die between reset and enqueue. Resume only
                    // this saved batch, never reset another worker's verdict.
                    else if (info.resume && row?.rejudged && row.status === STATUS.STATUS_WAITING) retry.push(item.rid);
                    else skipped++;
                }
                const queued = retry.length ? await TaskModel.coll.distinct('rid', { domainId: t.domainId, rid: { $in: retry } }) : [];
                const existing = new Set(queued.map(String));
                const send = [...reset, ...retry.filter(rid => !existing.has(String(rid)))];
                if (reset.length) await RecordModel.reset(t.domainId, reset, true);
                if (send.length) await RecordModel.judge(t.domainId, send, priority, { detail: false }, { rejudge: true });
                const sent = batch.sent + chunk.length, done = sent === batch.total;
                const saved = await batches.updateOne({ _id: batch._id, run: batch.run, sent: batch.sent },
                    { $set: { sent, done, skipped: batch.skipped + skipped, ...(done ? { items: [] } : {}) } });
                if (!saved.matchedCount) return error('请刷新核对本批处理进度');
                batch.sent = sent;
                batch.skipped += skipped;
                batch.done = done;
            }
            const message = batchModes[batch.mode] + ' · 已送评 ' + (batch.sent - batch.skipped) + ' 份，状态变化跳过 ' + batch.skipped + ' 份';
            await report(message, reason);
            return { ok: true, message, sent: batch.sent - batch.skipped, skipped: batch.skipped };
        } catch (err) {
            if (!batch) throw err;
            const message = batch.done ? '重测已入队，记录写入异常。请核对队列，勿重复提交'
                : '重测中断，已处理 ' + batch.sent + '/' + batch.total + ' 份。暂缓仍生效，请重新预览后续办';
            await report(message, reason).catch(() => {});
            throw new JuryError(message, 503);
        } finally {
            await states.updateOne({ _id, 'batchLease.lease': lease }, { $unset: { batchLease: '' } }).catch(() => {});
        }
    }
    return { list, execute };
}
