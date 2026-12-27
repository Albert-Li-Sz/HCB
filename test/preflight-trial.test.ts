import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context, Handler, Tdoc } from 'hydrooj';
import { startTrial, trialStatus } from '../lib/preflight-trial';

const hydro = vi.hoisted(() => ({ contest: vi.fn(), problem: vi.fn(), add: vi.fn(), record: vi.fn() }));
vi.mock('hydrooj', () => ({
    ObjectId: class { constructor(public id: string) {} },
    ContestModel: { get: hydro.contest },
    ProblemModel: { get: hydro.problem },
    RecordModel: { add: hydro.add, coll: { findOne: hydro.record }, RECORD_PRETEST: 'sentinel' },
    SettingModel: { langs: { cc: {}, py: {}, java: {}, binary: { isBinary: true } } },
    SystemModel: { get: () => undefined },
}));

const t = { domainId: 'school', docId: 'contest', beginAt: new Date(Date.now() + 60_000),
    pids: [11], hcbEntry: { mode: 'cc', warmup: 13 } } as unknown as Tdoc;
const user = { user: { _id: 45 }, domain: { langs: 'cc,py' }, limitRate: vi.fn() } as unknown as Handler;
const rid = '0123456789abcdef01234567';
const p = { docId: 13, hidden: false, config: { type: 'default' } };
let attempt: any, plan: any;
const ctx = {
    db: { collection: (name: string) => name === 'hcb.sites' ? { findOne: async () => plan } : {
        findOne: async () => attempt,
        replaceOne: async (match: any, row: any) => {
            if (attempt && match.at !== attempt.at) throw Object.assign(Error(), { code: 11000 });
            attempt = row;
            return { matchedCount: 1 };
        },
        updateOne: async (match: any, update: any) => {
            if (attempt.at === match.at) Object.assign(attempt, update.$set);
        },
    } },
} as unknown as Context;

describe('独立试交', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        attempt = plan = null;
        hydro.contest.mockResolvedValue(t);
        hydro.problem.mockResolvedValue(p);
        hydro.add.mockResolvedValue(rid);
        hydro.record.mockResolvedValue({ status: 0 });
    });
    it('只在显式投递时使用固定自测输入，不携带比赛号，按域、用户、题号和自测专用标记查回执', async () => {
        expect(await trialStatus(ctx, t)).toMatchObject({ state: 'idle', warmup: 13 });
        expect(hydro.add).not.toHaveBeenCalled();
        expect(await startTrial(ctx, t, user, 13)).toMatchObject({ state: 'pending', rid });
        expect(hydro.add).toHaveBeenCalledWith('school', 13, 45, 'cc', expect.stringContaining('scanf'), true,
            { type: 'pretest', input: ['17 -22\n'] });
        expect((await trialStatus(ctx, t)).state).toBe('pending');
        expect(hydro.record.mock.calls[0][0]).toEqual({ _id: { id: rid }, domainId: 'school', uid: 45, pid: 13, contest: 'sentinel' });
        hydro.record.mockResolvedValue({ status: 1, testCases: [{ message: '-5\n' }] });
        expect((await trialStatus(ctx, t)).state).toBe('passed');
        expect(hydro.add).toHaveBeenCalledTimes(1);
        plan = { ccDefaults: { warmup: 15 } };
        expect(await trialStatus(ctx, t)).toMatchObject({ state: 'idle', warmup: 15 });
        plan.ccDefaults = {};
        expect((await trialStatus(ctx, t)).warmup).toBeUndefined();
    });
    it('不允许正赛题、无效编号、隐藏题、引用题、特殊题型和未启用的语言', async () => {
        for (const pid of [11, 0, '13', null, 1.5]) await expect(startTrial(ctx, t, user, pid)).rejects.toThrow();
        expect(hydro.problem).not.toHaveBeenCalled();
        for (const change of [{ hidden: true }, { reference: {} }, { config: { type: 'remote_judge' } },
            { config: { type: 'default', langs: ['binary'] } }]) {
            hydro.problem.mockResolvedValueOnce({ ...p, ...change });
            await expect(startTrial(ctx, t, user, 13)).rejects.toThrow();
        }
        await expect(startTrial(ctx, { ...t, beginAt: new Date(0) }, user, 13)).rejects.toThrow('开赛前');
        hydro.contest.mockResolvedValueOnce({ ...t, pids: [11, 13] });
        await expect(startTrial(ctx, t, user, 13)).rejects.toThrow('赛程或题单');
        expect(hydro.add).not.toHaveBeenCalled();
    });
    it('单场并发只投递一次，超时后仍能查询迟到结果，错误或缺失的输出不算通过', async () => {
        const attempts = await Promise.allSettled([startTrial(ctx, t, user, 13), startTrial(ctx, t, user, 13)]);
        expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
        expect(hydro.add).toHaveBeenCalledTimes(1);
        attempt.at -= 10_000;
        await expect(startTrial(ctx, t, user, 13)).rejects.toThrow('仍在评测');
        attempt.at -= 60_000;
        expect((await trialStatus(ctx, t)).state).toBe('timeout');
        for (const record of [null, { status: 7 }, { status: 1 }, { status: 1, testCases: [{ message: '5' }] }]) {
            hydro.record.mockResolvedValueOnce(record);
            expect((await trialStatus(ctx, t)).state).toBe('failed');
        }
    });
    it('Java 专场沿用 Hydro 的 Main 类和自测输入，其他域的限制继续生效', async () => {
        const contest = { ...t, langs: ['java'] };
        await expect(startTrial(ctx, contest, user, 13)).rejects.toThrow('Java');
        expect(hydro.add).not.toHaveBeenCalled();
        const javaUser = { ...user, domain: { langs: 'java' } } as unknown as Handler;
        const started = await startTrial(ctx, contest, javaUser, 13);
        expect(started.lang).toBe('java');
        expect(hydro.add).toHaveBeenCalledWith('school', 13, 45, 'java', expect.stringContaining('public class Main'),
            true, { type: 'pretest', input: ['17 -22\n'] });
    });
    it('遵守比赛语言限制，投递失败不给成功状态', async () => {
        hydro.add.mockRejectedValueOnce(Error('internal'));
        await expect(startTrial(ctx, { ...t, langs: ['py'] }, user, 13)).rejects.toThrow('投递失败');
        expect(hydro.add.mock.calls[0][3]).toBe('py');
        expect((await trialStatus(ctx, t)).state).toBe('failed');
    });
});
