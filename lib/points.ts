type Column = { type: string; value: string; raw?: unknown };
type Name = { uname: string; displayName?: string };

// Hydro may stringify a weighted score as 36.300000000000004. Only
// collapse floating-point noise near a short decimal. Keep hook-provided
// text, explicit trailing zeros and high-precision results intact.
export function formatHydroScore(value: string) {
    if (!/^-?\d+\.\d+$/.test(value)) return value;
    const score = Number(value);
    if (!Number.isFinite(score) || String(score) !== value) return value;
    const compact = Number(score.toPrecision(12));
    return Math.abs(compact - score) <= Math.abs(score) * Number.EPSILON * 2 ? String(compact) : value;
}

export function contestScore(cell?: Column) {
    // The second entry is post-contest practice.
    if (cell?.type === 'records' && Array.isArray(cell.raw)) return formatHydroScore(String(cell.raw[0]?.value ?? '-'));
    if (cell?.type !== 'record') return '-';
    const pending = /<span\b[^>]*>\+(\d+)<\/span>$/i.exec(cell.value);
    return pending ? formatHydroScore(cell.value.slice(0, pending.index)) + ' +' + pending[1] : formatHydroScore(String(cell.value));
}

// Hydro has already applied the rule, weights, ties and any freeze. Never
// serialize its internal rows, record ids or user dictionary to Web, Desktop or CC.
export function pointsTable(rows: Column[][], users: Record<number, Name>, team?: number) {
    const header = rows[0] ?? [];
    const problems = header.flatMap((cell, index) => cell.type === 'problem' ? [{ index, label: cell.value }] : []);
    const standings = rows.slice(1).flatMap(row => {
        const user = row.find(c => c.type === 'user');
        const rank = row.find(c => c.type === 'rank')?.value;
        const total = row.find(c => c.type === 'total_score')?.value;
        if (!user || typeof user.raw !== 'number' || rank === undefined || total === undefined) return [];
        const account = users[user.raw];
        const name = (user.raw < 0 && account?.displayName) || account?.uname || user.value;
        const scores = problems.map(({ index }) => contestScore(row[index]));
        return [{ rank: rank === '0' ? '*' : rank, name, total: formatHydroScore(total), scores, own: user.raw === team }];
    });
    return { problems: problems.map(p => p.label), standings };
}
