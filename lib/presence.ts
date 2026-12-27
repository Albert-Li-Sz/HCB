/**
 * 机位监控: which contestant computers are on, and what looks wrong with them. Contest pages of a
 * participant report every few seconds (frontend/presence.js); these pure functions keep the
 * per-team record and turn the records into the seat map and alerts of the monitor page.
 */
import type { RequiredFeed } from './live/capture-coverage';
import { zoneOf } from './balloons';
import { normalizeIp } from './onsite';

export const BEAT_MS = 20_000;
/**
 * No report for this long: the computer may be off. Browsers hold back timers of pages hidden for
 * a few minutes to about one a minute (Chrome's intensive throttling), and contestants keep the
 * browser behind their editor, so a quiet minute is normal; beyond 90 seconds it is not.
 */
export const WEAK_MS = 90_000;
export const OFFLINE_MS = 180_000;
/** Addresses used within this window count as in use at once. */
export const IP_WINDOW_MS = 10 * 60_000;
const IPS_KEPT = 8;
/** Reports this close together with nothing new are not written again. */
const REWRITE_MS = 10_000;

export interface PresenceDoc {
    /** `${contestKey}/${team uid}` */
    _id: string;
    contest: string;
    uid: number;
    /** The account that reported last (a member, in a team contest). */
    member: number;
    firstSeen: Date;
    lastSeen: Date;
    ip: string;
    ips: { ip: string; first: Date; last: Date }[];
    ua: string;
    siteId?: string;
    siteVersion?: number;
}

export interface Beat {
    contest: string;
    uid: number;
    member: number;
    ip: string;
    ua: string;
    siteId?: string;
    siteVersion?: number;
}

const time = (value: Date | string | number) => new Date(value).getTime();

/** The record after a report, or null when it would change nothing worth a write. */
export function applyBeat(prev: PresenceDoc | null, beat: Beat, now: Date): PresenceDoc | null {
    // A reassignment must not expose an old site's IP history to the new site.
    if (prev && (prev.siteId !== beat.siteId || prev.siteVersion !== beat.siteVersion)) prev = null;
    // Dual-stack Node servers report IPv4-mapped IPv6 addresses; store them as plain IPv4.
    const ip = normalizeIp(beat.ip || '');
    if (prev && prev.ip === ip && prev.member === beat.member && now.getTime() - time(prev.lastSeen) < REWRITE_MS) return null;
    const ips = (prev?.ips || []).filter((entry) => normalizeIp(entry.ip) !== ip);
    const same = prev?.ips.find((entry) => normalizeIp(entry.ip) === ip);
    ips.push({ ip, first: same?.first || now, last: now });
    return {
        _id: `${beat.contest}/${beat.uid}`, contest: beat.contest, uid: beat.uid, member: beat.member,
        firstSeen: prev?.firstSeen || now, lastSeen: now, ip,
        ips: ips.sort((a, b) => time(a.last) - time(b.last)).slice(-IPS_KEPT),
        ua: beat.ua.slice(0, 400),
        ...(beat.siteId ? { siteId: beat.siteId, siteVersion: beat.siteVersion } : {}),
    };
}

export interface BrowserInfo { name: string; version: number; old: boolean }

/** The browser and whether it is too old for Hydro's pages (Chrome or Firefox before 90, Safari before 14). */
export function browserOf(ua: string): BrowserInfo {
    const match = (pattern: RegExp) => Number(pattern.exec(ua)?.[1] || 0);
    if (/MSIE |Trident\//.test(ua)) return { name: 'Internet Explorer', version: match(/(?:MSIE |rv:)(\d+)/), old: true };
    const browsers: [string, RegExp, number][] = [
        ['Edge', /Edg(?:e|A|iOS)?\/(\d+)/, 90], ['Opera', /OPR\/(\d+)/, 76], ['Firefox', /Firefox\/(\d+)/, 90],
        ['Chrome', /Chrom(?:e|ium)\/(\d+)/, 90], ['Safari', /Version\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari\//, 14],
    ];
    for (const [name, pattern, minimum] of browsers) {
        const version = match(pattern);
        if (version) return { name, version, old: version < minimum };
    }
    return { name: '', version: 0, old: false };
}

export type PresenceState = 'online' | 'weak' | 'offline' | 'never';
export const presenceStates: PresenceState[] = ['online', 'weak', 'offline', 'never'];

export function stateOf(doc: Pick<PresenceDoc, 'lastSeen'> | null, now: number): PresenceState {
    if (!doc) return 'never';
    const age = now - time(doc.lastSeen);
    if (age >= OFFLINE_MS) return 'offline';
    if (age >= WEAK_MS) return 'weak';
    return 'online';
}

export interface PresenceTeam {
    uid: number;
    siteId?: string;
    siteName?: string;
    section?: string;
    sectionName?: string;
    kind?: 'onsite' | 'online';
    seatUid?: number;
    name: string;
    seat: string;
    members: string[];
    room?: string; zone?: string; host?: string; agentOnline?: boolean; pendingConfirmation?: boolean;
    mapped: string[];
    /** The capture device's connection, or null when the contest does not capture. */
    missingFeeds?: RequiredFeed[];
    capture: 'recording' | 'connected' | 'disconnected' | null;
}

export type AlertKind = 'sharedIp' | 'ipMismatch' | 'offline' | 'never' | 'multiIp' | 'noCapture' | 'oldBrowser';
const severity: AlertKind[] = ['sharedIp', 'ipMismatch', 'offline', 'never', 'multiIp', 'noCapture', 'oldBrowser'];

export interface PresenceAlert {
    kind: AlertKind;
    uid: number;
    seat: string;
    name: string;
    text: string;
    since: number | null;
}

export type ContestPhase = 'before' | 'running' | 'ended';

export function phaseOf(times: { beginAt: Date | string; endAt: Date | string }, now: number): ContestPhase {
    return now < time(times.beginAt) ? 'before' : now < time(times.endAt) ? 'running' : 'ended';
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

/** The monitor page's data: teams by room with their state, the counts, and the alerts. */
export function presenceSnapshot(teams: PresenceTeam[], docs: PresenceDoc[], times: { beginAt: Date | string; endAt: Date | string }, now: number) {
    const phase = phaseOf(times, now);
    const records = new Map(docs.map((doc) => [doc.uid, doc]));
    const rows = teams.map((team) => {
        const doc = records.get(team.uid) || null;
        const state = team.pendingConfirmation ? 'offline' : team.agentOnline || team.capture === 'recording' || team.capture === 'connected' ? 'online' : stateOf(doc, now);
        const recent = (doc?.ips || []).filter((entry) => now - time(entry.last) < IP_WINDOW_MS).map((entry) => normalizeIp(entry.ip));
        return {
            ...team, mapped: [...new Set(team.mapped.map(normalizeIp))],
            zone: [team.siteName, team.room, team.zone || team.sectionName || team.section].filter(Boolean).join(' · ') || zoneOf(team.seat), state, doc,
            lastSeen: doc ? time(doc.lastSeen) : null, firstSeen: doc ? time(doc.firstSeen) : null,
            ip: normalizeIp(doc?.ip || ''), recent,
            browser: doc ? browserOf(doc.ua) : null,
        };
    });
    const alerts: PresenceAlert[] = [];
    const add = (row: typeof rows[number], kind: AlertKind, text: string, since: number | null) => alerts.push({ kind, uid: row.uid, seat: row.seat, name: row.name, text, since });
    // Computers in use now, by address: two teams on one address is a swapped or shared seat.
    const active = rows.filter((row) => row.state === 'online' || row.state === 'weak');
    const activeSet = new Set(active);
    const byIp = new Map<string, typeof rows>();
    const network = (row: typeof rows[number]) => JSON.stringify([row.siteId, row.ip]);
    for (const row of active) {
        if (!row.ip) continue;
        let list = byIp.get(network(row));
        if (!list) { list = []; byIp.set(network(row), list); }
        list.push(row);
    }
    for (const row of rows) {
        const live = activeSet.has(row);
        const group = live && row.ip ? byIp.get(network(row)) : undefined;
        if (group && group.length > 1) {
            // Large NAT groups used to repeat the whole roster in every row.
            // The details pane derives peers on demand from the same snapshot.
            const label = group.length > 5
                ? `共 ${group.length} 队使用同一 IP ${row.ip}`
                : `与 ${group.filter(other => other !== row).map(other => other.seat || other.name).join('、')} 同一 IP ${row.ip}`;
            add(row, 'sharedIp', label, null);
        }
        if (live && row.ip && row.mapped.length && !row.mapped.includes(row.ip)) add(row, 'ipMismatch', `IP ${row.ip}，座位绑定 ${row.mapped.join('、')}`, null);
        if (phase === 'running' && row.state === 'offline') add(row, 'offline', '离线', row.lastSeen);
        if (phase === 'running' && row.state === 'never') add(row, 'never', '未登录', time(times.beginAt));
        if (row.recent.length > 1) add(row, 'multiIp', `10 分钟内 ${row.recent.length} 个 IP：${row.recent.join('、')}`, null);
        if (phase === 'running' && row.missingFeeds?.length) {
            const labels = { screen: '屏幕', webcam: '前置摄像头', rear: '后置机位' };
            add(row, 'noCapture', '缺少' + row.missingFeeds.map(k => labels[k]).join('、') + '，请通知主裁处理，选手可继续答题', null);
        } else if (phase === 'running' && live && row.capture && row.capture !== 'recording' && !row.missingFeeds) {
            add(row, 'noCapture', row.capture === 'connected' ? '已连接未采集屏幕' : '画面采集未连接', null);
        }
        if (row.browser?.old) add(row, 'oldBrowser', `${row.browser.name} ${row.browser.version}`, null);
    }
    alerts.sort((a, b) => severity.indexOf(a.kind) - severity.indexOf(b.kind) || collator.compare(a.seat || '~', b.seat || '~') || a.uid - b.uid);
    const flagged = new Map<number, AlertKind[]>();
    for (const alert of alerts) {
        let list = flagged.get(alert.uid);
        if (!list) { list = []; flagged.set(alert.uid, list); }
        list.push(alert.kind);
    }
    const zones = new Map<string, typeof rows>();
    for (const row of rows) {
        const zoneKey = row.seat || row.siteId ? row.zone : "\ufffd";
        let list = zones.get(zoneKey);
        if (!list) { list = []; zones.set(zoneKey, list); }
        list.push(row);
    }
    const counts = Object.fromEntries(presenceStates.map((state) => [state, rows.filter((row) => row.state === state).length])) as Record<PresenceState, number>;
    return {
        phase, now, counts, total: rows.length, agents: rows.filter(row => row.agentOnline).length,
        capture: teams.some((team) => team.capture !== null),
        zones: [...zones].sort(([a], [b]) => collator.compare(a, b)).map(([zone, list]) => ({
            zone: zone === "\ufffd" ? null : zone,
            teams: list.sort((a, b) => collator.compare(a.seat, b.seat) || collator.compare(a.name, b.name)).map(({ doc: _doc, ...row }) => ({ ...row, alerts: flagged.get(row.uid) || [] })),
        })),
        alerts,
    };
}

export type PresenceSnapshot = ReturnType<typeof presenceSnapshot>;
