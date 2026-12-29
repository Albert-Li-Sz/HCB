import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { type Browser, type Page, chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SiteData } from '../lib/contest-site-types';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
const base = '/d/school/contest/00dd00110022003300440055';
const endpoint = base + '/sites';

describe.skipIf(!chrome)('报名队伍资料', () => {
    let browser: Browser;
    let page: Page;
    // Let Playwright report launch failures before Vitest times out a cold Chromium start.
    beforeAll(async () => { browser = await chromium.launch({ executablePath: chrome, timeout: 30_000 }); }, 35_000);
    afterEach(async () => { await page?.close(); });
    afterAll(async () => { await browser?.close(); });

    async function open(canViewProfiles?: boolean) {
        const data: SiteData = {
            enabled: true, locked: false, revision: 1, rule: 'acm', title: '校赛', canViewProfiles,
            scope: { contest: true, siteIds: ['main', 'west'] }, groups: [], admins: [], templates: [], onlineGroups: [],
            sites: ['main', 'west'].map(id => ({ id, name: id, groups: [], admins: [],
                sections: [{ code: 'A', name: '考场', policy: 'web', kind: 'onsite', capacity: 6 }] })),
            roster: [{ uid: -21, name: '星河队', siteId: 'main', section: 'A', entered: true, kind: 'onsite' },
                { uid: 20, name: '个人', siteId: 'west', section: '', kind: 'onsite' }],
        };
        const requests: string[] = [];
        page = await browser.newPage();
        page.setDefaultTimeout(4000);
        await page.route('**/*', async route => {
            const { pathname: path, searchParams } = new URL(route.request().url());
            if (path === '/assets/js/management-panel.js') return route.fulfill({ path: 'frontend/management-panel.js' });
            if (path.startsWith('/preview-hydro/')) return route.fulfill({ path: path.replace('/preview-hydro/', 'preview/hydro/') });
            if (path.startsWith('/assets/')) return route.fulfill({ path: path.replace('/assets/', 'resolver/public/') });
            if (path === endpoint) return route.fulfill({ contentType: 'text/html', body:
                env.render('hcb_sites.html', { base, codeBase: '/assets', tdoc: { title: data.title } }) });
            if (path !== endpoint + '/data') return route.fulfill({ status: 204 });
            const uid = searchParams.get('profile');
            if (!uid) return route.fulfill({ json: data });
            requests.push(uid);
            return route.fulfill({ json: { profiles: [{ uid: 35, uname: 'user35', displayName: '<b>选手</b>', gender: 0,
                school: '学校'.repeat(50), major: '数学', enrollmentYear: '2026', studentId: '样例' + uid },
            { uid: 36, uname: 'user36', gender: 1 }, { uid: 37, uname: 'user37', gender: null }] } });
        });
        await page.goto('https://hcb.invalid' + endpoint);
        await page.locator('#hcb-sites[aria-busy=false]').waitFor();
        return { data, requests };
    }

    const toggle = (index = 0) => page.locator('.hs-profile-toggle').nth(index).click();
    const visible = () => page.locator('.hs-profiles');
    it('keeps legacy and unauthorized payloads closed', async () => {
        const { requests, data } = await open();
        expect(await page.locator('.hs-profile-toggle').count()).toBe(0);
        data.canViewProfiles = false;
        await page.getByText('刷新名单').click();
        await page.locator('#hcb-sites[aria-busy=false]').waitFor();
        expect(await page.locator('.hs-profile-toggle').count()).toBe(0);
        expect(requests).toEqual([]);
    });

    for (const width of [360, 1200]) it('loads one team on demand without obscuring actions at ' + width, async () => {
        const { requests } = await open(true);
        await page.setViewportSize({ width, height: 800 });
        expect(requests).toEqual([]);
        await toggle();
        await visible().getByText('样例-21').waitFor();
        expect(await visible().locator('b').count()).toBe(0);
        expect(await visible().innerText()).toContain('<b>选手</b>');
        expect(await visible().locator('dd').allTextContents()).toContain('男');
        expect(await visible().locator('dd').allTextContents()).toContain('女');
        expect(await visible().locator('.hs-member').last().locator('dd').allTextContents()).toEqual(Array(6).fill('未填写'));
        expect(await page.locator('#hs-roster').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await page.getByRole('button', { name: '应急调区' }).click({ trial: true });
        await toggle(1);
        await visible().getByText('样例20').waitFor();
        expect(await page.getByText('样例-21').count()).toBe(0);
        await toggle(1);
        expect(await visible().count()).toBe(0);
        await toggle(1);
        await visible().getByText('样例20').waitFor();
        await page.getByRole('button', { name: 'west', exact: true }).click();
        expect(await visible().count()).toBe(0);
        expect(requests).toEqual(['-21', '20', '20']);
        expect(page.url()).toBe('https://hcb.invalid' + endpoint);
    });

    it('clears profiles on save and sends only the settings', async () => {
        const { data } = await open(true);
        await page.getByLabel('考点名称').fill('新考点');
        await toggle();
        await visible().getByText('样例-21').waitFor();
        await page.route('**/sites', route => route.fulfill({ json: { ...data, canViewProfiles: false } }));
        const post = page.waitForRequest(req => req.method() === 'POST');
        await page.getByRole('button', { name: '保存设置' }).click();
        expect((await post).postData()).not.toMatch(/样例|user35|studentId|profiles/i);
        await page.locator('#hcb-sites[aria-busy=false]').waitFor();
        expect(await page.locator('.hs-profile-toggle, .hs-profiles').count()).toBe(0);
    });

    it('ignores late replies and removes every entry after a denial', async () => {
        await open(true);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await page.route('**/sites/data?profile=-21', async route => {
            await gate;
            await route.fulfill({ json: { profiles: [{ uname: '过期资料', uid: 1 }] } });
        }, { times: 1 });
        const started = page.waitForRequest('**/sites/data?profile=-21');
        await toggle();
        await started;
        await toggle(1);
        await visible().getByText('样例20').waitFor();
        release();
        await page.route('**/sites/data?profile=-21', route => route.fulfill({ status: 403, json: { error: '隐私错误' } }));
        await toggle();
        await page.getByText('报名名单或权限已变化，请刷新名单后再查看。').waitFor();
        expect(await page.locator('.hs-profile-toggle, .hs-profiles').count()).toBe(0);
        expect(await page.locator('body').innerText()).not.toMatch(/样例20|过期资料|隐私错误/);
    });
});
