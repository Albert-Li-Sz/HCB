// End-to-end on a private, ephemeral instance of the real Go demo. There is
// deliberately no option to provide an existing controller address or key.
// Run from repo root with node deploy/web/tests/demo.mjs (Go and Chrome needed).
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { launch, output, contest, plan } from './fixture.mjs';

const dir = await mkdtemp(join(tmpdir(), 'hcb-console-demo-'));
const keyPath = join(dir, 'key');
const cwd = fileURLToPath(new URL('../../', import.meta.url));
// CI can exercise the actual release binary. It still has to start a private
// demo on loopback. Never attach this test to an existing deployment.
const packaged = process.env.HCB_DEPLOY_TEST_BIN;
const exe = packaged ? resolve(packaged) : join(dir, process.platform === 'win32' ? 'hcb-deploy.exe' : 'hcb-deploy');
let child;
let browser;

async function startDemo() {
    if (!packaged) execFileSync('go', ['build', '-o', exe, './cmd/hcb-deploy'], { cwd });
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const listen = '127.0.0.1:' + server.address().port;
    await new Promise(resolve => server.close(resolve));
    child = spawn(exe, ['demo', '--count', '800', '--listen', listen, '--key-file', keyPath], { stdio: 'ignore' });
    for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null) throw Error('Isolated demo did not start');
        const key = await readFile(keyPath, 'utf8').catch(() => '');
        if (key.trim().length === 64) {
            await rm(keyPath);
            return { origin: 'http://' + listen, key: key.trim() };
        }
        await delay(50);
    }
    throw Error('Demo startup timed out');
}

async function run() {
    const { origin, key } = await startDemo();
    const api = async (path, token, body) => {
        const response = await fetch(origin + path, {
            method: body ? 'POST' : 'GET', redirect: 'error',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        if (!response.ok) throw Error('Demo endpoint returned HTTP ' + response.status);
        return response.json();
    };
    const data = await api('/v1/admin/state', key);
    assert.ok(data.demo && data.deployURL === origin);
    assert.equal(data.machines.length, 800);
    assert.ok(data.machines.every(m => m.state === 'pending'));
    browser = await launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', route => {
        if (new URL(route.request().url()).origin !== origin) {
            errors.push('External request');
            return route.abort();
        }
        return route.continue();
    });
    const act = key => page.locator(`[data-do="${key}"]`).first().click();
    const set = (key, value) => page.fill(`dialog [name="${key}"]`, String(value));
    const title = text => page.getByRole('heading', { name: text, exact: true }).first().waitFor();
    const submit = async () => {
        await page.click('dialog [type=submit]');
        await page.waitForFunction(() => !document.querySelector('#dialog-form').inert);
        const error = await page.locator('#dialog-error').innerText();
        if (error) throw Error(error);
    };
    const shot = async name => {
        assert.equal(await page.locator('#token').count(), 0);
        assert.equal(await page.inputValue('#key'), '');
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.activeElement?.blur());
        await page.screenshot({ path: output + 'demo-' + name + '.png', animations: 'disabled', caret: 'hide' });
    };
    await page.goto(origin);
    await page.fill('#key', key);
    await page.click('#login button');
    await page.waitForSelector('#demo');
    await shot('queue');
    await act('batches');
    await act('httpBudget');
    await title('全场 HTTP 限速');
    assert.equal(await page.inputValue('dialog [name=httpRate]'), '100');
    await set('httpRate', 80);
    await submit();
    assert.equal((await api('/v1/admin/state', key)).httpBytesPerSecond, 80 * 1024 ** 2);
    await act('queue');
    await act('create');
    await set('name', '主场馆 A 区');
    await set('area', 'A');
    await page.selectOption('[name=imageId]', data.images.find(image => image.kind === 'iso').id);
    for (const [name, value] of Object.entries({ ...contest, ...plan })) {
        if (name !== 'exclude') await set(name, value);
    }
    await page.check('[name=multicast]');
    await set('httpRate', 60);
    await set('group', '239.192.0.1:8091');
    await page.locator('.dialog-body').evaluate(node => node.scrollTop = 0);
    await shot('batch');
    await page.locator('.dialog-body').evaluate(node => node.scrollTop = node.scrollHeight);
    await shot('network');
    await submit();
    await act('pickAll');
    await act('stage');
    await title('选择安装目标');
    await page.click('#single');
    await page.locator('.mapping summary').click();
    await page.click('#auto-seat');
    await page.locator('.mapping summary').click();
    assert.equal(await page.locator('.disk-choice').count(), 800);
    await shot('staging');
    await submit();
    await title('核对分配预览');
    const rows = page.locator('.review-row');
    assert.equal(await rows.count(), 800);
    assert.match(await rows.first().innerText(), /10\.20\.4\.1\/21/);
    // Off-screen rows are intentionally rendered lazily. Inspect the last
    // record in the viewport just as an operator would, then return to the top.
    await rows.last().scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelector('.review-row:last-child')?.innerText.includes('10.20.7.32/21'));
    assert.match(await rows.last().innerText(), /10\.20\.7\.32\/21/);
    await page.locator('.dialog-body').evaluate(node => node.scrollTop = 0);
    await page.waitForFunction(() => document.querySelector('.review-row')?.innerText.includes('10.20.4.1/21'));
    await shot('preview');
    await submit();
    await act('httpBudget');
    await title('调整批次 HTTP 限速');
    assert.equal(await page.inputValue('dialog [name=httpRate]'), '60');
    await set('httpRate', 64);
    await submit();
    await act('pair');
    await title('新建 Desktop 配对');
    await shot('pairing');
    await submit();
    await title('配对密钥已生成');
    const pairKey = await page.inputValue('#token');
    assert.ok(/^[0-9a-f]{64}$/.test(pairKey));
    await page.keyboard.press('Escape');
    const desk = await api('/v1/desk/machines?' + new URLSearchParams(contest), pairKey);
    assert.equal(desk.machines.length, 800);
    assert.equal(desk.httpBytesPerSecond, 80 * 1024 ** 2);
    assert.equal(desk.batches[0].httpBytesPerSecond, 64 * 1024 ** 2);
    assert.ok(desk.batches[0].httpPlan.atRisk && desk.batches[0].httpPlan.fallback);
    assert.ok(desk.machines.every(m => m.availableRam >= m.requiredRam && !m.ramShortfall));
    const staged = desk.batches[0];
    const receipt = await api('/v1/desk/enroll', pairKey, {
        ...contest, deployBatchId: staged.id, batchId: randomBytes(12).toString('hex'), pairArea: staged.area,
        expiresAt: Date.now() + 3600_000,
        revisions: Object.fromEntries(desk.machines.map(m => [m.machineId, m.revision])),
        tokens: desk.machines.map(({ machineId }) => ({ machineId, token: randomBytes(32).toString('hex') })),
    });
    assert.equal(receipt.accepted.length, 800);
    await act('refresh');
    await page.getByText('Agent 邀请 800 / 800', { exact: true }).waitFor();
    await act('start');
    await title('审核并授权安装');
    await page.locator('dialog').getByText('可能超过授权期限。', { exact: true }).waitFor();
    await shot('review');
    await page.locator('.dialog-body').evaluate(node => node.scrollTop = node.scrollHeight);
    await shot('approval');
    assert.equal(await rows.count(), 800);
    await page.check('[data-ack]');
    await set('confirm', 'ERASE 800');
    await submit();
    await page.locator('tbody tr').first().getByText('多播接收').waitFor({ timeout: 25_000 });
    await page.waitForFunction(() => document.querySelector('tbody progress')?.value >= 25, undefined, { timeout: 20_000 });
    await shot('transfer');
    await page.waitForFunction(() => document.querySelector('[data-do="group"][data-id="4"] strong')?.textContent === '800', undefined, { timeout: 60_000 });
    await shot('ready');
    await act('machine');
    await title('首次启动自检');
    await shot('checks');
    await page.keyboard.press('Escape');
    const after = await api('/v1/admin/state', key);
    assert.ok(after.machines.every(m => m.state === 'done' && m.enrollment === 'delivered' && !m.report.checks.some(c => !c.ok)));
    assert.equal(new Set(after.machines.map(m => m.network.address)).size, 800);
    assert.equal(new Set(after.machines.map(m => m.seat)).size, 800);
    assert.ok(!JSON.stringify(after).includes(pairKey));
    assert.ok(!JSON.stringify(after).includes(key));
    await act('logout');
    assert.deepEqual(errors, []);
    console.log('Go demo and embedded console passed 800 registrations, address plans, Desktop invites, simulated multicast, installation and checks.');
}

try {
    await run();
} finally {
    if (browser) await browser.close();
    if (child && child.exitCode === null) {
        child.kill();
        await once(child, 'exit');
    }
    await rm(dir, { force: true, recursive: true });
}
