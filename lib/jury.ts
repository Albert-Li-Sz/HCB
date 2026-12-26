import type { Tdoc } from 'hydrooj';
import type { BoardData } from './board';

/** Hydro verdicts available for a manual decision. */
export const verdictChoices: [number, string, string][] = [
    [1, 'AC', '通过'],
    [2, 'WA', '答案错误'],
    [3, 'TLE', '超出时间限制'],
    [4, 'MLE', '超出内存限制'],
    [5, 'OLE', '输出超限'],
    [6, 'RE', '运行时错误'],
    [7, 'CE', '编译错误'],
    [8, 'SE', '系统错误'],
    [10, 'UKE', '未知错误'],
    [31, 'PE', '格式错误'],
    [30, 'IGN', '已忽略'],
];

export interface ProblemHold {
    id: string;
    /** Content revision only. No statement or test data is sent to the workstation. */
    statement?: string;
    /** Hydro problem id. */
    pid: number;
    /** Seconds from the contest start; submissions from then on are held. 0: the whole problem. */
    since: number;
    reason: string;
    by: number;
    at: number;
}

export interface JuryState {
    holds: ProblemHold[];
    revision?: number;
}

export type JuryLoader = (tdoc: Pick<Tdoc, 'domainId' | 'docId'>) => Promise<JuryState>;

export interface JuryPublication {
    revision: number;
    holdCount: number;
}

export const emptyJury = (): JuryState => ({ holds: [] });

export function activeHolds(jury: JuryState | null | undefined, pids: number[]) {
    return jury?.holds.filter(hold => pids.includes(hold.pid)) || [];
}

export function juryPublication(jury: JuryState | null | undefined, pids: number[]): JuryPublication {
    return { revision: jury?.revision ?? 0, holdCount: activeHolds(jury, pids).length };
}

export function sameJuryPublication(before: JuryPublication | undefined, after: JuryPublication) {
    return before?.revision === after.revision && before.holdCount === after.holdCount;
}

export function juryReleasePending(captured: JuryPublication | undefined, current?: JuryPublication) {
    return !!(captured?.holdCount || current?.holdCount || (current && (captured?.revision ?? 0) !== current.revision));
}

/** A hold masks public results only. Scoring and freeze boundaries use the submission clock. */
export function applyJury(data: BoardData, jury: JuryState | null | undefined, pids: number[], publicView: boolean): BoardData {
    if (!publicView || !jury?.holds.length) return data;
    const holds = activeHolds(jury, pids);
    if (!holds.length) return data;
    const heldSince = new Map<number, number>();
    for (const hold of holds) {
        const index = pids.indexOf(hold.pid);
        heldSince.set(index, Math.min(heldSince.get(index) ?? Infinity, hold.since * 1000));
    }
    return {
        ...data,
        submissions: data.submissions.map((run) => {
            const since = heldSince.get(run.problem_id);
            if (since === undefined || run.timestamp < since || run.status === 'FROZEN') return run;
            return { ...run, status: 'PENDING' };
        }),
    };
}

/** Problems with results held from the public, with the earliest held moment (milliseconds since the epoch). */
export function heldProblems(jury: JuryState | null | undefined, beginAt: number) {
    const result = new Map<number, number>();
    for (const hold of jury?.holds || []) result.set(hold.pid, Math.min(result.get(hold.pid) ?? Infinity, beginAt + hold.since * 1000));
    return result;
}

export class JuryError extends Error {
    constructor(message: string, public status = 400) { super(message); }
}

const reasonOf = (value: unknown) => {
    const reason = typeof value === 'string' ? value.trim() : '';
    if (!reason || reason.length > 200) throw new JuryError('请填写 1 至 200 字的原因');
    return reason;
};

export function readHold(input: Record<string, unknown>, pids: number[], durationSeconds: number) {
    const pid = Number(input.pid);
    if (!pids.includes(pid)) throw new JuryError('请选择本场比赛的题目');
    const since = input.since === undefined || input.since === null ? 0 : Number(input.since);
    if (!Number.isSafeInteger(since) || since < 0 || since > durationSeconds) throw new JuryError('暂缓的起点应在比赛时间内');
    return { pid, since, reason: reasonOf(input.reason) };
}

export const readReason = reasonOf;
