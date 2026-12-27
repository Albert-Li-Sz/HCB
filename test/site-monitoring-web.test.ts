import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';
import { presenceSnapshot } from '../lib/presence';

const executablePath = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

it.skipIf(!executablePath)('switches the presence list in place and drops site data as soon as permission is lost', async () => {
    const browser = await chromium.launch({ executablePath });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(4000);
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const base = '/d/school/contest/607700000000000000000000';
        const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
        const data = { codeBase: '/assets', siteView: true, tdoc: { title: '多考点校赛' }, selectedSite: 'west',
            viewerSites: [{ id: 'west', name: '西校区' }, { id: 'remote', name: '网络考点' }],
            runtimeJson: JSON.stringify({ title: '多考点校赛', dataUrl: base + '/presence/data?siteId=west', contestUrl: base,
                seatsUrl: base + '/workstations', timeZone: 'Asia/Shanghai', refreshMs: 60000 }) };
        const teams = [
            { uid: 2, siteId: 'west', siteName: '西校区', sectionName: '第一机房', kind: 'onsite' as const,
                seat: '西校区 · A-01', name: '现场队', members: [], mapped: [], capture: null },
            { uid: 3, siteId: 'remote', siteName: '网络考点', sectionName: '远程区', kind: 'online' as const,
                seat: '', name: '远程队', members: [], mapped: [], capture: null },
        ];
        let pages = 0;
        let revoked = false;
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: url.pathname.replace('/assets/', 'resolver/public/') });
            if (url.pathname.startsWith('/preview-hydro/')) return route.fulfill({ path: url.pathname.replace('/preview-hydro/', 'preview/hydro/') });
            if (url.pathname === base + '/presence') {
                pages++;
                return route.fulfill({ contentType: 'text/html', body: env.render('xcpcio_presence.html', data) });
            }
            if (url.pathname !== base + '/presence/data') return route.fulfill({ status: 204 });
            if (revoked) return route.fulfill({ status: 403 });
            const siteId = url.searchParams.get('siteId');
            const now = Date.now();
            return route.fulfill({ json: presenceSnapshot(teams.filter(team => !siteId || team.siteId === siteId), [],
                { beginAt: new Date(now + 3000), endAt: new Date(now + 9000) }, now) });
        });
        await page.goto('https://hcb.invalid' + base + '/presence?siteId=west#seats');
        const selector = page.locator('#presence-site');
        expect(await selector.inputValue()).toBe('west');
        expect(await page.locator('#collect-config').count()).toBe(0);
        await page.getByRole('button', { name: /现场队/ }).click();
        expect(await page.locator('dialog a').getAttribute('href')).toContain('/workstations?siteId=west');
        await page.getByRole('button', { name: '关闭' }).click();
        await selector.selectOption('remote');
        const online = page.getByRole('button', { name: /远程队/ });
        await online.waitFor();
        expect(page.url()).toContain('siteId=remote#seats');
        expect(await page.locator('#map').textContent()).not.toMatch(/现场队|无座位/);
        await online.click();
        expect(await page.locator('dialog a').count()).toBe(0);
        await page.getByRole('button', { name: '关闭' }).click();
        await selector.selectOption('');
        await page.getByRole('button', { name: /现场队/ }).waitFor();
        expect(await page.locator('.presence-seat').count()).toBe(2);
        for (const width of [1280, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(dark => document.documentElement.classList.toggle('theme--dark', dark), width === 390);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
        }
        revoked = true;
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.getByText(/权限已调整/).waitFor();
        expect(await page.locator('.presence-seat').count()).toBe(0);
        expect(pages).toBe(1);
        expect(errors).toEqual([]);
    } finally { await browser.close(); }
}, 15000);

it.skipIf(!executablePath)('pins Desktop camera and replay URLs to the site chosen when opening the surface', async () => {
    const browser = await chromium.launch({ executablePath });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(4000);
        const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates']), { autoescape: true });
        const domain = 'school', contest = '607700000000000000000000';
        const origin = 'https://hcb.invalid', base = '/d/' + domain + '/contest/' + contest;
        const pagePath = '/d/' + domain + '/hcb-desktop/picture';
        const viewer = '/js/hydro-capture-viewer.js';
        const sockets: string[] = [];
        await page.routeWebSocket('**/live/ws/capture*', ws => { sockets.push(ws.url()); });
        await page.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.pathname === pagePath && request.method() === 'POST') return route.fulfill({ json: { domain, contest } });
            if (url.pathname === pagePath) return route.fulfill({ contentType: 'text/html',
                body: env.render('xcpcio_desktop_picture.html', { modulePath: JSON.stringify(viewer) }) });
            if (url.pathname === viewer) return route.fulfill({ path: 'resolver/public' + viewer });
            return route.fulfill({ status: 204 });
        });
        await page.addInitScript(() => {
            Object.assign(window, { nsh: { postMessage(raw: string) {
                if (JSON.parse(raw).ready) document.body.dataset.ready = '1';
            } } });
        });
        await page.goto(origin + pagePath);
        const post = (message: object) => page.evaluate(m => window.postMessage(JSON.stringify(m), location.origin), message);
        await post({ ticket: 'single-use', siteId: 'west' });
        await page.locator('body[data-ready="1"]').waitFor();
        await post({ siteId: 'east', feeds: [{ id: 'cameraA', stream: 'screen', name: 'A-01' }] });
        await expect.poll(() => sockets[0]).toBe('wss://hcb.invalid' + base + '/live/ws/capture?siteId=west');
        const file = '/live/capture/recordings/media/segment01';
        await post({ siteId: 'east', file });
        await page.locator('video[src]').waitFor();
        expect(await page.locator('video').getAttribute('src')).toBe(base + file + '?siteId=west');
    } finally { await browser.close(); }
}, 15000);
