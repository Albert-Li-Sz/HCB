import { ContestModel, ObjectId, ProblemModel, RecordModel, SettingModel, SystemModel,
    type Context, type Handler, type Tdoc } from 'hydrooj';
import { entryOf } from './contest-entry';
import { statusOf, SubmitError } from './submit';

interface Attempt {
    _id: string;
    at: number;
    uid: number;
    pid: number;
    lang: string;
    rid?: string;
    failed?: boolean;
    warmup?: number;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.preflight.trial': Attempt }
}
export interface JudgeTrial {
    state: 'idle' | 'pending' | 'passed' | 'failed' | 'timeout';
    text: string;
    at?: number;
    pid?: number;
    warmup?: number;
    lang?: string;
    rid?: string;
}

const key = (t: Tdoc) => t.domainId + '/' + t.docId;
const duration = 60_000;
const input = '17 -22\n';
const programs = [
    [/^(cc|cpp|c)(\.|$)/, '#include <stdio.h>\nint main(){int a,b;if(scanf("%d%d",&a,&b)!=2)return 1;printf("%d\\n",a+b);return 0;}'],
    [/^(py|python|py3|python3)(\.|$)/, 'import sys\nprint(sum(map(int, sys.stdin.read().split())))'],
    [/^java(\.|$)/, 'import java.util.Scanner;\npublic class Main { public static void main(String[] args) { Scanner in = new Scanner(System.in); System.out.println(in.nextInt() + in.nextInt()); } }'],
] as const;

async function defaults(ctx: Context, t: Tdoc) {
    const plan = await ctx.db.collection('hcb.sites').findOne({ _id: key(t) }, { projection: { ccDefaults: 1 } });
    return (plan?.ccDefaults ?? entryOf(t)).warmup;
}

async function readAttempt(t: Tdoc, old: Attempt): Promise<JudgeTrial> {
    const { uid, at, pid, lang, rid } = old;
    const info = { at, pid, lang, rid };
    if (old.failed) return { ...info, state: 'failed', text: '试交投递失败，请检查 Hydro 评测队列后重试' };
    const record = rid && await RecordModel.coll.findOne({
        _id: new ObjectId(rid), domainId: t.domainId, uid, pid, contest: RecordModel.RECORD_PRETEST,
    }, { projection: { status: 1, 'testCases.message': 1 } });
    if (rid && !record) return { ...info, state: 'failed', text: '未找到对应的 Hydro 自测记录，请重新试交' };
    const result = statusOf(record ? record.status : 0, true);
    if (result.pending) return Date.now() - at >= duration
        ? { ...info, state: 'timeout', text: '等待超过 60 秒，请检查评测队列。原记录仍可继续评测' }
        : { ...info, state: 'pending', text: rid ? result.text : '正在投递自测' };
    if (result.code !== 'AC') return { ...info, state: 'failed', text: '试交失败 · ' + result.text };
    const output = record && record.testCases?.[0]?.message;
    return typeof output === 'string' && output.trim() === '-5'
        ? { ...info, state: 'passed', text: '独立自测输出正确，仅验证评测通路' }
        : { ...info, state: 'failed', text: '自测输出缺失或不符，请检查语言、标准输入输出和评测机' };
}

export async function trialStatus(ctx: Context, t: Tdoc): Promise<JudgeTrial> {
    const [old, warmup] = await Promise.all([
        ctx.db.collection('hcb.preflight.trial').findOne({ _id: key(t) }), defaults(ctx, t),
    ]);
    if (!old || t.pids.includes(old.pid) || old.warmup !== warmup)
        return { state: 'idle', warmup, pid: warmup, text: '尚未试交，请使用正赛题单外的公开编程题' };
    return { ...await readAttempt(t, old), warmup };
}

export async function startTrial(ctx: Context, t: Tdoc, h: Handler, pid: unknown): Promise<JudgeTrial> {
    if (!(Date.now() < +t.beginAt)) throw new SubmitError('只能在开赛前试交', 409);
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647 || t.pids.includes(pid))
        throw new SubmitError('请填写正赛题单外的公开自测题数字编号');
    const _id = key(t);
    const trials = ctx.db.collection('hcb.preflight.trial');
    const old = await trials.findOne({ _id });
    if (old && (Date.now() - old.at < 5000 || (await readAttempt(t, old)).state === 'pending'))
        throw new SubmitError('本场刚刚试交或仍在评测，请稍后查看结果', 409);
    const p = await ProblemModel.get(t.domainId, pid);
    if (!p || p.docId !== pid || p.hidden || p.reference || !p.config || typeof p.config !== 'object' || p.config.type !== 'default')
        throw new SubmitError('请使用本域独立公开的普通编程题');
    const domain = String(h.domain.langs || '').split(',').map(v => v.trim()).filter(Boolean);
    const limits = [domain?.length ? domain : null, t.langs?.length ? t.langs : null, p.config.langs];
    const candidates = Object.entries(SettingModel.langs).filter(([id, lang]) =>
        !lang.remote && !lang.disabled && !lang.isBinary && lang.pretest !== false &&
        (!lang.hidden || limits.some(list => list?.includes(id))) && limits.every(list => !list || list.includes(id)));
    let lang = '', code = '';
    for (const [matches, program] of programs) {
        const chosen = candidates.find(([id]) => matches.test(id));
        if (!chosen) continue;
        lang = typeof chosen[1].pretest === 'string' ? chosen[1].pretest : chosen[0];
        code = program;
        break;
    }
    if (!lang || !SettingModel.langs[lang] || SettingModel.langs[lang].disabled || SettingModel.langs[lang].isBinary ||
        SettingModel.langs[lang].remote || code.length > (SystemModel.get('limit.codelength') || 128 * 1024))
        throw new SubmitError('请检查本域、比赛和公开题是否允许 C、C++、Python 或 Java 标准输入输出自测');
    await h.limitRate('hcb_preflight_trial', 60, 4, _id);
    await h.limitRate('add_record', 60, SystemModel.get('limit.submission_user'), '{{user}}');
    await h.limitRate('add_record', 60, SystemModel.get('limit.pretest'));
    const warmup = await defaults(ctx, t);
    const at = Date.now(), uid = h.user._id;
    const attempt: Attempt = { _id, at, uid, pid, lang, ...(warmup ? { warmup } : {}) };
    // A single compare-and-swap per contest also covers submissions from another Hydro worker.
    try {
        const saved = await trials.replaceOne({ _id, at: old?.at ?? { $exists: false } }, attempt, { upsert: !old });
        if (!saved.matchedCount && !saved.upsertedCount) throw new SubmitError('试交已更新，请刷新检查', 409);
    } catch (error) {
        if ((error as {code?: number}).code === 11000) throw new SubmitError('已发起试交，请刷新检查', 409);
        throw error;
    }
    try {
        const current = await ContestModel.get(t.domainId, t.docId);
        if (!current || current.pids.includes(pid) || !(Date.now() < +current.beginAt))
            throw new SubmitError('赛程或题单已变化，请刷新检查', 409);
        // The Hydro pretest sentinel bypasses contest status, nSubmit, balloons and standings.
        const rid = String(await RecordModel.add(t.domainId, pid, uid, lang, code, true, { type: 'pretest', input: [input] }));
        await trials.updateOne({ _id, at }, { $set: { rid } });
        return { at, pid, lang, rid, warmup, state: 'pending', text: '等待评测' };
    } catch (error) {
        await trials.updateOne({ _id, at }, { $set: { failed: true } });
        if (error instanceof SubmitError) throw error;
        throw new SubmitError('试交投递失败，请检查 Hydro 评测队列', 503);
    }
}
