import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import nunjucks from 'nunjucks';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
const root = join(import.meta.dirname, '..');
const ui = join(root, 'node_modules/@hydrooj/ui-default');
const { version } = JSON.parse(readFileSync(join(ui, 'package.json'), 'utf8'));
const sidebar = readFileSync(join(ui, 'templates/partials/contest_sidebar.html'), 'utf8');
const start = sidebar.lastIndexOf('<form', sidebar.indexOf('data-contest-attend-form'));
const nativeForm = sidebar.slice(start, sidebar.indexOf('{% elif not handler.user.hasPriv', start));
const addon = readFileSync(join(root, 'frontend/site-registration.page.js'), 'utf8')
    .replace("import { addPage, NamedPage } from '@hydrooj/ui-default';", 'const { addPage, NamedPage } = window.HydroExports;');
const origin = 'http://hydro.test';
const endpoint = '/d/trial/contest/' + 'a'.repeat(24);
const east = { id: 'east', name: '东校区', remaining: 3 };
const west = { id: 'west', name: '西校区', remaining: 1 };
const teams = { '-8': [east], '-9': [], '-10': [east, west] };

// Run the installed Hydro page loader, native dialog and actual request.post.
// All HTTP responses, including the UI chunks, come from this local fixture.
describe.skipIf(!chrome)('Hydro attendance dialog', () => {
    let browser: Browser;
    let page: Page;
    let errors: string[];
    beforeAll(async () => { browser = await chromium.launch({ executablePath: chrome }); });
    afterAll(async () => { await browser?.close(); });
    afterEach(async () => {
        await page?.close();
        expect(errors).toEqual([]);
    });
    async function open(width: number, allowTeam: boolean, sites = [east, west]) {
        const tdoc = { docId: endpoint.slice(-24), allowTeam, _code: allowTeam ? 'invite' : '' };
        const team_vdocs = allowTeam ? Object.keys(teams).map(_id => ({ _id, displayName: '队伍' + _id })) : [];
        const form = nunjucks.renderString(nativeForm, {
            tdoc, team_vdocs, _: (s: string) => s,
            url: (name: string) => name === 'contest_detail' ? endpoint + '?tab=1' : '/contest/team',
        });
        const config = JSON.stringify({ tdoc, cdn_prefix: '/', hcbSiteRegistration: {
            sites, teams, teamMessages: { '-9': '队员的线上、线下资格不一致，请联系比赛管理员核对名单。' },
            message: sites.length ? undefined : '符合报名条件的考点已满，请联系比赛管理员。',
        } });
        const html = `<!doctype html><html data-page="contest_detail"><head><meta charset="UTF-8">
            <link rel="stylesheet" href="/theme-${version}.css"></head><body>
            <div class="main"><div class="row"><div class="medium-3 columns">
            <div class="section side"><ol class="menu"><li class="menu__item">${form}</li></ol></div></div></div></div>
            <script>
                window.UiContext = ${JSON.stringify(config)};
                window.UserContext = JSON.stringify({_id:48,skipAnimate:true});
                window.LANGS = {}; window.UiContextNew = '{}'; window.UserContextNew = '{}';
                window._hydroLoad = async () => { ${addon} };
            </script><script src="/hydro-${version}.js"></script></body></html>`;
        errors = [];
        page = await browser.newPage({ viewport: { width, height: 860 }, serviceWorkers: 'block' });
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === endpoint) return request.method() === 'POST'
                ? route.fulfill({ json: {} }) : route.fulfill({ contentType: 'text/html', body: html });
            const file = join(ui, 'public', basename(url.pathname));
            if (existsSync(file)) return route.fulfill({ path: file });
            return route.fulfill({ status: 404 });
        });
        await page.goto(origin + endpoint);
        await page.waitForFunction(() => !!(window as any).Hydro?.pageInstances);
    }
    async function submit(selector: string, site: string) {
        const sent = page.waitForRequest(r => r.method() === 'POST');
        await page.locator(selector).click();
        const request = await sent;
        expect(request.url()).toBe(origin + endpoint + '?tab=1&hcbSite=' + site);
        return request.postDataJSON();
    }
    it.each([1280, 320])('keeps the team, invitation code and site synchronized at %ipx', async width => {
        await open(width, true);
        const confirm = page.locator('[data-action=ok]');
        const choice = page.locator('#hcb-registration-site select');
        const team = page.locator('[name=contest_attend_vuid]');
        await page.locator('[data-contest-attend]').click();
        await choice.selectOption('west');
        await page.locator('[data-contest-attend-mode=team]').click();
        await team.selectOption('-9');
        expect(await confirm.isDisabled()).toBe(true);
        expect(await page.locator('#hcb-registration-site').innerText()).toContain('资格不一致');
        expect(await page.locator('form[data-contest-attend-form]').getAttribute('action')).not.toContain('hcbSite');
        await team.selectOption('-10');
        expect(await confirm.isDisabled()).toBe(true);
        await choice.selectOption('west');
        expect(await confirm.isEnabled()).toBe(true);
        const box = await choice.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        await team.selectOption('-8');
        expect(await page.locator('#hcb-registration-site').innerText()).toContain('东校区');
        await page.locator('[name=contest_attend_code]').fill('invite');
        expect(await submit('[data-action=ok]', 'east')).toEqual({ operation: 'attend', vuid: '-8', code: 'invite' });
    }, 15000);
    it('selects a personal site in place, with no additional dialog', async () => {
        await open(364, false);
        expect(await page.locator('[data-contest-attend]').isDisabled()).toBe(true);
        await page.locator('#hcb-registration-site select').selectOption('west');
        expect(await submit('[data-contest-attend]', 'west')).toEqual({ operation: 'attend' });
    }, 15000);
    it('blocks a full contest without offering another participation mode', async () => {
        await open(1280, false, []);
        expect(await page.locator('#hcb-registration-site').innerText()).toContain('考点已满');
        expect(await page.locator('[data-contest-attend]').isDisabled()).toBe(true);
    }, 15000);
});
