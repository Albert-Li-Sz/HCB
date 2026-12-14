import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redeem, saveConnection, watchConnection } from '../lib/live/relay-pairing';
import { assertRecordingRelay, relayStatus, relayTransport, setRelayConnection, uploadGrant } from '../lib/live/video-relay';

const origin = 'https://oj.example.org';
const url = 'https://media.example.org';
const backend = 'https://internal.example.org';
const key = 'x'.repeat(64);
const token = (extra = {}) => 'hcb1.' + Buffer.from(JSON.stringify({
    url, backend, origin, secret: 'nonce', expires: Math.floor(Date.now() / 1000) + 60, ...extra,
})).toString('base64url');

describe('site Relay connection', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        setRelayConnection();
    });
    it('checks the origin, lifetime, transport and node before replacing the connection', async () => {
        const probe = () => new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': origin } });
        const mock = vi.fn()
            .mockResolvedValueOnce(probe()).mockResolvedValueOnce(probe())
            .mockResolvedValueOnce(Response.json({ key }))
            .mockResolvedValueOnce(Response.json({ free: 300 }))
            .mockResolvedValueOnce(probe()).mockResolvedValueOnce(probe())
            .mockResolvedValueOnce(Response.json({ key }))
            .mockResolvedValueOnce(Response.json({}, { status: 503 }));
        vi.stubGlobal('fetch', mock);
        for (const input of [{ origin: url }, { expires: 1 }, { backend: 'http://example.org' }, { url: 'https://a:b@example.org' }]) {
            await expect(redeem(token(input), origin)).rejects.toThrow();
        }
        expect(mock).not.toHaveBeenCalled();
        const first = await redeem(token(), origin);
        expect(first).toEqual({ key, url, backend });
        expect(mock.mock.calls.slice(0, 3).map(call => call[0])).toEqual([url + '/v1/upload', url + '/v1/media', backend + '/v1/pair']);
        expect(mock.mock.calls[2][1].headers.Authorization).toBeUndefined();
        expect(mock.mock.calls[2][1].redirect).toBe('error');
        expect(mock.mock.calls[3][1].headers.Authorization).toBe('Bearer ' + key);
        setRelayConnection(first);
        await expect(redeem(token({ url: backend }), origin)).rejects.toThrow('状态检查失败');
        expect(uploadGrant({ id: '', ticket: 'test', bytes: 50, mime: 'video/mp4' }).url).toBe(url + '/v1/upload');
    });
    it('reloads workers, keeps broken configuration fail-closed, and prohibits direct recording', async () => {
        for (const name of ['URL', 'KEY', 'INTERNAL_URL', 'REQUIRED']) vi.stubEnv('HCB_RELAY_' + name, '');
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unreachable')));
        const dir = mkdtempSync(join(tmpdir(), 'hcb-watch-'));
        const file = join(dir, 'relay.json');
        const stop = watchConnection(file);
        try {
            expect(relayTransport()).toBe('direct');
            expect(relayTransport(true)).toBe('missing');
            await expect(assertRecordingRelay()).rejects.toThrow('需要 HCB Relay');
            saveConnection({ url, key, backend }, file);
            expect(statSync(file).mode & 0o777).toBe(0o600);
            await vi.waitFor(() => expect(relayTransport()).toBe('relay'), { timeout: 2500 });
            await expect(assertRecordingRelay()).rejects.toThrow('离线');
            writeFileSync(file, '{');
            await vi.waitFor(() => expect(() => uploadGrant({ id: '', ticket: '', bytes: 42, mime: 'video/mp4' })).toThrow(), { timeout: 2500 });
            expect(await relayStatus()).toEqual({ enabled: true, online: false });
            expect(relayTransport()).toBe('relay');
        } finally {
            stop();
            rmSync(dir, { force: true, recursive: true });
        }
    }, 8000);
});
