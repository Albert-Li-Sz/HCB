import { describe, expect, it } from 'vitest';
import { enhanceBoard } from '../lib/board';
import { compareSubmissions } from '../lib/submission-order';
import { dropAfterAccept } from '../lib/ccpc-board';
import { buildContestInfo, buildRuns, type LiveSource } from '../lib/live/model';
import { teamTrend } from '../lib/live/scoreboard';
import { contestOverview } from '../lib/overview';
import { resultBoard, type ResultsData } from '../lib/results';
import { screenData } from '../lib/screens-data';
import { defaultSettings } from '../lib/settings';
import { createContest, createSubmissions, createTeams, Rank } from './engine';
import { demoData } from './fixture';

const run = (id: string, status: string, timestamp = 600_000) => ({ submission_id: id, team_id: '8', problem_id: 0, timestamp, status });
const source = (submissions: ResultsData['data']['submissions']): ResultsData => {
    const data = demoData();
    data.submissions = submissions;
    return {
        data, settings: { ...defaultSettings, firstSolve: true }, problemIds: [101, 102, 103],
        beginAt: data.contest.start_time * 1000, endAt: data.contest.end_time * 1000,
        at: data.contest.end_time * 1000 + 1000, lockAt: null, unlocked: true, coaches: {},
    };
};

describe('submission ordering', () => {
    it('orders by time, acceptance and submission ID in that order', () => {
        const wrong = run('a', 'WRONG_ANSWER');
        const accepted = run('z', 'CORRECT');
        expect(compareSubmissions(wrong, accepted)).toBeGreaterThan(0);
        expect(compareSubmissions(accepted, wrong)).toBeLessThan(0);
        expect(compareSubmissions(wrong, { ...accepted, timestamp: 601_000 })).toBeLessThan(0);
        expect(compareSubmissions(wrong, { ...run('b', 'WRONG_ANSWER'), team_id: '2' })).toBeLessThan(0);
        expect(compareSubmissions({ ...run('b', 'ACCEPTED'), team_id: '2' }, accepted)).toBeLessThan(0);
    });

    // The former comparison gave a < b < c < a. Exercise all six input orders through scoring.
    const a = run('a', 'WRONG_ANSWER');
    const b = { ...run('b', 'CORRECT'), team_id: '2' };
    const c = run('c', 'CORRECT');
    it.each([[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]].map(
        (runs) => ({ order: runs.map((item) => item.submission_id).join(''), runs }),
    ))('keeps penalties and first solves stable for the input order $order', ({ runs }) => {
        const s = source(runs);
        const data = enhanceBoard(s.data, s.settings);
        const contest = createContest(data.contest as never);
        const engine = new Rank(contest, createTeams(data.teams), createSubmissions(data.submissions, contest)).buildRank();
        expect(engine.teams.find((team) => team.id === '8')).toMatchObject({ solvedProblemNum: 1, penalty: 600, rank: 1 });
        expect(contest.problems[0].statistics.firstSolveSubmissions.map((item) => item.id).sort()).toEqual(['b', 'c']);

        const board = resultBoard(s, 'all');
        expect(board.runs.map((item) => item.submission_id)).toEqual(['b', 'c', 'a']);
        expect(board.rows.find((row) => row.id === '8')).toMatchObject({ solved: 1, penalty: 600, rank: 1 });
        expect(board.awards.find((award) => award.id === 'first-101')?.teamIds).toEqual(['2', '8']);

        expect(dropAfterAccept(s.data).submissions.map((item) => item.submission_id).sort()).toEqual(['b', 'c']);
        const overview = contestOverview({
            title: 't', beginAt: s.beginAt, endAt: s.endAt, lockAt: null, now: s.at, data: s.data,
        });
        expect(overview.topTeams.find((team) => team.name === '陆川')).toMatchObject({ solved: 1, penaltyMinutes: 10 });
        expect(overview.problemStats[0].firstSolve?.team).toBe('周宁');

        const screen = screenData(data, null, { logoNames: {}, locked: false, firstSolve: true, unofficialFirstSolve: false });
        expect(screen.standings.find((team) => team.teamId === '8')).toMatchObject({ timeSeconds: 600, rank: 1 });
        expect(screen.firstSolves.map((item) => item.id)).toEqual(['b']);

        const live: LiveSource = {
            data,
            contest: { title: 't', beginAt: new Date(s.beginAt), endAt: new Date(s.endAt), lockAt: null, unlocked: true },
            boards: [], settings: s.settings, identity: true, logoNames: {}, now: s.at,
        };
        const info = buildContestInfo(live);
        expect(teamTrend(info, buildRuns(live, info).reverse(), '8').currentRank).toBe(1);
    });

    it('orders frozen runs by ID without exposing their hidden verdicts', () => {
        const { data } = source([c, a, b]);
        data.contest.frozen_time = data.contest.end_time - data.contest.start_time - 300;
        const screen = screenData(data, null, { logoNames: {}, locked: true, firstSolve: true, unofficialFirstSolve: false });
        expect(screen.outcomes.map((item) => [item.submission_id, item.status])).toEqual([
            ['a', 'FROZEN'], ['b', 'FROZEN'], ['c', 'FROZEN'],
        ]);
    });
});
