import type { BoardData } from './board';

/** Public scoring input. Never attach administrative notes to a contest or a participant. */
export interface Qualification {
    revision: number;
    excluded: ReadonlySet<string>;
}
export type Qualifications = (contest: { domainId: string; docId: unknown }) => Promise<Qualification>;
export const eligible: Qualification = { revision: 0, excluded: new Set() };

export function scoreData(data: BoardData, { excluded }: Qualification, showDQ = false): BoardData {
    if (!excluded.size) return data;
    return {
        ...data,
        teams: showDQ ? data.teams.map(team => excluded.has(team.team_id) ? { ...team, dq: true } : team)
            : data.teams.filter(team => !excluded.has(team.team_id)),
        submissions: data.submissions.filter(run => !excluded.has(run.team_id)),
    };
}

/** Keep mutable feeds in a different namespace after each ruling. Never replay old NDJSON. */
export function feedKey(key: string, revision = 0) {
    return revision ? `${key}/dq/${revision}` : key;
}

export function qualificationChange(action: string, reason: unknown) {
    if (action === 'restore') return { restore: true, reason: '' };
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (action !== 'disqualify' || !text || text.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return null;
    return { restore: false, reason: text };
}

// Hydro's legacy Ghost exporter writes local sequence numbers, not team IDs.
// Generate both tables from one qualified snapshot. Filtering by name or by
// the order of a second MongoDB query can remove a different team.
export function ghostStandings(original: string, data: BoardData) {
    const codes: Record<string, string> = {
        CORRECT: 'OK', WRONG_ANSWER: 'WA', COMPILATION_ERROR: 'CE', TIME_LIMIT_EXCEEDED: 'TL', RUNTIME_ERROR: 'RT',
    };
    const escape = (text: string) => text.replace(/[\r\n",]/g, '');
    const teams = new Map(data.teams.map((team, index) => [team.team_id, index + 1]));
    const attempts = new Map<string, number>();
    const problems = original.split('\n').filter(line => line.startsWith('@p '));
    const submissions: string[] = [];
    for (const run of data.submissions) {
        const team = teams.get(run.team_id);
        const problem = problems[run.problem_id]?.slice(3).split(',')[0];
        if (!team || !problem) continue;
        const key = `${team},${problem}`;
        const attempt = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, attempt);
        submissions.push(`@s ${key},${attempt},${Math.floor(run.timestamp / 1000)},${codes[run.status] || 'RJ'}`);
    }
    return [
        `@contest "${escape(data.contest.contest_name)}"`,
        `@contlen ${Math.floor((data.contest.end_time - data.contest.start_time) / 60)}`,
        `@problems ${problems.length}`, `@teams ${teams.size}`, `@submissions ${submissions.length}`,
        ...problems,
        ...data.teams.map((team, i) => `@t ${i + 1},0,1,"${team.group.includes('unofficial') ? '*' : ''}${escape(team.organization || 'Unknown School')}-${escape(team.name)}"`),
        ...submissions,
    ].join('\n');
}

type Cell = { type: string; value: string; raw?: unknown; style?: string; score?: number };

/** Hydro's native HTML + CSV use precomputed ranks (0 is an exhibition team). */
export function nativeRanks(rows: Cell[][], { excluded }: Qualification) {
    if (!rows.length) return;
    // IOI uses Hydro's own score columns, ties and subtask aggregation. It has
    // no ACM time column or penalty, and 100 may only be a weighted partial score.
    const points = rows[0].some(cell => cell.type === 'total_score');
    const visible: Cell[][] = [];
    const tail: Cell[][] = [];
    const first = new Map<number, number>();
    let rank = 0;
    let count = 0;
    let previous = '';
    for (const row of rows.slice(1)) {
        const uid = row.find(cell => cell.type === 'user')?.raw;
        if (excluded.has(String(uid))) {
            row[0].value = 'DQ';
            const from = row.findIndex(cell => cell.type === (points ? 'total_score' : 'time'));
            for (let i = from; i >= 0 && i < row.length; i++) {
                // Drop the record id, the strict IOI subtask hover and any
                // post-contest practice comparison together with the value.
                row[i] = { type: row[i].type === 'records' ? 'record' : row[i].type, value: '—' };
            }
            tail.push(row);
            continue;
        }
        const original = row[0].value;
        if (Number(original) > 0) {
            count++;
            if (previous !== original) rank = count;
            previous = original;
            row[0].value = String(rank);
        }
        visible.push(row);
        if (points) continue;
        row.forEach((cell, i) => {
            if (cell.type !== 'record' || cell.score !== 100) return;
            const time = parseInt(String(cell.raw).slice(0, 8), 16);
            if (Number.isFinite(time)) first.set(i, Math.min(first.get(i) ?? Infinity, time));
        });
    }
    if (!points) {
        for (const row of visible) row.forEach((cell, i) => {
            if (cell.type !== 'record' || cell.score !== 100) return;
            cell.style = first.get(i) === parseInt(String(cell.raw).slice(0, 8), 16)
                ? 'background-color: rgb(217, 240, 199);' : undefined;
        });
    }
    rows.length = 1;
    for (const row of visible) rows.push(row);
    for (const row of tail) rows.push(row);
}
