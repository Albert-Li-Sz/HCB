import { ContestModel, type Context, type Tdoc, RecordModel, ObjectId } from 'hydrooj';
import { recordingReports } from './bundle-media';
import { reconcilePrint, reconcileSubmissions } from './contest-reconciliation';
import { contestHistory } from './contest-ops';

export class ReportError extends Error {
    constructor(message: string, readonly status = 400) { super(message); }
}
const sources = ['选手', '裁判', '技术组', '主办方'];
const levels = ['阻断', '影响操作', '建议'];
type Issue = {
    _id: ObjectId; domain: string; tid: string; version: number; at: number; by: number;
    source: string; severity: string; title: string; impact: string; reproduce: string;
    owner: string; retest: string; closed: boolean;
};
declare module 'hydrooj' {
    interface Collections { 'hcb.results.issues': Issue }
}
interface Scope { domain: string; tid: string }
type Rights = { reports: boolean; print: boolean; recording: boolean; presence: boolean };
const scopeOf = (t: Tdoc) => ({ domain: t.domainId, tid: String(t.docId) });
const keyOf = (t: Tdoc) => t.domainId + '/' + t.docId;
const clean = (v: unknown, max: number) => typeof v === 'string' && v.trim().length <= max ? v.trim() : '';

export function contestReconciliation(ctx: Context) {
    const tickets = ctx.db.collection('hcb.results.issues');
    ctx.on('app/started', async () => { await tickets.createIndex({ domain: 1, tid: 1, at: -1 }); });
    ctx.on('contest/del', async (domain, id) => { await tickets.deleteMany({ domain, tid: String(id) }); });
    ctx.on('domain/delete', async domain => { await tickets.deleteMany({ domain }); });

    async function report(t: Tdoc, by: number, input: Record<string, unknown>) {
        const scope = scopeOf(t);
        const fields = {
            by, at: Date.now(), source: clean(input.source, 12), severity: clean(input.severity, 12),
            title: clean(input.title, 100), impact: clean(input.impact, 200), reproduce: clean(input.reproduce, 1000),
            owner: clean(input.owner, 50), retest: clean(input.retest, 500), closed: input.closed === true,
        };
        if (!sources.includes(fields.source) || !levels.includes(fields.severity) || !fields.title || !fields.impact
            || !fields.owner || !fields.reproduce || (fields.closed && !fields.retest))
            throw new ReportError('请填写来源、影响范围、复现步骤和负责人。关闭问题前须记录复测结果。');
        const id = input.id;
        if (id !== undefined && (typeof id !== 'string' || !/^[a-f\d]{24}$/.test(id))) throw new ReportError('问题编号无效');
        const _id = id ? new ObjectId(id) : new ObjectId();
        if (!id) await tickets.insertOne({ _id, ...scope, ...fields, version: 1 });
        else {
            const changed = await tickets.updateOne({ _id, ...scope, version: Number(input.version) },
                { $set: fields, $inc: { version: 1 } });
            if (!changed.matchedCount) throw new ReportError('问题已变更或不在本场，请刷新后再核对', 409);
        }
        // Include only a reference and disposition in general operations history.
        await contestHistory(ctx).write(t, by, '更新赛后问题', String(_id), {}, { source: fields.source, closed: fields.closed });
        return { saved: true, id: String(_id) };
    }

    async function list(scope: Scope) {
        return (await tickets.find(scope).sort({ at: -1 }).toArray()).map(({ _id, domain: _d, tid: _t, by: _b, ...fields }) =>
            ({ id: String(_id), ...fields }));
    }
    async function media(t: Tdoc, uids: number[], at: number) {
        const tracks = [];
        let checkedUntil = 0;
        for await (const report of recordingReports(ctx, keyOf(t), uids, +t.beginAt, +t.endAt, at)) {
            checkedUntil = report.checkedUntil;
            for (const { restored: _restored, ...item } of report.integrity) {
                const gaps = report.gaps.filter(g => g.teamUid === item.teamUid && g.stream === item.stream);
                tracks.push({ ...item, gaps: gaps.map(g => ({ from: g.from, to: g.to })) });
            }
        }
        return { checkedUntil, tracks, missing: tracks.reduce((n, r) => n + r.missingCount, 0) };
    }

    async function read(t: Tdoc, rights: Rights) {
        const at = Date.now(), scope = scopeOf(t);
        const [teams, records, receipts, jury, paper, printLinks, activity, reports] = await Promise.all([
            ContestModel.getMultiStatus(t.domainId, { docId: t.docId }).project<{
                uid: number; attend?: number; members?: number[];
                journal?: { rid: ObjectId; pid: number; status: number; score?: number }[];
            }>({ uid: 1, members: 1, attend: 1, 'journal.rid': 1, 'journal.pid': 1, 'journal.status': 1, 'journal.score': 1 }).toArray(),
            RecordModel.getMulti(t.domainId, { contest: t.docId },
                { projection: { _id: 1, uid: 1, pid: 1, status: 1, score: 1 } }).toArray(),
            ctx.db.collection('hcb.cc.receipts').find(scope,
                { projection: { _id: 0, team: 1, created: 1, state: 1, rid: 1, link: 1 } }).sort({ created: 1 }).toArray(),
            ctx.db.collection('xcpcio.jury').findOne({ _id: keyOf(t) }, { projection: { 'holds.pid': 1 } }),
            rights.print ? ContestModel.getMultiPrintTask(t.domainId, t.docId).project<{ docId: ObjectId; owner: number; status: string }>(
                { docId: 1, owner: 1, status: 1 }).toArray() : null,
            rights.print ? ctx.db.collection('hcb.cc.printReceipts').find(scope,
                { projection: { _id: 0, uid: 1, taskId: 1, created: 1 } }).sort({ created: 1 }).toArray() : [],
            rights.presence ? ctx.db.collection('hcb.cc.activity').find(scope,
                { projection: { _id: 0, team: 1, recent: 1, counts: 1, longest: 1 } }).sort({ team: 1 }).toArray() : null,
            rights.reports ? list(scope) : null,
        ]);
        const entrants = teams.filter(t => t.attend);
        const recording = rights.recording ? await media(t, entrants.map(t => t.uid), at) : null;
        return { at, contest: String(t.docId), teams: entrants.length, ended: at >= +t.endAt, frozen: ContestModel.isLocked(t),
            holds: jury?.holds?.length || 0, ...reconcileSubmissions(t, teams, records, receipts),
            print: paper && reconcilePrint(paper, printLinks), activity, recording, reports };
    }
    return { read, report };
}
