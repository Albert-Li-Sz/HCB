// Optional end-to-end trial in the disposable Hydro profile. A small launch
// shim tells the isolated test browser which URL the real Go binary requested.
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { writeFile, readFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

module.exports = async function labRoomBrowser({ ctx, tid, host, read, change, group, staffSession }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    assert.match(host, /^http:\/\/127\.0\.0\.1:\d+$/);
    const { chromium } = require('playwright-core');
    const root = global.addons['hydro-scoreboard-xcpcio-plus'];
    const profile = process.env.HOME;
    const shim = join(profile, 'lab-browser');
    // The launch shim uses POSIX paths. Non-Linux hosts still check the actual Linux package.
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    const platform = 'linux-' + arch;
    const download = name => fetch(host + '/d/trial/contest/' + tid + '/submit-client/' + name, {
        redirect: 'manual', headers: { ...staffSession, Referer: host + '/d/trial/contest/' + tid },
    });
    assert.equal((await download('darwin-' + arch)).status, 404);
    const zip = await download(platform);
    assert.equal(zip.status, 200, 'contest-specific installer download');
    assert.match(zip.headers.get('content-type') || '', /^application\/zip/);
    const { readZip } = require(join(root, 'lib/ccs/zip.ts'));
    const entries = readZip(Buffer.from(await zip.arrayBuffer()), { maxFiles: 3, maxBytes: 16 << 20 });
    assert.deepEqual(entries.map(f => f.name).sort(), ['hcb-agent', ...(platform.startsWith('linux-') ? ['hcb-session'] : []), 'submit-server.json']);
    const config = entries.find(f => f.name === 'submit-server.json').data;
    assert.deepEqual(JSON.parse(config.toString()), { server: host + '/d/trial', tid: String(tid), room: true });
    const exe = entries.find(f => f.name === 'hcb-agent').data;
    assert.ok(exe.equals(await readFile(join(root, 'public/hydro-submit-client/hydro-submit-' + platform))));
    if (process.platform !== 'linux') return;
    const bin = join(profile, 'room-tools');
    await mkdir(bin);
    const env = { PATH: bin + ':' + process.env.PATH, HOME: profile, TMPDIR: profile };
    const downloaded = join(profile, 'hcb-agent');
    await writeFile(downloaded, exe, { mode: 0o700 });
    await writeFile(join(profile, 'submit-server.json'), config, { mode: 0o600 });
    await promisify(execFile)(downloaded, ['install', '--dir', bin], { cwd: profile, env, timeout: 5000 });
    const binary = join(bin, 'hcb-agent');
    await writeFile(shim, `#!/usr/bin/env node
        const last = process.argv.at(-1);
        const waiting = last.startsWith('--app=');
        const url = new URL(waiting ? last.slice(6) : last);
        if (url.hostname !== '127.0.0.1' || !/^#[0-9a-f]{64}$/.test(url.hash)) process.exit(2);
        require('node:fs').writeFileSync(require('node:path').join(process.env.HOME, waiting ? 'waiting' : 'admission'), url.href, { mode: 0o600 });
        setInterval(() => {}, 10000);
    `, { mode: 0o700 });
    const waiting = () => readFile(join(profile, 'waiting'), 'utf8').catch(() => '');
    const admission = () => readFile(join(profile, 'admission'), 'utf8').catch(() => '');
    const doctor = await promisify(execFile)(binary, ['doctor', '--browser', shim], { cwd: profile, env, timeout: 5000 });
    assert.ok(doctor.stdout.includes(String(tid)) && doctor.stdout.includes(host + '/d/trial'));
    assert.match(doctor.stdout, /已核对 · submit/);
    assert.match(doctor.stdout, /已核对 · printfile/);
    assert.equal(await waiting(), '', 'offline check must not launch the browser');
    assert.equal(await admission(), '');
    const wait = async (fn, message) => {
        for (let count = 0; count < 65; count++) {
            const result = await fn();
            if (result) return result;
            await delay(200);
        }
        throw Error(message);
    };
    await change('settings', { settings: { title: '大学生程序设计竞赛', english: 'Collegiate Programming Contest',
        minutes: 0, gate: 'manual', policy: 'auto' } });
    await change('pairing', { minutes: 10 });
    const browser = await chromium.launch(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: 'chrome', headless: true });
    const agent = spawn(binary, ['room', '--browser', shim], {
        cwd: profile, stdio: ['ignore', 'pipe', 'pipe'], env,
    });
    const stopped = once(agent, 'exit');
    try {
        const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
        page.setDefaultTimeout(9000);
        await page.goto(await wait(waiting, 'Agent did not start its waiting page'));
        await page.getByText('等待工作人员批准本机', { exact: true }).waitFor();
        assert.equal(new URL(page.url()).hash, '');
        const device = await wait(async () => (await read()).devices.find(d => d.state === 'pending'), 'Device not registered');
        await page.locator('#seat').fill('A1');
        await page.locator('#seat').press('Enter');
        await page.getByText('座位已暂存，本机获批后自动绑定。修改可取消。', { exact: true }).waitFor();
        await group('approve', [device.id]);
        await page.getByText('座位 A1 · 星河队', { exact: true }).waitFor();
        await page.getByText('Seat A1 · Star River', { exact: true }).waitFor();
        assert.ok(!(await admission()));
        for (const [seat, name] of [['AA-01', '镜湖队'], ['A-01', '星河队']]) {
            await page.locator('#correct').click();
            await page.locator('#seat').fill(seat);
            await page.locator('#seat').press('Enter');
            await page.getByText('座位 ' + seat.replace('-0', '') + ' · ' + name, { exact: true }).waitFor();
        }
        await change('pairing', { minutes: 0 });
        await page.locator('#correct').waitFor({ state: 'hidden' });
        assert.ok(!(await admission()));
        if (process.env.HCB_LAB_CAPTURE) await page.screenshot({ path: process.env.HCB_LAB_CAPTURE });
        await require('hydrooj').ContestModel.edit('trial', tid, { beginAt: new Date(Date.now() - 60000) });
        await group('release', [device.id]);
        const entryURL = await wait(admission, 'Agent did not receive its launch ticket after release');
        await wait(async () => (await read()).devices.some(d => d.id === device.id && d.launch === 'browser' &&
            d.state === 'released' && !d.loggedIn), 'Browser launch was not reported separately from Hydro login');
        const player = await browser.newPage();
        player.setDefaultTimeout(9000);
        // Hydro CLI runs the server handlers but has no web-theme renderer.
        // Serve the actual no-data entry template; the ticket exchange and
        // the following contest authorization are genuine Hydro requests.
        await player.route('**/hcb-agent/room/entry', async route => {
            if (route.request().method() !== 'GET') return route.continue();
            return route.fulfill({ contentType: 'text/html; charset=utf-8', path: join(root, 'templates/hcb_agent_room_entry.html') });
        });
        const target = host + '/d/trial/contest/' + tid;
        await player.route(target, route => route.continue({ headers: { ...route.request().headers(), accept: 'application/json',
            'x-requested-with': 'XMLHttpRequest' } }));
        const final = player.waitForResponse(r => r.url() === target);
        await player.goto(entryURL);
        const doc = await final;
        assert.equal(doc.status(), 200);
        assert.equal((await doc.json()).tsdoc.attend, 1);
        await wait(async () => (await read()).devices.some(d => d.id === device.id && d.loggedIn), 'No actual browser login');
        const current = await read();
        assert.equal(current.devices.filter(d => d.loggedIn).length, 1);
        assert.equal(current.devices.find(d => d.id === device.id).launch, undefined);
        await writeFile(join(bin, 'A.cpp'), '#include <cstdio>\nint main(){ puts("1"); }\n');
        const run = async (name, ...args) => (await promisify(execFile)(join(bin, name),
            args, { cwd: bin, env, timeout: 4500 })).stdout;
        assert.match(await run('submit', 'info'), /Alpha/);
        assert.match(await run('submit', 'A.cpp'), /已提交 A [a-f0-9]{24}/);
        const printed = await run('printfile', 'A.cpp');
        const receipt = printed.match(/打印回执：([a-f0-9]{24}-[a-f0-9]{32})/)?.[1];
        assert.ok(receipt && receipt.startsWith(String(tid)));
        assert.match(printed, /星河队 · 座位：A-01/);
        assert.match(await run('printfile', 'status', receipt), /已入队/);
        await group('revoke', [device.id]);
        await assert.rejects(run('submit', 'info'));
        await assert.rejects(run('printfile', 'status', receipt));
        await player.reload();
        assert.equal((await player.request.get(target, { headers: { accept: 'application/json' } })).status(), 403);
        console.log('OK Go room launch → school seat → bilingual page → real Hydro HTTP, submit, printfile and revocation');
    } finally {
        if (agent.exitCode === null) agent.kill('SIGTERM');
        await Promise.all([browser.close(), stopped]);
    }
};
