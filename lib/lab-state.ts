import { isIP } from 'node:net';
import { desktopSecret } from './desktop-access';
import type { DeployGrant, DeployReceipt } from './deploy-enrollment';
import { type LabDraft, type LabTeam, LabSeatingError, arrangeDraft, labSeat, validateDraft } from './lab-seating';
import type { Job, Venue } from './workstations';

export interface LabSettings {
    title: string;
    english: string;
    policy: 'auto' | 'mixed';
    gate: 'manual' | 'auto';
    kiosk?: boolean;
    minutes: number;
}

export interface LabAsset {
    id: string;
    host: string;
    port: number;
    user: string;
    os: 'linux' | 'windows';
    room: string;
    zone: string;
    seat: string;
}

// A verified Deploy machine retains its inventory ID and a hashed receipt.
// Never store a private key, login ticket, cookie or CLI proof in the venue,
// nor accept an Agent-reported host as an SSH asset.
export interface LabDevice {
    id: string;
    enrollment?: DeployReceipt;
    siteVersion?: number;
    host: string;
    os: string;
    status: 'pending' | 'approved' | 'revoked';
    pairArea?: string;
    seat: string;
    override: '' | 'release' | 'hold';
    manual: boolean;
    opened: boolean;
    binding?: string;
    session?: string;
    uid?: number;
    team?: number;
}

// An Agent reports its local session type. This guards deployment mistakes,
// never substitutes for approval, the device secret, or a valid release.
export function roomGuard(os: string, reported: unknown) {
    if (os === 'windows' && reported === 'windows') return 'windows' as const;
    if (os === 'linux' && reported === 'ubuntu') return 'ubuntu' as const;
    if ((os === 'linux' || os === 'windows') && reported === 'adapter') return 'adapter' as const;
    return '' as const;
}
// A fault handover keeps only the admission decision for this exact assignment.
// Never carry a ticket, an active browser session or a device credential across.
export interface LabReplacement {
    id: string;
    seat: string;
    uid: number;
    team: number;
    siteVersion?: number;
    override: LabDevice['override'];
    manual: boolean;
}
export interface LabState {
    replacements?: LabReplacement[];
    deploy?: Record<string, DeployGrant>;
    settings: LabSettings;
    draft: LabDraft;
    undo?: LabDraft;
    published: LabDraft | null;
    publishedVersion: number;
    pairingUntil: number;
    epoch: number;
    devices: LabDevice[];
    assets: LabAsset[];
    // Keep the pre-existing manual/IP configuration intact until unpublish.
    previous?: Pick<Venue, 'policy' | 'seats' | 'layout' | 'hasLoginOverrides'>;
}
export interface LabClock {
    beginAt: number;
    endAt: number;
    now: number;
}
export function newLab(title: string, epoch = 0): LabState {
    return {
        settings: { title, english: '', policy: 'auto', gate: 'manual', minutes: 0 },
        draft: { areas: [], teams: [] }, published: null, publishedVersion: 0,
        pairingUntil: 0, epoch, devices: [], assets: [],
    };
}

export const labLocks = (lab: LabState) => lab.devices.filter(d => d.seat && d.status === 'approved').map(d => d.seat);
export const unlockAt = (settings: LabSettings, beginAt: number) =>
    settings.gate === 'auto' ? beginAt - settings.minutes * 60000 : null;

export function deviceState(d: LabDevice, settings: LabSettings, clock: LabClock) {
    if (clock.now >= clock.endAt) return 'ended';
    if (d.status !== 'approved') return d.status;
    if (!d.seat) return 'unbound';
    if (d.opened) return 'opened';
    if (d.override === 'hold') return 'waiting';
    const release = unlockAt(settings, clock.beginAt);
    if (d.override === 'release' || (release !== null && clock.now >= release)) return 'released';
    return 'waiting';
}

export function labAccess(roles: Job[], manage: boolean, create: boolean, active: boolean) {
    const has = (job: Job) => roles.includes(job);
    return {
        manage, create: manage && create, pair: manage || has('labPair'), release: manage || has('labRelease'),
        // Managing a contest alone must never grant a school shell.
        terminal: active && has('labTerminal'), command: active && has('labCommand'),
        distribute: active && has('labDistribute'), collect: active && has('labCollect'),
    };
}
export type LabAccess = ReturnType<typeof labAccess>;

export const labPairOps = ['approve', 'revoke', 'unbind'];
export const labReleaseOps = ['release', 'hold', 'follow', 'manual'];
export function mayChangeLab(access: LabAccess, action: unknown, op: unknown, active: boolean) {
    if (action === 'devices' && typeof op === 'string') {
        return active && ((labPairOps.includes(op) && access.pair) || (labReleaseOps.includes(op) && access.release));
    }
    if (action === 'replace' || action === 'repair' || action === 'pairing'
        || action === 'deploy-issue' || action === 'deploy-revoke') return active && access.pair;
    if (action === 'logo') return access.manage || access.pair || access.release;
    if (action === 'publish') return active && access.manage;
    return access.manage;
}

function text(value: unknown, label: string, max = 256) {
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f-\u009f]/.test(value))
        throw new LabSeatingError('请核对' + label);
    return value.trim();
}

export function labAssets(input: unknown): LabAsset[] {
    if (!Array.isArray(input) || input.length > 5000) throw new LabSeatingError('资产清单最多 5000 台');
    const ids = new Set<string>();
    const targets = new Set<string>();
    return input.map((row, index) => {
        const label = '第 ' + (index + 1) + ' 台设备';
        if (!row || typeof row !== 'object') throw new LabSeatingError('请核对' + label);
        const id = text(row.id, label + '的资产编号', 96);
        const host = text(row.host, label + '的主机名', 253);
        const user = text(row.user, label + '的远端账号', 128);
        const { os, port } = row;
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.endsWith('.') || ids.has(id.toLowerCase()))
            throw new LabSeatingError(label + '的资产编号无效或重复');
        ids.add(id.toLowerCase());
        if (!isIP(host) && (!host || /^[\d.]+$/.test(host)
            || !host.split('.').every(part => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(part))))
            throw new LabSeatingError(label + '的主机名或 IP 无效');
        if (!Number.isInteger(port) || port < 1 || port > 65535 || !user || /\s/.test(user)
            || Buffer.byteLength(user) > 128 || !['windows', 'linux'].includes(os))
            throw new LabSeatingError('请核对' + label + '的端口、账号和系统');
        const key = JSON.stringify([host.toLowerCase(), port, user]);
        if (targets.has(key)) throw new LabSeatingError(label + '的主机、端口和账号重复');
        targets.add(key);
        return { id, host, port, user, os, room: text(row.room ?? '', '机房'), zone: text(row.zone ?? '', '区域'),
            seat: text(row.seat ?? '', '座位号', 96) };
    });
}

export function deviceIdentity(id: string, host: unknown, os: unknown): LabDevice {
    return {
        id, host: text(host, '设备名', 128), os: text(os, '操作系统', 32),
        status: 'pending', seat: '', override: '', manual: false, opened: false,
    };
}

const stale = () => new LabSeatingError('机位状态已更新，请刷新后核对', 409);
export function canCorrectSeat(lab: LabState, device: LabDevice, clock: LabClock) {
    return lab.pairingUntil > clock.now && clock.now < clock.beginAt && !device.session && !device.override
        && !device.manual && deviceState(device, lab.settings, clock) === 'waiting';
}

export function canRecover(lab: LabState, device: LabDevice) {
    return device.status === 'approved' && !device.seat
        && !!lab.replacements?.some(row => !device.pairArea || row.seat.startsWith(device.pairArea + '-'));
}

export function bindSeat(lab: LabState, device: LabDevice, label: unknown, now: number): LabDevice {
    if (!lab.published || device.status !== 'approved' || device.seat)
        throw new LabSeatingError('请先由技术组开启配机并批准本机。已配机需先在 Desktop 解绑', 403);
    const current = lab.devices.find(item => item.id === device.id);
    if (!current || current.status !== 'approved' || current.seat) throw stale();
    // On a bind request Hydro projects only a matching replacement. Validate
    // the label before checking that exact handover, so "01" still gets the
    // full-seat hint after ordinary pairing has closed.
    const seat = labSeat(label);
    if (current.pairArea && !seat.startsWith(current.pairArea + '-'))
        throw new LabSeatingError('本机仅获准在 ' + current.pairArea + ' 区配机，请核对完整桌签', 403);
    const recovery = lab.replacements?.find(row => row.seat === seat);
    if (!recovery && lab.pairingUntil <= now) throw new LabSeatingError('仅限已办理故障解绑的座位，请核对完整桌签', 403);
    const team = lab.published.teams.find(row => row.seat === seat);
    if (!team?.uid || !team.team) throw new LabSeatingError('该座位尚未发布或未安排队伍，请核对桌签');
    if (lab.devices.some(row => row.seat === seat || row.team === team.team || row.uid === team.uid))
        throw new LabSeatingError('该座位或队伍已有绑定，请联系技术组', 409);
    if (recovery && (team.uid !== recovery.uid || team.team !== recovery.team || team.siteVersion !== recovery.siteVersion)) throw stale();
    return { ...current, seat, uid: team.uid, team: team.team, binding: desktopSecret(),
        ...(recovery ? { override: recovery.override, manual: recovery.manual && lab.settings.policy === 'mixed' } : {}) };
}

export function correctSeat(lab: LabState, device: LabDevice, label: unknown, clock: LabClock): LabDevice {
    const current = lab.devices.find(row => row.id === device.id);
    if (!current?.binding || current.binding !== device.binding || !canCorrectSeat(lab, current, clock) || current.seat === labSeat(label)) throw stale();
    if (lab.replacements?.some(row => row.seat === labSeat(label))) throw new LabSeatingError('故障换机请使用未绑定的备用机', 403);
    // Reassign in a single compare-and-swap. A failed correction must leave the
    // original desk, team and authorization intact.
    const free = resetDevice(current, 'approved');
    return bindSeat({ ...lab, devices: lab.devices.map(row => row.id === device.id ? free : row) }, free, label, clock.now);
}

function resetDevice(device: LabDevice, status: LabDevice['status']): LabDevice {
    return { ...deviceIdentity(device.id, device.host, device.os), status,
        ...(status === 'approved' && device.enrollment ? { enrollment: device.enrollment } : {}),
        ...(status === 'approved' && device.pairArea ? { pairArea: device.pairArea } : {}) };
}

function editDevices(lab: LabState, input: Record<string, unknown>, clock: LabClock): LabDevice[] {
    const { ids, operation: op } = input;
    if (!Array.isArray(ids) || !ids.length || ids.length > lab.devices.length || new Set(ids).size !== ids.length
        || (op === 'manual' && (ids.length !== 1 || lab.settings.policy !== 'mixed')))
        throw new LabSeatingError('请核对所选设备，手动登录仅适用于混合模式下的单台设备');
    const pending = new Set(ids);
    const area = input.pairArea === undefined ? '' : text(input.pairArea, '配机区域', 64).toUpperCase();
    if (area && (op !== 'approve' || !lab.published?.areas.some(row => row.code === area)))
        throw new LabSeatingError('请从已发布的座位表选择配机区域');
    const devices = lab.devices.map((device): LabDevice => {
        if (!pending.delete(device.id)) return device;
        const state = deviceState(device, lab.settings, clock);
        if (state === 'ended' || state === 'revoked') throw stale();
        if (op === 'approve' && state === 'pending') return { ...resetDevice(device, 'approved'), ...(area ? { pairArea: area } : {}) };
        if (op === 'revoke') return resetDevice(device, 'revoked');
        if (op === 'unbind' && device.seat) return resetDevice(device, 'approved');
        if (!device.seat || state === 'opened') throw stale();
        const d = { ...device };
        // An outstanding one-time ticket may not overrule a newer staff decision.
        delete d.session;
        if (op === 'manual') return { ...d, manual: true };
        if (op === 'hold' || op === 'release') return { ...d, override: op };
        if (op === 'follow') return { ...d, override: '' };
        throw stale();
    });
    if (pending.size) throw stale();
    return devices;
}

function admission(lab: LabState, old: LabDevice) {
    return { override: old.opened ? 'release' as const : old.override, manual: old.manual && lab.settings.policy === 'mixed' };
}

function transfer(lab: LabState, input: Record<string, unknown>, clock: LabClock) {
    const old = lab.devices.find(d => d.id === input.fromId);
    const spare = lab.devices.find(d => d.id === input.toId);
    if (!old?.seat || old.status !== 'approved' || !spare || deviceState(spare, lab.settings, clock) !== 'unbound') throw stale();
    if (spare.pairArea && !old.seat.startsWith(spare.pairArea + '-')) throw new LabSeatingError('备用机未获准在该区域配机', 403);
    return lab.devices.map((d): LabDevice => {
        if (d === old) return resetDevice(d, 'revoked');
        if (d !== spare) return d;
        return { ...d, seat: old.seat, team: old.team, uid: old.uid, binding: desktopSecret(),
            ...(old.siteVersion === undefined ? {} : { siteVersion: old.siteVersion }),
            ...admission(lab, old), opened: false };
    });
}

export function checkBindings(lab: LabState, draft: LabDraft) {
    const teams = new Map(draft.teams.filter(t => t.seat).map(t => [t.seat, t]));
    for (const d of lab.devices) {
        if (d.status !== 'approved' || !d.seat) continue;
        const team = teams.get(d.seat);
        if (!team || team.uid !== d.uid || team.team !== d.team)
            throw new LabSeatingError('已配机座位 ' + d.seat + ' 不能改派，请先换机或解绑', 409);
    }
}

export function withDraft(lab: LabState, draft: LabDraft): LabState {
    const next = validateDraft(draft);
    checkBindings(lab, next);
    return { ...lab, draft: next, undo: lab.draft };
}

export function editLab(lab: LabState, input: Record<string, unknown>, clock: LabClock): LabState {
    const { action } = input;
    const { draft } = lab;
    switch (action) {
        case 'pairing': {
            const minutes = input.minutes;
            if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 0 || minutes > 180)
                throw new LabSeatingError('请填 1 至 180 分钟，填 0 关闭配机');
            if (minutes && (!lab.published || clock.now >= clock.endAt)) throw new LabSeatingError('请先发布本场座位表并核对结束时间');
            const next = { ...lab, pairingUntil: minutes ? Math.min(clock.now + minutes * 60000, clock.endAt) : 0 };
            // Closing or replacing the window must never revive an old installer.
            delete next.deploy;
            return next;
        }
        case 'settings': {
            const fields = input.settings as Partial<LabSettings> | undefined;
            if (!fields || (fields.gate !== 'auto' && fields.gate !== 'manual') || (fields.policy !== 'auto' && fields.policy !== 'mixed')
                || typeof fields.minutes !== 'number' || !Number.isSafeInteger(fields.minutes * 60000) || fields.minutes < 0)
                throw new LabSeatingError('请核对登录方式、放行方式和提前分钟数');
            if (fields.kiosk !== undefined && typeof fields.kiosk !== 'boolean') throw new LabSeatingError('请核对强制全屏候赛设置');
            const settings: LabSettings = {
                title: text(fields.title, '中文比赛名'), english: text(fields.english, '英文比赛名'),
                policy: fields.policy, gate: fields.gate, minutes: fields.minutes,
                ...(fields.kiosk ?? lab.settings.kiosk ? { kiosk: true } : {}),
            };
            if (!Number.isInteger(settings.minutes)) throw new LabSeatingError('请填写整数分钟');
            const devices = lab.devices.map(d => {
                if (d.opened || !d.manual || settings.policy === 'mixed') return d;
                const next = { ...d, manual: false };
                delete next.session;
                return next;
            });
            return { ...lab, settings, devices, ...(lab.replacements && settings.policy === 'auto'
                ? { replacements: lab.replacements.map(row => ({ ...row, manual: false })) } : {}) };
        }
        case 'assets':
            return { ...lab, assets: labAssets(input.assets) };
        case 'devices':
            return { ...lab, devices: editDevices(lab, input, clock) };
        case 'repair': {
            const old = lab.devices.find(d => d.id === input.fromId);
            if (!old?.seat || !old.uid || !old.team || old.status !== 'approved' || clock.now >= clock.endAt) throw stale();
            const team = lab.published?.teams.find(row => row.seat === old.seat);
            if (!team || team.uid !== old.uid || team.team !== old.team || team.siteVersion !== old.siteVersion) throw stale();
            const recovery: LabReplacement = {
                id: desktopSecret(), seat: old.seat, team: old.team, uid: old.uid,
                ...(old.siteVersion === undefined ? {} : { siteVersion: old.siteVersion }), ...admission(lab, old),
            };
            return { ...lab, devices: lab.devices.map(d => d === old ? resetDevice(d, 'revoked') : d),
                replacements: [...(lab.replacements || []), recovery] };
        }
        case 'replace':
            return { ...lab, devices: transfer(lab, input, clock) };
        case 'areas':
            return withDraft(lab, validateDraft({ areas: input.areas, teams: draft.teams }));
        case 'remove-team':
        case 'team': {
            const target = draft.teams.find(team => team.id === input.teamId);
            if (!target) throw stale();
            const update = (team: LabTeam) => team === target ? { ...team,
                name: text(input.name, '队名'), school: text(input.school, '学校'), english: text(input.english, '英文队名'),
                emblem: team.school === input.school ? team.emblem : undefined,
                ...(input.members === undefined ? {} : { members: input.members as string[] }),
                ...(input.coach === undefined ? {} : { coach: text(input.coach, '教练') }),
            } : team;
            const teams = action === 'team' ? draft.teams.map(update) : draft.teams.filter(t => t !== target);
            return withDraft(lab, { ...draft, teams });
        }
        case 'undo': {
            if (!lab.undo) throw stale();
            checkBindings(lab, lab.undo);
            const next = { ...lab, draft: lab.undo };
            delete next.undo;
            return next;
        }
        case 'manual': case 'join': case 'random-area': case 'random-all': case 'fixed':
            return withDraft(lab, arrangeDraft(draft, { ...input, lockedSeats: labLocks(lab) }));
        default:
            throw new LabSeatingError('不支持该机房操作');
    }
}
