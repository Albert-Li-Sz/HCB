import { describe, expect, it } from 'vitest';
import { showTeamPoints, teamPoints } from '../lib/cc-team-points';

describe('CC IOI team points', () => {
    const rid = { getTimestamp: () => new Date(5000), toString: () => 'another-member' };
    const detail = { 7: { rid, score: 70, status: 2 }, 8: { rid, score: 0, status: 2 } };
    const weights = { 7: 125 };
    const cell = '<td class="col--problem col--problem-name">A</td>';
    it('shows weighted team scores without linking to a teammate or changing personal records', () => {
        const scores = teamPoints([7, 8], detail, weights, new Map(), true);
        expect(scores).toEqual([87.5, 0]);
        const own = '<a href="/record/mine">30</a>';
        const html = showTeamPoints(cell + cell + own, scores);
        expect(html).toContain('队伍得分 <strong>87.5</strong>');
        expect(html).toContain('队伍得分 <strong>0</strong>');
        expect(html).toContain(own);
        expect(html).not.toContain(String(rid));
        expect(showTeamPoints(cell, scores)).toBe(cell);
    });
    it('honors Hydro visibility, held results and pending submissions', () => {
        expect(teamPoints([7], detail, weights, new Map(), false)).toEqual([null]);
        expect(teamPoints([7], detail, weights, new Map([[7, 5000]]), true)).toEqual([null]);
        expect(teamPoints([7], { 7: { ...detail[7], status: 20 } }, weights, new Map(), true)).toEqual([null]);
        expect(showTeamPoints(cell, [null])).toBe(cell);
    });
});
