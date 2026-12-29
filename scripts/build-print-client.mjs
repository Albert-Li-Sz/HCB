// Builds the print client (print-client/, Go standard library only) for every platform into
// print-client/dist: single files that need no installation. Requires Go 1.22 or later.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'print-client');
const dist = path.join(source, 'dist');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const targets = [['windows', 'amd64'], ['windows', 'arm64'], ['darwin', 'arm64'], ['darwin', 'amd64'], ['linux', 'amd64'], ['linux', 'arm64']];
const filename = (os, arch) => `hydro-print-client-${os}-${arch}${os === 'windows' ? '.exe' : ''}`;
// A release can deliberately retain a published client. Validate every input before replacing any output.
const manifest = process.env.HCB_PRINT_CLIENT_SUMS;
const pinned = new Map();
if (manifest) {
    const lines = (await readFile(manifest, 'utf8')).trim().split(/\r?\n/);
    for (const [os, arch] of targets) {
        const name = filename(os, arch);
        const program = await readFile(path.join(path.dirname(manifest), name));
        const hash = createHash('sha256').update(program).digest('hex');
        const matching = lines.map(line => line.trim().split(/\s+\*?/)).filter(fields => fields[1] === name);
        if (!program.length || matching.length !== 1 || matching[0].length !== 2 || matching[0][0].toLowerCase() !== hash) {
            throw new Error(`打印客户端 SHA-256 校验未通过 ${name}`);
        }
        pinned.set(name, program);
    }
    console.log(`Using the six print clients verified against ${path.basename(manifest)}`);
} else await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
execFileSync('go', ['test', './...'], { cwd: source, stdio: 'inherit' });
for (const [os, arch] of targets) {
    const name = filename(os, arch);
    if (manifest) await writeFile(path.join(dist, name), pinned.get(name), { mode: 0o755 });
    else execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-mod=readonly', '-ldflags', `-s -w -X main.version=${version}`, '-o', path.join(dist, name), '.'], {
        cwd: source, stdio: 'inherit', env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: '0', GOWORK: 'off' },
    });
    console.log(`${name}  ${((await stat(path.join(dist, name))).size / 1048576).toFixed(1)} MB`);
}
