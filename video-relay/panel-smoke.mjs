// node video-relay/panel-smoke.mjs
// Standalone browser regression for the embedded control panel. Only
// deterministic in-memory responses are used, including the cleanup preview.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const base = 'https://relay.test/relay/admin/';
const contest = { key: 'system/' + 'd'.repeat(24), title: '现场赛 <模拟>', count: 40, bytes: 2 ** 30, ended: true };
const streams = Array.from({ length: 64 }, (_, i) => ({
    contest: contest.key, title: contest.title, device: 'PC-' + i, label: 'A-' + String(1 + Math.floor(i / 2)).padStart(2, '0'),
    stream: i % 2 ? 'webcam' : 'screen', viewers: i % 3, rx: 2 ** 32 + i, tx: i * 2 ** 20,
}));
const headers = { 'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'" };
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });

async function regression(width, colorScheme) {
    const page = await browser.newPage({ viewport: { width, height: 870 }, colorScheme, reducedMotion: 'reduce' });
    const errors = [], actions = [];
    let down = false, expired = false, storage = {}, sample = 0, delayed, truncated = false;
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', e => { if (e.text().includes('Content Security Policy')) errors.push(e.text()); });
    await page.route('**/*', async route => {
        const req = route.request(), name = req.url().slice(base.length);
        if (!req.url().startsWith(base)) return route.abort();
        if (['', 'admin.js', 'admin.css'].includes(name)) {
            return route.fulfill({ path: fileURLToPath(new URL(name || 'admin.html', import.meta.url)), headers });
        }
        if (req.method() !== 'POST' || req.headers()['x-hcb-admin'] !== '1') {
            errors.push('Unexpected request ' + req.url());
            return route.abort();
        }
        if (name === 'speed') {
            const n = req.postDataBuffer()?.length || 0;
            if (n && n !== (2 << 20)) errors.push('Unexpected test upload size ' + n);
            return route.fulfill({ body: n ? 'true' : Buffer.alloc(truncated ? 1024 : 2 << 20) });
        }
        const { action, storage: config } = req.postDataJSON();
        actions.push(action);
        if (expired) return route.fulfill({ status: 403, json: { error: '失效' } });
        if (action === 'metrics') {
            if (down) return route.fulfill({ status: 503, json: { error: '采样中断' } });
            sample++;
            return route.fulfill({ json: {
                at: 1750000000000 + sample * 2500, rx: (30 << 20) * sample, tx: (12 << 20) * sample, network: true,
                storage, streams, node: base, hydro: 'https://contest.test', diskOK: true, free: 2 ** 38, reserve: 2 ** 30,
                used: 2 ** 32, ram: 2 ** 34, cpu: 24, uptime: '3h', cores: 8,
            } });
        }
        if (action === 'save') {
            const { kind, host, root, region, port, user } = config;
            storage = { kind, host, root, region, port, user };
            return route.fulfill({ json: true });
        }
        if (delayed?.action === action) {
            await delayed.release;
            delayed = null;
        }
        const body = {
            preview: { ...contest, confirmation: 'sample' }, token: { token: 'fixture' },
            files: { files: [{ teamUid: 11, kind: 'clip', startAt: 1750000000000, stream: 'screen', bytes: 1000 }] },
            recordings: { contests: [contest] },
        }[action];
        if (!body) errors.push('Unexpected operation ' + action);
        return route.fulfill({ json: body || {} });
    });
    const $ = id => page.locator('#' + id);
    const has = (id, hasText) => $(id).filter({ hasText }).waitFor();
    const layout = async () => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, width + 'px ' + page.url());
        assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    };
    const open = async id => {
        await page.locator('nav a[href="#' + id + '"]').click();
        await page.locator('section[data-panel="' + id + '"]').waitFor();
        await layout();
    };
    const defer = async (action, trigger) => {
        let release;
        const matches = req => req.url() === base + 'api' && req.postDataJSON()?.action === action;
        delayed = { action, release: new Promise(resolve => { release = resolve; }) };
        await Promise.all([page.waitForRequest(matches), trigger.click()]);
        return async () => {
            const response = page.waitForResponse(res => matches(res.request()));
            release();
            await (await response).finished();
            await page.evaluate(() => new Promise(requestAnimationFrame));
        };
    };
    try {
        await page.goto(base);
        await has('usage', contest.title);
        await layout();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'title');
        await $('refresh').click();
        await page.locator('#graph[data-active]').waitFor();
        await $('graph').press('ArrowLeft');
        await has('sample', '上行');
        await $('graph').press('Escape');
        await has('sample', '方向键');
        down = true;
        await $('refresh').click();
        await has('alert', '采样中断');
        await has('usage', contest.title);
        assert.equal(await $('time').getAttribute('data-state'), 'down');
        down = false;
        await $('refresh').click();
        await $('alert').waitFor({ state: 'hidden' });
        await page.locator('#time[data-state=ok]').waitFor();

        await open('live');
        await has('pages', '64 路');
        await $('search').fill('a-0');
        await $('channel').selectOption('screen');
        await $('audience').selectOption('off');
        await has('pages', /^3 路/);
        assert.equal(await page.locator('#streams tbody tr').count(), 3);
        await $('search').fill('missing');
        await has('streams', '没有匹配');
        await $('search').fill('');
        await $('channel').selectOption('');
        await $('audience').selectOption('');
        const body = page.locator('#streams .scroll');
        await body.evaluate(el => { el.scrollTop = 190; });
        const before = await body.evaluate(el => el.scrollTop);
        assert.ok(before > 0);
        await $('refresh').click();
        await page.locator('#refresh:enabled').waitFor();
        assert.equal(await body.evaluate(el => el.scrollTop), before);
        await $('next').click();
        assert.equal(await body.evaluate(el => el.scrollTop), 0);

        await open('files');
        const view = page.getByRole('button', { name: '查看', exact: true });
        await view.click();
        await has('segments', 'UID 11');
        await $('closefiles').click();
        assert.ok(await view.evaluate(el => el === document.activeElement));
        const preview = page.getByRole('button', { name: '预览清理' });
        const finishPreview = await defer('preview', preview);
        await open('network');
        await open('files');
        await finishPreview();
        assert.ok(await $('review').isHidden());
        await preview.click();
        await $('review').waitFor();
        assert.ok(await $('cancel').evaluate(el => el === document.activeElement));
        await page.keyboard.press('Escape');
        await $('review').waitFor({ state: 'hidden' });
        assert.ok(!actions.includes('cleanup'));

        await open('pair');
        const finishToken = await defer('token', $('issue'));
        await open('storage');
        await open('pair');
        await finishToken();
        await page.waitForFunction(() => !document.getElementById('issue').disabled);
        assert.equal(await $('token').inputValue(), '');
        await $('issue').click();
        await $('token').waitFor();
        await open('storage');
        assert.equal(await $('token').inputValue(), '');
        const config = key => page.locator('[name="' + key + '"]');
        await config('root').fill('sample/hcb');
        await config('user').fill('fixture');
        await config('password').fill('fixture');
        await page.locator('button[value=save]').click();
        await has('configResult', '已保存');
        await page.waitForFunction(() => document.querySelector('[name=kind]').disabled);
        assert.equal(await config('password').inputValue(), '');
        storage = { kind: 'external' };
        await $('refresh').click();
        await $('settings').waitFor({ state: 'hidden' });
        await open('network');
        truncated = true;
        await $('speed').click();
        await has('alert', '测速数据不完整');
        truncated = false;
        await $('speed').click();
        await has('results', '浏览器下载');
        expired = true;
        await $('refresh').click();
        await has('alert', '重新登录');
        assert.equal(await page.locator('section:visible').count(), 0);
        await layout();
        assert.deepEqual(errors, []);
        console.log('Relay ' + width + ' ' + colorScheme + ' passed');
    } finally { await page.close(); }
}
try {
    await regression(1440, 'light');
    await regression(375, 'dark');
    await regression(320, 'light');
    await regression(800, 'dark');
} finally { await browser.close(); }
