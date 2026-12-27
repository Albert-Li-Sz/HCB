import { areaSeats, labSeat, LabSeatingError, validateDraft, type LabDraft } from './lab-seating';
import type { Location, Seat, Venue, VenuePosition } from './workstations';

const DEFAULT_COLUMNS = 8;
const MAX_COLUMNS = 64;
const MAX_ROWS = 5000;
const MAX_LOCATION_LENGTH = 96;

function oldLabel(value: string): string | undefined {
    try { return labSeat(value); }
    catch (error) {
        if (!(error instanceof LabSeatingError)) throw error;
        return undefined;
    }
}

const cell = (row: number, column: number) => row * 100 + column;

function keepBoundActors(previous: Seat[], seats: Seat[], bound: string[]) {
    const labels = new Set(bound.map(label => labSeat(label)));
    if (!labels.size) return;
    const previousActors = new Map<string, Seat>();
    for (const row of previous) {
        const label = oldLabel(row.seat);
        if (!label || !labels.has(label)) continue;
        if (previousActors.has(label)) throw new LabSeatingError(`已配机座位 ${label} 在已发布座位表中重复，请先核对配机记录`, 409);
        previousActors.set(label, row);
    }
    const nextActors = new Map(seats.map(row => [row.seat, row]));
    for (const label of labels) {
        const before = previousActors.get(label);
        const after = nextActors.get(label);
        if (!before || !after || before.uid !== after.uid || (before.team !== undefined && before.team !== after.team))
            throw new LabSeatingError(`座位 ${label} 已配机，发布时须保留原账号与队伍，请先在配机页处理该座位`, 409);
    }
}

function publishLayout(locations: Map<string, Location>, previous: VenuePosition[]): VenuePosition[] {
    const preserved = new Map<string, VenuePosition>();
    const grids = new Map<string, { used: Set<number>; cursor: number }>();
    for (const { zone } of locations.values()) {
        if (!grids.has(zone)) grids.set(zone, { used: new Set(), cursor: 0 });
    }
    for (const old of previous) {
        const label = oldLabel(old.seat);
        const location = label && locations.get(label);
        if (!location || preserved.has(location.seat)) continue;
        const zone = typeof old.zone === 'string' ? old.zone.trim().toUpperCase() : '';
        if (zone ? zone !== location.zone : old.room !== location.room) continue;
        const { row, column } = old;
        if (!Number.isSafeInteger(row) || row < 1 || row > MAX_ROWS || !Number.isSafeInteger(column) || column < 1 || column > MAX_COLUMNS)
            continue;
        const { used } = grids.get(location.zone)!;
        const key = cell(row, column);
        if (used.has(key)) continue;
        used.add(key);
        preserved.set(location.seat, { ...location, row, column });
    }

    return [...locations.values()].map(location => {
        const existing = preserved.get(location.seat);
        if (existing) return existing;
        const grid = grids.get(location.zone)!;
        // Keep explicit coordinates and fill each region's default grid from its first free cell.
        while (true) {
            const row = 1 + Math.floor(grid.cursor / DEFAULT_COLUMNS);
            const column = 1 + (grid.cursor % DEFAULT_COLUMNS);
            grid.cursor++;
            if (!grid.used.has(cell(row, column))) return { ...location, row, column };
        }
    });
}

/** Convert the draft's seated roster to the venue projection used by the existing services. */
export function buildLabPublication(draft: LabDraft, previous: Pick<Venue, 'seats' | 'layout'>, bound: string[]):
    Pick<Venue, 'seats' | 'layout' | 'policy' | 'hasLoginOverrides'> {
    const { areas, teams } = validateDraft(draft);
    if (!areas.length || !teams.length) throw new LabSeatingError('请先添加区域和队伍，再发布座位表');
    const assigned = teams.filter(team => !!team.seat);
    if (!assigned.length) throw new LabSeatingError('尚无队伍排座，请先为需要配机的队伍指定座位');
    const locations = new Map<string, Location>();
    for (const area of areas) {
        if (area.name.length > MAX_LOCATION_LENGTH || area.name.includes(','))
            throw new LabSeatingError(`区域 ${area.code} 的名称最多 96 个字，且不能包含半角逗号`);
        for (const seat of areaSeats(area)) locations.set(seat, { room: area.name, zone: area.code, seat });
    }
    const seats = assigned.map(({ id, name, uid, team, seat }): Seat => {
        const label = name ? `${name}（${id}）` : id;
        if (uid < 2) throw new LabSeatingError(`队伍 ${label} 缺少可用于入场的参赛账号，请先关联账号`);
        return { ...locations.get(seat)!, uid, team, ip: '', host: '', login: 'manual' };
    });
    keepBoundActors(previous.seats, seats, bound);
    return { seats, layout: publishLayout(locations, previous.layout ?? []), policy: 'manual', hasLoginOverrides: false };
}
