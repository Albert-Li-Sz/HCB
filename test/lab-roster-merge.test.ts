import { describe, expect, it } from 'vitest';
import type { LabRosterAppliedRow, LabRosterPreviewRow } from '../lib/lab-roster';
import { checkRosterSeats, mergeLabTeams } from '../lib/lab-roster-merge';
import { LabSeatingError, type LabDraft, type LabTeam } from '../lib/lab-seating';

const row = (line: number, team: number, uid: number, fields: Partial<LabRosterPreviewRow['row']> = {}): LabRosterPreviewRow => ({
    line, uid, team, action: 'associate', row: { username: `user${uid}`, name: '', english: '', school: '', account: '', rank: '',
        area: '', seat: '', members: [], coach: '', ...fields },
});

const team = (uid: number, teamId = uid, fields: Partial<LabTeam> = {}): LabTeam => ({
    id: String(teamId), uid, team: teamId, username: `user${uid}`, name: '', english: '', school: '', area: '', seat: '', fixed: false, ...fields,
});

function draft(): LabDraft {
    return {
        areas: [{ code: 'A', name: 'North', start: 1, count: 6, reserved: ['A-05'], disabled: ['A-06'] },
            { code: 'B', name: 'South', start: 2, count: 5, reserved: [], disabled: [] }],
        teams: [team(20, -1001, { id: 'team-legacy', name: '原队名', school: '原学校', area: 'A', seat: 'A-01', fixed: true }),
            team(21, 21, { area: 'B', name: '保留分区' }), team(22, 22, { area: 'A', seat: 'A-02' })],
    };
}

const applied = (preview: LabRosterPreviewRow): LabRosterAppliedRow => ({ ...preview, status: 'applied' });

describe('lab roster and draft integration', () => {
    it('returns row-specific area, reserve, occupancy and live binding conflicts in source order', () => {
        const source = draft();
        const rows = [row(1, 30, 30, { area: 'X' }), row(2, 31, 31, { area: 'B', seat: 'A-03' }), row(3, 32, 32, { seat: 'B-01' }),
            row(4, 33, 33, { seat: 'A-05' }), row(5, 34, 34, { seat: 'A-06' }), row(6, 35, 35, { seat: 'A-02' }),
            row(7, 36, 36, { seat: 'A-03' }), row(8, 37, 37, { seat: 'A-04' }), row(9, -1001, 20, { seat: 'a-01' }),
            row(10, 22, 22, { seat: 'B-04' })];
        const checked = checkRosterSeats(source, rows, ['a-01', 'A-03']);
        expect(checked.map(item => item.line)).toEqual(rows.map(item => item.line));
        expect(checked.map(item => item.action)).toEqual(['conflict', 'conflict', 'conflict', 'conflict', 'conflict', 'conflict',
            'conflict', 'associate', 'associate', 'conflict']);
        expect(checked.map(item => item.message || '')).toEqual([
            '区域 X 不存在', '座位 A-03 与所属区域 B 不符', '座位 B-01 不存在', '座位 A-05 为备用或停用座位',
            '座位 A-06 为备用或停用座位', '座位 A-02 已由队伍 22 使用', '座位 A-03 已配机', '', '',
            '队伍已安排座位 A-02，请在排座页面改派',
        ]);
        expect(rows.every(item => item.action === 'associate')).toBe(true);
        expect(source.teams[0].seat).toBe('A-01');
    });

    it('rejects seating collisions in the same batch and an alternate login UID of a draft team', () => {
        const source = draft();
        const rows = [row(10, 31, 31, { seat: 'a-04' }), row(11, 32, 32, { seat: 'A-04' }), row(12, -1001, 40),
            row(13, -2001, 22), row(14, -3001, 57), row(15, -3001, 58), row(16, -9999, 0)];
        const checked = checkRosterSeats(source, rows, []);
        expect(checked.every(item => item.action === 'conflict')).toBe(true);
        expect(checked[0].message).toContain('第 10、11 行');
        expect(checked[2].message).toContain('其他登录账号');
        expect(checked[3].message).toContain('其他登录账号');
        expect(checked[4].message).toContain('第 14、15 行');
        expect(checked[6].message).toContain('有效登录账号');
    });

    it('preserves prior teams and assignments while filling missing profile fields during sync', () => {
        const source = draft();
        const next = mergeLabTeams(source, [team(39, -1001, { name: '外部名称', english: 'From Hydro', school: '外部学校' }),
            team(21, 21, { name: '同步队名', area: 'A' }), team(33, 33, { name: '新增' })], ['A-01']);
        expect(next.teams).toMatchObject([
            { id: 'team-legacy', uid: 20, team: -1001, username: 'user20', name: '原队名', english: 'From Hydro', school: '原学校', seat: 'A-01', fixed: true },
            { id: '21', name: '保留分区', area: 'B' }, { id: '22', seat: 'A-02' }, { id: '33', name: '新增', uid: 33, team: 33 },
        ]);
        expect(source.teams[0].english).toBe('');
        expect(source.teams).toHaveLength(3);
    });

    it('applies only explicitly supplied import fields and retains an existing fixed or bound seat', () => {
        const source = draft();
        const imported = [applied(row(1, -1001, 20, { name: '新队名', english: 'New English' })),
            applied(row(2, 21, 21, { area: 'A', seat: 'A-04' })), applied(row(3, 33, 33, { area: 'B' }))];
        const next = mergeLabTeams(source, [team(20, -1001, { name: '新队名', english: 'New English', school: 'Hydro fallback' }),
            team(21, 21, { seat: 'A-04', fixed: true }), team(33, 33, { name: '新增队名', area: 'B' })], ['A-01'], imported);
        expect(next.teams).toMatchObject([{ name: '新队名', english: 'New English', school: '原学校', seat: 'A-01', fixed: true },
            { name: '保留分区', area: 'A', seat: 'A-04', fixed: true }, { seat: 'A-02' }, { name: '新增队名', area: 'B', seat: '' }]);
    });

    it('rejects invalid enrollments, duplicate and stale cohorts without modifying the draft', () => {
        const source = draft();
        expect(() => mergeLabTeams(source, [team(-1)], [])).toThrow(LabSeatingError);
        expect(() => mergeLabTeams(source, [team(33, 0)], [])).toThrow(/有效的本场报名/);
        expect(() => mergeLabTeams(source, [team(33, 34)], [])).toThrow(/有效的本场报名/);
        expect(() => mergeLabTeams(source, [team(20, -1001), team(39, -1001)], [])).toThrow(/参赛身份重复/);
        expect(() => mergeLabTeams(source, [team(32, 32, { seat: 'A-04' }), team(33, 33, { seat: 'A-04' })], [])).toThrow(/座位 A-04 重复/);
        expect(() => mergeLabTeams(source, [team(33)], [], [{ ...applied(row(1, 33, 33)), status: 'failed' }])).toThrow(/尚未通过/);
        expect(source.teams).toHaveLength(3);
    });
});
