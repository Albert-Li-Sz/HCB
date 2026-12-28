import { describe, expect, it } from 'vitest';
import { areaSeats, arrangeDraft, LabSeatingError, labSeat, validateDraft, type LabArea, type LabTeam } from '../lib/lab-seating';

const area = (code: string, count: number, fields: Partial<LabArea> = {}): LabArea => ({
    code, name: `机房 ${code}`, start: 1, count, reserved: [], disabled: [], ...fields,
});

const team = (id: string, fields: Partial<LabTeam> = {}): LabTeam => ({
    id, uid: 0, team: 0, username: '', name: `队伍 ${id}`, english: `Team ${id}`, school: '', area: '', seat: '', fixed: false, ...fields,
});

function failure(operation: () => unknown) {
    try { operation(); }
    catch (error) {
        expect(error).toBeInstanceOf(LabSeatingError);
        return error;
    }
    throw new Error('Expected a seating conflict');
}

describe('seat labels and draft validation', () => {
    it('requires a complete label and generates canonical serials across two and three digits', () => {
        expect(labSeat(' lab2-01 ')).toBe('LAB2-01');
        expect(labSeat(' a1 ')).toBe('A-01');
        expect(labSeat('AA20')).toBe('AA-20');
        expect(labSeat('23-15')).toBe('23-15');
        expect(labSeat('A-100')).toBe('A-100');
        for (const label of ['01', 'A01', 'A-', 'A-1', 'A-00', 'A-001', 'A-010', 'A- 01', 'A--01', 'AＡ-01',
            'A-9007199254740992', 'A-01\nB-01', 101, null]) expect(() => labSeat(label)).toThrow(/完整座位号/);
        expect(areaSeats(area('se2', 4, { start: 98, reserved: ['SE2-99'], disabled: ['SE2-100'] })))
            .toEqual(['SE2-98', 'SE2-99', 'SE2-100', 'SE2-101']);
        expect(() => areaSeats(area('A', 2, { start: Number.MAX_SAFE_INTEGER }))).toThrow(/起始序号/);
    });

    it('normalizes a fresh draft and keeps credential fields out of the result', () => {
        const input = {
            areas: [{ code: 'a1', name: ' 机房 ', count: 3, reserved: ['a1-03'] }],
            teams: [{ id: 'r1', uid: 20, team: -23, seat: 'a1-01', fixed: true, password: 'unused' },
                { id: 'r2', uid: -24, team: -24, area: 'a1', seat: ' ' }, { id: 'r3' }],
            token: 'unused',
        };
        const draft = validateDraft(input);
        expect(draft).toEqual({
            areas: [area('A1', 3, { name: '机房', reserved: ['A1-03'] })],
            teams: [team('r1', { uid: 20, team: -23, name: '', english: '', area: 'A1', seat: 'A1-01', fixed: true }),
                team('r2', { uid: -24, team: -24, name: '', english: '', area: 'A1' }), team('r3', { name: '', english: '' })],
        });
        expect(validateDraft(draft)).toEqual(draft);
        expect(input.areas[0].reserved).toEqual(['a1-03']);
    });

    it('rejects invalid or duplicate areas, reservations, teams, accounts and seat assignments', () => {
        const areas = [area('A', 3, { reserved: ['A-03'] }), area('B', 1, { disabled: ['B-01'] })];
        const assigned = team('one', { uid: 12, team: -42, username: 'One', seat: 'a-01', area: 'A' });
        const cases = [
            [{ areas: [area('A', 1), area('a', 1)], teams: [] }, /区域编号 A 重复/],
            [{ areas: [area('A', 2, { reserved: ['A-03'] })], teams: [] }, /不在区域/],
            [{ areas: [area('A', 2, { reserved: ['A-01', 'a-01'] })], teams: [] }, /备用座位有重复/],
            [{ areas: [area('A', 2, { reserved: ['A-01'], disabled: ['a-01'] })], teams: [] }, /同时标记/],
            [{ areas, teams: [assigned, team('one')] }, /队伍编号.*重复/],
            [{ areas, teams: [assigned, team('two', { uid: 12 })] }, /账号 UID.*重复/],
            [{ areas, teams: [assigned, team('two', { team: -42 })] }, /参赛 UID.*重复/],
            [{ areas, teams: [assigned, team('two', { username: ' one ' })] }, /参赛账号.*重复/],
            [{ areas, teams: [assigned, team('two', { seat: 'A-01' })] }, /A-01 重复.*one.*two/],
            [{ areas, teams: [team('two', { area: 'B', seat: 'A-02' })] }, /区域 B 不符/],
            [{ areas, teams: [team('two', { area: 'C' })] }, /区域 C 不存在/],
            [{ areas, teams: [team('two', { seat: 'A-04' })] }, /座位 A-04 不存在/],
            [{ areas, teams: [team('two', { seat: 'A-03' })] }, /备用或停用/],
            [{ areas, teams: [team('two', { seat: 'B-01' })] }, /备用或停用/],
            [{ areas, teams: [team('two', { fixed: true })] }, /尚未排座/],
            [{ areas, teams: [team('two', { uid: Infinity })] }, /账号 UID/],
        ] as const;
        for (const [draft, message] of cases) expect(() => validateDraft(draft)).toThrow(message);
    });
});

describe('manual seating and assignment to an area', () => {
    const areas = [area('A', 3, { disabled: ['A-03'] }), area('B', 2, { reserved: ['B-02'] })];

    it('assigns a full seat directly and supports explicitly unlocking and joining in bulk', () => {
        const original = { areas, teams: [team('one'), team('two')] };
        const assigned = arrangeDraft(original, { action: 'manual', teamId: 'one', seat: 'b-01' });
        expect(assigned.teams[0]).toMatchObject({ area: 'B', seat: 'B-01', fixed: true });
        expect(arrangeDraft(assigned, { action: 'join', teamIds: ['one'], area: 'b' })).toEqual(assigned);
        expect(() => arrangeDraft(assigned, { action: 'join', teamIds: ['two', 'one'], area: 'A' })).toThrow(/已固定/);
        expect(assigned.teams[1]).toEqual(original.teams[1]);
        const moved = arrangeDraft(assigned, { action: 'join', teamIds: ['two', 'one'], area: 'A', releaseFixed: true });
        expect(moved.teams.map(({ area, seat, fixed }) => [area, seat, fixed])).toEqual([['A', '', false], ['A', '', false]]);

        const unlocked = arrangeDraft(assigned, { action: 'fixed', teamIds: ['one'], fixed: false });
        expect(unlocked.teams[0]).toMatchObject({ seat: 'B-01', fixed: false });
        expect(arrangeDraft(unlocked, { action: 'fixed', teamIds: ['one'], fixed: true })).toEqual(assigned);
        expect(() => arrangeDraft(original, { action: 'fixed', teamIds: ['two'], fixed: true })).toThrow(/尚未排座/);
        expect(() => arrangeDraft(original, { action: 'join', teamIds: ['one', 'one'], area: 'A' })).toThrow(/重复/);
        expect(() => arrangeDraft(original, { action: 'manual', teamId: 'one', seat: 'A-03' })).toThrow(/停用/);
        expect(() => arrangeDraft(original, { action: 'manual', teamId: 'one', seat: 'B-02' })).toThrow(/备用/);
        expect(original.teams.every(t => t.area === '' && t.seat === '')).toBe(true);
    });

    it('requires the current occupant for a real swap, preserving their fixed state', () => {
        const original = validateDraft({ areas, teams: [team('one', { seat: 'A-01' }), team('two', { seat: 'B-01', fixed: true }), team('three')] });
        const input = { action: 'manual', teamId: 'one', seat: 'B-01' };
        const conflict = failure(() => arrangeDraft(original, input));
        expect(conflict).toMatchObject({ status: 409, details: { seat: 'B-01', teamId: 'two' } });
        expect(() => arrangeDraft(original, { ...input, swapWith: 'three' })).toThrow(/已变更/);
        expect(() => arrangeDraft(original, { ...input, seat: 'A-02', swapWith: 'two' })).toThrow(/已变更/);
        expect(() => arrangeDraft(original, { ...input, teamId: 'three', swapWith: 'two' })).toThrow(/先选择空位/);
        const swapped = arrangeDraft(original, { ...input, swapWith: 'two', fixed: false });
        expect(swapped.teams).toMatchObject([{ area: 'B', seat: 'B-01', fixed: false }, { area: 'A', seat: 'A-01', fixed: true }, {}]);
        expect(() => arrangeDraft(original, { ...input, swapWith: 'two', lockedSeats: ['A-01'] })).toThrow(/已配机/);
        expect(() => arrangeDraft(original, { ...input, swapWith: 'two', lockedSeats: ['B-01'] })).toThrow(/已配机/);
        expect(() => arrangeDraft(original, { action: 'join', teamIds: ['one'], area: 'B', lockedSeats: ['A-01'] })).toThrow(/已配机/);
        expect(original.teams.map(t => t.seat)).toEqual(['A-01', 'B-01', '']);
    });
});

describe('random assignment', () => {
    it('keeps fixed teams and other areas in place and assigns only available desks in the selected area', () => {
        const original = validateDraft({ areas: [area('A', 6, { reserved: ['A-06'], disabled: ['A-05'] }), area('B', 1)], teams: [
            team('fixed', { seat: 'A-01', fixed: true }), team('existing', { seat: 'A-02' }), team('new', { area: 'A' }),
            team('bound', { seat: 'A-04' }), team('other', { seat: 'B-01' }), team('unassigned'),
        ] });
        for (const t of original.teams) Object.freeze(t);
        Object.freeze(original.teams);
        const next = arrangeDraft(original, { action: 'random-area', areas: ['a'], lockedSeats: ['A-04'] });
        expect(next.teams.filter(t => t.id !== 'existing' && t.id !== 'new'))
            .toEqual(original.teams.filter(t => t.id !== 'existing' && t.id !== 'new'));
        expect(new Set(next.teams.slice(1, 3).map(t => t.seat))).toEqual(new Set(['A-02', 'A-03']));
        expect(next.teams.slice(1, 3).every(t => t.area === 'A')).toBe(true);
        const fillOnly = arrangeDraft(original, { action: 'random-area', onlyUnseated: true, releaseFixed: true });
        expect(fillOnly.teams.map(t => t.seat)).toEqual(['A-01', 'A-02', 'A-03', 'A-04', 'B-01', '']);
        expect(fillOnly.teams[0].fixed).toBe(true);
        expect(original.teams[2].seat).toBe('');
    });

    it('reports each short area and leaves the original draft intact when another area has empty seats', () => {
        const original = { areas: [area('A', 1), area('AA', 2, { reserved: ['AA-01'] }), area('B', 5)], teams: [
            team('a1', { area: 'A' }), team('a2', { area: 'A' }), team('aa1', { area: 'AA' }), team('aa2', { area: 'AA' }),
        ] };
        const conflict = failure(() => arrangeDraft(original, { action: 'random-area' }));
        expect(conflict).toMatchObject({ status: 409, details: { shortages: [
            { area: 'A', needed: 2, available: 1, missing: 1, teamIds: ['a1', 'a2'] },
            { area: 'AA', needed: 2, available: 1, missing: 1, teamIds: ['aa1', 'aa2'] },
        ] } });
        expect(original.teams.every(t => t.seat === '')).toBe(true);
        expect(() => arrangeDraft(original, { action: 'random-area', areas: ['a', 'A'] })).toThrow(/重复/);
        expect(() => arrangeDraft(original, { action: 'random-area', areas: ['C'] })).toThrow(/不存在/);
    });

    it('allocates the whole lab without preassigned areas and can explicitly reshuffle fixed assignments', () => {
        const original = validateDraft({ areas: [area('A', 2), area('B', 2)], teams: [
            team('fixed', { seat: 'A-01', fixed: true }), team('bound', { seat: 'A-02', fixed: true }), team('new'),
        ] });
        const kept = arrangeDraft(original, { action: 'random-all', lockedSeats: ['A-02', 'B-02'] });
        expect(kept.teams).toMatchObject([{ seat: 'A-01', fixed: true }, { seat: 'A-02', fixed: true }, { area: 'B', seat: 'B-01', fixed: false }]);
        const released = arrangeDraft(original, { action: 'random-all', releaseFixed: true, lockedSeats: ['A-02', 'B-02'] });
        expect(released.teams.map(t => t.fixed)).toEqual([false, true, false]);
        expect(new Set(released.teams.map(t => t.seat))).toEqual(new Set(['A-01', 'A-02', 'B-01']));
        expect(released.teams.every(t => t.seat.startsWith(`${t.area}-`))).toBe(true);
        expect(() => arrangeDraft(original, { action: 'random-all', lockedSeats: ['B-01', 'B-02'] })).toThrow(/全场缺少 1 个座位/);
        expect(() => arrangeDraft(original, { action: 'random-all', lockedSeats: ['B-03'] })).toThrow(/不在当前草稿/);
    });

    it('supports 5000 seats and rejects a larger total across areas', () => {
        const draft = { areas: [area('LAB', 5000)], teams: Array.from({ length: 5000 }, (_, i) => team(String(i))) };
        const result = arrangeDraft(draft, { action: 'random-all' });
        expect(new Set(result.teams.map(t => t.seat))).toEqual(new Set(areaSeats(draft.areas[0])));
        expect(result.teams.every(t => t.area === 'LAB' && !t.fixed)).toBe(true);
        expect(() => validateDraft({ areas: [area('A', 4000), area('B', 1001)], teams: [] })).toThrow(/最多维护 5000 个座位/);
    });
});
