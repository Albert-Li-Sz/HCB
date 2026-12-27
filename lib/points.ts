type Column = { type: string; value: string; raw?: unknown };
type Name = { uname: string; displayName?: string };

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
        const scores = problems.map(({ index }) => {
            const cell = row[index];
            // Hydro can show a later practice result beside the contest result.
            // Only display the contest result, including its pending count.
            if (cell?.type === 'records' && Array.isArray(cell.raw)) return String(cell.raw[0]?.value ?? '-');
            if (cell?.type !== 'record') return '-';
            return String(cell.value).replace(/<span\b[^>]*>\+(\d+)<\/span>/gi, ' +$1');
        });
        return [{ rank: rank === '0' ? '*' : rank, name, total, scores, own: user.raw === team }];
    });
    return { problems: problems.map(p => p.label), standings };
}
