import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { coverageChanges, coverageSummary, streamStatus, type CoverageTeam } from '../resolver/public/js/capture-coverage.js';

const team: CoverageTeam = { uid: 8, name: '春雨队', seat: 'A-08', siteId: 'west', siteName: '西考点', sectionName: '第一机房',
    connected: true, required: ['screen', 'webcam', 'rear'], missing: [] };
function snapshot(changes: Partial<CoverageTeam>) {
    const item = { ...team, ...changes };
    return { online: Number(!item.missing.length), total: 1, teams: [item], missing: item.missing.length ? [item] : [] };
}

it('reports only changed required streams at the same site, including a second outage after recovery', () => {
    const ok = snapshot({}), gap = snapshot({ missing: ['rear', 'screen'] });
    expect(coverageSummary(gap)).toMatch(/主设备在线 1 \/ 1 队.*1 队画面缺失/);
    expect(streamStatus(gap.teams[0])).toBe('主设备在线 · 屏幕缺失 · 前摄正常 · 后置缺失');
    expect(coverageChanges(undefined, gap).text).toBe('');
    expect(coverageChanges(gap, snapshot({ missing: ['screen', 'rear'] })).text).toBe('');
    const both = coverageChanges(gap, snapshot({ missing: ['webcam', 'screen'] }));
    expect(both.text).toMatch(/新增缺失.*前摄.*已恢复.*后置/);
    expect(both.text).not.toContain('屏幕');
    expect(coverageChanges(gap, snapshot({ required: ['webcam'] })).text).toBe('');
    expect(coverageChanges(gap, snapshot({ siteId: 'east' })).text).toBe('');
    expect(coverageChanges(gap, ok).text).toMatch(/已恢复.*后置、屏幕/);
    expect(coverageChanges(ok, gap).warn).toBe(true);
});

const executablePath = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(existsSync);

it.skipIf(!executablePath)('updates the seat dialog in place, clears alerts on recovery and removes site data on revocation', async () => {
    const browser = await chromium.launch({ executablePath });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(3500);
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
        const runtimeJson = JSON.stringify({ dataUrl: '/data?siteId=west', title: '校赛', contestUrl: '/', timeZone: 'Asia/Shanghai', refreshMs: 60000 });
        let coverage = snapshot({}), revoked = false;
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: url.pathname.replace('/assets/', 'resolver/public/') });
            if (url.pathname.startsWith('/preview-hydro/')) return route.fulfill({ path: url.pathname.replace('/preview-hydro/', 'preview/hydro/') });
            if (url.pathname === '/presence') return route.fulfill({ contentType: 'text/html',
                body: env.render('xcpcio_presence.html', { codeBase: '/assets', siteView: true, runtimeJson }) });
            if (url.pathname !== '/data') return route.fulfill({ status: 204 });
            if (revoked) return route.fulfill({ status: 403 });
            return route.fulfill({ json: { now: Date.now(), counts: { online: 1 }, alerts: [], coverage, zones: [{ zone: 'A',
                teams: [{ ...team, state: 'online', alerts: [], members: [], mapped: [], recent: [] }] }] } });
        });
        const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.goto('https://hcb.invalid/presence');
        await page.locator('.presence-seat').getByText(/后置正常/).waitFor();
        coverage = snapshot({ missing: ['rear'] });
        await refresh();
        await page.getByText(/新增缺失.*后置/).waitFor();
        await page.getByText('查看监考队伍').click();
        for (const width of [1280, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(dark => document.documentElement.classList.toggle('theme--dark', dark), width === 390);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
        }
        await page.getByRole('button', { name: '查看机位' }).click();
        await page.locator('dialog').getByText(/后置缺失/).waitFor();
        coverage = snapshot({});
        await refresh();
        await page.locator('dialog').getByText(/后置正常/).waitFor();
        await page.getByRole('button', { name: '关闭' }).click();
        await page.getByText(/已恢复.*后置/).waitFor();
        await page.getByText('暂无画面缺失').waitFor();
        revoked = true;
        await refresh();
        await page.getByText(/权限已调整/).waitFor();
        expect(await page.locator('#hydro-presence').textContent()).not.toContain(team.name);
        expect(errors).toEqual([]);
    } finally { await browser.close(); }
}, 15000);
