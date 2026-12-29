import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const pageSource = await readFile(new URL('../submit-client/room.html', import.meta.url), 'utf8');
const { names } = JSON.parse(await readFile(new URL('../logos/index.json', import.meta.url), 'utf8'));
const image = await readFile(new URL(`../logos/png/${names['nanjing university']}.png`, import.meta.url));
const nonce = 'roomMockNonce', token = 'a'.repeat(64);
const contest = {
    online: true, id: 'XG-020', title: '大学生程序设计竞赛', english: 'Collegiate Programming Contest',
    beginAt: Date.UTC(2026, 9, 1, 9), unlockAt: Date.UTC(2026, 9, 1, 8, 45),
};
const team = { seat: 'A-01', teamName: '星河队', teamEnglish: 'Team Galaxy', school: '南京大学', logo: '/logo', logoVersion: 'nj-u' };
let view = { online: false, state: 'pending' };
let logoAvailable = true;
const bindAttempts = [];
let enters = 0, initializations = 0;
const server = createServer(async (request, response) => {
    const send = (code, type, data) => response.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(data);
    const json = (code, data) => send(code, 'application/json', JSON.stringify(data));
    const url = new URL(request.url, 'http://localhost');
    const route = request.method + ' ' + url.pathname;
    if (route === 'GET /') {
        response.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'`);
        return send(200, 'text/html;charset=utf-8', pageSource.replaceAll('__HCB_ROOM_CSP__', nonce));
    }
    if (route === 'GET /logo' && logoAvailable) return send(200, 'image/png', image);
    if (route === 'GET /status') return json(200, { ...view, now: Date.now() });
    if (route === 'POST /init' || route === 'POST /bind' || route === 'POST /enter') {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (route === 'POST /init') {
            initializations++;
            return json(data.token === token ? 204 : 403);
        }
        if (route === 'POST /bind') {
            bindAttempts.push(data.seat);
            if (data.seat !== team.seat) return json(409, { error: '<img src="https://invalid.example/">private error' });
            view = { ...contest, ...team, state: 'waiting' };
            return json(204);
        }
        enters++;
        return json(204);
    }
    return json(404);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
    browser = await chromium.launch({
        ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
        headless: true,
    });
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, timezoneId: 'UTC' });
    const unexpectedRequests = [];
    const scriptErrors = [];
    await context.route('**/*', route => {
        const request = new URL(route.request().url());
        if (request.origin === origin) return route.continue();
        unexpectedRequests.push(request.href);
        return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => scriptErrors.push(error.message));
    await page.clock.install();
    const screenshot = async (name, fullPage = false) => {
        if (process.env.HCB_ROOM_SCREENSHOTS) {
            await page.screenshot({ path: join(process.env.HCB_ROOM_SCREENSHOTS, name + '.png'), fullPage, animations: 'disabled' });
        }
    };
    const see = (value) => page.getByText(value, { exact: true }).waitFor({ timeout: 5000 });
    const change = async (data, message) => {
        view = data;
        await page.clock.runFor(2700);
        if (message) await see(message);
    };
    const initialStatus = page.waitForResponse(origin + '/status');
    await page.goto(origin + '/#' + token);
    await initialStatus;
    await see('正在连接比赛服务');
    assert.deepEqual(await page.locator('html').evaluate(node => {
        const { backgroundColor, color, colorScheme } = getComputedStyle(node);
        return [backgroundColor, color, colorScheme];
    }), ['rgb(0, 0, 0)', 'rgb(255, 255, 255)', 'dark']);
    await change({ state: 'pending', deployment: 'closed', online: false, error: 'closed' }, '等待工作人员开启配机');
    await see('本机会自动重试，无需重新启动。');
    assert.equal(await page.locator('#bind').isVisible(), false);
    await change({ state: 'pending', deployment: 'mismatch', online: false }, '设备登记信息不匹配，请联系技术组');
    assert.equal(await page.locator('#bind').isVisible(), false);
    await change({ state: 'pending', deployment: 'denied', online: false }, '本机登记未获准，正在自动重试');
    await see('请工作人员核对当前考点和配机时段。');
    await screenshot('room-registration');
    await change({ ...contest, state: 'pending', deployment: 'expired' }, '登记凭据已过期，请工作人员手动批准本机。');
    await change({ ...contest, state: 'pending', deployment: 'manual' }, '自动登记未通过，请工作人员核对本机编号并批准。');
    await screenshot('room-approval');
    await change({ ...contest, state: 'pending' }, '等待工作人员批准本机');
    assert.equal(initializations, 1);
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.locator('#bind').isVisible(), true);
    await page.fill('#seat', 'B20');
    await page.press('#seat', 'Enter');
    await see('座位已暂存，本机获批后自动绑定。修改可取消。');
    assert.deepEqual(bindAttempts, []);
    await change({ ...contest, state: 'unbound', canBind: true }, '工作人员配机');
    await see('座位已占用或配机状态有变化，请核对后重试。');
    assert.deepEqual(bindAttempts.splice(0), ['B-20']);
    await page.fill('#seat', '');
    await see('绑定');
    await screenshot('room-seat');
    assert.equal(await page.locator('#seat').evaluate(node => node === document.activeElement), true);
    const seat = page.locator('#seat');
    const assigned = { ...contest, siteName: '东校区主馆', state: 'unbound', canBind: true, pairArea: 'A', suggestedSeat: 'A-01' };
    await change(assigned, '已填入安装时指定的座位，请核对桌签后绑定。');
    assert.equal(await seat.inputValue(), 'A-01');
    assert.deepEqual(bindAttempts, []);
    await screenshot('room-assigned');
    await seat.fill('A2');
    await change(assigned, '本机只可绑定 A 区座位，请输入完整桌签。');
    assert.equal(await seat.inputValue(), 'A2');
    await seat.fill('');
    await change(assigned);
    assert.equal(await seat.inputValue(), '');
    await change({ ...contest, state: 'unbound', canBind: true }, '工作人员配机');
    await seat.fill('01');
    await seat.press('Enter');
    await see('请输入座位号，例如 A1 或 A-01。');
    assert.deepEqual(bindAttempts, []);
    await seat.fill('A-1');
    await seat.press('Enter');
    await see('请核对桌签上的完整座位号。');
    assert.equal(await seat.inputValue(), 'A-1');
    assert.deepEqual(bindAttempts, []);
    await seat.fill('B-01');
    await seat.press('Enter');
    await see('座位已占用或配机状态有变化，请核对后重试。');
    assert.equal(await seat.inputValue(), 'B-01');
    assert.deepEqual(bindAttempts, ['B-01']);
    await seat.fill('A1');
    await seat.press('Enter');
    await see('座位 A1 · 星河队');
    await see('Seat A1 · Team Galaxy');
    await see('Desktop opens at 08:45 · Contest starts at 09:00');
    await page.locator('#emblem img').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('img').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 768);
    await screenshot('room-desktop');
    await page.evaluate(() => {
        window.idleObserver = new MutationObserver(records => { window.idleWrites += records.length; });
        window.idleWrites = 0;
        window.idleObserver.observe(document.querySelector('main'), { subtree: true, attributes: true, childList: true, characterData: true });
    });
    await page.clock.runFor(5500);
    assert.equal(await page.evaluate(() => {
        window.idleObserver.disconnect();
        return window.idleWrites;
    }), 0, 'unchanged status refresh must not mutate the waiting screen');

    await change({ ...contest, ...team, state: 'waiting', canCorrect: true, pairArea: 'A', siteName: '东校区主馆' }, '考点 / Site · 东校区主馆');
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), 768);
    await screenshot('room-verified');
    await page.locator('#correct').click();
    await screenshot('room-correction', true);
    await seat.fill('AA-01');
    await seat.press('Enter');
    await see('本机只可绑定 A 区座位。');
    assert.deepEqual(bindAttempts, ['B-01', 'A-01']);
    await page.locator('#cancel-correction').click();
    assert.equal(await seat.isVisible(), false);
    await page.locator('#correct').click();
    await seat.fill('A-02');
    await seat.press('Enter');
    await see('座位已占用或配机状态有变化，请核对后重试。');
    assert.equal(await seat.inputValue(), 'A-02');
    await see('座位 A1 · 星河队');

    await change({ ...contest, ...team, state: 'waiting', override: 'hold' }, '本机暂缓放行，请等候工作人员通知');
    await screenshot('room-hold');
    assert.equal(await seat.isVisible(), false);
    assert.equal(await page.locator('#correct').isVisible(), false);
    assert.equal(enters, 0);
    await change({ ...view, online: false }, '比赛服务已断开，正在自动重连');
    assert.equal(await page.locator('#identity').isVisible(), false);
    assert.equal(await page.locator('img').count(), 0);
    for (let n = 0; n < 5; n++) await page.clock.runFor(2700);
    await see('如长时间无法恢复，请联系工作人员检查本机。');
    await screenshot('room-offline');

    const replacement = {
        ...contest, ...team, state: 'waiting', seat: 'B-01', teamName: '<img src=invalid> 新队',
        teamEnglish: 'Replacement Team', school: '备用学校', logo: 'https://invalid.example/logo',
    };
    await change(replacement, '座位 B1 · <img src=invalid> 新队');
    await see('备用学校');
    assert.equal(await page.locator('img').count(), 0);
    logoAvailable = false;
    await change({ ...replacement, logo: '/logo', logoVersion: 'missing' }, '备用学校');
    await page.locator('#emblem img').waitFor({ state: 'detached', timeout: 5000 });
    logoAvailable = true;
    const released = { ...contest, ...team, state: 'released' };
    await change({ ...released, network: 'pending' }, '正在配置座位网络');
    await page.locator('#emblem img').waitFor({ timeout: 5000 });
    await screenshot('room-network');
    await change({ ...released, network: 'checking' }, '正在核对新连接与座位');
    await change({ ...released, network: 'denied' }, '座位网络尚未就绪');
    assert.equal(enters, 0);
    await screenshot('room-network-failed');
    await change({ ...contest, ...team, state: 'released', network: 'ready' }, '比赛浏览器已启动，等待 Hydro 确认入场');
    await screenshot('room-released');
    await page.clock.runFor(2700);
    assert.equal(enters, 1);
    await change({ ...contest, ...team, state: 'opened' }, '比赛页面已打开');
    await change({ ...contest, ...team, state: 'revoked' }, '本机的比赛授权已撤销');
    await screenshot('room-revoked');
    assert.equal(await page.locator('#identity').isVisible(), false);
    assert.equal(await seat.isVisible(), false);
    await change({ ...contest, state: 'unbound' }, '等待工作人员开启配机');
    assert.equal(await seat.isVisible(), false);
    const spare = { ...contest, state: 'unbound', canBind: true, pairArea: 'A', replacementOnly: true };
    await change({ ...spare, needsKiosk: true }, '请技术组启动强制全屏候赛');
    assert.equal(await seat.isVisible(), false);
    await change(spare, '备用机绑定座位');
    await see('Enter a seat released for replacement in area A.');
    await screenshot('room-spare');
    assert.equal(await seat.inputValue(), '');
    assert.equal(await seat.evaluate(node => node === document.activeElement), true);
    const attempts = bindAttempts.length;
    await seat.fill('B-01');
    await seat.press('Enter');
    await see('本机只可绑定 A 区座位。');
    assert.equal(bindAttempts.length, attempts);
    await seat.fill('A-02');
    await seat.press('Enter');
    await see('该座位暂不可换机，请联系管理员核对原机解绑状态。');
    await change({ ...contest, state: 'revoked' }, '本机的比赛授权已撤销');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await change(spare, '备用机绑定座位');
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    assert.equal(await seat.inputValue(), '');
    assert.equal(await page.locator('#bind-error').isVisible(), false);
    await page.setViewportSize({ width: 320, height: 640 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await screenshot('room-spare-narrow', true);
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    await see('备用机绑定座位');
    assert.equal(await seat.evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
    await screenshot('room-high-contrast', true);
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'none' });
    await seat.fill('a-01');
    await seat.press('Enter');
    await see('座位 A1 · 星河队');
    assert.deepEqual(bindAttempts.slice(attempts), ['A-02', 'A-01']);
    assert.equal(enters, 1);
    await change({ ...contest, ...team, state: 'released', manualLogin: true }, '请使用本队账号登录。');
    await see('比赛浏览器已启动，等待 Hydro 确认入场');
    assert.equal(enters, 2);
    await change({ ...contest, state: 'ended' }, '本场比赛已结束');

    logoAvailable = true;
    view = { ...contest, ...team, state: 'waiting', teamName: '长名称'.repeat(24), teamEnglish: 'A long team name '.repeat(10) };
    await page.setViewportSize({ width: 320, height: 640 });
    await page.clock.runFor(2700);
    await page.locator('#identity').waitFor({ timeout: 5000 });
    await page.locator('#emblem img').waitFor({ timeout: 5000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.equal(await page.locator('#team-zh').textContent(), '座位 A1 · ' + view.teamName);
    assert.deepEqual(unexpectedRequests, []);
    assert.deepEqual(scriptErrors, []);
    await screenshot('room-narrow', true);
    console.log('Agent room page passed desktop and narrow loopback mock checks');
} finally {
    await browser?.close();
    server.close();
}
