import { normalizeIp, validIp } from './onsite';
import { siteVenueKey } from './contest-sites';

export const jobs = {
    overview: '赛事总览',
    control: '现场控制',
    board: '实时榜单',
    resolver: '滚榜控制',
    ceremony: '本机颁奖',
    exports: '成绩导出',
    screens: '大屏控制',
    director: '导播与 OBS',
    watch: '实时监考与轮巡',
    replay: '录像回放',
    render: 'Reaction 渲染',
    documents: '文档打印',
    receipts: '气球小票',
    balloons: '气球配送',
    presence: '机位监控',
    labPair: '机房配机与换机',
    labRelease: '候赛放行',
    labTerminal: '单机终端',
    labCommand: '机房批量命令',
    labDistribute: '机房文件分发',
    labCollect: '机房文件收取',
    monitor: '评测监控',
    desk: '答疑公告',
    jury: '裁判操作',
    storage: '存储管理',
} as const;
export type Job = keyof typeof jobs;
export const jobKeys = Object.keys(jobs) as Job[];
export type LoginPolicy = 'ip' | 'manual' | 'mixed';
export interface Seat {
    uid: number;
    team?: number;
    siteVersion?: number;
    room: string;
    zone: string;
    seat: string;
    ip: string;
    host: string;
    login?: LoginPolicy;
}
export interface Venue {
    _id: string;
    domain: string;
    tid: string;
    /** The original unqualified key remains the main site for older contests. */
    siteId?: string;
    revision: number;
    policy: LoginPolicy;
    seats: Seat[];
    lab?: import('./lab-state').LabState;
    labPublished?: boolean;
    labImport?: { id: string; until: Date };
    /** Physical positions are independent of login identities. Empty desks survive a copy. */
    layout?: VenuePosition[];
    hasLoginOverrides?: boolean;
    staff: { uid: number; jobs: Job[] }[];
    updatedBy?: number;
    updatedAt?: Date;
}
export const venueKey = (domain: string, tid: string) => domain + '/' + tid;
export function emptyVenue(domain: string, tid: string, siteId = 'main'): Venue {
    return { _id: siteVenueKey(domain, tid, siteId), domain, tid, ...(siteId === 'main' ? {} : { siteId }),
        revision: 0, seats: [], policy: 'manual', staff: [] };
}
export function permissions(doc: Pick<Venue, 'staff'> | null, uid: number, role: string, manager = false) {
    if (role === 'root') return jobKeys;
    const assigned = doc?.staff.find((row) => row.uid === uid)?.jobs || [];
    return manager ? jobKeys.filter((k) => assigned.includes(k) || ['documents', 'receipts', 'presence'].includes(k)) : assigned;
}
export function roleList(value: unknown): Job[] {
    if (!Array.isArray(value) || !value.every((k) => typeof k === 'string' && Object.hasOwn(jobs, k)))
        throw Error('请核对所选岗位');
    return jobKeys.filter((k) => value.includes(k));
}
export function importSeats(input: string): Seat[] {
    if (typeof input !== 'string' || input.length > 2_000_000) throw Error('机位表过大');
    const seen = new Set<string>();
    const seats: Seat[] = [];
    for (const [i, line] of input
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .entries()) {
        if (!line.trim()) continue;
        const fields = line.split(line.includes('\t') ? '\t' : ',').map((c) => c.trim());
        if (!i && /^(?:uid|账号编号)$/i.test(fields[0])) continue;
        const [id, room, zone, seat, address = '', host = '', login = ''] = fields;
        const uid = Number(id),
            ip = normalizeIp(address);
        if (
            !/^[1-9]\d*$/.test(id) ||
            !Number.isSafeInteger(uid) ||
            uid < 2 ||
            !room ||
            !seat ||
            fields.length > 7 ||
            (login !== '' && login !== 'ip' && login !== 'manual' && login !== 'mixed') ||
            fields.some((v) => v.length > 96 || /[\x00-\x1f]/.test(v)) ||
            (ip && !validIp(ip))
        )
            throw Error('第 ' + (i + 1) + ' 行的 UID、机房、座位、IP 或登录方式无效');
        for (const key of ['账号 ' + id, '机位 ' + seatKey({ room, zone, seat })]) {
            if (seen.has(key)) throw Error('第 ' + (i + 1) + ' 行重复' + key);
            seen.add(key);
        }
        seats.push({ uid, room, zone, seat, ip, host, ...(login ? { login } : {}) });
        if (seats.length > 5000) throw Error('单场最多导入 5000 台电脑');
    }
    return seats;
}
export function editSeats(doc: Venue, input: Record<string, unknown>, prepare?: (seats: Seat[]) => Seat[]) {
    const policy = input.action === 'venue' || input.action === 'policy' ? input.policy : doc.policy;
    if (policy !== 'ip' && policy !== 'manual' && policy !== 'mixed') throw Error('请选择本场登录方式');
    let seats = doc.seats;
    if (input.action === 'venue') seats = importSeats(input.seats as string);
    else if (input.action === 'assign' || input.action === 'unassign') {
        const index = seats.findIndex((s) => s.uid === input.originalUid);
        if (index < 0 && (input.action === 'unassign' || input.originalUid != null)) throw Error('原机位不存在，请刷新列表');
        seats = seats.slice();
        if (input.action === 'unassign') seats.splice(index, 1);
        else {
            const old = seats[index];
            const fields = [
                input.uid,
                input.room ?? old?.room,
                input.zone ?? old?.zone ?? '',
                input.seat ?? old?.seat,
                input.ip ?? old?.ip ?? '',
                input.host ?? old?.host ?? '',
                input.login ?? old?.login ?? '',
            ];
            if (!Number.isSafeInteger(input.uid) || fields.slice(1).some((v) => typeof v !== 'string' || /[,\x00-\x1f]/.test(v)))
                throw Error('请填写有效 UID、机房和座位号，不能包含逗号、换行或制表符');
            const [row] = importSeats(fields.join(','));
            if (!row) throw Error('请填写机位');
            if (seats.some((other, i) => index !== i && row.uid === other.uid)) throw Error('账号已分配，请编辑原机位');
            if (seats.some((other, i) => index !== i && seatKey(other) === seatKey(row))) throw Error('座位已被占用，请编辑原机位');
            if (index < 0 && seats.length >= 5000) throw Error('单场最多分配 5000 台电脑');
            seats[index < 0 ? seats.length : index] = row;
        }
    } else if (input.action !== 'policy') throw Error('不支持的机位操作');
    // Section-specific login defaults (e.g. onsite CC) precede IP validation.
    if (prepare) seats = prepare(seats);
    const unique = new Set<string>();
    const conflicts = new Set<string>();
    for (const seat of seats) {
        if (unique.has(seat.ip)) conflicts.add(seat.ip);
        unique.add(seat.ip);
    }
    if ((policy === 'ip' && !seats.length) || seats.some((s) => (s.login || policy) === 'ip' && (!s.ip || conflicts.has(s.ip))))
        throw Error('仅 IP 登录的机位必须有唯一 IP，清空全场 IP 机位前请先切换登录方式');
    return { seats, policy } as Pick<Venue, 'seats' | 'policy'>;
}

export type Location = Pick<Seat, 'room' | 'zone' | 'seat'>;
export interface VenuePosition extends Location { row: number; column: number }
export function seatKey(s: Location) {
    return JSON.stringify([s.room, s.zone, s.seat]).toLowerCase();
}

export function seatChanges(before: Seat[], after: Seat[], previousPolicy: LoginPolicy, nextPolicy: LoginPolicy) {
    const previous = new Map(before.map((s) => [s.uid, s]));
    const locations = new Set(before.map(seatKey));
    const ips = new Set(before.map((s) => s.ip).filter(Boolean));
    const affected = new Set(previous.keys());
    const reassigned: Seat[] = [];
    for (const row of after) {
        const old = previous.get(row.uid);
        // An unlisted team can already have an active manual session. Adding its
        // first label should not sign it out, unless it takes over an existing desk.
        const takingOver = !old && (locations.has(seatKey(row)) || ips.has(row.ip));
        if (!takingOver && (old?.ip || '') === row.ip && (old?.login || previousPolicy) === (row.login || nextPolicy)) {
            affected.delete(row.uid);
            continue;
        }
        affected.add(row.uid);
        if (old || takingOver) reassigned.push(row);
    }
    return { affected: [...affected], reassigned };
}

type LoginVenue = Pick<Venue, 'policy' | 'seats'>;
export function loginPolicy(venue: LoginVenue, address: string, uid: number) {
    const ip = normalizeIp(address);
    const matches = venue.seats.filter((row) => row.ip && row.ip === ip);
    const account = uid && venue.seats.find((row) => row.uid === uid);
    const method = matches.length === 1 ? matches[0].login || venue.policy : venue.policy;
    // A strict IP account cannot bypass its binding from a manual-login desk.
    if (account && (account.login || venue.policy) === 'ip' && account.ip !== ip) return 'ip';
    // A shared exit cannot identify a seat. Only an authenticated account may
    // select its own exception here, never another occupant of the same IP.
    if (matches.length !== 1 && account && account.login) return account.login;
    return method;
}
export function autoAccount(venue: Pick<Venue, 'policy' | 'seats'>, ip: string, loggedIn: number) {
    const normalized = normalizeIp(ip);
    if (!validIp(normalized)) return null;
    const matches = venue.seats.filter((row) => row.ip === normalized);
    if (matches.length !== 1) return null;
    const policy = matches[0].login || venue.policy;
    return policy === 'manual' || (policy === 'mixed' && loggedIn) ? null : matches[0].uid;
}

// Only called after the exact method, path and operation have passed the Desktop allowlist.
export function requiredJobs(path: string, method: string, operation?: string): Job[] {
    const [area, sub, detail] = path.split('/');
    switch (area) {
        case 'overview':
            return ['overview'];
        case 'control':
            return method === 'GET' && sub === 'data' ? jobKeys : sub === 'checks' ? ['overview', 'control'] : ['control'];
        case 'desktop-board':
            return ['board', 'exports'];
        case 'results':
            return ['exports'];
        case 'resolver':
            return method === 'GET' ? ['resolver', 'ceremony'] : ['resolver'];
        case 'screens':
            return ['screens'];
        case 'workstations':
            return sub === 'lab' ? ['labPair', 'labRelease', 'labTerminal', 'labCommand', 'labDistribute', 'labCollect'] : ['presence'];
        case 'presence':
        case 'monitor':
        case 'jury':
            return [area];
        case 'balloons':
            return sub === 'dispatch' ? ['receipts'] : ['balloons'];
        case 'clarification-desk':
            return ['desk'];
        case 'reactions':
        case 'render':
            return ['render'];
        case 'station':
            return operation === 'documents' ? ['documents'] : operation === 'receipts' ? ['receipts'] : ['documents', 'receipts'];
        case 'live':
            if (sub === 'ws') return ['watch'];
            if (sub !== 'capture') return ['director'];
            if (detail === 'data') return ['watch', 'storage'];
            if (detail === 'recordings' && method === 'GET') return path.includes('/media/') ? ['replay'] : ['replay', 'storage'];
            return ['storage'];
        default:
            return [];
    }
}
type GrantCheck = (required?: Job) => Promise<boolean>;
const authorized = new WeakMap<object, { tid: string; roles: Job[]; grant: string; valid: GrantCheck; siteIds?: string[] }>();
export function markDesk(h: object, tid: string, roles: Job[], grant: string, valid: GrantCheck, siteIds?: string[]) {
    authorized.set(h, { tid, roles, grant, valid, ...(siteIds ? { siteIds } : {}) });
}
export function deskGrant(h: object) {
    return authorized.get(h);
}
export function isDesk(h: object, contest: { docId: unknown }, job?: Job) {
    const a = authorized.get(h);
    return !!a && a.tid === String(contest.docId) && (!job || a.roles.includes(job));
}
