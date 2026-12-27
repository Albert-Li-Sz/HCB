import { describe, expect, it } from 'vitest';
import { showTeamPoints, teamPoints } from '../lib/cc-team-points';

describe('CC IOI team points', () => {
    const rid = { getTimestamp: () => new Date(5000), toString: () => 'another-member' };
    const detail = { 7: { rid, score: 70, status: 2 }, 8: { rid, score: 0, status: 2 } };
    const row = [{ type: 'record', value: '87.5' }, { type: 'record', value: '0' }];
    const cell = '<td class="col--problem col--problem-name">A</td>';
    it('shows weighted team scores without linking to a teammate or changing personal records', () => {
        const scores = teamPoints([7, 8], detail, row, new Map(), true);
        expect(scores).toEqual([87.5, 0]);
        const own = '<a href="/record/mine">30</a>';
        const html = showTeamPoints(cell + cell + own, scores);
        expect(html).toContain('队伍得分 <strong>87.5</strong>');
        expect(html).toContain('队伍得分 <strong>0</strong>');
        expect(html).toContain(own);
        expect(html).not.toContain(String(rid));
        expect(showTeamPoints(cell, scores)).toBe(cell);
    });
    it('uses the native weighted cell without recomputing the score or inserting arbitrary HTML', () => {
        const scores = (value: string) => teamPoints([7], detail, [{ type: 'record', value }], new Map(), true);
        expect(scores('36.300000000000004')).toEqual([36.3]);
        expect(scores('<script>')).toEqual([null]);
        expect(scores('-')).toEqual([null]);
    });
    it('honors Hydro visibility, held results and pending submissions', () => {
        expect(teamPoints([7], detail, row.slice(0, 1), new Map(), false)).toEqual([null]);
        expect(teamPoints([7], detail, row.slice(0, 1), new Map([[7, 5000]]), true)).toEqual([null]);
        expect(teamPoints([7], { 7: { ...detail[7], status: 20 } }, row.slice(0, 1), new Map(), true)).toEqual([null]);
        expect(showTeamPoints(cell, [null])).toBe(cell);
    });
});
