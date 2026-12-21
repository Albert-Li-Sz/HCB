/**
 * Contest overview for the inspection screen: headline numbers, standings and breakdowns over the
 * contest's real-time data (managers only, see overview-routes.ts). Pure, so it is tested without Hydro.
 */
import type { BoardData } from './board';
import { alphabeticId } from './submit';
import { compareSubmissions } from './submission-order';

export interface OverviewInput {
    title: string;
    beginAt: number;
    endAt: number;
    lockAt: number | null;
    /** Hydro unlocks by setting unlocked while keeping lockAt; that must not still read as frozen. */
    unlocked?: boolean;
    now: number;
    data: BoardData;
    /** The board's first-solve eligibility: starred (打星) teams count only when allowed. */
    unofficialFirstSolve?: boolean;
    /** Live has already applied its public first-solve policy, including ties and hidden slots. */
    firstSolveIds?: ReadonlySet<string>;
    /**
     * Public data while the contest runs: Hydro shows rejected runs only as REJECTED, so the
     * verdict breakdown is 通过 / 未通过 / 编译错误 / 评测中 rather than WA, TLE and so on.
     */
    masked?: boolean;
    /** The contest's ranking rule (lib/settings.ts TieBreak), as on the board. */
    tieBreak?: 'hydro' | 'icpc' | 'ccpc';
}

const unsetSchool = (name: string) => !name.trim() || name.trim() === '未填写学校';
// Same scoring as the board, resolver and screens: 20 minutes per wrong run, these runs exempt.
const PENALTY_SECONDS = 20 * 60;
const exempt = new Set(['CORRECT', 'COMPILATION_ERROR', 'PRESENTATION_ERROR', 'CANCELED']);
const pendingStatuses = new Set(['PENDING', 'FROZEN']);
const verdictGroups: [string, string, string[]][] = [
    ['ok', '通过', ['CORRECT']],
    ['wa', '答案错误', ['WRONG_ANSWER']],
    ['rejected', '未通过', ['REJECTED']],
    ['tle', '超时', ['TIME_LIMIT_EXCEEDED']],
    ['mle', '内存超限', ['MEMORY_LIMIT_EXCEEDED']],
    ['ole', '输出超限', ['OUTPUT_LIMIT_EXCEEDED']],
    ['fe', '格式错误', ['PRESENTATION_ERROR']],
    ['se', '系统错误', ['JUDGEMENT_FAILED']],
    ['ignored', '已忽略', ['IGNORED']],
    ['canceled', '已取消', ['CANCELED']],
    ['unknown', '未知错误', ['UNKNOWN_ERROR']],
    ['hk', '被 Hack', ['HACKED']],
    ['hackOk', 'Hack 成功', ['HACK_SUCCESSFUL']],
    ['hackFail', 'Hack 失败', ['HACK_UNSUCCESSFUL']],
    ['re', '运行错误', ['RUNTIME_ERROR']],
    ['ce', '编译错误', ['COMPILATION_ERROR']],
    ['frozen', '封榜', ['FROZEN']],
    ['pending', '评测中', ['PENDING']],
];
export const overviewVerdictStatus = new Map(verdictGroups.map(([key, , [status]]) => [key, status]));

// What a masked (public, running) board can still tell apart.
const maskedVerdictGroups: [string, string, string[]][] = [
    ['ok', '通过', ['CORRECT']],
    ['rejected', '未通过', ['REJECTED', 'WRONG_ANSWER', 'TIME_LIMIT_EXCEEDED', 'MEMORY_LIMIT_EXCEEDED', 'OUTPUT_LIMIT_EXCEEDED', 'RUNTIME_ERROR', 'HACKED']],
    ['ce', '编译错误', ['COMPILATION_ERROR']],
    ['pending', '评测中', ['PENDING', 'FROZEN']],
];
const TOP_TEAMS = 10;
const names = new Intl.Collator('zh-CN');
const TOP_SCHOOLS = 8;
const RECENT = 8;
const RECENT_WINDOW = 10 * 60_000;

export function contestOverview(input: OverviewInput) {
    const { data, now } = input;
    const duration = input.endAt - input.beginAt;
    const problemCount = data.contest.problem_quantity;
    const labels = (data.contest.problem_id as string[] | undefined) || [];
    const colors = (data.contest.balloon_color as { background_color?: string }[] | undefined) || [];
    const teamById = new Map(data.teams.map((team) => [team.team_id, team]));
    const unofficial = (teamId: string) => !!teamById.get(teamId)?.group.includes('unofficial');
    // Keep the last judgement for each submission, even when it is now out of bounds.
    type Run = BoardData['submissions'][number];
    const valid = (record: Run) => teamById.has(record.team_id)
        && record.timestamp >= 0 && record.timestamp < duration
        && Number.isInteger(record.problem_id) && record.problem_id >= 0 && record.problem_id < problemCount;
    // Most snapshots arrive ordered with one judgement per submission. Reuse
    // that array read-only. On a rejudge keep the original ID insertion order.
    const seen = new Set<string>();
    let submissions = data.submissions;
    for (let i = 0; i < submissions.length; i++) {
        const record = submissions[i];
        seen.add(record.submission_id);
        if (seen.size === i + 1 && valid(record) && (!i || compareSubmissions(submissions[i - 1], record) <= 0)) continue;
        const latest = new Map<string, Run>();
        for (const run of data.submissions) latest.set(run.submission_id, run);
        submissions = Array.from(latest.values()).filter(valid).sort(compareSubmissions);
        break;
    }
    const official = data.teams.filter((team) => !team.group.includes('unofficial'));
    const schoolOf = (teamId: string) => (teamById.get(teamId)?.organization || '').trim();
    const status = now < input.beginAt ? 'before' : now >= input.endAt ? 'ended'
        : input.lockAt !== null && !input.unlocked && now >= input.lockAt ? 'frozen' : 'running';
    const rate = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
    const elapsed = Math.max(0, Math.min(now, input.endAt) - input.beginAt);

    const icpc = input.tieBreak === 'icpc';
    const minutes = icpc || input.tieBreak === 'ccpc';
    const scores = new Map(data.teams.map((team) => [team.team_id, { solved: 0, penalty: 0, last: -1 }]));
    const firstSolve = new Map<number, (typeof submissions)[number]>();
    const byProblem = Array.from({ length: problemCount }, () => ({
        // Number of penalised runs, or -1 once solved. Keep counting all later submissions.
        tries: new Map<string, number>(), solvedTeams: 0, submissions: 0, accepted: 0,
    }));
    const statuses = new Map<string, number>();
    const steps = elapsed ? Math.min(60, Math.max(1, Math.ceil(elapsed / 60_000))) : 0;
    const width = steps ? elapsed / steps : 0;
    const trend = Array.from({ length: steps }, (_, index) => ({ minute: Math.round(((index + 1) * width) / 60_000), submissions: 0, accepted: 0 }));
    // Only the last eight accepted runs up to the current contest clock are displayed.
    const lastAccepted: typeof submissions = [];
    let pending = 0, recentSubmissions = 0, recentAccepted = 0;
    for (const record of submissions) {
        const { problem_id: id, team_id: team, status, timestamp } = record;
        const problem = byProblem[id];
        problem.submissions++;
        statuses.set(status, (statuses.get(status) ?? 0) + 1);
        const correct = status === 'CORRECT';
        if (timestamp <= elapsed) {
            if (timestamp >= elapsed - RECENT_WINDOW) {
                recentSubmissions++;
                if (correct) recentAccepted++;
            }
            if (steps) {
                const point = trend[Math.min(steps - 1, Math.floor(timestamp / width))];
                point.submissions++;
                if (correct) point.accepted++;
            }
            if (correct) {
                if (lastAccepted.length === RECENT) lastAccepted.shift();
                lastAccepted.push(record);
            }
        }
        if (correct) {
            problem.accepted++;
            if (!firstSolve.has(id) && (input.firstSolveIds ? input.firstSolveIds.has(record.submission_id)
                : !unofficial(team) || input.unofficialFirstSolve)) firstSolve.set(id, record);
        }
        const waiting = pendingStatuses.has(status);
        if (waiting) pending++;
        const tries = problem.tries.get(team) ?? 0;
        if (tries < 0) continue;
        if (!correct) {
            problem.tries.set(team, tries + Number(!waiting && !exempt.has(status)));
            continue;
        }
        problem.tries.set(team, -1);
        problem.solvedTeams++;
        const score = scores.get(team)!;
        score.solved++;
        // Hydro sums whole seconds. ICPC and CCPC sum whole minutes.
        score.penalty += (minutes ? Math.floor(timestamp / 60_000) * 60 : Math.floor(timestamp / 1000)) + tries * PENALTY_SECONDS;
        score.last = Math.max(score.last, Math.floor(timestamp / 60_000));
    }
    const order = (a: { solved: number; penalty: number; last: number }, b: typeof a) => b.solved - a.solved || a.penalty - b.penalty
        || (icpc ? a.last - b.last : 0);
    // Official standings: teams the rule cannot separate share a rank, ties listed by name.
    const ranked = official.map((team) => ({ team, ...scores.get(team.team_id)! }))
        .sort((a, b) => order(a, b) || names.compare(a.team.name, b.team.name));
    const rankOf = new Map<string, number>();
    ranked.forEach((row, index) => {
        const previous = ranked[index - 1];
        const same = previous && order(previous, row) === 0;
        rankOf.set(row.team.team_id, same ? rankOf.get(previous.team.team_id)! : index + 1);
    });
    const topTeams = ranked.slice(0, TOP_TEAMS).map((row) => ({
        rank: rankOf.get(row.team.team_id)!, name: row.team.name, school: schoolOf(row.team.team_id),
        solved: row.solved, penaltyMinutes: Math.floor(row.penalty / 60),
    }));

    const problems = byProblem.map((problem, index) => {
        const first = firstSolve.get(index);
        return {
            label: labels[index] ?? alphabeticId(index),
            color: colors[index]?.background_color || null,
            solvedTeams: problem.solvedTeams,
            attemptedTeams: problem.tries.size,
            submissions: problem.submissions,
            accepted: problem.accepted,
            firstSolve: first ? { minute: Math.floor(first.timestamp / 60_000), team: teamById.get(first.team_id)!.name, school: schoolOf(first.team_id) } : null,
        };
    });

    // Schools: teams, teams with a solve, problems solved in all and the best official rank.
    const schoolRows = new Map<string, { name: string; teams: number; solvedTeams: number; solved: number; bestRank: number | null }>();
    for (const team of data.teams) {
        const name = schoolOf(team.team_id);
        if (unsetSchool(name)) continue;
        const row = schoolRows.get(name) || { name, teams: 0, solvedTeams: 0, solved: 0, bestRank: null };
        schoolRows.set(name, row);
        const score = scores.get(team.team_id)!;
        row.teams++;
        row.solved += score.solved;
        if (score.solved) row.solvedTeams++;
        const rank = rankOf.get(team.team_id);
        if (rank !== undefined && score.solved && (row.bestRank === null || rank < row.bestRank)) row.bestRank = rank;
    }
    const schoolList = [...schoolRows.values()].sort((a, b) => (a.bestRank ?? Infinity) - (b.bestRank ?? Infinity)
        || b.solved - a.solved || b.teams - a.teams || names.compare(a.name, b.name));

    // How many teams solved 0, 1, … problems.
    const histogram = Array.from({ length: problemCount + 1 }, (_, solved) => ({ solved, teams: 0 }));
    for (const score of scores.values()) histogram[score.solved].teams++;

    const groups = input.masked ? maskedVerdictGroups : verdictGroups;
    const verdicts = groups.map(([key, label, codes]) => ({
        key, label, count: codes.reduce((sum, code) => sum + (statuses.get(code) ?? 0), 0),
    }));
    verdicts.splice(verdicts.length - 1, 0, {
        key: 'other', label: '其他',
        count: submissions.length - verdicts.reduce((sum, row) => sum + row.count, 0),
    });

    const accepted = statuses.get('CORRECT') ?? 0;
    const recentAccepts = lastAccepted.reverse().map((record) => ({
        minute: Math.floor(record.timestamp / 60_000), team: teamById.get(record.team_id)!.name, school: schoolOf(record.team_id),
        problem: problems[record.problem_id].label, color: problems[record.problem_id].color,
        firstSolve: input.firstSolveIds?.has(record.submission_id) ?? (firstSolve.get(record.problem_id) === record), unofficial: unofficial(record.team_id),
    }));
    // Cumulative submissions and accepted runs, in up to 60 steps over the elapsed contest time.
    for (let index = 1; index < trend.length; index++) {
        trend[index].submissions += trend[index - 1].submissions;
        trend[index].accepted += trend[index - 1].accepted;
    }
    const solvedTeams = [...scores.values()].filter((score) => score.solved).length;
    const totalSolved = [...scores.values()].reduce((sum, score) => sum + score.solved, 0);

    return {
        title: input.title,
        status,
        serverTime: now,
        beginAt: input.beginAt,
        endAt: input.endAt,
        lockAt: input.unlocked ? null : input.lockAt,
        teams: data.teams.length,
        officialTeams: official.length,
        unofficialTeams: data.teams.length - official.length,
        schools: schoolRows.size,
        problems: problemCount,
        solvedProblems: problems.filter((problem) => problem.solvedTeams).length,
        submissions: submissions.length,
        accepted,
        pending,
        /** Percent, one decimal. */
        acceptRate: rate(accepted, submissions.length),
        solvedTeams,
        solvedTeamsRate: rate(solvedTeams, data.teams.length),
        /** Problems solved per team, one decimal. */
        averageSolved: data.teams.length ? Math.round((totalSolved / data.teams.length) * 10) / 10 : 0,
        /** The last ten minutes of contest time. */
        recentSubmissions, recentAccepted,
        topTeams,
        problemStats: problems,
        schoolStats: schoolList.slice(0, TOP_SCHOOLS),
        histogram,
        verdicts,
        recentAccepts,
        trend,
    };
}

export type ContestOverview = ReturnType<typeof contestOverview>;
