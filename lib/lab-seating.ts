import { randomInt } from 'node:crypto';
import type { LabArea, LabDraft, LabTeam } from './lab-seating-types';

export type { LabArea, LabDraft, LabTeam } from './lab-seating-types';

interface LabShortage {
    area: string;
    needed: number;
    available: number;
    missing: number;
    teamIds: string[];
}

type LabConflict = { seat: string; teamId: string } | { shortages: LabShortage[] };

export class LabSeatingError extends Error {
    constructor(message: string, readonly status = 400, readonly details?: LabConflict) {
        super(message);
        this.name = 'LabSeatingError';
    }
}

const MAX_SEATS = 5000;
const areaPattern = /^[a-zA-Z0-9]{1,64}$/;
const seatPattern = /^([a-zA-Z0-9]{1,64})-(0[1-9]|[1-9]\d{1,15})$/;

function areaCode(input: unknown): string {
    const value = typeof input === 'string' ? input.trim() : '';
    if (!areaPattern.test(value)) throw new LabSeatingError('区域编号须为 1 至 64 位英文字母或数字');
    return value.toUpperCase();
}

// Alphabetic areas accept the short desk label. Keep the persisted key unambiguous for areas like A1.
export function seatKey(label: string) {
    return label.trim().toUpperCase().replace(/^([A-Z]{1,64})([1-9][0-9]{0,15})$/,
        (_, area, n) => area + '-' + n.padStart(2, '0'));
}

export function labSeat(input: unknown): string {
    const value = typeof input === 'string' ? seatKey(input) : '';
    const match = seatPattern.exec(value);
    if (!match || !Number.isSafeInteger(Number(match[2]))) throw new LabSeatingError('请输入完整座位号，例如 A-01');
    return value.toUpperCase();
}

const seatArea = (seat: string) => seat.slice(0, seat.indexOf('-'));

/** Include every generated desk, even those currently reserved or disabled. */
export function areaSeats(area: LabArea): string[] {
    const code = areaCode(area.code);
    const { start, count } = area;
    if (!Number.isSafeInteger(start) || start < 1 || !Number.isInteger(count) || count < 1 || count > MAX_SEATS
        || !Number.isSafeInteger(start + (count - 1))) throw new LabSeatingError(`区域 ${code} 的起始序号或座位数无效`);
    return Array.from({ length: count }, (_, index) => `${code}-${String(start + index).padStart(2, '0')}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LabSeatingError(`${label}格式无效`);
    return value as Record<string, unknown>;
}

function text(value: unknown, label: string, optional = false): string {
    const result = optional && value === undefined ? '' : value;
    if (typeof result !== 'string' || result.length > 256 || /[\x00-\x1f\x7f]/.test(result) || (!optional && !result.trim()))
        throw new LabSeatingError(`请核对${label}`);
    return result.trim();
}

function bool(value: unknown, label: string, fallback?: boolean): boolean {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== 'boolean') throw new LabSeatingError(`请核对${label}`);
    return value;
}

function numberId(value: unknown, label: string): number {
    if (value === undefined) return 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new LabSeatingError(`请核对${label}`);
    return value;
}

function uniqueList(value: unknown, label: string, parse: (item: unknown) => string, minimum = 0): string[] {
    if (!Array.isArray(value) || value.length < minimum || value.length > MAX_SEATS) throw new LabSeatingError(`请核对${label}`);
    const result = Array.from(value, parse);
    if (new Set(result).size !== result.length) throw new LabSeatingError(`${label}有重复项`);
    return result;
}

function addUnique<T extends string | number>(seen: Set<T>, value: T, label: string) {
    if (seen.has(value)) throw new LabSeatingError(`${label} ${value} 重复`);
    seen.add(value);
}

interface AreaPlan {
    seats: Set<string>;
    available: Set<string>;
}

function validate(input: unknown) {
    const value = record(input, '排座草稿');
    if (!Array.isArray(value.areas) || !Array.isArray(value.teams)
        || value.areas.length > MAX_SEATS || value.teams.length > MAX_SEATS)
        throw new LabSeatingError('请核对区域和队伍列表，单场最多维护 5000 个座位和 5000 支队伍');

    const plans = new Map<string, AreaPlan>();
    let totalSeats = 0;
    const areas = Array.from(value.areas, (raw, index): LabArea => {
        const row = record(raw, `第 ${index + 1} 个区域`);
        const code = areaCode(row.code);
        if (plans.has(code)) throw new LabSeatingError(`区域编号 ${code} 重复`);
        const area: LabArea = {
            code, name: text(row.name, `区域 ${code} 的名称`),
            start: numberId(row.start ?? 1, `区域 ${code} 的起始序号`), count: numberId(row.count, `区域 ${code} 的座位数`),
            reserved: uniqueList(row.reserved ?? [], `区域 ${code} 的备用座位`, labSeat),
            disabled: uniqueList(row.disabled ?? [], `区域 ${code} 的停用座位`, labSeat),
        };
        totalSeats += area.count;
        if (totalSeats > MAX_SEATS) throw new LabSeatingError('单场最多维护 5000 个座位');
        const seats = new Set(areaSeats(area));
        const available = new Set(seats);
        for (const seat of [...area.reserved, ...area.disabled]) {
            if (!seats.has(seat)) throw new LabSeatingError(`座位 ${seat} 不在区域 ${code} 的座位范围内`);
            if (!available.delete(seat)) throw new LabSeatingError(`座位 ${seat} 已同时标记为备用和停用`);
        }
        plans.set(code, { seats, available });
        return area;
    });

    const teamIds = new Set<string>();
    const accountIds = new Set<number>();
    const usernames = new Set<string>();
    const occupied = new Map<string, LabTeam>();
    const emblems = new Map<string, string>();
    const teams = Array.from(value.teams, (raw, index): LabTeam => {
        const row = record(raw, `第 ${index + 1} 支队伍`);
        const id = text(row.id, `第 ${index + 1} 支队伍的编号`);
        const uid = numberId(row.uid, `队伍 ${id} 的账号 UID`);
        const team = numberId(row.team, `队伍 ${id} 的参赛 UID`);
        const username = text(row.username, `队伍 ${id} 的账号`, true);
        const seatText = text(row.seat, `队伍 ${id} 的座位号`, true);
        const areaText = text(row.area, `队伍 ${id} 的区域`, true);
        const seat = seatText ? labSeat(seatText) : '';
        const area = areaText ? areaCode(areaText) : (seat ? seatArea(seat) : '');
        const fixed = bool(row.fixed, `队伍 ${id} 的固定状态`, false);
        if (row.members !== undefined && (!Array.isArray(row.members) || row.members.length > 20))
            throw new LabSeatingError(`队伍 ${id} 的队员格式无效或过多`);
        const members = Array.isArray(row.members) ? row.members.map(v => text(v, `队伍 ${id} 的队员`)) : [];
        const coach = text(row.coach, `队伍 ${id} 的教练`, true);
        const result: LabTeam = {
            id, uid, team, username, area, seat, fixed,
            name: text(row.name, `队伍 ${id} 的名称`, true),
            english: text(row.english, `队伍 ${id} 的英文名称`, true),
            school: text(row.school, `队伍 ${id} 的学校`, true),
            ...(members.length ? { members } : {}), ...(coach ? { coach } : {}),
        };
        if (result.school && row.emblem !== undefined) {
            if (typeof row.emblem !== 'string' || !/^(?:[a-f0-9]{12}|[a-f0-9]{64})$/.test(row.emblem))
                throw new LabSeatingError('请核对候赛校徽');
            if (emblems.has(result.school) && emblems.get(result.school) !== row.emblem)
                throw new LabSeatingError('同校队伍的候赛校徽不一致，请重新选择');
            emblems.set(result.school, row.emblem);
        }

        addUnique(teamIds, id, '队伍编号');
        if (uid) addUnique(accountIds, uid, '账号 UID');
        if (team && team !== uid) addUnique(accountIds, team, '参赛 UID');
        if (username) addUnique(usernames, username.toLowerCase(), '参赛账号');
        const plan = plans.get(area);
        if (area && !plan) throw new LabSeatingError(`队伍 ${id} 的区域 ${area} 不存在`);
        if (!seat && fixed) throw new LabSeatingError(`队伍 ${id} 尚未排座，不能固定座位`);
        if (seat) {
            if (seatArea(seat) !== area) throw new LabSeatingError(`队伍 ${id} 的座位 ${seat} 与所属区域 ${area} 不符`);
            if (!plan?.seats.has(seat)) throw new LabSeatingError(`队伍 ${id} 的座位 ${seat} 不存在`);
            if (!plan.available.has(seat)) throw new LabSeatingError(`队伍 ${id} 的座位 ${seat} 为备用或停用座位`);
            const existing = occupied.get(seat);
            if (existing) throw new LabSeatingError(`座位 ${seat} 重复，队伍 ${existing.id} 和 ${id} 均已指定此座位`);
            occupied.set(seat, result);
        }
        return result;
    });
    for (const team of teams) {
        const asset = emblems.get(team.school);
        if (asset) team.emblem = asset;
    }
    const draft: LabDraft = { areas, teams };
    return { draft, plans, occupied };
}

/** Validate and copy only the roster and seating fields. */
export function validateDraft(input: unknown): LabDraft {
    return validate(input).draft;
}

function assign(team: LabTeam, seat: string, fixed: boolean) {
    team.area = seatArea(seat);
    team.seat = seat;
    team.fixed = fixed;
}

function assertMovable(seat: string, locked: Set<string>) {
    if (locked.has(seat)) throw new LabSeatingError(`座位 ${seat} 已配机，请先在配机页处理该座位`, 409);
}

function manual(input: Record<string, unknown>, team: LabTeam, plans: Map<string, AreaPlan>,
    occupied: Map<string, LabTeam>, locked: Set<string>) {
    const seat = labSeat(input.seat);
    const fixed = bool(input.fixed, '固定座位选项', true);
    if (!plans.get(seatArea(seat))?.available.has(seat)) throw new LabSeatingError(`座位 ${seat} 不存在、备用或已停用`);
    const other = occupied.get(seat);
    const swapWith = input.swapWith === undefined ? undefined : text(input.swapWith, '换座队伍');
    if (swapWith !== undefined && (!other || other === team || swapWith !== other.id))
        throw new LabSeatingError('目标座位的队伍已变更，请重新核对', 409);
    if (team.seat !== seat) {
        assertMovable(team.seat, locked);
        assertMovable(seat, locked);
    }
    if (other && other !== team) {
        const details = { seat, teamId: other.id };
        if (!team.seat) throw new LabSeatingError(`座位 ${seat} 已由队伍 ${other.id} 使用，请先选择空位`, 409, details);
        if (swapWith === undefined) throw new LabSeatingError(`座位 ${seat} 已由队伍 ${other.id} 使用，请确认互换座位`, 409, details);
        assign(other, team.seat, other.fixed);
    }
    assign(team, seat, fixed);
}

function randomize(draft: LabDraft, plans: Map<string, AreaPlan>, locked: Set<string>, input: Record<string, unknown>) {
    const all = input.action === 'random-all';
    const onlyUnseated = bool(input.onlyUnseated, '仅补排选项', false);
    const releaseFixed = bool(input.releaseFixed, '解除固定选项', false);
    const scopes = all ? [''] : input.areas === undefined ? [...plans.keys()] : uniqueList(input.areas, '排座区域', areaCode, 1);
    const batches = new Map(scopes.map(area => {
        const plan = plans.get(area);
        if (!all && !plan) throw new LabSeatingError(`区域 ${area} 不存在`);
        const seats = plan ? [...plan.available] : [...plans.values()].flatMap(entry => [...entry.available]);
        return [area, { seats, teams: [] as LabTeam[] }];
    }));
    const retained = new Set(locked);
    for (const team of draft.teams) {
        const batch = batches.get(all ? '' : team.area);
        const keepSeat = team.seat && (onlyUnseated || (!releaseFixed && team.fixed) || locked.has(team.seat));
        if (batch && !keepSeat) batch.teams.push(team);
        else if (team.seat) retained.add(team.seat);
    }

    const shortages: LabShortage[] = [];
    for (const [area, batch] of batches) {
        batch.seats = batch.seats.filter(seat => !retained.has(seat));
        const { seats, teams } = batch;
        if (teams.length > seats.length) shortages.push({
            area, needed: teams.length, available: seats.length, missing: teams.length - seats.length, teamIds: teams.map(team => team.id),
        });
    }
    if (shortages.length) {
        const summary = shortages.slice(0, 5).map(s => `${s.area ? '区域 ' + s.area : '全场'}缺少 ${s.missing} 个座位，涉及 ${s.needed} 支队伍`);
        if (shortages.length > summary.length) summary.push(`共 ${shortages.length} 个区域座位不足`);
        throw new LabSeatingError(summary.join('。'), 409, { shortages });
    }

    // A partial Fisher–Yates shuffle gives every ordered allocation equal probability.
    for (const { seats, teams } of batches.values()) {
        for (const [index, team] of teams.entries()) {
            const pick = randomInt(index, seats.length);
            [seats[index], seats[pick]] = [seats[pick], seats[index]];
            assign(team, seats[index], false);
        }
    }
}

/** Arrange a fresh copy. The caller supplies live device locks and persists the result with its draft revision. */
export function arrangeDraft(draft: LabDraft, input: Record<string, unknown>): LabDraft {
    const { draft: next, plans, occupied } = validate(draft);
    const locked = new Set(uniqueList(input.lockedSeats ?? [], '已配机座位', labSeat));
    for (const seat of locked) {
        if (!plans.get(seatArea(seat))?.seats.has(seat)) throw new LabSeatingError(`已配机座位 ${seat} 不在当前草稿中`, 409);
    }
    const { action } = input;
    if (action === 'random-area' || action === 'random-all') {
        randomize(next, plans, locked, input);
        return next;
    }

    const byId = new Map(next.teams.map(team => [team.id, team]));
    const find = (id: string) => {
        const team = byId.get(id);
        if (!team) throw new LabSeatingError(`队伍 ${id} 不存在，请刷新名单`, 409);
        return team;
    };
    if (action === 'manual') manual(input, find(text(input.teamId, '队伍编号')), plans, occupied, locked);
    else if (action === 'join' || action === 'fixed') {
        const teams = uniqueList(input.teamIds, '所选队伍', id => text(id, '队伍编号'), 1).map(find);
        if (action === 'join') {
            const area = areaCode(input.area);
            const release = bool(input.releaseFixed, '解除固定选项', false);
            if (!plans.has(area)) throw new LabSeatingError(`区域 ${area} 不存在`);
            for (const team of teams) {
                if (team.area === area) continue;
                assertMovable(team.seat, locked);
                if (team.fixed && !release) throw new LabSeatingError(`队伍 ${team.id} 的座位已固定，请先解除固定`, 409);
                Object.assign(team, { area, seat: '', fixed: false });
            }
        } else {
            const fixed = bool(input.fixed, '固定座位选项');
            for (const team of teams) {
                if (fixed && !team.seat) throw new LabSeatingError(`队伍 ${team.id} 尚未排座，不能固定座位`);
                team.fixed = fixed;
            }
        }
    } else throw new LabSeatingError('请选择有效的排座操作');
    return next;
}
