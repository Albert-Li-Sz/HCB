import { seatKey, type Location, type Venue, type VenuePosition } from './workstations';

const MAX = 5000;
const group = (v: Pick<Location, 'room' | 'zone'>) => JSON.stringify([v.room, v.zone]).toLowerCase();
const cell = (row: number, column: number) => row * 100 + column;
const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
function text(s: unknown, optional = false) {
    if (typeof s !== 'string' || s.length > 96 || /[,\x00-\x1f]/.test(s) || (!optional && !s.trim()))
        throw Error('请核对机房、座区和座位号');
    return s.trim();
}
function positive(n: unknown, max: number) {
    if (!Number.isSafeInteger(n) || Number(n) < 1 || Number(n) > max) throw Error('行列或数量超出允许范围');
    return Number(n);
}

/** Fill legacy or newly assigned seats without changing explicitly positioned ones.
 * Each zone has its own coordinates and incremental free-cell cursor. */
export function layoutOf(doc: Pick<Venue, 'layout' | 'seats'>): VenuePosition[] {
    const names = new Set<string>();
    const groups = new Map<string, { used: Set<number>; next: number }>();
    const list: VenuePosition[] = [];
    const scope = (s: Location) => {
        const k = group(s);
        let value = groups.get(k);
        if (!value) groups.set(k, (value = { used: new Set<number>(), next: 0 }));
        return value;
    };
    const add = (s: Location, row: number, column: number) => {
        const { room, zone, seat } = s;
        if (list.length >= MAX) throw Error('每场比赛最多布置 5000 个座位，请先移除空位');
        if (names.has(seatKey(s))) throw Error('同一座区的座位号不能重复');
        const { used } = scope(s);
        if (used.has(cell(row, column))) throw Error('同一座区的行列不能重复');
        names.add(seatKey(s));
        used.add(cell(row, column));
        list.push({ room, zone, seat, row, column });
    };
    for (const s of doc.layout || []) add(s, s.row, s.column);
    const remaining = doc.seats.filter((s) => !names.has(seatKey(s))).sort((a, b) => byName.compare(a.seat, b.seat));
    for (const s of remaining) {
        const zone = scope(s);
        while (zone.used.has(cell(Math.floor(zone.next / 8) + 1, (zone.next % 8) + 1))) zone.next++;
        add(s, Math.floor(zone.next / 8) + 1, (zone.next % 8) + 1);
    }
    return list.sort(
        (a, b) => byName.compare(a.room, b.room) || byName.compare(a.zone, b.zone) || a.row - b.row || a.column - b.column,
    );
}

export function editLayout(doc: Venue, input: Record<string, unknown>) {
    const room = text(input.room),
        zone = text(input.zone ?? '', true);
    const same = (v: Location) => group(v) === group({ room, zone });
    const list = layoutOf(doc);
    const occupied = new Set(doc.seats.map(seatKey));
    const local = list.filter(same);
    const finish = (next: VenuePosition[]) => layoutOf({ layout: [...list.filter((s) => !same(s)), ...next], seats: doc.seats });
    if (input.mode === 'arrange') {
        const columns = positive(input.columns, 64);
        return finish(local.map((s, i) => ({ ...s, row: 1 + Math.floor(i / columns), column: 1 + (i % columns) })));
    }
    if (input.mode === 'generate') {
        const columns = positive(input.columns, 64),
            count = positive(input.count, MAX);
        const prefix = text(input.prefix || '', true);
        const start = positive(input.start ?? 1, 99999);
        const first = local.reduce((n, v) => Math.max(n, v.row), 0) + 1;
        if (count + list.length > MAX || first + Math.floor((count - 1) / columns) > MAX) throw Error('机房容量超出上限');
        const rows = Array.from({ length: count }, (_, i) => ({
            room,
            zone,
            seat: text(prefix + String(start + i).padStart(2, '0')),
            row: first + Math.floor(i / columns),
            column: (i % columns) + 1,
        }));
        return finish([...local, ...rows]);
    }
    if (input.mode === 'clear') return finish(local.filter((s) => occupied.has(seatKey(s))));
    const key = seatKey({ room, zone, seat: text(input.seat) });
    const old = local.find((s) => seatKey(s) === key);
    if (!old) throw Error('机位已变更，请刷新后再试');
    if (input.mode === 'remove') {
        if (occupied.has(key)) throw Error('请先解除机位与账号的绑定');
        return finish(local.filter((s) => s !== old));
    }
    if (input.mode !== 'move') throw Error('请核对机房操作');
    const row = positive(input.row, MAX),
        column = positive(input.column, 64);
    const other = local.find((s) => s.row === row && s.column === column);
    if (other) Object.assign(other, { row: old.row, column: old.column });
    if (input.name != null && input.name !== old.seat) {
        if (doc.labPublished) throw Error('受管座位编号请在机房管理中修改');
        if (occupied.has(key)) throw Error('请在机位分配中修改已绑定的座位号');
        old.seat = text(input.name);
    }
    Object.assign(old, { row, column });
    return finish(local);
}

/** Renaming an assigned desk preserves its position. Unassigning leaves an empty slot. */
export function layoutAfterEdit(doc: Venue, next: Venue, input: Record<string, unknown>) {
    const old = doc.seats.find((s) => s.uid === input.originalUid);
    const assigned = next.seats.find((s) => s.uid === input.uid);
    // Materialize legacy seats on first individual edit so a release leaves an
    // empty physical position, not a silently repacked room.
    let layout = old && (input.action === 'assign' || input.action === 'unassign') ? layoutOf(doc) : doc.layout;
    if (
        old &&
        assigned &&
        input.action === 'assign' &&
        layout &&
        group(old) === group(assigned) &&
        !layout.some((s) => seatKey(s) === seatKey(assigned))
    ) {
        layout = layout.map((s) => (seatKey(s) === seatKey(old) ? { ...s, seat: assigned.seat } : s));
    }
    if (layout?.length) layoutOf({ layout, seats: next.seats });
    return layout;
}

export function floorPlan(doc: Venue, manager: boolean) {
    const assigned = new Map(doc.seats.map((s) => [seatKey(s), s]));
    return {
        revision: doc.revision,
        positions: layoutOf(doc).map((pos) => {
            const seat = assigned.get(seatKey(pos));
            return { ...pos, uid: seat?.uid, ...(manager && seat ? { assignment: seat } : {}) };
        }),
    };
}
