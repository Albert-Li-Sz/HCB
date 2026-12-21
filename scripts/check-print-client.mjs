// Verify the opaque claim IDs with a packaged client and two file-only printers.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const platform = process.platform === 'win32' ? 'windows' : process.platform;
const executable = 'hydro-print-client-' + platform + '-' + (process.arch === 'x64' ? 'amd64' : process.arch)
    + (platform === 'windows' ? '.exe' : '');
const folder = await mkdtemp(path.join(tmpdir(), 'hydro-print-test-'));
const program = path.join(folder, executable);
const jobs = [
    { id: 'a'.repeat(24) + '.' + '1'.repeat(24), printer: '保存到文件夹 1', title: 'a.cpp', fontSize: 10, lines: [[['', 'int main() {}']]] },
    { id: 'balloon-' + 'b'.repeat(24) + '.' + '2'.repeat(24), printer: '保存到文件夹 2', title: '气球', kind: 'receipt',
        receipt: { mode: 'driver', width: 80, lines: [{ text: 'A01', size: 'm' }] } },
];
const replies = new Map();
let sent = false, version, child, timer;
const { promise, resolve, reject } = Promise.withResolvers();
const server = createServer(async (request, response) => {
    try {
        let raw = '';
        for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw);
        const send = value => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
        switch (request.url) {
            case '/xcpcio-print/test/heartbeat':
                version = body.version;
                for (const job of jobs) assert.ok(body.printers.some(p => p.name === job.printer && p.message === folder));
                return send({ name: 'local', enabled: true, pollMs: 1000, preferences: {
                    [jobs[0].printer]: { enabled: true, kind: 'document', weight: 1 },
                    [jobs[1].printer]: { enabled: true, kind: 'receipt', weight: 1 },
                } });
            case '/xcpcio-print/test/next':
                if (sent) return send({ jobs: [] });
                sent = true;
                return send({ jobs });
            case '/xcpcio-print/test/report':
                assert.equal(body.status, 'printed');
                assert.equal(jobs.find(job => job.id === body.id)?.printer, body.printer);
                replies.set(body.id, body.status);
                send({ ok: true });
                if (replies.size === jobs.length) resolve();
                return;
            default: throw new Error('Unexpected route');
        }
    } catch (error) { response.writeHead(400).end(); reject(error); }
});
try {
    await copyFile(path.join(process.argv[2] || 'public/hydro-print-client', executable), program);
    await chmod(program, 0o755);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const connection = { url: 'http://127.0.0.1:' + server.address().port, id: 'test', token: 'local' };
    const code = 'hydro-print:' + Buffer.from(JSON.stringify(connection)).toString('base64url');
    child = spawn(program, ['-connect', code, '-to-folder', folder, '-folder-printers', '2'], {
        cwd: folder, stdio: 'ignore', env: { ...process.env, PATH: folder, HOME: folder },
    });
    child.on('error', reject);
    child.on('exit', code => reject(new Error('Print client exited early: ' + code)));
    timer = setTimeout(() => reject(new Error('Missing print reports')), 15000);
    await promise;
    // Explicitly pinned releases verify all six archived binaries by checksum instead.
    if (!process.env.HCB_PRINT_CLIENT_SUMS) {
        const expected = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
        assert.equal(version, expected, '打印客户端与插件版本不一致，请运行 pnpm build:print-client 和 pnpm build');
    }
    const pdfs = (await readdir(folder)).filter(name => name.endsWith('.pdf'));
    assert.equal(pdfs.length, jobs.length);
    for (const pdf of pdfs) assert.equal((await readFile(path.join(folder, pdf))).subarray(0, 5).toString(), '%PDF-');
    console.log(`Print client ${version}: both PDFs and exact claim IDs verified`);
} finally {
    clearTimeout(timer);
    if (child?.pid && child.exitCode === null && !child.signalCode) {
        const stopped = once(child, 'exit');
        child.kill();
        await stopped;
    }
    server.close();
    await rm(folder, { recursive: true, force: true });
}
