import { pointsTable } from './points';
import { resultsCsv } from './results';

/** A restricted view of Hydro's own ranks, including ties and unranked teams. */
export function pointsReport(table: ReturnType<typeof pointsTable>) {
    return {
        labels: table.problems,
        rows: table.standings.map(({ rank, name, total, scores }) => ({ rank, name, score: total, points: scores })),
    };
}

// Export numeric cells when they round-trip exactly. Never reinterpret a name,
// a pending indicator, or custom text from a Hydro scoreboard hook as a formula.
function value(text: string) {
    if (text === '-') return null;
    const number = Number(text);
    return Number.isFinite(number) && String(number) === text ? number : text;
}

export function pointsCsv(report: ReturnType<typeof pointsReport>) {
    return resultsCsv([
        ['名次', '队伍 / 选手', '总分', ...report.labels],
        ...report.rows.map(row => [value(row.rank), row.name, value(row.score), ...row.points.map(value)]),
    ]);
}
