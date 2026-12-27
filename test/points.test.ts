import { describe, expect, it } from 'vitest';
import { pointsTable } from '../lib/points';
import { pointsCsv, pointsReport } from '../lib/points-report';

const sample = () => pointsTable([
    [{ type: 'rank', value: '#' }, { type: 'user', value: 'User' },
        { type: 'total_score', value: 'Total' }, { type: 'problem', value: 'A' }, { type: 'problem', value: 'B' }],
    [{ type: 'rank', value: '1' }, { type: 'user', value: 'team', raw: -1001 },
        { type: 'total_score', value: '87.5' }, { type: 'record', value: '87.5', raw: 'first-rid' },
        { type: 'records', value: '', raw: [{ value: '-' }, { value: '100', raw: 'private-practice-rid' }] }],
    [{ type: 'rank', value: '1' }, { type: 'user', value: 'Alice', raw: 12 },
        { type: 'total_score', value: '87.5' }, { type: 'record', value: '7.5' },
        { type: 'record', value: '80<span style="color:orange">+2</span>' }],
    [{ type: 'rank', value: '0' }, { type: 'user', value: 'Bob', raw: 13 },
        { type: 'total_score', value: '0' }, { type: 'record', value: '-' }, { type: 'record', value: '0' }],
], {
    [-1001]: { uname: 'team', displayName: '=1+1,"星河队"' },
    12: { uname: 'Alice', displayName: 'Private identity' },
    13: { uname: 'Bob' },
}, -1001);

describe('Hydro IOI score reports', () => {
    it('keeps Hydro ranks, weighted totals, pending counts and only in-contest attempts', () => {
        expect(pointsReport(sample())).toEqual({
            labels: ['A', 'B'],
            rows: [
                { rank: '1', name: '=1+1,"星河队"', score: '87.5', points: ['87.5', '-'] },
                { rank: '1', name: 'Alice', score: '87.5', points: ['7.5', '80 +2'] },
                { rank: '*', name: 'Bob', score: '0', points: ['-', '0'] },
            ],
        });
    });
    it('handles formula-like team names, quotes, scores and missing cells in UTF-8 CSV', () => {
        const csv = pointsCsv(pointsReport(sample()));
        expect(csv).toBe([
            '\uFEFF"名次","队伍 / 选手","总分","A","B"',
            '1,"\'=1+1,""星河队""",87.5,87.5,',
            '1,"Alice",87.5,7.5,"80 +2"',
            '"*","Bob",0,,0',
            '',
        ].join('\r\n'));
        expect(csv).not.toMatch(/private|first-rid|<span/i);
    });
    it('cleans weighted score noise without changing Hydro rankings, pending counts or precise scores', () => {
        const raw = String(33 * (110 / 100));
        const { standings } = pointsTable([
            [{ type: 'problem', value: 'A' }, { type: 'problem', value: 'B' }, { type: 'problem', value: 'C' }],
            [{ type: 'record', value: raw + '<span>+2</span>' }, { type: 'records', value: '', raw: [{ value: raw }] },
                { type: 'record', value: '35.12345678901234' }, { type: 'user', value: 'x', raw: 1 },
                { type: 'rank', value: '3' }, { type: 'total_score', value: raw }],
        ], {});
        expect(standings[0]).toMatchObject({ rank: '3', total: '36.3', scores: ['36.3 +2', '36.3', '35.12345678901234'] });
    });
    it('retains the column headings before anyone has submitted', () => {
        const report = pointsReport(pointsTable([[{ type: 'problem', value: 'A' }]], {}));
        expect(report.rows).toEqual([]);
        expect(pointsCsv(report)).toEqual('\uFEFF"名次","队伍 / 选手","总分","A"\r\n');
    });
});
