import { expect, test } from 'vitest';
import { nativeMatrix } from '../scripts/native-matrix.mjs';

test('native release matrix keeps all ten targets and skips unrelated apps only for known paths', () => {
    const full = nativeMatrix(null);
    expect(full).toHaveLength(10);
    expect(nativeMatrix(['cc/nsh.json'])).toHaveLength(6);
    expect(nativeMatrix(['desktop/ui/src/output.tsx'])).toHaveLength(4);
    expect(nativeMatrix(['resolver/public/js/screen-layout.js'])).toEqual(nativeMatrix(['desktop/go.mod']));
    expect(nativeMatrix(['cc/Cargo.lock', 'desktop/ui/Cargo.lock'])).toEqual(full);
    for (const shared of ['pnpm-lock.yaml', 'desktop/scripts/tools.mjs', '.github/workflows/ci.yml', 'unknown']) {
        expect(nativeMatrix([shared])).toEqual(full);
    }
    expect(nativeMatrix(['lib/screen-devices.ts', 'docs/usage.md', 'video-relay/main.go'])).toEqual([]);
});
