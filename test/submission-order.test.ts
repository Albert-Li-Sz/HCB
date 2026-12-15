import { describe, expect, it } from 'vitest';
import { compareSubmissions } from '../lib/submission-order';
import { dropAfterAccept } from '../lib/ccpc-board';
import { contestOverview } from '../lib/overview';
import { resultBoard, type ResultsData } from '../lib/results';
import { defaultSettings } from '../lib/settings';
import { demoData } from './fixture';

const run = (id: string, status: string, timestamp = 600_000) => ({ submission_id: id, team_id: '8', problem_id: 0, timestamp, status });
const source = (): ResultsData => {
    const data = demoData();
    data.submissions.push(run('wa-a', 'WRONG_ANSWER'), run('zz-ac', 'CORRECT'));
    return {
        data, settings: { ...defaultSettings, firstSolve: true }, problemIds: [101, 102, 103],
        beginAt: data.contest.start_time * 1000, endAt: data.contest.end_time * 1000,
        at: data.contest.end_time * 1000 + 1000, lockAt: null, unlocked: true, coaches: {},
    };
};

describe('submission ordering', () => {
    it('puts an accepted run before an unaccepted one in the same second, like the upstream engine', () => {
        const wrong = run('a', 'WRONG_ANSWER');
        const accepted = run('z', 'CORRECT');
        expect(compareSubmissions(wrong, accepted)).toBeGreaterThan(0);
        expect(compareSubmissions(accepted, wrong)).toBeLessThan(0);
        // Different teams at the same timestamp keep the id order.
        expect(compareSubmissions(wrong, { ...accepted, team_id: '1' })).toBeLessThan(0);
        expect(compareSubmissions(wrong, run('b', 'WRONG_ANSWER'))).toBeLessThan(0);
    });

    it('does not charge a same-second wrong run that follows the accepted run', () => {
        const data = dropAfterAccept(source().data);
        expect(data.submissions.map((item) => item.submission_id)).not.toContain('wa-a');
        expect(data.submissions.map((item) => item.submission_id)).toContain('zz-ac');
    });

    it('keeps the board, results and overview on the same penalty for a same-second WA and AC', () => {
        const s = source();
        const board = resultBoard(s, 'all');
        expect(board.rows.find((row) => row.id === '8')).toMatchObject({ solved: 1, penalty: 600 });
        const overview = contestOverview({
            title: 't', beginAt: s.beginAt, endAt: s.endAt, lockAt: null, now: s.at, data: dropAfterAccept(s.data),
        });
        expect(overview.topTeams.find((team) => team.name === '陆川')).toMatchObject({ solved: 1, penaltyMinutes: 10 });
    });
});