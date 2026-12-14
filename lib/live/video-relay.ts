import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { RecordingError } from '../recording';

type Message = Record<string, unknown>;
const id = () => randomBytes(16).toString('hex');
export interface RelayConnection { url: string; backend: string; key: string }
let connection: RelayConnection | undefined;
const observers = new Set<() => void>();
export function onRelayChanged(refresh: () => void) {
    observers.add(refresh);
    return () => { observers.delete(refresh); };
}
export function setRelayConnection(next?: RelayConnection) {
    if (next?.key === connection?.key && next?.url === connection?.url && next?.backend === connection?.backend) return;
    connection = next;
    for (const refresh of observers) refresh();
}
export function relayEnabled() {
    return !!(connection || process.env.HCB_RELAY_URL || process.env.HCB_RELAY_INTERNAL_URL || process.env.HCB_RELAY_KEY || process.env.HCB_RELAY_REQUIRED === '1');
}
// A contest that has used the relay must survive missing environment
// variables (e.g. after a failed restart) without switching to direct media.
export function relayTransport(pinned = false) {
    return relayEnabled() ? 'relay' : pinned ? 'missing' : 'direct';
}
function config() {
    const key = connection?.key ?? (process.env.HCB_RELAY_KEY?.trim() || '');
    const url = connection?.url ?? (process.env.HCB_RELAY_URL?.trim().replace(/\/+$/, '') || '');
    const backend = connection?.backend ?? (process.env.HCB_RELAY_INTERNAL_URL?.trim().replace(/\/+$/, '') || url);
    if (key.length < 32 || !/^https:\/\/|^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/.test(url)
        || !/^https?:\/\//.test(backend)) throw new RecordingError('中转配置不完整，请检查地址和服务密钥', 503);
    return { key, url, backend };
}
export async function relayRequest<T = Message>(action: string, payload: Message = {}, timeout = 5500): Promise<T> {
    const { backend, key } = config();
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

export async function relayStatus() {
    if (!relayEnabled()) return { enabled: false, online: false };
    try {
        const status = await relayRequest('status', {}, 1800);
        return { ...status, enabled: true, online: true };
    } catch { return { enabled: true, online: false }; }
}

export async function assertRecordingRelay() {
    if (!relayEnabled()) throw new RecordingError('录像和试录需要 HCB Relay，请先在系统管理中连接视频中转', 409);
    if (!(await relayStatus()).online) throw new RecordingError('HCB Relay 离线，暂时无法开始录制', 503);
}

function sign(text: string) {
    return createHmac('sha256', config().key).update(text).digest('hex');
}
function ticket(meta: Message) {
    const body = Buffer.from(JSON.stringify(meta)).toString('base64url');
    return body + '.' + sign(body);
}

export interface Transfer {
    id: string; ticket: string; bytes: number; mime: string;
}
// All fields that determine ownership and use are bound. Clients never choose an object path.
export function recordingTransfer(identity: (string | number | null)[], bytes: number, mime: string, receipt?: unknown): Transfer {
    if (!Number.isSafeInteger(bytes) || bytes < 12 || bytes > 20 * 1024 * 1024) throw new RecordingError('无效录像大小', 413);
    if (!['video/mp4', 'video/webm'].includes(mime)) throw new RecordingError('无效录像格式', 415);
    const scope = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    if (receipt === undefined) {
        const key = id();
        return { id: key, bytes, mime, ticket: ticket({ op: 'upload', id: key, size: bytes, mime, exp: now + 600, scope }) };
    }
    if (typeof receipt === 'string' && /^[\w-]{1,2048}\.[\da-f]{64}$/.test(receipt)) {
        const [body, mac] = receipt.split('.');
        if (timingSafeEqual(Buffer.from(sign(body)), Buffer.from(mac))) {
            const g = JSON.parse(Buffer.from(body, 'base64url').toString());
            if (g.op === 'upload' && g.scope === scope && g.exp > now && g.size === bytes && g.mime === mime && /^[a-f0-9]{32}$/.test(g.id)) {
                return { id: g.id, ticket: receipt, bytes, mime };
            }
        }
    }
    throw new RecordingError('中转凭证已失效或录像归属已变更', 409);
}
export function uploadGrant(t: Transfer) {
    return { ticket: t.ticket, url: config().url + '/v1/upload' };
}
export async function sealRecording(t: Transfer) {
    const { sha256 } = await relayRequest('seal', { ticket: t.ticket });
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new RecordingError('中转文件校验失败', 503);
    return 'relay/' + t.id + '/' + sha256;
}
export function mediaLink(file: { path: string; bytes: number; mime: string }, download = false) {
    const [, key, hash] = /^relay\/([a-f0-9]{32})(?:\/([a-f0-9]{64}))?$/.exec(file.path) || [];
    if (!key) throw new RecordingError('中转文件标识无效', 404);
    const grant = ticket({ op: 'read', id: key, hash, size: file.bytes, mime: file.mime, exp: Math.floor(Date.now() / 1000) + 300 });
    return config().url + '/v1/media?ticket=' + grant + (download ? '&download=1' : '');
}
export async function deleteRelayFiles(paths: string[]) {
    const ids = paths.map(p => p.split('/')[1]);
    for (let n = 0; n < ids.length; n += 250) await relayRequest('delete', { ids: ids.slice(n, n + 250) }, 20000);
}
type Source = { id: string; device: string; stream: string; viewers: Set<string>; ready: Promise<void> };
type Watch = { id: string; viewer: string; source: Source };
type Send = (id: string, data: Message) => void;

// Lives only on the worker holding the capture socket. All staff and OBS offers
// arrive here after the existing per-contest authorization, even across PM2 workers.
export class VideoBridge {
    private sources = new Map<string, Source>();
    private publishes = new Map<string, Source>();
    private watches = new Map<string, Watch>();
    private timer?: NodeJS.Timeout;
    private checking = false;
    constructor(private device: Send, private viewer: Send, private call = (c: Message) => relayRequest('control', c)) {}
    private close(id: string) { void this.call({ op: 'close', id }).catch(() => {}); }
    private remove(session: string, reason?: string) {
        const watch = this.watches.get(session);
        if (!watch) return;
        this.watches.delete(session);
        this.close(watch.id);
        const p = watch.source;
        p.viewers.delete(session);
        if (reason) this.viewer(watch.viewer, { type: 'ended', session, reason });
        if (!p.viewers.size) {
            this.publishes.delete(p.id);
            this.sources.delete(p.device + '/' + p.stream);
            this.device(p.device, { type: 'stop', session: p.id });
            this.close(p.id);
        }
        if (!this.watches.size) { clearInterval(this.timer); this.timer = undefined; }
    }
    private end(p: Source, reason = '中转连接中断，正在重连') {
        for (const session of [...p.viewers]) this.remove(session, reason);
    }
    detach(device: string) {
        for (const p of this.sources.values()) if (p.device === device) this.end(p, '采集页已断开');
    }
    dispose() { for (const p of this.sources.values()) this.end(p); }
    async heartbeat() {
        if (this.checking) return;
        this.checking = true;
        const all = new Map([...this.watches].map(([session, w]) => [w.id, session]));
        const active = [...this.publishes.values()];
        try {
            const ids = [...active.map(p => p.id), ...all.keys()];
            for (let i = 0; i < ids.length; i += 2048) {
                const { missing } = await this.call({ op: 'lease', ids: ids.slice(i, i + 2048) });
                for (const key of missing as string[]) {
                    const p = this.publishes.get(key);
                    if (p) this.end(p);
                    else if (all.has(key)) this.remove(all.get(key)!, '中转画面已断开，正在重连');
                }
            }
        } catch { for (const p of active) this.end(p); }
        finally { this.checking = false; }
    }
    handle(device: string, m: Message) {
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
            source.ready = this.call({ op: 'publish', id: source.id, audio: stream === 'webcam' }).then(({ sdp }) => {
                if (!this.publishes.has(source.id)) return this.close(source.id);
                this.device(device, { type: 'offer', sdp, session: source.id, stream });
            });
            p = source;
        }
        const w: Watch = { id: id(), viewer: String(m.viewer), source: p };
        p.viewers.add(session);
        this.watches.set(session, w);
        this.timer ||= setInterval(() => { void this.heartbeat(); }, 10000).unref();
        void p.ready.then(async () => {
            if (this.watches.get(session) !== w) return;
            const { sdp } = await this.call({ op: 'watch', source: w.source.id, id: w.id, sdp: m.sdp });
            if (this.watches.get(session) !== w) return this.close(w.id);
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
