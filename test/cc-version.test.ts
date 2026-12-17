import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { makeCCVersionSource, verifyCCManifest } from '../lib/cc-version';

const path = '.github/cc-updates/preview/latest.json';
const raw = readFileSync(path);
const sig = readFileSync(path + '.sig', 'utf8').trim();

describe('CC admission fallback', () => {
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
