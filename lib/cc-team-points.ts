import { statusOf } from './submit';

type Detail = { rid?: { getTimestamp(): Date }; score?: number; status?: number };

// The problem table and the submission table share the same record dictionary.
// Keep team scores separate so they never create links to another member's run.
export function teamPoints(pids: number[], detail: Record<number, Detail> | undefined,
    weights: Record<number, number> | undefined, holds: Map<number, number>, visible: boolean) {
    return pids.map(pid => {
        const best = detail?.[pid];
        if (!visible || !best?.rid || typeof best.score !== 'number' || !Number.isFinite(best.score)
            || typeof best.status !== 'number' || !Number.isFinite(best.status) || statusOf(best.status, true).pending
            || +best.rid.getTimestamp() >= (holds.get(pid) ?? Infinity)) return null;
        return best.score * ((weights?.[pid] || 100) / 100);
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
