import { contestScore } from './points';
import { statusOf } from './submit';

type Detail = { rid?: { getTimestamp(): Date }; score?: number; status?: number };

// The problem table and the submission table share the same record dictionary.
// Keep team scores separate so they never create links to another member's run.
export function teamPoints(pids: number[], detail: Record<number, Detail> | undefined,
    row: { type: string; value: string; raw?: unknown }[], holds: Map<number, number>, visible: boolean) {
    const cells = row.filter(cell => cell.type === 'record' || cell.type === 'records');
    return pids.map((pid, index) => {
        const best = detail?.[pid];
        if (!visible || !best?.rid || typeof best.score !== 'number' || !Number.isFinite(best.score)
            || typeof best.status !== 'number' || !Number.isFinite(best.status) || statusOf(best.status, true).pending
            || +best.rid.getTimestamp() >= (holds.get(pid) ?? Infinity)) return null;
        if (cells.length !== pids.length) return null;
        const score = contestScore(cells[index]);
        // This label is injected into the rendered page. Never accept markup.
        return /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(score) && Number.isFinite(Number(score)) ? Number(score) : null;
    });
}

export function showTeamPoints(html: string, scores: (number | null)[]) {
    // ui-default renders one problem-name cell per pid, in contest order.
    // Leave unfamiliar themes alone instead of assigning a score to the wrong row.
    const cells = /<td\b[^>]*\bclass=["'][^"']*\bcol--problem-name\b[^"']*["'][^>]*>/gi;
    if (html.match(cells)?.length !== scores.length) return html;
    let index = 0;
    return html.replace(cells, cell => {
        const score = scores[index++];
        return score === null ? cell : cell + '<span class="problem__tag-item">队伍得分 <strong>' + score + '</strong></span> ';
    });
}
