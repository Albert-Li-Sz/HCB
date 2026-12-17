import { randomUUID } from 'node:crypto';
import { mkdirSync, rmdirSync, readFileSync, renameSync, rmSync, watchFile, unwatchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { configuredRegistry, primaryRelay, relayId, setRelayConnection, type RelayConnection, type RelayRegistry } from './video-relay';

export function relayFile() {
    const home = process.env.HYDRO_PROFILE ? resolve(homedir(), '.hydro/profiles', process.env.HYDRO_PROFILE) : join(homedir(), '.hydro');
    return join(home, 'hcb-relay.json');
}

function endpoint(raw: unknown) {
    if (typeof raw !== 'string' || raw.length > 1024) throw Error();
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        /^(localhost|127\..*|0\.0\.0\.0|\[::1\])$/i.test(url.hostname)) throw Error();
    return url.href.replace(/\/+$/, '');
}

// Only the site administrator can import a capability issued on a trusted node.
// Never relay existing credentials to a candidate endpoint or follow redirects.
export async function redeem(token: string, origin: string): Promise<RelayConnection> {
    if (!/^hcb1\.[A-Za-z0-9_-]{32,6000}$/.test(token)) throw Error('请粘贴完整的 Relay 配对 Token');
    let info, url, backend;
    try {
        info = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString());
        url = endpoint(info.url);
        backend = info.url === origin + '/relay' && info.backend === 'http://127.0.0.1:8189' ? info.backend : endpoint(info.backend);
    } catch { throw Error('Token 格式或 HTTPS 地址无效'); }
    if (info.origin !== origin) throw Error('Token 所属 Hydro 站点不匹配');
    if (!Number.isSafeInteger(info.expires) || info.expires <= Date.now() / 1000) throw Error('Token 已过期，请重新生成');
    const request = async (path: string, body: object, key?: string) => {
        try {
            return await fetch(backend + '/v1/' + path, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(7000),
                headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
                body: JSON.stringify(body),
            });
        } catch { throw Error('无法连接 Relay，请检查 HTTPS 和网络'); }
    };
    // The management URL may be on a private network. Check both browser
    // routes before spending the one-time credential on the management URL.
    for (const route of ['upload', 'media']) {
        const probe = await fetch(url + '/v1/' + route, {
            method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { Origin: origin },
        }).catch(() => null);
        if (probe?.status !== 204 || probe.headers.get('access-control-allow-origin') !== origin)
            throw Error('录像上传或回放入口不可用，请检查域名、证书和 Hydro 站点地址');
    }
    const response = await request('pair', { origin, token });
    if (!response.ok) throw Error('配对失败，请检查站点或重新生成 Token');
    const { key } = await response.json().catch(() => ({}));
    if (typeof key !== 'string' || key.length < 32 || /[\r\n]/.test(key)) throw Error('Relay 返回的凭据无效');
    const status = await request('status', {}, key);
    if (!status.ok || !Number.isFinite((await status.json().catch(() => ({}))).free))
        throw Error('Relay 状态检查失败，请修复节点后重新配对');
    return { url, backend, key };
}

function readRegistry(file: string): RelayRegistry {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const valid = (r: RelayConnection) => r && typeof r.key === 'string' && r.key.length >= 32 && typeof r.url === 'string' && typeof r.backend === 'string';
    if (!valid(data) || (data.nodes && Object.entries(data.nodes as Record<string, RelayConnection>).some(([id, item]) =>
        !valid(item) || id !== relayId(item.url) || item.url === data.url))) throw Error('节点配置损坏，请先恢复备份');
    return data;
}

// Serialize short read/modify/rename transactions between Hydro workers. Never
// keep a lock over pairing, an HTTP request or a database operation.
export function changeRegistry(edit: (current?: RelayRegistry) => RelayRegistry, file = relayFile()) {
    const lock = file + '.lock';
    try { mkdirSync(lock, { mode: 0o700 }); } catch { throw Error('节点配置正在更新，请稍后重试'); }
    try {
        let current: RelayRegistry | undefined;
        try { current = readRegistry(file); }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('无法读取节点配置，请检查文件');
            current = configuredRegistry();
        }
        const updated = edit(current);
        saveConnection(updated, file);
        setRelayConnection(updated);
        return updated;
    } finally { rmdirSync(lock); }
}
export function addNode(current: RelayRegistry | undefined, next: RelayConnection): RelayRegistry {
    if (!current) return next;
    if (current.url === next.url) return { ...next, name: next.name || current.name, nodes: current.nodes };
    const id = relayId(next.url);
    const old = current.nodes?.[id];
    return { ...current, nodes: { ...current.nodes, [id]: { ...next, name: next.name || old?.name } } };
}
export function editNode(current: RelayRegistry | undefined, id: string, name: string, disabled: boolean) {
    if (!current) throw Error('找不到该中转节点');
    if (id === primaryRelay) return { ...current, name, disabled };
    const item = current.nodes?.[id];
    if (!item || id !== relayId(item.url)) throw Error('找不到该中转节点');
    return { ...current, nodes: { ...current.nodes, [id]: { ...item, name, disabled } } };
}

export function saveConnection(next: RelayRegistry, file = relayFile()) {
    const temporary = file + '.' + randomUUID();
    try {
        writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true });
        renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
}

// All native PM2 workers read the same atomically replaced file. A broken
// file or a lost mount must never silently re-enable direct transport.
export function watchConnection(file = relayFile()) {
    let configured = false;
    const refresh = () => {
        try {
            const next = readRegistry(file);
            configured = true;
            setRelayConnection(next);
        } catch (e) {
            if (!configured && (e as NodeJS.ErrnoException).code === 'ENOENT') return;
            configured = true;
            setRelayConnection({ key: '', url: '', backend: '' });
        }
    };
    refresh();
    watchFile(file, { persistent: false, interval: 1000 }, refresh);
    return () => unwatchFile(file, refresh);
}
