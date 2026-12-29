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
const teams = { '-8': [east], '-9': [], '-10': [east, west], '-11': [{ ...west, reservedUntil: Date.now() + 3600000 }] };
const profileUrl = '/d/trial/profile?tab=mine&from=contest';
type Profile = { url: string; message?: string; teamMessages?: Record<string, string> };

// Run the installed Hydro page loader, native dialog and actual request.post.
// All HTTP responses, including the UI chunks, come from this local fixture.
describe.skipIf(!chrome)('Hydro attendance dialog', () => {
    let browser: Browser;
    let page: Page;
    let errors: string[];
    // Let Playwright report launch failures before Vitest times out a cold Chromium start.
    beforeAll(async () => { browser = await chromium.launch({ executablePath: chrome, timeout: 30_000 }); }, 35_000);
    afterAll(async () => { await browser?.close(); });
    afterEach(async () => {
        await page?.close();
        expect(errors).toEqual([]);
    });
    async function open(width: number, allowTeam: boolean, sites: typeof east[] | null = [east, west], profile?: Profile,
        current?: { name: string; section: string; mode: string; pending?: boolean }) {
        const tdoc = { docId: endpoint.slice(-24), allowTeam, _code: allowTeam ? 'invite' : '' };
        const team_vdocs = allowTeam ? Object.keys(teams).map(_id => ({ _id, displayName: '队伍' + _id })) : [];
        const form = nunjucks.renderString(nativeForm, {
            tdoc, team_vdocs, _: (s: string) => s,
            url: (name: string) => name === 'contest_detail' ? endpoint + '?tab=1' : '/contest/team',
        });
        const config = JSON.stringify({ tdoc, cdn_prefix: '/', hcbSiteRegistration: {
            profile, current,
            ...(sites && {
                sites, teams, teamMessages: { '-9': '队员的线上、线下资格不一致，请联系比赛管理员核对名单。' },
                message: sites.length ? undefined : '符合报名条件的考点已满，请联系比赛管理员。',
            }),
        } });
        const html = `<!doctype html><html data-page="contest_detail"><head><meta charset="UTF-8">
            <link rel="stylesheet" href="/theme-${version}.css"></head><body>
            <div class="main"><div class="row"><div class="medium-3 columns">
            <div class="section side"><ol class="menu"><li class="menu__item">
            ${current ? '<div class="section__body"></div>' : form}</li></ol></div></div></div></div>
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
    async function submit(selector: string, site?: string) {
        const sent = page.waitForRequest(r => r.method() === 'POST');
        await page.locator(selector).click();
        const request = await sent;
        expect(request.url()).toBe(origin + endpoint + '?tab=1' + (site ? '&hcbSite=' + site : ''));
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
        await team.selectOption('-11');
        expect(await page.locator('#hcb-registration-site').innerText()).toContain('已为本队预留名额至');
        expect(await page.locator('form[data-contest-attend-form]').getAttribute('action')).toContain('hcbSite=west');
        await team.selectOption('-8');
        expect(await page.locator('#hcb-registration-site').innerText()).not.toContain('预留名额');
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
    it('shows a personal profile link inline without sites or an extra dialog', async () => {
        await open(320, false, null, { url: profileUrl, message: '请先填写个人资料。' });
        const field = page.locator('#hcb-registration-site');
        expect(await field.innerText()).toContain('请先填写个人资料。');
        expect(await field.getByText('去完善资料').getAttribute('href')).toBe(profileUrl);
        expect(await page.locator('[data-contest-attend]').isDisabled()).toBe(true);
    }, 15000);
    it('keeps the confirmed site summary free of registration prompts', async () => {
        await open(320, false, null, { url: profileUrl, message: '请先填写个人资料。' },
            { name: east.name, section: 'A 区', mode: 'web' });
        expect(await page.locator('#hcb-registration-site').innerText()).toBe('东校区 · A 区 · 网页参赛');
    }, 15000);
    it.each([
        { name: '', pending: false, text: '请勿重复报名' },
        { name: east.name, pending: true, text: '正在确认考点，请稍后刷新' },
        { name: east.name, pending: false, text: '等待分区' },
    ])('explains the next step for $text', async ({ name, pending, text }) => {
        await open(320, false, null, undefined, { name, section: '', mode: '', pending });
        expect(await page.locator('#hcb-registration-site').innerText()).toContain(text);
    }, 15000);
    it.each([1280, 320])('allows a different team without sites at %ipx', async width => {
        const message = '请提醒队员 <img src=x> 完善资料。';
        await open(width, true, null, { url: profileUrl, teamMessages: { '-8': message } });
        await page.locator('[data-contest-attend]').click();
        const field = page.locator('#hcb-registration-site');
        const confirm = page.locator('[data-action=ok]');
        expect(await field.isHidden()).toBe(true);
        expect(await confirm.isEnabled()).toBe(true);
        await page.locator('[data-contest-attend-mode=team]').click();
        expect(await field.innerText()).toContain(message);
        expect(await field.locator('img').count()).toBe(0);
        const link = field.getByText('查看我的资料');
        expect(await link.getAttribute('href')).toBe(profileUrl);
        expect(await link.evaluate(el => el.getClientRects().length)).toBe(1);
        expect(await confirm.isDisabled()).toBe(true);
        await page.locator('[data-contest-attend-mode=personal]').click();
        expect(await field.isHidden()).toBe(true);
        expect(await confirm.isEnabled()).toBe(true);
        await page.locator('[data-contest-attend-mode=team]').click();
        await page.locator('[name=contest_attend_vuid]').selectOption('-10');
        expect(await field.isHidden()).toBe(true);
        await page.locator('[name=contest_attend_code]').fill('invite');
        expect(await submit('[data-action=ok]')).toEqual({ operation: 'attend', vuid: '-10', code: 'invite' });
    }, 15000);
    it('clears the previous site when a team needs profiles and restores normal site checks', async () => {
        await open(320, true, [west], { url: 'javascript:alert(1)', teamMessages: { '-8': '请提醒队友补齐资料。' } });
        await page.locator('[data-contest-attend]').click();
        const field = page.locator('#hcb-registration-site');
        const action = () => page.locator('form[data-contest-attend-form]').getAttribute('action');
        expect(await action()).toContain('hcbSite=west');
        await page.locator('[data-contest-attend-mode=team]').click();
        expect(await action()).not.toContain('hcbSite');
        expect(await field.innerText()).toContain('请提醒队友补齐资料。');
        expect(await field.locator('a').count()).toBe(0);
        expect(await page.locator('[data-action=ok]').isDisabled()).toBe(true);
        await page.locator('[name=contest_attend_vuid]').selectOption('-9');
        expect(await field.innerText()).toContain('资格不一致');
        await page.locator('[data-contest-attend-mode=personal]').click();
        expect(await action()).toContain('hcbSite=west');
        expect(await page.locator('[data-action=ok]').isEnabled()).toBe(true);
    }, 15000);
});
