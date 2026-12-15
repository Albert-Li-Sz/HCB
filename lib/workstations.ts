import { normalizeIp, validIp } from './onsite';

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
    room: string;
    zone: string;
    seat: string;
    ip: string;
    host: string;
}
export interface Venue {
    _id: string;
    domain: string;
    tid: string;
    revision: number;
    policy: LoginPolicy;
    seats: Seat[];
    staff: { uid: number; jobs: Job[] }[];
    updatedBy?: number;
    updatedAt?: Date;
}
export const venueKey = (domain: string, tid: string) => domain + '/' + tid;
export function emptyVenue(domain: string, tid: string): Venue {
    return { _id: venueKey(domain, tid), domain, tid, revision: 0, seats: [], policy: 'manual', staff: [] };
}
export function permissions(doc: Pick<Venue, 'staff'> | null, uid: number, role: string) {
    return role === 'root' ? jobKeys : doc?.staff.find((row) => row.uid === uid)?.jobs || [];
}
export function roleList(value: unknown): Job[] {
    if (!Array.isArray(value) || !value.every((k) => typeof k === 'string' && Object.hasOwn(jobs, k))) throw Error('请核对所选岗位');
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
        const [id, room, zone, seat, address = '', host = ''] = fields;
        const uid = Number(id),
            ip = normalizeIp(address);
        if (
            !/^[1-9]\d*$/.test(id) ||
            !Number.isSafeInteger(uid) ||
            uid < 2 ||
            !room ||
            !seat ||
            fields.length > 6 ||
            fields.some((v) => v.length > 96 || /[\x00-\x1f]/.test(v)) ||
            (ip && !validIp(ip))
        )
            throw Error('第 ' + (i + 1) + ' 行的 UID、机房、座位或 IP 无效');
        for (const key of ['账号 ' + id, '机位 ' + JSON.stringify([room, zone, seat]).toLowerCase()]) {
            if (seen.has(key)) throw Error('第 ' + (i + 1) + ' 行重复' + key);
            seen.add(key);
        }
        seats.push({ uid, room, zone, seat, ip, host });
        if (seats.length > 5000) throw Error('单场最多导入 5000 台电脑');
    }
    return seats;
}
export function autoAccount(venue: Pick<Venue, 'policy' | 'seats'>, ip: string, loggedIn: number) {
    if (venue.policy === 'manual' || (venue.policy === 'mixed' && loggedIn)) return null;
    const normalized = normalizeIp(ip);
    if (!validIp(normalized)) return null;
    const matches = venue.seats.filter((row) => row.ip === normalized);
    return matches.length === 1 ? matches[0].uid : null;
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
const authorized = new WeakMap<object, { tid: string; roles: Job[]; grant: string; valid: () => Promise<boolean> }>();
export function markDesk(h: object, tid: string, roles: Job[], grant: string, valid: () => Promise<boolean>) {
    authorized.set(h, { tid, roles, grant, valid });
}
export function deskGrant(h: object) {
    return authorized.get(h);
}
export function isDesk(h: object, contest: { docId: unknown }, job?: Job) {
    const a = authorized.get(h);
    return !!a && a.tid === String(contest.docId) && (!job || a.roles.includes(job));
}
