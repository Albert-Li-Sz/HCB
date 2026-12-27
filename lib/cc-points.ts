import { isPointsRule } from './contest-sites';
import { statusOf } from './submit';

// A history row is one submission. Never substitute a strict IOI cumulative
// subtask total here, and never expose points when the verdict is withheld.
export function ccVerdict(rule: string, record: { status: number; score?: number }, visible: boolean) {
    const verdict = statusOf(record.status, visible);
    if (!visible || !isPointsRule(rule) || verdict.pending || !Number.isFinite(record.score)) return verdict;
    return { ...verdict, score: record.score, text: record.score + ' 分 · ' + verdict.text };
}
