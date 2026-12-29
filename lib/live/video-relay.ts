import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hydrooj';
import { RecordingError } from '../recording';

type Message = Record<string, unknown>;
const probeIntervalMs = 1250;
const id = () => randomBytes(16).toString('hex');
export interface RelayConnection { url: string; backend: string; key: string; name?: string; disabled?: boolean }
export interface RelayRegistry extends RelayConnection { nodes?: Record<string, RelayConnection> }
let connection: RelayRegistry | undefined;
export const primaryRelay = 'default';
export const relayId = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 24);
export function relayNodes() {
    const root = connection ?? environment();
    if (!root?.url) return [];
    return [[primaryRelay, root] as const, ...Object.entries(connection?.nodes ?? {})].map(([id, item]) => ({
        id, name: item.name || item.url, url: item.url, disabled: !!item.disabled,
    }));
}
function environment() {
    const url = process.env.HCB_RELAY_URL?.trim().replace(/\/+$/, '') || '';
    return { key: process.env.HCB_RELAY_KEY?.trim() || '', url, backend: process.env.HCB_RELAY_INTERNAL_URL?.trim().replace(/\/+$/, '') || url, name: '', disabled: false };
}
export function configuredRegistry(): RelayRegistry | undefined {
    return connection ?? (environment().url ? environment() : undefined);
}
export function relayAvailable(node = primaryRelay) {
    const target = node === primaryRelay ? connection ?? environment() : connection?.nodes?.[node];
    return !!target?.url && !target.disabled && !!target.key;
}
export async function contestRelay(ctx: Context, key: string) {
    const configs: any = ctx.db.collection('xcpcio.live.capture.config' as never);
    const c = await configs.findOne({ _id: key }, { projection: { relayId: 1 } });
    return String(c?.relayId || primaryRelay);
}
const observers = new Set<(changed: Set<string>) => void>();
export function onRelayChanged(refresh: (changed: Set<string>) => void) {
    observers.add(refresh);
    return () => { observers.delete(refresh); };
}
export function setRelayConnection(next?: RelayRegistry) {
    if (JSON.stringify(next) === JSON.stringify(connection)) return;
    const old = configuredRegistry();
    connection = next;
    const changed = new Set<string>();
    for (const node of [primaryRelay, ...Object.keys(old?.nodes ?? {}), ...Object.keys(next?.nodes ?? {})]) {
        const a = node === primaryRelay ? old : old?.nodes?.[node], b = node === primaryRelay ? next : next?.nodes?.[node];
        if (a?.key !== b?.key || a?.backend !== b?.backend || a?.url !== b?.url || !!a?.disabled !== !!b?.disabled) changed.add(node);
    }
    for (const id of changed) checks.delete(id);
    for (const refresh of observers) refresh(changed);
}
export function relayEnabled() {
    return !!(connection || process.env.HCB_RELAY_URL || process.env.HCB_RELAY_INTERNAL_URL || process.env.HCB_RELAY_KEY || process.env.HCB_RELAY_REQUIRED === '1');
}
// A contest that has used the relay must survive missing environment
// variables (e.g. after a failed restart) without switching to direct media.
export function relayTransport(pinned = false) {
    return relayEnabled() ? 'relay' : pinned ? 'missing' : 'direct';
}
// Manual deployments in an isolated venue may expose the media port on an RFC 1918 IP.
// Token pairing and administrative panels continue to require TLS.
function mediaEndpoint(raw: string) {
    let url: URL;
    try { url = new URL(raw); } catch { return false; }
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]') return true;
    return process.env.HCB_RELAY_ALLOW_LAN_HTTP === '1'
        && /^(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+$/.test(url.hostname);
}

function config(node = primaryRelay) {
    const target = node === primaryRelay ? connection ?? environment() : connection?.nodes?.[node];
    if (!target || target.disabled) throw new RecordingError('本场指定的中转节点不可用', 503);
    const { key, url, backend } = target;
    if (key.length < 32 || !mediaEndpoint(url)
        || !/^https?:\/\//.test(backend)) throw new RecordingError('中转配置不完整，请检查地址和服务密钥', 503);
    return { key, url, backend };
}
export async function relayRequest<T = Message>(action: string, payload: Message = {}, timeout = 5500, node = primaryRelay): Promise<T> {
    const { backend, key } = config(node);
    // A stuck lease check must not block the next probe. SDP negotiation can take longer.
    if (action === 'control' && payload.op === 'lease') timeout = Math.min(timeout, probeIntervalMs);
    try {
        const response = await fetch(backend + '/v1/' + action, {
            method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout), redirect: 'error',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        });
        const result = await response.json();
        if (!response.ok) throw Error();
        return result as T;
    } catch { throw new RecordingError('视频中转暂时不可用，正在重试', 503); }
}

export interface RelayStatus extends Message { online: boolean; enabled?: boolean }

// Match the largest legal upload and the relay's stop-recording threshold.
const maxSegmentBytes = 20 * 1024 * 1024;
export function relayFreeBytes(status: unknown) {
    const { free, reserve, reserved = 0, recordingIssue } = (status || {}) as Message;
    if (recordingIssue === 'disk' || typeof free !== 'number' || !Number.isFinite(free) || free < 0 ||
        typeof reserve !== 'number' || !Number.isFinite(reserve) || reserve < 0 ||
        typeof reserved !== 'number' || !Number.isFinite(reserved) || reserved < 0) return null;
    return Math.max(0, free - reserve - reserved);
}

// Older relays expose free/reserve but do not test writability. Preserve their
// online-only behaviour when neither capability nor capacity was reported.
export function recordingHealth(status: RelayStatus) {
    const { online, recordable, recordingIssue } = status;
    const available = relayFreeBytes(status);
    let reason = '';
    if (!online) reason = '离线';
    else if (recordingIssue === 'disk') reason = '无法检查录像磁盘';
    else if (recordingIssue === 'write') reason = '录像目录不可写';
    else if (recordingIssue === 'space' || status.free === 0 || (available !== null && available < maxSegmentBytes))
        reason = '录像磁盘剩余空间不足';
    else if (recordable === false) reason = '录像存储不可用';
    return { recordable: !reason, reason };
}

async function readStatus(node: string): Promise<RelayStatus & { enabled: boolean }> {
    if (!relayEnabled() && node === primaryRelay) return { enabled: false, online: false };
    try {
        const status = await relayRequest('status', {}, 1800, node);
        return { ...status, enabled: true, online: true };
    } catch { return { enabled: true, online: false }; }
}

// Share status only while the request is in flight. New addresses, keys and
// restarts must not inherit a pending result from the old registry.
const checks = new Map<string, ReturnType<typeof readStatus>>();
export function relayStatus(node = primaryRelay) {
    const current = checks.get(node);
    if (current) return current;
    const pending: ReturnType<typeof readStatus> = readStatus(node).then(status => checks.get(node) === pending ? status : {enabled:true,online:false})
        .finally(() => { if (checks.get(node) === pending) checks.delete(node); });
    checks.set(node, pending);
    return pending;
}

export async function assertRecordingRelay(node = primaryRelay) {
    if (!relayEnabled()) throw new RecordingError('录像和试录需要 HCB Relay，请先在系统管理中连接视频中转', 409);
    const { reason } = recordingHealth(await relayStatus(node));
    if (reason) throw new RecordingError('HCB Relay ' + reason + '，暂时无法开始录制', 503);
}

function sign(text: string, node?: string) {
    return createHmac('sha256', config(node).key).update(text).digest('hex');
}
function ticket(meta: Message, node?: string) {
    const body = Buffer.from(JSON.stringify(meta)).toString('base64url');
    return body + '.' + sign(body, node);
}

export interface Transfer {
    id: string; ticket: string; bytes: number; mime: string; node?: string;
}
// All fields that determine ownership and use are bound. Clients never choose an object path.
export function recordingTransfer(identity: (string | number | null)[], bytes: number, mime: string, receipt?: unknown, node = primaryRelay): Transfer {
    if (!Number.isSafeInteger(bytes) || bytes < 12 || bytes > maxSegmentBytes) throw new RecordingError('无效录像大小', 413);
    if (!['video/mp4', 'video/webm'].includes(mime)) throw new RecordingError('无效录像格式', 415);
    // A fragment already uploaded before a switch must be sealed on its original node.
    // This hint only selects a configured key. The MAC and scoped identity are checked below.
    if (typeof receipt === 'string' && receipt.length <= 2113) {
        try {
            const hint = JSON.parse(Buffer.from(receipt.split('.')[0], 'base64url').toString())?.node || primaryRelay;
            if (typeof hint === 'string' && (hint === primaryRelay || /^[a-f0-9]{24}$/.test(hint))) node = hint;
        } catch { throw new RecordingError('中转凭证无效', 409); }
    }
    const scope = createHash('sha256').update(JSON.stringify(node === primaryRelay ? identity : [node, ...identity])).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    if (receipt === undefined) {
        const key = id();
        // Both tracks and all clip/segment times share one opaque contest-device quota.
        const device = sign(JSON.stringify(['recording-device', identity[0], identity[1]]), node);
        return { id: key, bytes, mime, node, ticket: ticket({ op: 'upload', id: key, size: bytes, mime, exp: now + 600, scope, node, device }, node) };
    }
    if (typeof receipt === 'string' && /^[\w-]{1,2048}\.[\da-f]{64}$/.test(receipt)) {
        const [body, mac] = receipt.split('.');
        if (timingSafeEqual(Buffer.from(sign(body, node)), Buffer.from(mac))) {
            const g = JSON.parse(Buffer.from(body, 'base64url').toString());
            if (g.op === 'upload' && g.scope === scope && g.exp > now && g.size === bytes && g.mime === mime && /^[a-f0-9]{32}$/.test(g.id)) {
                return { id: g.id, ticket: receipt, bytes, mime, node };
            }
        }
    }
    throw new RecordingError('中转凭证已失效或录像归属已变更', 409);
}
export function uploadGrant(t: Transfer) {
    return { ticket: t.ticket, url: config(t.node).url + '/v1/upload' };
}
export async function sealRecording(t: Transfer) {
    const { sha256 } = await relayRequest('seal', { ticket: t.ticket }, 5500, t.node);
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new RecordingError('中转文件校验失败', 503);
    return 'relay/' + (t.node && t.node !== primaryRelay ? t.node + '/' : '') + t.id + '/' + sha256;
}
export function relayObject(path: string) {
    const match = /^relay\/(?:([a-f0-9]{24})\/)?([a-f0-9]{32})(?:\/([a-f0-9]{64}))?$/.exec(path);
    if (!match) throw new RecordingError('中转文件标识无效', 404);
    return { node: match[1] || primaryRelay, id: match[2], hash: match[3] };
}
export function mediaLink(file: { path: string; bytes: number; mime: string }, download = false) {
    const { node, id: key, hash } = relayObject(file.path);
    const grant = ticket({ op: 'read', id: key, hash, size: file.bytes, mime: file.mime, exp: Math.floor(Date.now() / 1000) + 300 }, node);
    return config(node).url + '/v1/media?ticket=' + grant + (download ? '&download=1' : '');
}
export async function deleteRelayFiles(paths: string[]) {
    const groups = new Map<string, string[]>();
    for (const path of paths) {
        const { node, id } = relayObject(path);
        if (!groups.has(node)) groups.set(node, []);
        groups.get(node)!.push(id);
    }
    for (const [node, ids] of groups) {
        for (let n = 0; n < ids.length; n += 250) await relayRequest('delete', { ids: ids.slice(n, n + 250) }, 20000, node);
    }
}
type Source = { id: string; device: string; stream: string; viewers: Set<string>; registered?: boolean; ready: Promise<void> };
type Watch = { id: string; viewer: string; source: Source; registered?: boolean };
type Send = (id: string, data: Message) => void;

// Lives only on the worker holding the capture socket. All staff and OBS offers
// arrive here after the existing per-contest authorization, even across PM2 workers.
export class VideoBridge {
    private sources = new Map<string, Source>();
    private publishes = new Map<string, Source>();
    private watches = new Map<string, Watch>();
    private timer?: NodeJS.Timeout;
    private checking = false;
    private nextRenewal = 0;
    constructor(private device: Send, private viewer: Send, private call = (c: Message) => relayRequest('control', c)) {}
    private close(id: string) { void this.call({ op: 'close', id }).catch(() => {}); }
    private remove(session: string, reason?: string, reconnect = false) {
        const watch = this.watches.get(session);
        if (!watch) return;
        this.watches.delete(session);
        this.close(watch.id);
        const p = watch.source;
        p.viewers.delete(session);
        if (reason) this.viewer(watch.viewer, { type: 'ended', session, reason, reconnect });
        if (!p.viewers.size) {
            this.publishes.delete(p.id);
            this.sources.delete(p.device + '/' + p.stream);
            this.device(p.device, { type: 'stop', session: p.id });
            this.close(p.id);
        }
        if (!this.watches.size) { clearTimeout(this.timer); this.timer = undefined; }
    }
    private end(p: Source, reason = '中转连接中断，正在重连', reconnect = false) {
        for (const session of [...p.viewers]) this.remove(session, reason, reconnect);
    }
    detach(device: string) {
        for (const p of this.sources.values()) if (p.device === device) this.end(p, '采集页已断开');
    }
    dispose() { for (const p of this.sources.values()) this.end(p); }
    private scheduleProbe(failures = 0) {
        if (this.timer || !this.watches.size) return;
        // Cover one normal interval with faster retries, once per bridge, never per viewer.
        const delay = failures > 0 && failures <= 5 ? probeIntervalMs / 5 : probeIntervalMs;
        const timer = setTimeout(async () => {
            const healthy = await this.heartbeat(true);
            if (this.timer !== timer) return; // Disposed or replaced while the request was pending.
            this.timer = undefined;
            this.scheduleProbe(healthy ? 0 : failures + 1);
        }, delay).unref();
        this.timer = timer;
    }
    async heartbeat(probe = false) {
        if (this.checking || !this.publishes.size) return true;
        this.checking = true;
        try {
            // Probe one established publisher between renewals. Only a confirmed
            // loss triggers a full sweep. A transient control outage can leave RTP intact.
            if (probe && Date.now() < this.nextRenewal) {
                const first = this.publishes.values().next().value;
                if (!first?.registered) return true;
                const { missing } = await this.call({ op: 'lease', ids: [first.id] });
                if (!(missing as string[]).includes(first.id)) return true;
            }
            const all = new Map<string, string>();
            const ids: string[] = [];
            for (const p of this.publishes.values()) if (p.registered) ids.push(p.id);
            for (const [session, w] of this.watches) if (w.registered) {
                all.set(w.id, session);
                ids.push(w.id);
            }
            for (let i = 0; i < ids.length; i += 2048) {
                const { missing } = await this.call({ op: 'lease', ids: ids.slice(i, i + 2048) });
                for (const key of missing as string[]) {
                    const p = this.publishes.get(key);
                    const session = all.get(key);
                    if (p) this.end(p, undefined, true);
                    else if (session && this.watches.get(session)?.id === key) this.remove(session, '中转画面已断开，正在重连', true);
                }
            }
            this.nextRenewal = Date.now() + 9500;
            return true;
        } catch { return false; } // A control timeout alone does not mean the streams were lost.
        finally { this.checking = false; }
    }
    handle(device: string, m: Message, contest = '', sourceInfo?: { title: string; label: string }) {
        const session = String(m.session);
        if (m.type === 'stop') { this.remove(session); return; }
        if (m.type === 'ice') {
            const w = this.watches.get(session);
            if (w && w.source.device === device && m.candidate) void this.call({ op: 'ice', id: w.id, candidate: m.candidate }).catch(() => this.remove(session, '中转连接失败'));
            return;
        }
        if (m.type !== 'offer' || this.watches.has(session)) return;
        const stream = String(m.stream), key = device + '/' + stream;
        let p = this.sources.get(key);
        if (!p) {
            const source: Source = { id: id(), device, stream, viewers: new Set(), ready: Promise.resolve() };
            this.sources.set(key, source);
            this.publishes.set(source.id, source);
            source.ready = this.call({ op: 'publish', id: source.id, audio: stream === 'webcam', ...(contest ? { contest, device, stream, title: sourceInfo?.title, label: sourceInfo?.label } : {}) }).then(({ sdp }) => {
                if (!this.publishes.has(source.id)) return this.close(source.id);
                source.registered = true;
                this.device(device, { type: 'offer', sdp, session: source.id, stream });
            });
            p = source;
        }
        const w: Watch = { id: id(), viewer: String(m.viewer), source: p };
        p.viewers.add(session);
        this.watches.set(session, w);
        this.scheduleProbe();
        void p.ready.then(async () => {
            if (this.watches.get(session) !== w) return;
            const { sdp } = await this.call({ op: 'watch', source: w.source.id, id: w.id, sdp: m.sdp });
            if (this.watches.get(session) !== w) return this.close(w.id);
            w.registered = true;
            this.viewer(w.viewer, { type: 'answer', session, sdp });
        }).catch(() => { if (this.watches.get(session) === w) this.remove(session, '视频中转不可用，正在重试'); });
    }
    reply(device: string, message: Message) {
        const source = this.publishes.get(String(message.session));
        if (!source || source.device !== device) return;
        if (message.type === 'ended') this.end(source, '采集画面已停止');
        if (message.type === 'answer' && typeof message.sdp === 'string' && message.sdp.length <= 65536) {
            void this.call({ op: 'answer', id: source.id, sdp: message.sdp }).catch(() => this.end(source));
        }
        if (message.type === 'ice' && message.candidate) {
            void this.call({ op: 'ice', id: source.id, candidate: message.candidate }).catch(() => this.end(source));
        }
    }
}
