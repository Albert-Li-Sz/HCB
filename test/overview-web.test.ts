import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { pointsOverview } from '../lib/overview-points';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

it.skipIf(!chrome)('总览隐藏时暂停轮询，恢复时更新赛末窗口，撤权后隐藏原有内容', async () => {
    const browser = await chromium.launch({ executablePath: chrome });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3000);
        const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']));
        const html = env.render('xcpcio_overview.html', {
            codeBase: '/assets', tdoc: { title: 'IOI', rule: 'ioi' },
            runtimeJson: JSON.stringify({ dataUrl: '/data', refreshMs: 10000, timeZone: 'UTC' }),
        });
        let requests = 0;
        await page.route('**/*', route => {
            const path = new URL(route.request().url()).pathname;
            if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (path === '/assets/js/management-panel.js') return route.fulfill({ path: 'frontend/management-panel.js' });
            if (path.startsWith('/assets/')) return route.fulfill({ path: path.replace('/assets/', 'resolver/public/') });
            if (path !== '/data') return route.fulfill({ status: 204 });
            if (++requests > 2) return route.fulfill({ status: 403 });
            return route.fulfill({ json: pointsOverview({
                title: 'IOI', rule: 'ioi', beginAt: 0, endAt: 1200000, now: requests === 1 ? 600000 : 87600000,
                lockAt: null, pids: [1], entries: [], sites: null, standings: null, visibleRecords: false,
            }) });
        });
        await page.clock.install();
        await page.goto('http://overview.test/');
        const label = page.locator('#kpi-recent th');
        expect(await label.textContent()).toBe('近 10 分钟提交');
        const hide = (hidden: boolean) => page.evaluate(value => {
            Object.defineProperty(document, 'hidden', { value, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
        }, hidden);
        await hide(true);
        await page.clock.fastForward(60000);
        expect(requests).toBe(1);
        await hide(false);
        await page.getByText('赛末 10 分钟提交').waitFor();
        expect(await page.locator('#kpi-recent').getAttribute('title')).toMatch(/00:10:00.*00:20:00/);
        await page.clock.fastForward(11000);
        await page.getByRole('alert').waitFor();
        expect(await label.isVisible()).toBe(false);
        expect(requests).toBe(3);
    } finally {
        await browser.close();
    }
}, 15000);
