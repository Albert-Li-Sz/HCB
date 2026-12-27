import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';

const executablePath = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome',
    '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

it.skipIf(!executablePath)('switches the workstation editor in place and never posts the other campus’s seat', async () => {
    const browser = await chromium.launch({ executablePath });
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    try {
        const template = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
        const base = '/d/school/contest/607700000000000000000000';
        const path = base + '/workstations';
        const sites = [{ id: 'main', name: '东校区' }, { id: 'west', name: '西校区' },
            { id: 'cc', name: '现场 CC' }, { id: 'remote', name: '网络考点' }];
        const errors: string[] = [];
        const writes: Record<string, unknown>[] = [];
        const grants: Record<string, unknown>[] = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.pathname.startsWith('/assets/')) return route.fulfill({ path: url.pathname.replace('/assets/', 'resolver/public/') });
            if (url.pathname.startsWith('/preview-hydro/')) return route.fulfill({ path: url.pathname.replace('/preview-hydro/', 'preview/hydro/') });
            if (url.pathname === path) return route.fulfill({ contentType: 'text/html', body:
                template.render('hcb_venue.html', { base, codeBase: '/assets' }) });
            if (url.pathname === path + '/staff' && request.method() === 'POST') {
                grants.push(request.postDataJSON());
                return route.fulfill({ json: { ok: true } });
            }
            if (url.pathname !== path + '/data') return route.fulfill({ status: 204 });
            if (request.method() === 'POST') {
                writes.push(request.postDataJSON());
                return route.fulfill({ json: { ok: true } });
            }
            const siteId = url.searchParams.get('siteId') || 'main';
            const uid = siteId === 'main' ? 102 : 103;
            return route.fulfill({ json: {
                sites, siteId, siteName: sites.find(s => s.id === siteId)?.name,
                canGrant: siteId === 'main' || siteId === 'cc', staff: [], jobs: { presence: '监考' },
                ...(siteId === 'cc' ? { staffRevision: 9 + grants.length } : {}), policy: 'manual', revision: 1 + writes.length,
                seats: siteId === 'remote' ? [] : [{ uid, seat: 'A-01', room: '一号机房', zone: 'A', ip: '', host: '' }],
                sections: siteId === 'remote' ? [] : [{ code: 'A', name: '一号机房', policy: siteId === 'cc' ? 'cc' : 'web' }],
            } });
        });
        await page.goto('https://hcb.invalid' + path + '#seats');
        const site = page.locator('#hv-site');
        const idle = () => page.locator('#hcb-venue[aria-busy=false]').waitFor();
        await idle();
        expect(await site.inputValue()).toBe('main');
        expect(await page.locator('#hv-list').textContent()).toContain('UID 102');
        const field = page.locator('#hv-one-room');
        await field.fill('未保存的修改');
        page.once('dialog', dialog => dialog.dismiss());
        await site.selectOption('west');
        expect(await site.inputValue()).toBe('main');
        expect(await field.inputValue()).toBe('未保存的修改');
        page.once('dialog', dialog => dialog.accept());
        await site.selectOption('west');
        await idle();
        expect(await field.inputValue()).toBe('');
        expect(await page.locator('#hv-list').textContent()).toContain('UID 103');
        expect(await page.locator('[data-panel=staff]').isVisible()).toBe(false);
        for (const width of [1280, 390, 320]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(dark => document.documentElement.classList.toggle('theme--dark', dark), width === 390);
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
        }
        await page.locator('#hv-list').getByText('编辑').click();
        await page.locator('#hv-one-seat').fill('A-02');
        await page.locator('#hv-save-seat').click();
        await idle();
        expect(writes).toHaveLength(1);
        expect(writes[0]).toMatchObject({ siteId: 'west', uid: 103, seat: 'A-02', action: 'assign' });
        expect(await page.locator('#hv-status').textContent()).toContain('西校区');
        await site.selectOption('cc');
        await idle();
        expect(await page.locator('#hv-assign').isVisible()).toBe(true);
        expect(await page.locator('#hv-one-login').isVisible()).toBe(false);
        expect(await page.locator('#hv-seat-controls').isVisible()).toBe(false);
        expect(await page.locator('#hv-current').textContent()).toContain('现场 CC');
        await page.locator('[data-panel=staff]').click();
        await page.locator('#hv-uid').fill('302');
        await page.locator('#hv-jobs input').check();
        await page.locator('#hv-edit button[type=submit]').click();
        await idle();
        expect(grants).toEqual([{ action: 'grant', uid: 302, jobs: ['presence'], revision: 9 }]);
        expect(writes).toHaveLength(1);
        expect(await page.locator('#hv-status').textContent()).toContain('已保存');
        await site.selectOption('remote');
        await idle();
        expect(await page.locator('#hv-remote').isVisible()).toBe(true);
        for (const id of ['hv-assign', 'hv-import', 'hv-assigned', 'hv-seat-controls'])
            expect(await page.locator('#' + id).isVisible()).toBe(false);
        await site.selectOption('main');
        await idle();
        expect(await page.locator('[data-panel=staff]').isVisible()).toBe(true);
        expect(await page.locator('#hv-seat-controls').isVisible()).toBe(true);
        expect(await page.locator('#hv-list').textContent()).toContain('UID 102');
        expect(errors).toEqual([]);
    } finally {
        await browser.close();
    }
}, 20_000);
