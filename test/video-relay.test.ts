import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCaptureSettings, normalizeCaptureSettings, readCaptureSettings, streamAllowed } from '../lib/live/capture';
import { addNode, editNode } from '../lib/live/relay-pairing';
import { deleteRelayFiles, onRelayChanged, relayId, relayNodes, setRelayConnection, mediaLink, recordingTransfer, relayEnabled, relayStatus, relayTransport, sealRecording, uploadGrant, VideoBridge } from '../lib/live/video-relay';

afterEach(() => {
    setRelayConnection();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('视频中转凭证', () => {
    const identity = ['domain/contest', 'desk', 3, 'archive', 'screen', 1, 101, '', '', ''];
    const mime = 'video/mp4';
    it('limits explicit venue HTTP media links to private addresses', () => {
        const link = () => mediaLink({ path: 'relay/' + 'a'.repeat(32), mime, bytes: 20 });
        vi.stubEnv('HCB_RELAY_URL', 'http://192.168.6.2:8189');
        vi.stubEnv('HCB_RELAY_ALLOW_LAN_HTTP', '');
        expect(link).toThrow();
        vi.stubEnv('HCB_RELAY_ALLOW_LAN_HTTP', '1');
        for (const ip of ['192.168.6.2', '10.4.3.2', '172.31.1.3']) {
            vi.stubEnv('HCB_RELAY_URL', 'http://' + ip + ':8189');
            expect(link()).toContain('http://' + ip + ':8189/');
        }
        for (const host of ['10.1.2.3.example.org', '172.32.1.1', '192.169.1.1', 'user@10.1.2.3']) {
            vi.stubEnv('HCB_RELAY_URL', 'http://' + host);
            expect(link).toThrow();
        }
    });
    beforeEach(() => {
        vi.stubEnv('HCB_RELAY_KEY', 'x'.repeat(64));
        vi.stubEnv('HCB_RELAY_URL', 'https://media.example.test/');
        vi.stubEnv('HCB_RELAY_INTERNAL_URL', 'http://relay:8189');
    });
    it('绑定比赛、设备、队伍、用途、轨道、时间、评测记录、测试和文件属性', () => {
        vi.useFakeTimers();
        const t = recordingTransfer(identity, 20, mime);
        expect(recordingTransfer(identity, 20, mime, t.ticket)).toEqual(t);
        const bucket = (key: typeof identity) => JSON.parse(Buffer.from(recordingTransfer(key, 20, mime).ticket.split('.')[0], 'base64url').toString()).device;
        expect(bucket(identity)).toBeTruthy();
        expect(bucket(identity)).toEqual(bucket([...identity.slice(0, 4), 'webcam', 2, 105, '', '', '']));
        expect(bucket(identity)).not.toEqual(bucket([identity[0], 'other', ...identity.slice(2)]));
        identity.forEach((_, i) => {
            const changed = [...identity];
            changed[i] = 'different';
            expect(() => recordingTransfer(changed, 20, mime, t.ticket)).toThrow(/归属/);
        });
        expect(() => recordingTransfer(identity, 21, mime, t.ticket)).toThrow();
        expect(() => recordingTransfer(identity, 20, 'video/webm', t.ticket)).toThrow();
        expect(() => recordingTransfer(identity, 20, mime, t.ticket + 'a')).toThrow();
        expect(() => recordingTransfer(identity, 0, mime)).toThrow();
        expect(() => recordingTransfer(identity, 20 * 1024 ** 2 + 1, mime)).toThrow();
        expect(() => recordingTransfer(identity, 100, 'text/html')).toThrow();
        vi.advanceTimersByTime(600000);
        expect(() => recordingTransfer(identity, 20, mime, t.ticket)).toThrow(/失效/);
    });
    it('多节点按比赛路由，改名不打断连接，切换后旧上传、回放与删除仍在原节点', async () => {
        const a = { url: 'https://a.example', backend: 'https://internal-a.example', key: 'a'.repeat(64) };
        const b = { url: 'https://b.example', backend: 'https://internal-b.example', key: 'b'.repeat(64) };
        const id = relayId(b.url);
        setRelayConnection(a);
        const changes: string[][] = [];
        const off = onRelayChanged(nodes => changes.push([...nodes]));
        const registry = addNode(a, b);
        setRelayConnection(registry);
        setRelayConnection(editNode(registry, id, '二号机', false));
        off();
        expect(changes).toEqual([[id], []]);
        expect(JSON.stringify(relayNodes())).not.toContain('internal');
        const transfer = recordingTransfer(identity, 20, mime, undefined, id);
        expect(uploadGrant(transfer).url).toBe(b.url + '/v1/upload');
        expect(recordingTransfer(identity, 20, mime, transfer.ticket, 'default')).toEqual(transfer);
        const mock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ sha256: 'e'.repeat(64) }));
        vi.stubGlobal('fetch', mock);
        const path = await sealRecording(transfer);
        expect(path).toBe('relay/' + id + '/' + transfer.id + '/' + 'e'.repeat(64));
        expect(mediaLink({ path, mime, bytes: 20 })).toMatch(/^https:\/\/b\.example\//);
        await deleteRelayFiles([path, 'relay/' + '1'.repeat(32)]);
        expect(mock.mock.calls.map(([url]) => url)).toEqual([b.backend + '/v1/seal', b.backend + '/v1/delete', a.backend + '/v1/delete']);
        expect(mock.mock.calls.map(([, init]) => (init.headers as any).Authorization)).toEqual([b, b, a].map(v => 'Bearer ' + v.key));
        setRelayConnection(a);
        expect(() => mediaLink({ path, mime, bytes: 20 })).toThrow();
    });
    it('仅通过内部地址确认落盘，播放凭证携带可用于恢复的散列', async () => {
        const hash = 'e'.repeat(64);
        const request = vi.fn(async () => Response.json({ sha256: hash }));
        vi.stubGlobal('fetch', request);
        const t = recordingTransfer(identity, 20, mime);
        expect(uploadGrant(t)).toEqual({ ticket: t.ticket, url: 'https://media.example.test/v1/upload' });
        const path = await sealRecording(t);
        expect(request).toHaveBeenCalledWith('http://relay:8189/v1/seal', expect.objectContaining({ method: 'POST', redirect: 'error' }));
        expect(path).toBe('relay/' + t.id + '/' + hash);
        const u = new URL(mediaLink({ path, bytes: 20, mime }, true));
        expect(u.origin).toBe('https://media.example.test');
        expect(u.searchParams.get('download')).toBe('1');
        const ticket = u.searchParams.get('ticket')!;
        const payload = JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString());
        expect(payload).toMatchObject({ op: 'read', id: t.id, hash, size: 20, mime });
        expect(payload.exp - Date.now() / 1000).toBeGreaterThan(298);
        expect(payload.exp - Date.now() / 1000).toBeLessThanOrEqual(300);
        expect(() => recordingTransfer(identity, 20, mime, ticket)).toThrow();
        expect(() => mediaLink({ path: '../secret', bytes: 20, mime })).toThrow();
    });
    it('只配密钥或强制中转时不降级，旧场次未部署中转可继续直连', async () => {
        vi.stubEnv('HCB_RELAY_URL', '');
        vi.stubEnv('HCB_RELAY_INTERNAL_URL', '');
        vi.stubEnv('HCB_RELAY_REQUIRED', '');
        expect(relayEnabled()).toBe(true);
        expect(await relayStatus()).toEqual({ enabled: true, online: false });
        expect(() => recordingTransfer(identity, 20, mime)).toThrow(/配置/);
        vi.stubEnv('HCB_RELAY_KEY', '');
        expect(relayEnabled()).toBe(false);
        expect(relayTransport(false)).toBe('direct');
        expect(relayTransport(true)).toBe('missing');
        vi.stubEnv('HCB_RELAY_REQUIRED', '1');
        expect(relayEnabled()).toBe(true);
    });
});

it('仅监考会立即撤销双路公开授权、留档和片段，退出后仍须重新开启', () => {
    const original = defaultCaptureSettings();
    original.enabled = true;
    original.recording.archive.enabled = original.recording.clips.enabled = true;
    const config = normalizeCaptureSettings({ monitorOnly: true }, original);
    expect(original.recording.archive.enabled).toBe(true);
    expect(config.recording.archive.enabled || config.recording.clips.enabled).toBe(false);
    expect(() => normalizeCaptureSettings({ allowBroadcast: true }, config)).toThrow(/仅监考/);
    expect(() => normalizeCaptureSettings({ recording: original.recording }, config)).toThrow(/仅监考/);
    const contest = { endAt: new Date(1000) };
    const stopped = normalizeCaptureSettings({ monitorOnly: false }, readCaptureSettings(config));
    for (const s of ['screen', 'webcam'] as const) {
        expect(streamAllowed(s, 'staff', config, contest, 2000)).toBe(true);
        expect(streamAllowed(s, 'overlay', config, contest, 2000)).toBe(false);
        expect(streamAllowed(s, 'overlay', stopped, contest, 2000)).toBe(false);
        expect(streamAllowed(s, 'overlay', readCaptureSettings({ enabled: true }), contest, 2000)).toBe(true);
    }
});

it('多人查看同一轨道只创建一个发布者，最后一人离开才释放，心跳丢失会结束会话', async () => {
    const device = vi.fn(), viewer = vi.fn();
    let missing = false;
    const call = vi.fn(async (m: Record<string, unknown>) => ({ sdp: 'mock', missing: missing ? m.ids : [] }));
    const bridge = new VideoBridge(device, viewer, call);
    try {
        for (const session of ['a', 'b']) bridge.handle('one', { type: 'offer', session, stream: 'screen', viewer: session },
            'system/test', { title: '训练赛', label: 'A17' });
        await vi.waitFor(() => expect(viewer).toHaveBeenCalledTimes(2));
        expect(device).toHaveBeenCalledTimes(1);
        expect(call.mock.calls.filter(([m]) => m.op === 'publish')).toHaveLength(1);
        expect(call).toHaveBeenCalledWith(expect.objectContaining({
            op: 'publish', device: 'one', contest: 'system/test', title: '训练赛', label: 'A17', stream: 'screen',
        }));
        bridge.handle('one', { type: 'stop', session: 'a' });
        expect(device).toHaveBeenCalledTimes(1);
        const leases = () => call.mock.calls.filter(([m]) => m.op === 'lease').map(([m]) => (m.ids as string[]).length);
        await bridge.heartbeat();
        await bridge.heartbeat(true);
        expect(leases()).toEqual([2, 1]);
        call.mockRejectedValueOnce(Error('control timeout'));
        await bridge.heartbeat(true);
        expect(viewer).toHaveBeenCalledTimes(2);
        expect(device).toHaveBeenCalledTimes(1);
        missing = true;
        await bridge.heartbeat(true);
        expect(leases()).toEqual([2, 1, 1, 1, 2]);
        expect(device).toHaveBeenLastCalledWith('one', expect.objectContaining({ type: 'stop' }));
        expect(viewer).toHaveBeenLastCalledWith('b', expect.objectContaining({ type: 'ended', reconnect: true }));
        expect(call.mock.calls.filter(([m]) => m.op === 'close')).toHaveLength(3);
    } finally { bridge.dispose(); }
});

it('控制通道短暂不可用时共用一次快速复查，确认会话丢失后才让两位观众重连', async () => {
    vi.useFakeTimers();
    const viewer = vi.fn();
    const call = vi.fn(async (m: Record<string, unknown>) => ({ sdp: 'mock', missing: m.ids }));
    const bridge = new VideoBridge(vi.fn(), viewer, call);
    for (const session of ['a', 'b']) bridge.handle('one', { type: 'offer', session, stream: 'screen', viewer: session });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewer).toHaveBeenCalledTimes(2);
    viewer.mockClear();
    call.mockClear().mockResolvedValueOnce({ sdp: '', missing: [] }).mockRejectedValueOnce(Error('offline'));
    await vi.advanceTimersByTimeAsync(2500);
    expect(viewer).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(250);
    const leases = call.mock.calls.filter(([m]) => m.op === 'lease').map(([m]) => (m.ids as string[]).length);
    expect(leases).toEqual([3, 1, 1, 3]);
    expect(viewer).toHaveBeenCalledTimes(2);
    for (const session of ['a', 'b']) {
        expect(viewer).toHaveBeenCalledWith(session, expect.objectContaining({ type: 'ended', session, reconnect: true }));
    }
    expect(vi.getTimerCount()).toBe(0);
});

it('持续离线时限制快速复查次数，恢复后保留有效会话，停止观看后取消探测', async () => {
    vi.useFakeTimers();
    const viewer = vi.fn();
    const call = vi.fn(async (_m: Record<string, unknown>) => ({ sdp: 'mock', missing: [] }));
    const bridge = new VideoBridge(vi.fn(), viewer, call);
    bridge.handle('one', { type: 'offer', session: 'a', stream: 'screen', viewer: 'a' });
    await vi.advanceTimersByTimeAsync(0);
    call.mockClear();
    for (let n = 0; n < 6; n++) call.mockRejectedValueOnce(Error('offline'));
    await vi.advanceTimersByTimeAsync(3749);
    expect(call).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(1249);
    expect(call).toHaveBeenCalledTimes(7);
    expect(viewer).toHaveBeenCalledTimes(1);
    bridge.dispose();
    expect(vi.getTimerCount()).toBe(0);
});

it('探测尚未返回时不并发请求，离开后迟到的失败不会重新启动探测', async () => {
    vi.useFakeTimers();
    const viewer = vi.fn();
    const call = vi.fn(async (_m: Record<string, unknown>) => ({ sdp: 'mock', missing: [] }));
    const bridge = new VideoBridge(vi.fn(), viewer, call);
    bridge.handle('one', { type: 'offer', session: 'a', stream: 'screen', viewer: 'a' });
    await vi.advanceTimersByTimeAsync(0);
    let fail!: () => void;
    call.mockClear().mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(Error('late')); }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(call).toHaveBeenCalledTimes(1);
    bridge.dispose();
    fail();
    await vi.advanceTimersByTimeAsync(2500);
    expect(viewer).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
});
