import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultCaptureSettings, normalizeCaptureSettings, readCaptureSettings, streamAllowed } from '../lib/live/capture';
import { mediaLink, recordingTransfer, relayEnabled, relayStatus, relayTransport, sealRecording, uploadGrant, VideoBridge } from '../lib/live/video-relay';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('视频中转凭证', () => {
    const identity = ['domain/contest', 'desk', 3, 'archive', 'screen', 1, 101, '', '', ''];
    const mime = 'video/mp4';
    beforeEach(() => {
        vi.stubEnv('HCB_RELAY_KEY', 'x'.repeat(64));
        vi.stubEnv('HCB_RELAY_URL', 'https://media.example.test/');
        vi.stubEnv('HCB_RELAY_INTERNAL_URL', 'http://relay:8189');
    });
    it('绑定比赛、设备、队伍、用途、轨道、时间、评测记录、测试和文件属性', () => {
        vi.useFakeTimers();
        const t = recordingTransfer(identity, 20, mime);
        expect(recordingTransfer(identity, 20, mime, t.ticket)).toEqual(t);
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
        for (const session of ['a', 'b']) bridge.handle('one', { type: 'offer', session, stream: 'screen', viewer: session });
        await vi.waitFor(() => expect(viewer).toHaveBeenCalledTimes(2));
        expect(device).toHaveBeenCalledTimes(1);
        expect(call.mock.calls.filter(([m]) => m.op === 'publish')).toHaveLength(1);
        bridge.handle('one', { type: 'stop', session: 'a' });
        expect(device).toHaveBeenCalledTimes(1);
        missing = true;
        await bridge.heartbeat();
        expect(device).toHaveBeenLastCalledWith('one', expect.objectContaining({ type: 'stop' }));
        expect(viewer).toHaveBeenLastCalledWith('b', expect.objectContaining({ type: 'ended' }));
        expect(call.mock.calls.filter(([m]) => m.op === 'close')).toHaveLength(3);
    } finally { bridge.dispose(); }
});
