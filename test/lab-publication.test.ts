import { describe, expect, it } from 'vitest';
import { buildLabPublication } from '../lib/lab-publication';
import { LabSeatingError, type LabArea, type LabDraft, type LabTeam } from '../lib/lab-seating';
import { floorPlan } from '../lib/venue-layout';
import { autoAccount, loginPolicy, type Seat, type VenuePosition } from '../lib/workstations';

const area = (code: string, count: number, fields: Partial<LabArea> = {}): LabArea => ({
    code, name: `机房 ${code}`, start: 1, count, reserved: [], disabled: [], ...fields,
});
const team = (uid: number, seat: string, fields: Partial<LabTeam> = {}): LabTeam => ({
    id: `team-${uid}`, uid, team: uid, username: `player${uid}`, name: '', english: '', school: '', area: '', seat, fixed: false, ...fields,
});
const previousSeat = (uid: number, seat: string, zone = 'A'): Seat => ({
    uid, seat, zone, room: '旧机房', ip: '192.0.2.10', host: 'old-host', login: 'ip',
});
const position = (seat: string, row: number, column: number, fields: Partial<VenuePosition> = {}): VenuePosition => ({
    seat, row, column, zone: 'A', room: '旧机房', ...fields,
});

describe('published laboratory seats', () => {
    it('publishes login actors with full labels and includes empty, spare and disabled desks in the floor plan', () => {
        const draft = { areas: [area('a', 4, { name: ' 东楼 ', reserved: ['a-03'], disabled: ['A-04'] }), area('B2', 1, { start: 100 })],
            teams: [team(21, 'a-01', { team: -25 }), team(22, 'b2-100'), team(0, '', { area: 'A' })] };
        const previous = { seats: [previousSeat(21, 'a-01')] };
        const published = buildLabPublication(draft, previous, ['A-01']);
        expect(published).toMatchObject({ policy: 'manual', hasLoginOverrides: false, seats: [
            { uid: 21, team: -25, room: '东楼', zone: 'A', seat: 'A-01', ip: '', host: '', login: 'manual' },
            { uid: 22, team: 22, room: '机房 B2', zone: 'B2', seat: 'B2-100', ip: '', host: '', login: 'manual' },
        ] });
        expect(loginPolicy(published, '192.0.2.10', 21)).toBe('manual');
        expect(autoAccount(published, '192.0.2.10', 0)).toBeNull();
        const floor = floorPlan({ ...published, _id: 'domain/contest', domain: 'domain', tid: 'contest', revision: 1, staff: [] }, false);
        expect(Object.fromEntries(floor.positions.map(row => [row.seat, row.uid ?? null])))
            .toEqual({ 'A-01': 21, 'A-02': null, 'A-03': null, 'A-04': null, 'B2-100': 22 });
        expect(previous.seats[0].ip).toBe('192.0.2.10');
        expect(draft.teams[0].seat).toBe('a-01');
    });

    it('keeps valid coordinates across a room rename and uses free default cells for other desks', () => {
        const draft = { areas: [area('A', 6, { name: '新机房' }), area('B', 1)], teams: [team(21, 'A-02')] };
        const previous = { seats: [], layout: [
            position('A-99', 1, 3),
            position('a-02', 1, 2, { zone: 'a' }),
            position('A-03', 1, 2),
            position('A-04', 1, 65),
            position('A-05', 3, 4),
            position('A-06', 40, 4, { zone: 'B' }),
            position('B-01', 4, 7, { room: '机房 B', zone: '' }),
        ] };
        const copy = structuredClone(previous);
        previous.layout.forEach(Object.freeze);
        const published = buildLabPublication(draft, previous, []);
        expect(published.layout).toEqual([
            position('A-01', 1, 1, { room: '新机房' }),
            position('A-02', 1, 2, { room: '新机房' }),
            position('A-03', 1, 3, { room: '新机房' }),
            position('A-04', 1, 4, { room: '新机房' }),
            position('A-05', 3, 4, { room: '新机房' }),
            position('A-06', 1, 5, { room: '新机房' }),
            position('B-01', 4, 7, { room: '机房 B', zone: 'B' }),
        ]);
        expect(previous).toEqual(copy);
        expect(buildLabPublication(draft, published, [])).toEqual(published);
    });

    it('rejects empty or entirely unseated rosters, unavailable seats, bad accounts and duplicate login actors', () => {
        const areas = [area('A', 3, { disabled: ['A-03'] })];
        const cases: [LabDraft, RegExp][] = [
            [{ areas: [], teams: [] }, /先添加区域和队伍/],
            [{ areas, teams: [] }, /先添加区域和队伍/],
            [{ areas, teams: [team(21, ''), team(22, '')] }, /尚无队伍排座/],
            [{ areas, teams: [team(21, 'A-03')] }, /备用或停用/],
            [{ areas, teams: [team(0, 'A-01')] }, /缺少.*参赛账号/],
            [{ areas, teams: [team(-2, 'A-01')] }, /缺少.*参赛账号/],
            [{ areas, teams: [team(1, 'A-01')] }, /缺少.*参赛账号/],
            [{ areas, teams: [team(21, 'A-01'), team(21, 'A-02', { id: 'second' })] }, /账号 UID.*重复/],
            [{ areas: [area('A', 1, { name: 'X'.repeat(97) })], teams: [team(21, 'A-01')] }, /区域 A 的名称最多 96/],
            [{ areas: [area('A', 1, { name: 'Room, A' })], teams: [team(21, 'A-01')] }, /半角逗号/],
        ];
        for (const [draft, message] of cases) expect(() => buildLabPublication(draft, { seats: [] }, [])).toThrow(message);
    });

    it('rejects moves, removal, actor replacement and ambiguous prior rows for a bound desk', () => {
        const areas = [area('A', 2), area('AA', 1)];
        const teams = [team(21, 'A-01', { team: -25 }), team(22, 'AA-01')];
        const previous = { seats: [{ ...previousSeat(21, 'a-01'), team: -25 }, previousSeat(22, 'AA-01', 'AA')] };
        const bound = ['a-01', 'AA-01'];
        expect(buildLabPublication({ areas, teams }, previous, bound).seats.map(row => row.uid)).toEqual([21, 22]);

        const cases = [
            { draft: { areas, teams: [team(21, 'A-02'), teams[1]] }, previous },
            { draft: { areas, teams: [team(21, ''), teams[1]] }, previous },
            { draft: { areas, teams: [teams[1]] }, previous },
            { draft: { areas, teams: [team(24, 'A-01'), teams[1]] }, previous },
            { draft: { areas, teams: [team(21, 'A-01', { team: -26 }), teams[1]] }, previous },
            { draft: { areas: [areas[1]], teams: [teams[1]] }, previous },
            { draft: { areas, teams }, previous: { seats: [previousSeat(21, 'A01')] } },
            { draft: { areas, teams }, previous: { seats: [...previous.seats, previousSeat(23, 'A-01', 'B')] } },
        ];
        for (const attempt of cases) {
            const publish = () => buildLabPublication(attempt.draft, attempt.previous, bound);
            expect(publish).toThrow(LabSeatingError);
            expect(publish).toThrow(expect.objectContaining({ status: 409, message: expect.stringMatching(/A-01/) }));
        }
    });

    it('generates an eight-column default layout for 5000 complete desk labels', () => {
        const draft = { areas: [area('A', 4999), area('AA', 1)], teams: [team(21, 'A-4999')] };
        const { layout } = buildLabPublication(draft, { seats: [] }, []);
        expect(layout).toHaveLength(5000);
        expect(layout?.[8]).toMatchObject({ seat: 'A-09', row: 2, column: 1 });
        expect(layout?.[4998]).toMatchObject({ seat: 'A-4999', row: 625, column: 7 });
        expect(layout?.[4999]).toMatchObject({ seat: 'AA-01', row: 1, column: 1 });
    });
});
