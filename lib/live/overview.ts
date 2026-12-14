/**
 * 赛况总览 for the ICPC Live overlay: the inspection screen's overview (lib/overview.ts) over the
 * live module's own data, which is the public board's (specific public verdicts, frozen runs, venue identity rule). Pure, so it is tested without Hydro.
 */
import { contestOverview, overviewVerdictStatus } from '../overview';
import { buildContestInfo, buildRuns, hiddenFromOf, verdictFor, type LiveSource } from './model';

export type LiveOverview = ReturnType<typeof contestOverview> & {
    hidden: false;
    firstSolveEnabled: boolean;
    verdicts: (ReturnType<typeof contestOverview>['verdicts'][number] & { code?: string })[];
    /** Runs after the freeze are still hidden (also after the end, until the board is unfrozen). */
    frozenRuns: number;
} | {
    hidden: true;
    title: string;
    status: 'before';
    serverTime: number;
    beginAt: number;
    endAt: number;
    lockAt: number | null;
};

export function liveOverview(source: LiveSource, info = buildContestInfo(source), runs = buildRuns(source, info)): LiveOverview {
    const beginAt = source.contest.beginAt.getTime();
    const endAt = source.contest.endAt.getTime();
    // An unfrozen board is not frozen any more, whatever the contest's freeze time.
    const lockAt = source.contest.lockAt && !source.contest.unlocked ? source.contest.lockAt.getTime() : null;
    // Before the public board may be shown, nothing about the field.
    if (source.hidden) return { hidden: true, title: source.contest.title, status: 'before', serverTime: source.now, beginAt, endAt, lockAt };
    const firstSolveIds = new Set(runs.filter(run => run.result.type === 'ICPC' && run.result.isFirstToSolveRun).map(run => run.id));
    const data = {
        ...source.data,
        teams: source.identity ? source.data.teams : source.data.teams.map(team => ({ ...team, organization: undefined })),
        contest: {
            ...source.data.contest,
            problem_id: info.problems.map(problem => problem.letter),
            balloon_color: info.problems.map(problem => ({ background_color: problem.color })),
        },
    };
    const overview = contestOverview({
        title: source.contest.title, beginAt, endAt, lockAt, now: source.now, data,
        firstSolveIds, tieBreak: source.settings.tieBreak,
    });
    const verdicts = overview.verdicts.map((item) => {
        const status = overviewVerdictStatus.get(item.key);
        return { ...item, code: status && verdictFor(status)?.shortName };
    });
    // In CCPC mode an anonymous column is a different problem for each team.
    const problemStats = overview.problemStats.slice(0, hiddenFromOf(info));
    const solvedProblems = problemStats.filter(problem => problem.solvedTeams > 0).length;
    return { ...overview, problemStats, solvedProblems, verdicts, hidden: false,
        firstSolveEnabled: info.problems.some(problem => problem.ftsMode.type !== 'hidden'),
        frozenRuns: verdicts.find(verdict => verdict.key === 'frozen')?.count ?? 0 };
}

/** The overview without its clock, to tell whether anything an audience sees has changed. */
export function overviewKey(overview: LiveOverview) {
    const { serverTime: _serverTime, ...rest } = overview;
    return JSON.stringify(rest);
}
