import { describe, expect, it } from 'vitest';
import { eligible, feedKey, ghostStandings, nativeRanks, qualificationChange, scoreData } from '../lib/qualification';
import { buildObjects } from '../lib/ccs/model';
import { qualifyCcs } from '../lib/ccs/source';
import { tokenPrefix } from '../lib/ccs/events';
import { enhanceBoard, medalPool } from '../lib/board';
import { defaultSettings } from '../lib/settings';
import { createContest, createSubmissions, createTeams, Rank } from './engine';
import { ccsFixture } from './ccs-fixture';
import { demoData } from './fixture';

const dq = { revision: 1, excluded: new Set(['1', '4']) };

describe('取消参赛资格', () => {
    it('rejects missing reasons and unknown operations', () => {
        for (const text of [null, undefined, '   ', '\n', 'a'.repeat(501), {}]) expect(qualificationChange('disqualify', text)).toBeNull();
        expect(qualificationChange('remove', 'test')).toBeNull();
        expect(qualificationChange('disqualify', ' 测试 ')).toEqual({ restore: false, reason: '测试' });
        expect(qualificationChange('restore', '')?.restore).toBe(true);
    });

    it('ranks both ordinary and starred DQs last on the pinned engine and transfers first solves', () => {
        const original = demoData();
        const count = original.submissions.length;
        const displayed = scoreData(original, dq, true);
        const valid = scoreData(original, dq);
        const settings = { ...defaultSettings, firstSolve: true, manualBoards: [
            { id: 'demo', name: '分榜', teamIds: ['1', '3', '4'] },
        ] };
        const board = enhanceBoard(displayed, settings);
        const reference = enhanceBoard(valid, settings);
        const rank = (data: typeof board, group: string) => {
            const contest = createContest(data.contest as never);
            const r = new Rank(contest, createTeams(data.teams), createSubmissions(data.submissions, contest));
            r.options.setGroup(group);
            r.buildRank();
            return r;
        };
        for (const group of ['all', 'manual-demo']) {
            const shown = rank(board, group);
            const proper = rank(reference, group);
            expect(shown.teams.slice(-2).map(t => t.id).sort()).toEqual(['1', '4']);
            expect(shown.teams.slice(-2).map(t => String(t.rank))).toEqual(['DQ', 'DQ']);
            expect(shown.teams.slice(-2).every(t => !t.awards.length && !t.solvedProblemNum)).toBe(true);
            expect(shown.teams.slice(0, -2).map(t => [t.id, t.rank, t.awards])).toEqual(proper.teams.map(t => [t.id, t.rank, t.awards]));
            expect(shown.teams[0].id).toBe('3');
            expect(shown.teams[0].rank).toBe(1);
            expect(shown.teams[0].problemStatistics[0].isFirstSolved).toBe(true);
        }
        expect(displayed.submissions).toEqual(valid.submissions);
        expect(medalPool(displayed, ['1', '3', '4'])).toMatchObject({ registered: 1, solved: 1 });
        expect(scoreData(original, eligible)).toBe(original);
        expect(original.submissions).toHaveLength(count);
        expect(original.teams.some(t => t.dq)).toBe(false);
    });

    it('reindexes Ghost teams and attempts from IDs even when two teams share a name', () => {
        const data = demoData();
        const pair = data.teams.slice(0, 2);
        const kept = pair[1].team_id;
        const raw = {
            ...data, teams: pair.map(team => ({ ...team, name: '同名队' })),
            submissions: [pair[0].team_id, kept, kept].map((team_id, i) => ({
                submission_id: String(i), team_id, problem_id: 0, timestamp: i * 1000, status: i === 2 ? 'CORRECT' : 'WRONG_ANSWER',
            })),
        };
        const ghost = ghostStandings('@p A,Demo,20,0\n@t 2,0,1,"old"', scoreData(raw, { revision: 1, excluded: new Set([pair[0].team_id]) }));
        expect(ghost).toContain('@teams 1\n@submissions 2');
        expect(ghost.split('\n').filter(line => line.startsWith('@s '))).toEqual(['@s 1,A,1,1,WA', '@s 1,A,2,2,OK']);
        expect(ghost).not.toContain('old');
    });

    it('keeps ties and unranked rows in native Hydro exports without gaps', () => {
        const rows = [['head', ''], ['1', '1'], ['2', '2'], ['0', '7'], ['2', '3'], ['4', '4'], ['5', '5']]
            .map(([value, uid]) => [{ type: 'rank', value }, { type: 'user', value: uid, raw: uid }, { type: 'time', value: '1' }]);
        nativeRanks(rows, dq);
        expect(rows.slice(1).map(r => r[0].value)).toEqual(['1', '0', '1', '3', 'DQ', 'DQ']);
        expect(rows.at(-1)![2].value).toBe('—');
    });

    it('can fully exclude an empty field without inventing a winner', () => {
        const input = ccsFixture();
        const everyone = new Set(input.full.teams.map(t => t.team_id));
        const source = qualifyCcs(input, { revision: 9, excluded: everyone });
        for (const view of ['public', 'full'] as const) {
            const objects = buildObjects(source, view);
            expect(objects.teams).toEqual([]);
            expect(objects.submissions).toEqual([]);
            expect(objects.awards.flatMap(award => award.team_ids || [])).toEqual([]);
        }
    });

    it('filters records, team members and awards even on frozen CCS input and rotates resume tokens', () => {
        const original = ccsFixture();
        original.teamOfUser.set(922, 1);
        original.persons.push({ role: 'contestant', uid: 922, teamUid: 1, name: 'DQ member' });
        const projected = qualifyCcs(original, dq);
        for (const view of ['public', 'full', 'team-1'] as const) {
            const objects = buildObjects(projected, view);
            expect(objects.teams.some(t => dq.excluded.has(t.id))).toBe(false);
            expect(objects.submissions.some(t => dq.excluded.has(t.team_id ?? ''))).toBe(false);
            expect(objects.awards.some(a => a.team_ids?.some(id => dq.excluded.has(id)))).toBe(false);
            expect(JSON.stringify(objects)).not.toContain('DQ member');
        }
        expect(projected.records.length).toBeLessThan(original.records.length);
        expect(qualifyCcs(original, { ...eligible, revision: 2 }).records).toEqual(original.records);
        expect(new Set([0, 1, 2].map(rev => tokenPrefix(feedKey('system/c', rev), 'public', false))).size).toBe(3);
    });
});
