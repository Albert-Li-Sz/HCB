// Reproduce the committed client in an isolated directory. Never replace a developer's live/dist.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = await mkdtemp(path.join(tmpdir(), 'check-live-'));
try {
    for (const file of ['scripts/build-live.mjs', 'live/UPSTREAM.json', 'live/frontend.patch']) {
        const target = path.join(work, file);
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(path.join(root, file), target);
    }
    execFileSync(process.execPath, ['scripts/build-live.mjs'], { cwd: work, stdio: 'inherit' });
    execFileSync('git', ['diff', '--no-index', '--no-ext-diff', '--stat', '--exit-code',
        path.join(root, 'live/dist'), path.join(work, 'live/dist')], { stdio: 'inherit' });
    console.log('ICPC Live admin and overlay match the pinned upstream build.');
} finally {
    await rm(work, { recursive: true, force: true });
}
