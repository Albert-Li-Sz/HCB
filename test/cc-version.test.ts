import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeCCVersionSource, verifyCCManifest } from '../lib/cc-version';

const path = '.github/cc-updates/preview/latest.json';
const raw = readFileSync(path);
const sig = readFileSync(path + '.sig', 'utf8').trim();

describe('CC admission fallback', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it.each(['unavailable', 'disconnected', 'interrupted body'])('retries only the affected file for 500 seats on %s', async fault => {
        let attempts = 0;
        const fetch = vi.fn(async (url: string, { signal }: { signal: AbortSignal }) => {
            expect(signal).toBeInstanceOf(AbortSignal);
            if (!url.endsWith('.sig')) return new Response(new Uint8Array(raw));
            if (++attempts === 1) {
                if (fault === 'unavailable') return new Response(null, { status: 503 });
                if (fault === 'disconnected') throw new TypeError('fetch failed');
                return new Response(new ReadableStream({ start(c) { c.error(new TypeError('terminated')); } }));
            }
            return new Response(sig);
        });
        vi.stubGlobal('fetch', fetch);
        const check = makeCCVersionSource();
        const reports = await Promise.all(Array.from({ length: 500 }, () => check('preview')));
        expect(new Set(reports).size).toBe(1);
        expect(reports[0]).toMatchObject({ manifest: raw.toString('base64'), signature: sig });
        expect(attempts).toBe(2);
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(new Set(fetch.mock.calls.map(([, options]) => options.signal)).size).toBe(1);
    });
    it.each([404, 429, 503, 'retry-after', 'oversize', 'invalid'])('rejects %s without a retry storm or a stale fallback', async fault => {
        const fetch = vi.fn(async (url: string) => {
            if (url.endsWith('.sig')) return new Response(sig);
            if (fault === 'retry-after') return new Response(null, { status: 503, headers: { 'Retry-After': '60' } });
            if (typeof fault === 'number') return new Response(null, { status: fault });
            return new Response(fault === 'oversize' ? 'x'.repeat(1 + (1 << 20)) : 'invalid');
        });
        vi.stubGlobal('fetch', fetch);
        const check = makeCCVersionSource();
        await expect(check('preview')).rejects.toThrow();
        await expect(check('preview')).rejects.toThrow();
        expect(fetch).toHaveBeenCalledTimes(fault === 503 ? 3 : 2);
    });
    it('returns only original signed bytes from the requested channel', () => {
        const verified = verifyCCManifest('preview', raw, sig, 123);
        expect(verified).toEqual({ manifest: raw.toString('base64'), signature: sig, checkedAt: 123 });
        expect(() => verifyCCManifest('stable', raw, sig, 123)).toThrow();
        expect(() => verifyCCManifest('preview', raw.subarray(1), sig, 123)).toThrow();
        expect(() => verifyCCManifest('preview', raw, '', 123)).toThrow();
    });
    it('shares one validation across 500 seats, never falls back to an expired result, and retries', async () => {
        let now = 0;
        const read = vi.fn(async () => verifyCCManifest('preview', raw, sig, now));
        const check = makeCCVersionSource(read, () => now);
        expect(() => check('../anything')).toThrow();
        await Promise.all(Array.from({ length: 500 }, () => check('preview')));
        expect(read).toHaveBeenCalledTimes(1);
        now = 60_000;
        read.mockRejectedValueOnce(Error('network'));
        await expect(check('preview')).rejects.toThrow('network');
        await expect(check('preview')).rejects.toThrow('network');
        expect(read).toHaveBeenCalledTimes(2);
        now += 5000;
        await expect(check('preview')).resolves.toMatchObject({ checkedAt: now });
        expect(read).toHaveBeenCalledTimes(3);
    });
});
