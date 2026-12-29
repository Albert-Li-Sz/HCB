import { existsSync, readFileSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { type Browser, type Page, chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SiteAction, SiteData, SitePlan } from '../lib/contest-site-types';
import { editSitePlan } from '../lib/site-planning';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);
const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
const base = '/d/school/contest/00dd00110022003300440055';
const endpoint = base + '/sites';
const disabled = { presence: false, submit: false, capture: false, print: false };
const initial = (): SiteData => ({
    title: '校赛 <b>初赛</b>', rule: 'acm', revision: 3, enabled: true, locked: true, allowTeam: false,
    scope: { contest: true, siteIds: ['main', 'west', 'remote'] }, groups: ['远程组', '校内'], onlineGroups: ['远程组'], admins: [11],
    sites: [
        { name: '东校区', id: 'main', admins: [12], groups: ['校内'], sections: [
            { code: 'A', name: '机房甲', kind: 'onsite', policy: 'agent', capacity: 10 },
            { code: 'B', name: '机房乙', kind: 'onsite', policy: 'agent', capacity: 10 },
        ] },
        { name: '西校区', id: 'west', admins: [], groups: [], sections: [{ code: 'A', name: '机房甲', kind: 'onsite', policy: 'web', capacity: 10 }] },
        { name: '网络考点', id: 'remote', admins: [], groups: [], sections: [{ code: 'R', name: '远程区', kind: 'online', policy: 'cc', capacity: 10 }] },
    ],
    roster: [
        { uid: -20, name: '星河队', siteId: 'main', section: 'A', kind: 'onsite', entered: true },
        { uid: -21, name: '旭日队', siteId: 'main', section: '', kind: 'onsite' },
        { uid: 22, name: '个人选手', siteId: 'main', section: '', kind: 'onsite' },
        { uid: -23, name: '风云队', siteId: 'remote', section: '', kind: 'online' },
    ],
    templates: [{ id: 'test', name: '训练', sites: [
        { name: '主校区', sections: [{ code: 'A', name: '一号机房', kind: 'onsite', policy: 'web', capacity: 20 }] },
    ] }],
});

describe.skipIf(!chrome)('考点与分区 Web 管理', () => {
    let browser: Browser;
    let page: Page;
    let errors: string[];
    // Let Playwright report launch failures before Vitest times out a cold Chromium start.
    beforeAll(async () => { browser = await chromium.launch({ executablePath: chrome, timeout: 30_000 }); }, 35_000);
    afterEach(async () => { await page?.close(); expect(errors).toEqual([]); });
    afterAll(async () => { await browser?.close(); });

    // Render the plugin template with the existing Hydro light/dark preview shell.
    // Stub transport only. Each edit is sent through the production planner.
    async function open(data = initial(), stale = false) {
        errors = [];
        const posts: SiteAction[] = [];
        const roster = new Map(data.roster.map(r => [r.uid, [] as number[]]));
        let plan: SitePlan = {
            _id: 'demo', domain: 'school', tid: 'demo', revision: data.revision, sites: data.sites,
            registrationDeadline: data.registrationDeadline, invitedTeams: data.invitedTeams,
            admins: data.admins, onlineGroups: data.onlineGroups, onlineUids: data.onlineUids, ccDefaults: data.ccDefaults,
            assignments: data.roster.filter(r => r.siteId).map(r => ({ ...r, version: 1, kind: r.kind! })),
        };
        page = await browser.newPage();
        page.setDefaultTimeout(4_000);
        page.on('pageerror', err => errors.push(err.message));
        page.on('dialog', dialog => dialog.accept());
        await page.route('**/*', async route => {
            const req = route.request();
            const path = new URL(req.url()).pathname;
            if (path === '/assets/js/management-panel.js') return route.fulfill({ path: 'frontend/management-panel.js' });
            if (path.startsWith('/preview-hydro/')) return route.fulfill({ path: path.replace('/preview-hydro/', 'preview/hydro/') });
            if (path.startsWith('/assets/')) return route.fulfill({ path: path.replace('/assets/', 'resolver/public/') });
            if (path === base + '/workstations') return route.fulfill({ contentType: 'text/html', body:
                env.render('hcb_venue.html', { base, codeBase: '/assets', tdoc: { title: data.title } }) });
            if (path === base + '/workstations/data') {
                const siteId = new URL(req.url()).searchParams.get('siteId');
                const site = data.sites.find(s => s.id === siteId);
                return route.fulfill({ json: {
                    revision: 1, policy: 'manual', seats: [], canGrant: false,
                    ...(data.enabled && site ? { siteId, siteName: site.name, sites: data.sites, sections: site.sections } : {}),
                } });
            }
            if (path === endpoint + '/data') return route.fulfill({ json: data });
            if (path !== endpoint) return route.fulfill({ status: 204 });
            if (req.method() === 'GET') return route.fulfill({ contentType: 'text/html', body:
                env.render('hcb_sites.html', { base, codeBase: '/assets', tdoc: { title: data.title } }) });
            const body: SiteAction = req.postDataJSON();
            posts.push(body);
            if (stale && posts.length === 1) {
                data.revision++;
                plan.revision++;
                return route.fulfill({ status: 409, json: { error: '其他管理员已修改' } });
            }
            if (body.action === 'enableTeam') {
                if (!data.scope.contest) return route.fulfill({ status: 403, json: { error: '无权修改本场比赛' } });
                data.allowTeam = true;
                return route.fulfill({ json: data });
            }
            try {
                plan = editSitePlan(plan, data.scope, body, roster);
                Object.assign(data, { sites: plan.sites, admins: plan.admins, onlineGroups: plan.onlineGroups, onlineUids: plan.onlineUids,
                    registrationDeadline: plan.registrationDeadline, invitedTeams: plan.invitedTeams,
                    revision: plan.revision, enabled: true, ccDefaults: plan.ccDefaults });
                data.roster = data.roster.map(row => ({ ...row, ...plan.assignments.find(r => r.uid === row.uid) }));
                return route.fulfill({ json: data });
            } catch (error) {
                errors.push(String(error));
                return route.fulfill({ status: 400, json: { error: String(error) } });
            }
        });
        await page.goto('https://hcb.invalid' + endpoint);
        await page.locator('#hcb-sites[aria-busy=false]').waitFor();
        return posts;
    }

    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const status = (text: string) => page.locator('#hs-status').filter({ hasText: text }).waitFor();

    // The transfer endpoint also consults the live workstation, recording and
    // submission services. Model those responses separately from ordinary edits.
    async function transfers(data = initial()) {
        const posts = await open(data);
        const server = { preview: {} as Partial<NonNullable<SiteData['transfer']>>, conflict: false, warning: '' };
        let count = 0;
        await page.route('https://hcb.invalid' + endpoint, route => {
            const action: SiteAction = route.request().postDataJSON();
            if (action.action !== 'preview-transfer' && action.action !== 'transfer') return route.fallback();
            posts.push(action);
            const { uid, siteId, section } = action;
            if (action.action === 'preview-transfer') {
                return route.fulfill({ json: { ...data, transfer: {
                    uid, siteId, section, from: '东校区 A', to: siteId + ' ' + section, pending: 0, machines: 2,
                    agents: 1, cameras: 3, backlog: 1, expires: Date.now() + 180000, version: 'proof-' + (++count),
                    ...server.preview,
                } } });
            }
            data.revision++;
            if (server.conflict) {
                server.conflict = false;
                return route.fulfill({ status: 409, json: { error: '设备状态已改变' } });
            }
            Object.assign(data.roster.find(r => r.uid === uid)!, { siteId, section, entered: false });
            return route.fulfill({ json: { ...data, warning: server.warning } });
        });
        return { posts, server };
    }

    it('previews one entered team, invalidates edits, then sends only the latest transfer authorization', async () => {
        const { posts, server } = await transfers();
        server.warning = '请检查原摄像头。';
        await page.getByLabel(/旭日队/).check();
        expect(await page.getByLabel(/星河队/).isDisabled()).toBe(true);
        await button('应急调区').click();
        const target = page.locator('#hs-transfer-zone');
        expect(await target.locator('option').evaluateAll(nodes => nodes.map(node => node.getAttribute('value'))))
            .toEqual(['', 'main/B', 'west/A']);
        await target.selectOption('main/B');
        const reason = page.getByLabel('调区原因');
        await reason.fill('   ');
        expect(await button('预览影响').isDisabled()).toBe(true);
        await reason.fill('电脑故障');
        await button('预览影响').click();
        const submit = button('确认调区并撤销原授权');
        await submit.waitFor();
        expect(posts).toEqual([{ action: 'preview-transfer', uid: -20, siteId: 'main', section: 'B', revision: 3 }]);
        const impact = await page.locator('#hs-transfer-impact').innerText();
        expect(impact).toMatch(/机位 2 台.*Agent 1 个.*摄像头 3 个/);
        expect(impact).toContain('录像待上传');
        expect(impact).toContain('重新入场');
        await reason.fill('  机房断电  ');
        expect(await submit.isVisible()).toBe(false);
        await button('重新预览').click();
        await submit.waitFor();
        await target.selectOption('west/A');
        expect(await submit.isVisible()).toBe(false);
        await button('重新预览').click();
        await submit.click();
        await status('请检查原摄像头');
        expect(posts).toHaveLength(4);
        expect(posts[3]).toEqual({ action: 'transfer', revision: 3, uid: -20, siteId: 'west', section: 'A',
            version: 'proof-3', expires: expect.any(Number), reason: '机房断电', confirm: true });
        expect(await page.locator('.hs-team').filter({ hasText: '星河队' }).innerText()).toContain('西校区');
        expect(await button('应急调区').count()).toBe(0);
    });

    it('limits transfers to the original campus of local staff and blocks pending receipts, not recording backlog', async () => {
        const data = initial();
        data.scope = { contest: false, siteIds: ['main', 'west'] };
        data.sites = data.sites.slice(0, 2);
        const { posts, server } = await transfers(data);
        server.preview.pending = 2;
        await button('应急调区').click();
        expect(await page.locator('#hs-transfer-zone option').count()).toBe(2);
        await page.locator('#hs-transfer-zone').selectOption('main/B');
        await page.getByLabel('调区原因').fill('主机损坏');
        await button('预览影响').click();
        await page.getByText(/2 个提交回执未确认/).waitFor();
        expect(await button('确认调区并撤销原授权').isVisible()).toBe(false);
        server.preview.pending = 0;
        await button('重新预览').click();
        await button('确认调区并撤销原授权').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('#hs-transfer').waitFor({ state: 'detached' });
        await button('应急调区').click();
        expect(await page.getByLabel('调区原因').inputValue()).toBe('');
        expect(await button('确认调区并撤销原授权').isVisible()).toBe(false);
        expect(posts.map(p => p.action)).toEqual(['preview-transfer', 'preview-transfer']);
    });

    it('refreshes availability after transfer conflicts without replaying approval', async () => {
        const { posts, server } = await transfers();
        server.conflict = true;
        await button('应急调区').click();
        await page.locator('#hs-transfer-zone').selectOption('main/B');
        await page.getByLabel('调区原因').fill('机房停电');
        await button('预览影响').click();
        await button('确认调区并撤销原授权').click();
        await page.getByText(/设备状态已改变.*重新预览/).waitFor();
        expect(await button('确认调区并撤销原授权').isVisible()).toBe(false);
        expect(await page.getByLabel('调区原因').inputValue()).toBe('机房停电');
        expect(posts).toHaveLength(2);
        await button('重新预览').click();
        await button('确认调区并撤销原授权').click();
        await status('原授权已失效');
        expect(posts[2]).toMatchObject({ action: 'preview-transfer', revision: 4 });
        expect(posts[3]).toMatchObject({ action: 'transfer', revision: 4, version: 'proof-2' });
    });

    it('closes the transfer dialog if the team has moved during confirmation', async () => {
        const data = initial();
        const { posts, server } = await transfers(data);
        server.conflict = true;
        await button('应急调区').click();
        await page.locator('#hs-transfer-zone').selectOption('main/B');
        await page.getByLabel('调区原因').fill('设备故障');
        await button('预览影响').click();
        await button('确认调区并撤销原授权').waitFor();
        Object.assign(data.roster[0], { entered: false, section: 'B' });
        await button('确认调区并撤销原授权').click();
        await status('入场状态或分区已变化');
        expect(await page.locator('#hs-transfer').isVisible()).toBe(false);
        expect(await button('应急调区').count()).toBe(0);
        expect(posts).toHaveLength(2);
    });

    it('does not count a separately checked team as a vacant place for a transfer', async () => {
        const data = initial();
        data.scope = { contest: false, siteIds: ['main'] };
        data.sites = data.sites.slice(0, 1);
        data.sites[0].sections[1].capacity = 1;
        data.roster = data.roster.slice(0, 2);
        data.roster[1].section = 'B';
        const { posts } = await transfers(data);
        await page.getByLabel(/旭日队/).check();
        await button('应急调区').click();
        await page.getByText(/没有同类且有余位/).waitFor();
        expect(await button('预览影响').isDisabled()).toBe(true);
        await button('取消').click();
        expect(await page.getByLabel(/旭日队/).isChecked()).toBe(true);
        expect(posts).toEqual([]);
    });

    it('rejects mismatched or expired transfer previews including expiry while the dialog is open', async () => {
        const { posts, server } = await transfers();
        await page.clock.install({ time: Date.now() });
        await button('应急调区').click();
        await page.locator('#hs-transfer-zone').selectOption('main/B');
        await page.getByLabel('调区原因').fill('设备故障');
        server.preview = { uid: 44 };
        await button('预览影响').click();
        await page.getByText(/与所选队伍或分区不符/).waitFor();
        server.preview = {};
        await button('预览影响').click();
        await button('确认调区并撤销原授权').waitFor();
        await page.clock.fastForward(181000);
        await page.getByText(/预览已过期/).waitFor();
        expect(await button('确认调区并撤销原授权').isVisible()).toBe(false);
        expect(posts.map(p => p.action)).toEqual(['preview-transfer', 'preview-transfer']);
    });

    it('keeps online transfers online, excludes full rooms and fits the preview on a narrow screen', async () => {
        const data = initial();
        data.roster = [{ uid: 67, name: '网络选手', siteId: 'remote', section: 'R', kind: 'online', entered: true },
            { uid: 68, name: '已分配', siteId: 'remote', section: 'X', kind: 'online' }];
        data.sites[2].sections.push({ code: 'X', name: '已满', kind: 'online', policy: 'cc', capacity: 1 },
            { code: 'T', name: '备用分区', kind: 'online', policy: 'cc', capacity: 20 });
        await transfers(data);
        await page.setViewportSize({ width: 320, height: 600 });
        await button('应急调区').click();
        expect(await page.locator('#hs-transfer-zone option').allTextContents()).toEqual(['选择其他线上分区', '网络考点 · T 备用分区 · 网络 CC']);
        await page.locator('#hs-transfer-zone').selectOption('remote/T');
        await page.getByLabel('调区原因').fill('调换监考组');
        await button('预览影响').click();
        await button('确认调区并撤销原授权').waitFor();
        expect(await page.locator('#hs-transfer').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().width <= innerWidth)).toBe(true);
    });
    async function sidebar(rule: string, manager: boolean) {
        const data = { ...initial(), services: disabled };
        data.rule = rule;
        if (!manager) {
            data.scope = { contest: false, siteIds: ['west'] };
            data.sites = data.sites.slice(1, 2);
            data.roster = [];
        }
        await open(data);
        const hydro = new nunjucks.Environment(new nunjucks.FileSystemLoader('node_modules/@hydrooj/ui-default/templates'), { autoescape: true });
        hydro.addFilter('json', (value: unknown) => JSON.stringify(value));
        const html = hydro.render('partials/contest_sidebar.html', {
            page_name: 'contest_detail', tsdoc: {}, tdoc: { docId: base.slice(-24), rule, pids: [], duration: 5 },
            handler: { user: { own: () => manager, hasPerm: () => false, hasPriv: () => false } },
            _: (key: string) => key, datetimeSpan: () => '00:00',
            model: { contest: {
                canShowScoreboard: () => true, canViewHiddenScoreboard: () => false, isDone: () => true,
                statusText: () => 'Done', canShowRecord: () => false, RULES: { [rule]: { TEXT: rule } },
            } },
            url: (key: string) => base + '/' + (key === 'contest_manage' ? 'management' : key.replace(/^contest_/, '')),
        });
        const body = env.renderString('{% extends "layout/basic.html" %}{% block content %}<div class="row"><div class="columns medium-4">{{ sidebar | safe }}</div></div>{% endblock %}',
            { sidebar: html.replace('section side', 'section side visible') });
        await page.route('https://hcb.invalid' + base, route => route.fulfill({ contentType: 'text/html', body }));
        await page.goto('https://hcb.invalid' + base);
        const options = { sites: true, capture: true, rule, mode: 'cc', features: { monitor: false } };
        await page.addScriptTag({ type: 'module', content: [
            readFileSync('frontend/management-panel.js', 'utf8'), readFileSync('frontend/resolver-entry.js', 'utf8'),
            `installResolverEntry(location.pathname + "${manager ? '/resolver' : '/sites'}", { openPanel: openManagementPanel, ...${JSON.stringify(options)} });`,
        ].join('\n') });
        await page.locator('#xcpcio-sites-entry a').waitFor();
    }

    it('offers only the scoped editor in Hydro’s participant menu and returns from its seats panel', async () => {
        await sidebar('acm', false);
        expect(await page.locator('li[id^=xcpcio-]').count()).toBe(1);
        await page.locator('#xcpcio-sites-entry a').click();
        const sites = page.frameLocator('dialog iframe').first();
        await sites.locator('#hcb-sites[aria-busy=false]').waitFor();
        expect(await sites.locator('#hs-general').isVisible()).toBe(false);
        await sites.getByText('管理本考点机位').click();
        const seats = page.frameLocator('dialog iframe').last();
        await seats.locator('#hcb-venue[aria-busy=false]').waitFor();
        expect(await seats.locator('#hv-site').inputValue()).toBe('west');
        await button('上一步').click();
        expect(await sites.getByLabel('考点名称').inputValue()).toBe('西校区');
        await button('返回原页').click();
        expect(page.url()).toBe('https://hcb.invalid' + base);
    });

    it.each(['acm', 'ioi', 'strictioi'])('preserves Hydro’s scoreboard and displays supported %s tools only', async rule => {
        await sidebar(rule, true);
        expect(await page.locator('a[href$="/scoreboard"]').count()).toBe(1);
        for (const id of ['sites', 'control', 'overview', 'monitor', 'perspective', 'clarification-desk', 'results', 'capture']) {
            expect(await page.locator('#xcpcio-' + id + '-entry a').count()).toBe(1);
        }
        expect(await page.locator('#xcpcio-results-entry a').getAttribute('href')).toBe(base + '/results');
        for (const id of ['awards', 'archive', 'resolver', 'balloons', 'screens', 'live', 'jury', 'reactions']) {
            expect(await page.locator('#xcpcio-' + id + '-entry').count()).toBe(rule === 'acm' ? 1 : 0);
        }
    });

    it('updates the host menu after switching CC to sections without resetting unrelated feature flags', async () => {
        await sidebar('acm', true);
        const submit = page.locator('#xcpcio-submit-settings-entry');
        expect(await submit.getAttribute('hidden')).not.toBeNull();
        await page.locator('#xcpcio-sites-entry a').click();
        await page.locator('#xcpcio-submit-settings-entry:not([hidden])').waitFor({ state: 'attached' });
        expect(await page.locator('#xcpcio-presence-entry a').getAttribute('href')).toBe(base + '/control?setup=presence#venue');
        expect(await page.locator('#xcpcio-monitor-entry a').getAttribute('href')).toBe(base + '/control?setup=monitor#jury');
        await button('返回原页').click();
    });

    it('saves an invitation, local deadline and independent site recording choices', async () => {
        const data = initial();
        data.allowTeam = true;
        const posts = await open(data);
        expect(await page.locator('[name=recording]').isDisabled()).toBe(true);
        await page.fill('[name=registrationDeadline]', '2027-03-12T15:45');
        await page.fill('[name=invitedTeams]', '-100，-101');
        await page.locator('#hs-sites button').nth(2).click();
        await page.selectOption('[name=recording]', 'accepted');
        await page.click('#hs-save');
        await status('已保存');
        expect(posts[0]).toMatchObject({ invitedTeams: [-100, -101] });
        expect(data.sites[2].recording).toBe('accepted');
        expect(data.sites[0].recording).toBeUndefined();
        expect(await page.inputValue('[name=registrationDeadline]')).toBe('2027-03-12T15:45');
        await page.setViewportSize({ width: 360, height: 780 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    });

    it('manages two A rooms, protects an entered section and forces online CC without changing the route', async () => {
        const posts = await open({ ...initial(), settingsKey: 'editor-snapshot' });
        expect(await page.locator('#hcb-sites b').count()).toBe(0);
        expect(await page.getByLabel('分区代号').first().isDisabled()).toBe(true);
        expect(await page.getByLabel('参赛方式').first().isDisabled()).toBe(true);
        await button('西校区').click();
        expect(await page.getByLabel('分区代号').inputValue()).toBe('A');
        await button('复制分区').click();
        await page.getByLabel('分区代号').last().fill('A');
        await button('保存设置').click();
        await status('重复');
        expect(posts).toHaveLength(0);
        await page.getByLabel('分区代号').last().fill('r');
        await page.getByLabel('性质').last().selectOption('online');
        expect(await page.getByLabel('参赛方式').last().isDisabled()).toBe(true);
        await page.getByLabel('后置机位').last().check();
        await page.getByLabel('考点管理员 UID').fill('20，21');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).toMatchObject({ action: 'save', revision: 3, settingsKey: 'editor-snapshot', admins: [11], onlineGroups: ['远程组'] });
        expect(posts[0].action === 'save' && posts[0].sites[1]).toMatchObject({
            id: 'west', admins: [20, 21], sections: [{ code: 'A', kind: 'online', policy: 'cc' }, { code: 'R', kind: 'online', policy: 'cc', rear: true }],
        });
        expect(page.url()).toBe('https://hcb.invalid' + endpoint);
    });

    it('requires an explicit choice for mixed legacy rooms and keeps the entered team’s mode', async () => {
        const data = initial();
        data.sites[0].sections[1].policy = 'cc';
        data.roster[1].section = 'B';
        const posts = await open(data);
        expect(await page.locator('#hs-site').innerText()).toContain('旧考点混用了多种参赛方式');
        expect(await page.getByLabel('参赛方式').inputValue()).toBe('');
        expect(await button('添加分区').isDisabled()).toBe(true);
        await page.getByLabel('考点名称').fill('东区');
        await button('保存设置').click();
        await status('参赛方式不一致');
        expect(posts).toHaveLength(0);
        await button('统一为线下 · Web ＋ Agent').click();
        expect(await page.getByLabel('参赛方式').isDisabled()).toBe(true);
        page.removeAllListeners('dialog');
        page.once('dialog', async dialog => {
            expect(dialog.message()).toContain('1 支已分区队伍');
            await dialog.dismiss();
        });
        await button('保存设置').click();
        expect(posts).toHaveLength(0);
        page.once('dialog', dialog => dialog.accept());
        await button('保存设置').click();
        await status('已保存');
        expect(data.sites[0].sections.map(s => s.policy)).toEqual(['agent', 'agent']);
        expect(data.sites[1].sections[0].policy).toBe('web');
    });

    it('sets defaults and independent CC overrides, supports clearing and keeps print configuration accessible', async () => {
        const data = { ...initial(), services: disabled };
        const posts = await open(data);
        await page.getByText('全场 CC 默认设置').click();
        await page.getByLabel('全场赛前自测题编号').fill('17');
        await page.getByLabel('全场录像保留期限说明').fill('赛后 30 天');
        await button('西校区').click();
        await page.getByLabel('参赛方式').selectOption('cc');
        await button('添加分区').click();
        await page.getByText('本考点 CC 设置').click();
        expect(await page.getByLabel('本考点赛前自测题编号').getAttribute('placeholder')).toContain('17');
        await page.getByLabel('本考点录像保留期限说明').fill('保留 7 天');
        await page.getByLabel('允许本考点打印').uncheck();
        for (const width of [1260, 320]) {
            await page.setViewportSize({ width, height: 900 });
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            expect(await page.getByLabel('本考点录像保留期限说明').isVisible()).toBe(true);
        }
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).toMatchObject({ ccDefaults: { warmup: 17, retention: '赛后 30 天' } });
        expect(data.sites[1]).toMatchObject({ printEnabled: false, cc: { retention: '保留 7 天' } });
        expect(data.sites[1].sections.map(s => s.policy)).toEqual(['cc', 'cc']);
        expect(data.sites[2].cc).toBeUndefined();
        expect(await page.getByRole('link', { name: '启用打印' }).isVisible()).toBe(true);
        await page.getByLabel('允许本考点打印').check();
        await page.getByLabel('本考点录像保留期限说明').fill('');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[1]).not.toHaveProperty('ccDefaults');
        expect(data.sites[1].cc).toBeUndefined();
        expect(data.sites[1].printEnabled).toBe(true);
        await button('网络考点').click();
        expect(await page.getByLabel('允许本考点打印').count()).toBe(0);
        await page.getByText('全场 CC 默认设置').click();
        await page.getByLabel('全场赛前自测题编号').fill('');
        await page.getByLabel('全场录像保留期限说明').fill('');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[2].action === 'save' && posts[2].ccDefaults).toEqual({});
    });

    it('keeps contest defaults read-only for site staff and rejects changes affecting entered teams', async () => {
        const data = initial();
        data.ccDefaults = { warmup: 7 };
        data.scope = { contest: false, siteIds: ['remote'] };
        data.sites = data.sites.slice(-1);
        data.roster = data.roster.slice(-1);
        const posts = await open(data);
        expect(await page.getByText('全场 CC 默认设置').count()).toBe(0);
        await page.getByText('本考点 CC 设置').click();
        await page.getByLabel('本考点赛前自测题编号').fill('0');
        await button('保存设置').click();
        await status('正整数编号');
        expect(posts).toHaveLength(0);
        await page.getByLabel('本考点赛前自测题编号').fill('8');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).not.toHaveProperty('ccDefaults');
        expect(data.sites[0].cc).toEqual({ warmup: 8 });
        data.scope.contest = true;
        data.roster[0].entered = true;
        data.roster[0].section = 'R';
        await page.reload();
        await page.locator('#hcb-sites[aria-busy=false]').waitFor();
        expect(await page.getByLabel('本考点赛前自测题编号').isDisabled()).toBe(true);
        await page.getByText('全场 CC 默认设置').click();
        await page.getByLabel('全场录像保留期限说明').fill('修改保留说明');
        await button('保存设置').click();
        await status('已有队伍入场');
        expect(posts).toHaveLength(1);
    });

    it('uses ordinary desks for template limits and includes pending assignments in full-site feedback', async () => {
        const data = initial();
        const desks = { start: 1, count: 6, reserved: [3, 4], disabled: [6] };
        Object.assign(data.templates[0].sites[0].sections[0], { policy: 'agent', desks });
        data.sites[0].sections[0].desks = desks;
        data.sites[0].sections.pop();
        const posts = await open(data);
        expect(await page.locator('#hs-quota').innerText()).toContain('已满，停止报名');
        expect(await page.locator('#hs-sections').innerText()).toContain('实际最多可报 3 队');
        await page.getByText('常用考点模板').click();
        await button('使用模板').click();
        expect(await page.getByLabel('报名名额').inputValue()).toBe('3');
        expect(await page.locator('#hs-sections').innerText()).toContain('机位共 6 · 备用 2 · 停用 1 · 普通机位 3');
        await page.getByLabel('报名名额').fill('4');
        await button('保存设置').click();
        await status('只有 3 个普通机位');
        expect(posts).toHaveLength(0);
        await page.getByLabel('报名名额').fill('3');
        await button('保存设置').click();
        await status('已保存');
        expect(data.sites.at(-1)?.sections[0].capacity).toBe(3);
        await page.getByLabel('报名名额').fill('0');
        await button('保存设置').click();
        await status('已保存');
        expect(data.sites.at(-1)?.sections[0].capacity).toBe(0);
        expect(await page.locator('#hs-quota').innerText()).toContain('停止报名');
    });

    it('opens the campus containing the invalid field and focuses it before any write', async () => {
        const posts = await open();
        await button('西校区').click();
        await page.getByLabel('分区名称').fill('图书馆,北楼');
        await button('东校区').click();
        await button('保存设置').click();
        await status('中文逗号');
        expect(await page.getByLabel('考点名称').inputValue()).toBe('西校区');
        expect(await page.locator('[aria-invalid=true]:focus').inputValue()).toBe('图书馆,北楼');
        await page.getByLabel('分区名称').fill('图书馆，北楼');
        expect(await page.locator('[aria-invalid=true]').count()).toBe(0);
        await page.getByLabel('报名名额').fill('4999');
        await button('复制分区').click();
        await button('保存设置').click();
        await status('线下名额总计不能超过');
        expect(posts).toEqual([]);
    });

    it('scopes staff to their site while allowing group and section changes in place', async () => {
        const data = { ...initial(), services: disabled };
        data.scope = { contest: false, siteIds: ['main'] };
        data.sites = data.sites.slice(0, 1);
        data.roster = data.roster.slice(0, 3);
        const posts = await open(data);
        expect(await page.getByLabel('考点管理员 UID').count()).toBe(0);
        expect(await button('添加考点').isVisible()).toBe(false);
        expect(await page.locator('#hs-general').isVisible()).toBe(false);
        expect(await page.locator('#hs-team-state').innerText()).toContain('未开启');
        expect(await page.locator('#hs-team-note').innerText()).toContain('请联系比赛管理员');
        expect(await button('开启团队报名').count()).toBe(0);
        expect(await page.locator('#hs-services').innerText()).toContain('联系比赛管理员');
        expect(await page.locator('#hs-services a').count()).toBe(0);
        expect(await page.locator('textarea[name=onlineUids]').count()).toBe(0);
        await page.getByText(/限制报名组/).click();
        await page.getByLabel('校内').uncheck();
        await button('添加分区').click();
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).not.toHaveProperty('admins');
        expect(posts[0]).not.toHaveProperty('onlineGroups');
        expect(posts[0]).not.toHaveProperty('onlineUids');
        expect(posts[0].action === 'save' && posts[0].sites[0].groups).toEqual([]);
    });

    it('confirms the irreversible Hydro team switch separately and preserves an unsaved campus draft', async () => {
        const posts = await open();
        await button('西校区').click();
        await page.getByLabel('考点名称').fill('新校区');
        await page.getByLabel('考点管理员 UID').fill('20，');
        await page.getByText('常用考点模板').click();
        await page.getByLabel('保存当前设置为模板').fill('常用配置');
        await page.removeAllListeners('dialog');
        let prompt = '';
        page.once('dialog', dialog => { prompt = dialog.message(); return dialog.dismiss(); });
        await button('开启团队报名').click();
        expect(prompt).toContain('无法关闭');
        expect(prompt).toContain('另行保存');
        expect(posts).toEqual([]);
        page.on('dialog', dialog => dialog.accept());
        await button('开启团队报名').click();
        await status('团队报名已开启');
        expect(posts).toEqual([{ action: 'enableTeam', revision: 3 }]);
        expect(await page.locator('#hs-team-state').innerText()).toContain('已开启');
        expect(await button('开启团队报名').count()).toBe(0);
        expect(await page.getByLabel('考点名称').inputValue()).toBe('新校区');
        expect(await page.getByLabel('考点管理员 UID').inputValue()).toBe('20，');
        expect(await page.getByLabel('保存当前设置为模板').inputValue()).toBe('常用配置');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[1].action === 'save' && posts[1].sites[1]).toMatchObject({ name: '新校区', admins: [20] });
        expect(await page.locator('#hs-team-state').innerText()).toContain('已开启');
    });

    it('enables Hydro teams without activating sites on a legacy contest', async () => {
        const posts = await open({ ...initial(), enabled: false, locked: false });
        await button('开启团队报名').click();
        await status('团队报名已开启');
        expect(posts).toEqual([{ action: 'enableTeam', revision: 3 }]);
        expect(await button('启用考点与分区').isVisible()).toBe(true);
        expect(await page.locator('#hs-registry').isVisible()).toBe(false);
    });

    it('does not replay team activation after a conflict or drop local changes', async () => {
        const posts = await open(initial(), true);
        await page.getByLabel('考点名称').fill('待核对');
        await button('开启团队报名').click();
        await status('其他管理员已修改');
        expect(await button('开启团队报名').isDisabled()).toBe(true);
        await button('核对最新名单').click();
        await status('已保留修改');
        expect(await page.getByLabel('考点名称').inputValue()).toBe('待核对');
        expect(await button('开启团队报名').isEnabled()).toBe(true);
        expect(posts).toHaveLength(1);
    });

    it('offers optional services for a draft in place and keeps edits when a setup panel closes', async () => {
        const data = { ...initial(), services: { ...disabled }, locked: false };
        data.sites = data.sites.slice(1, 2);
        data.roster = [];
        const posts = await open(data);
        const links = page.locator('#hs-services a');
        expect(await links.allTextContents()).toEqual(['启用打印']);
        await page.getByLabel('考点名称').fill('新校区');
        await page.getByLabel('参赛方式').selectOption('agent');
        expect(await links.allTextContents()).toEqual(['启用机房管理', '启用命令行交题', '配置监考', '启用打印']);
        expect(await links.nth(1).getAttribute('href')).toBe(base + '/control?setup=submit#venue');
        await page.route('https://hcb.invalid' + base + '/control*', route => {
            data.services.presence = true;
            const detail = { type: 'hcb:features', features: data.services, base: base + '/control' };
            return route.fulfill({ contentType: 'text/html', body: `<script>parent.postMessage(${JSON.stringify(detail)}, location.origin)</script>已开启` });
        });
        await links.first().click();
        expect(await page.locator('dialog iframe').getAttribute('src')).toBe('https://hcb.invalid' + base + '/control?setup=presence#venue');
        await page.frameLocator('dialog iframe').getByText('已开启').waitFor();
        await button('返回原页').click();
        expect(await links.allTextContents()).toEqual(['机房设置', '启用命令行交题', '配置监考', '启用打印']);
        expect(await page.getByLabel('考点名称').inputValue()).toBe('新校区');
        await page.getByLabel('性质').selectOption('online');
        expect(await links.allTextContents()).toEqual(['配置监考', '启用打印']);
        expect(await links.first().getAttribute('href')).toBe(base + '/control?setup=capture#media');
        expect(posts).toEqual([]);
        await button('保存设置').click();
        await status('已保存');
        expect(await links.allTextContents()).toEqual(['配置监考', '启用打印']);
    });

    it('keeps active room, submit, monitoring and print setup reachable without leaving a draft', async () => {
        const posts = await open({ ...initial(), services: { presence: true, submit: true, print: true, capture: true } });
        await page.getByLabel('考点名称').fill('待确认');
        await page.route('https://hcb.invalid' + base + '/control*', route => route.fulfill({ contentType: 'text/html', body: '配置内容' }));
        for (const [name, hash] of [['机房设置', 'presence#venue'], ['交题设置', 'submit#venue'], ['监考设置', 'capture#media'], ['打印设置', 'print#venue']]) {
            await page.getByRole('link', { name, exact: true }).click();
            expect(await page.locator('dialog iframe').getAttribute('src')).toBe('https://hcb.invalid' + base + '/control?setup=' + hash);
            await page.frameLocator('dialog iframe').getByText('配置内容').waitFor();
            await button('返回原页').click();
            expect(await page.getByLabel('考点名称').inputValue()).toBe('待确认');
        }
        expect(posts).toEqual([]);
        expect(page.url()).toBe('https://hcb.invalid' + endpoint);
    });

    it('hides unnecessary online options on a legacy Web contest but keeps its active printer available', async () => {
        const data = { ...initial(), enabled: false, locked: false, onlineGroups: [], services: { ...disabled, print: true } };
        data.sites = data.sites.slice(1, 2);
        data.roster = [];
        const posts = await open(data);
        expect(await page.locator('#hs-services a').allTextContents()).toEqual(['打印设置']);
        expect(await page.locator('#hs-eligibility').isVisible()).toBe(false);
        await button('复制考点').click();
        await page.getByLabel('性质').last().selectOption('online');
        await button('粘贴 UID 名单').click();
        await page.getByLabel('线上选手 Hydro UID').fill('31 41');
        await page.getByLabel('性质').last().selectOption('onsite');
        expect(await page.locator('#hs-eligibility').isVisible()).toBe(true);
        expect(await page.getByLabel('线上选手 Hydro UID').inputValue()).toBe('31 41');
        expect(await page.locator('#hs-eligibility-note').innerText()).toContain('仅在线上线下并行时生效');
        expect(posts).toEqual([]);
    });

    it('adds distinct Hydro UIDs to the online groups, preserving untouched lists and accepting an explicit clear', async () => {
        const data = { ...initial(), onlineUids: [21, 22] };
        const posts = await open(data);
        await page.getByLabel('考点名称').fill('新校区');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).not.toHaveProperty('onlineUids');
        expect(data.onlineUids).toEqual([21, 22]);
        await page.getByText('线上 UID 名单 · 2 人').click();
        const input = page.getByLabel('线上选手 Hydro UID');
        expect(await input.inputValue()).toBe('21，22');
        await input.fill('21，22；23、24  21\n25\t26。23');
        expect(await page.locator('#hs-uid-feedback').innerText()).toContain('共 6 人，已去除 2 个重复项');
        await button('保存设置').click();
        await status('已保存');
        expect(posts[1]).toMatchObject({ onlineGroups: ['远程组'], onlineUids: [21, 22, 23, 24, 25, 26] });
        await page.getByText('线上 UID 名单 · 6 人').click();
        await button('清空名单').click();
        await button('保存设置').click();
        await status('已保存');
        expect(posts[2]).toMatchObject({ onlineGroups: ['远程组'], onlineUids: [] });
        expect(await page.locator('#hs-warning').isVisible()).toBe(false);
    });

    it('offers direct UID entry for mixed contests without groups and rejects malformed or oversized lists', async () => {
        const posts = await open({ ...initial(), groups: [], onlineGroups: [] });
        await button('粘贴 UID 名单').click();
        const input = page.getByLabel('线上选手 Hydro UID');
        for (const value of ['1', '3.5', '-2', 'UID 10', '9007199254740992']) {
            await input.fill(value);
            expect(await input.getAttribute('aria-invalid')).toBe('true');
        }
        await page.getByText(/线上 UID 名单 · 请核对/).click();
        await button('保存设置').click();
        await status('有效的 Hydro UID');
        expect(await input.isVisible()).toBe(true);
        expect(await input.evaluate(el => el === document.activeElement)).toBe(true);
        await input.evaluate((el: HTMLTextAreaElement) => {
            el.value = Array.from({ length: 50001 }, (_, i) => i + 2).join(',');
            el.dispatchEvent(new Event('input'));
        });
        await button('保存设置').click();
        await status('最多 50000 人');
        expect(posts).toEqual([]);
        await input.fill('2，3');
        expect(await page.locator('#hs-warning').isVisible()).toBe(false);
        await button('保存设置').click();
        await status('已保存');
        expect(posts[0]).toMatchObject({ onlineUids: [2, 3], onlineGroups: [] });
    });

    it('preserves pasted UIDs when the roster changes but never overwrites a concurrently edited list', async () => {
        const data = { ...initial(), onlineUids: [22] };
        const posts = await open(data, true);
        await page.getByText('线上 UID 名单 · 1 人').click();
        const input = page.getByLabel('线上选手 Hydro UID');
        await input.fill('22，23');
        await button('保存设置').click();
        await status('其他管理员已修改');
        await button('核对最新名单').click();
        await status('已保留修改');
        expect(await input.inputValue()).toBe('22，23');
        data.onlineUids = [25];
        await button('刷新名单').click();
        await status('已有管理员调整考点或权限');
        expect(await input.inputValue()).toBe('22，23');
        expect(await button('保存设置').isDisabled()).toBe(true);
        expect(posts).toHaveLength(1);
    });

    it('lets staff assign eligible teams in bulk, then automatically distributes other pending teams', async () => {
        const posts = await open();
        expect(await page.getByLabel(/星河队/).isDisabled()).toBe(true);
        await page.getByLabel(/旭日队/).check();
        await page.getByLabel(/个人选手/).check();
        const select = page.getByLabel(/目标分区/);
        expect((await select.textContent())?.includes('网络考点')).toBe(false);
        await select.selectOption({ label: '东校区 · B 机房乙 · Web ＋ Agent' });
        await button('确认分配').click();
        await status('已分配到');
        expect(posts[0]).toEqual({ action: 'assign', revision: 3, uids: [-21, 22], siteId: 'main', section: 'B' });
        await page.getByLabel('报名考点').selectOption('remote');
        await button('本考点自动排区').click();
        await status('已自动排区');
        expect(posts[1]).toEqual({ action: 'auto', revision: 4, siteId: 'remote' });
        expect(await page.locator('#hs-roster').textContent()).toContain('远程区');
    });

    it('previews a template without a write, protects dirty edits and preserves them on conflicts', async () => {
        const posts = await open({ ...initial(), enabled: false, locked: false, roster: [] }, true);
        await page.getByText('常用考点模板').click();
        await button('使用模板').click();
        expect(posts).toEqual([]);
        expect(await page.getByLabel('考点名称').inputValue()).toBe('主校区');
        expect(await page.evaluate(() => document.dispatchEvent(new Event('hcb:check-clean', { cancelable: true })))).toBe(false);
        await button('启用考点与分区').click();
        await status('其他管理员已修改');
        expect(await button('重新读取').isVisible()).toBe(true);
        expect(await page.getByLabel('考点名称').inputValue()).toBe('主校区');
        expect(await button('启用考点与分区').isDisabled()).toBe(true);
        await button('核对最新名单').click();
        await status('已保留修改');
        expect(posts).toHaveLength(1);
        await button('启用考点与分区').click();
        await status('已保存');
        expect(posts[1].revision).toBe(4);
    });

    it('never rebases an edit on top of another layout or role change', async () => {
        const data = initial();
        const posts = await open(data, true);
        await page.getByLabel('考点名称').fill('我的草稿');
        await button('保存设置').click();
        await status('其他管理员已修改');
        data.sites[0].name = '新名称';
        await button('核对最新名单').click();
        await status('已有管理员调整考点或权限');
        expect(posts).toHaveLength(1);
        expect(await page.getByLabel('考点名称').inputValue()).toBe('我的草稿');
        expect(await button('保存设置').isDisabled()).toBe(true);
    });

    it('opens the right seats editor without leaving the page and explains missing online eligibility', async () => {
        await open({ ...initial(), onlineGroups: [] });
        await button('西校区').click();
        await page.getByText('管理本考点机位').click();
        const frame = page.locator('dialog iframe');
        expect(await frame.getAttribute('src')).toBe('https://hcb.invalid' + base + '/workstations?siteId=west#seats');
        const seats = page.frameLocator('dialog iframe');
        await seats.locator('#hv-switch').waitFor();
        expect(await seats.locator('#hv-site').inputValue()).toBe('west');
        expect(await seats.locator('#hv-seats').isVisible()).toBe(true);
        expect(await seats.locator('#hv-status').innerText()).toBe('');
        await button('返回原页').click();
        await button('网络考点').click();
        expect(await page.getByText('管理本考点机位').count()).toBe(0);
        await button('选择线上资格组').click();
        await page.locator('#hs-eligibility').getByLabel('远程组').check();
        expect(await page.locator('#hs-warning').isVisible()).toBe(false);
    });

    it('opens the original workstation panel without passing a made-up site before activation', async () => {
        const posts = await open({ ...initial(), enabled: false, locked: false });
        await page.getByText('管理本考点机位').click();
        const seats = page.frameLocator('dialog iframe');
        await seats.locator('#hcb-venue[aria-busy=false]').waitFor();
        expect(await seats.locator('#hv-switch').isVisible()).toBe(false);
        expect(await seats.locator('#hv-status').innerText()).toBe('');
        await button('返回原页').click();
        expect(posts).toEqual([]);
    });

    it('keeps pre-existing registrants distinct from teams that have already chosen a campus', async () => {
        const data = initial();
        for (let i = 0; i < 24; i++) data.roster.push({ uid: 100 + i, siteId: '', section: '', name: '原报名' + i });
        const posts = await open(data);
        await page.getByLabel('分区状态').selectOption('missing');
        await button('下一页').click();
        expect(await page.locator('#hs-roster .hs-team').count()).toBe(4);
        await page.getByLabel('查找队伍').fill('原报名22');
        await page.getByLabel(/原报名22/).check();
        await page.getByLabel(/目标分区/).selectOption({ label: '西校区 · A 机房甲 · Web' });
        await button('确认分配').click();
        await status('已分配到');
        expect(posts[0]).toEqual({ action: 'assign', revision: 3, uids: [122], siteId: 'west', section: 'A' });
        await button('西校区').click();
        await button('本点名单 · 1 队').click();
        expect(await page.getByLabel('报名考点').inputValue()).toBe('west');
        expect(await page.locator('#hs-roster .hs-team').count()).toBe(1);
    });

    it('keeps only the occupied original code locked after a draft collision and campus switch', async () => {
        const posts = await open();
        const codes = page.getByLabel('分区代号');
        await codes.last().fill('A');
        await button('西校区').click();
        await button('东校区').click();
        await button('保存设置').click();
        await status('重复');
        expect(await codes.first().isDisabled()).toBe(true);
        expect(await codes.last().isEnabled()).toBe(true);
        await codes.last().fill('A2');
        await button('保存设置').click();
        await status('已保存');
        expect(posts).toHaveLength(1);
        expect(posts[0].action === 'save' && posts[0].sites[0].sections.map(s => s.code)).toEqual(['A', 'A2']);
    });

    it('clears the editor and roster after a successful save ending the last management grant', async () => {
        await open();
        await page.route('https://hcb.invalid' + endpoint, route => route.fulfill({ json: { accessEnded: true, revision: 4 } }));
        await page.getByLabel('比赛管理员 UID').fill('');
        await button('保存设置').click();
        await status('保存成功，你已不再管理本场比赛。');
        expect(await page.locator('#hcb-sites').textContent()).not.toMatch(/星河队|东校区|远程组/);
        expect(await page.locator('#hcb-sites input, #hcb-sites button, #hcb-sites[data-dirty]').count()).toBe(0);
        expect(await page.getByText('返回比赛').isVisible()).toBe(true);
        expect(await page.evaluate(() => document.dispatchEvent(new Event('hcb:check-clean', { cancelable: true })))).toBe(true);
    });

    it('opens scoped service panels for saved campuses and omits balloons for online sites', async () => {
        const data = { ...initial(), services: { ...disabled, presence: true, balloons: true } };
        data.scope = { contest: false, siteIds: ['west', 'remote'] };
        data.sites = data.sites.slice(1);
        await open(data);
        for (const [label, path] of [['本考点机位监控', 'presence'], ['本考点气球配送', 'balloons']]) {
            await page.getByText(label).click();
            expect(await page.locator('dialog iframe').getAttribute('src')).toBe('https://hcb.invalid' + base + '/' + path + '?siteId=west');
            await button('返回原页').click();
        }
        await button('网络考点').click();
        expect(await page.getByText('本考点机位监控').getAttribute('href')).toBe(base + '/presence?siteId=remote');
        expect(await page.getByText('本考点气球配送').count()).toBe(0);
    });

    it('omits balloon shortcuts for points contests and service links for new campuses', async () => {
        const data = { ...initial(), rule: 'ioi', services: { ...disabled, presence: true, balloons: true } };
        await open(data);
        expect(await page.getByText('本考点机位监控').count()).toBe(1);
        expect(await page.getByText('本考点气球配送').count()).toBe(0);
        await button('复制考点').click();
        expect(await page.getByText('本考点机位监控').count()).toBe(0);
    });

    it('keeps legacy locked contests unchanged', async () => {
        const posts = await open({ ...initial(), enabled: false, locked: true, roster: [] });
        expect(await page.locator('#hs-editor').isVisible()).toBe(false);
        expect(await button('启用考点与分区').isVisible()).toBe(false);
        expect(posts).toEqual([]);
    });

    it.each([320, 1220])('previews one Hydro team and keeps reservations separate from the invitation list at %ipx', async width => {
        const data: SiteData = { ...initial(), allowTeam: true, invitedTeams: [-103], roster: [], admissionUntil: Date.now() + 7200000 };
        const posts = await open(data);
        await page.setViewportSize({ width, height: 800 });
        const uid = -103, version = 'b'.repeat(64), name = '测试 <b>队</b>';
        await page.route('https://hcb.invalid' + endpoint, route => {
            const action: SiteAction = route.request().postDataJSON();
            posts.push(action);
            if (action.action === 'preview-admission') return route.fulfill({ json: { ...data, admission: {
                uid, name, memberCount: 2, version, sites: [{ id: 'west', name: '西校区', remaining: 1, section: 'A' }],
            } } });
            if (action.action === 'reserve-team') {
                data.reservations = [{ id: 'test-hold', uid, name, siteId: 'west', kind: 'onsite', expires: action.expires }];
                data.reserved = [{ siteId: 'west', kind: 'onsite', count: 1 }];
            } else if (action.action === 'admit-team' || action.action === 'cancel-reservation') {
                data.reservations = data.reserved = undefined;
                if (action.action === 'admit-team') data.roster = [{ uid, name, kind: 'onsite', siteId: 'west', section: 'A' }];
            } else return route.fulfill({ status: 400, json: { error: '错误的操作' } });
            data.revision++;
            return route.fulfill({ json: data });
        });
        const panel = page.locator('#hs-admission');
        await panel.locator('summary').click();
        const date = new Date(Date.now() + 3600000);
        const expires = new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        async function reserve() {
            await panel.locator('[name=admissionUid]').fill(String(uid));
            await button('核对队伍').click();
            await panel.locator('[name=admissionAction]').selectOption('reserve-team');
            await panel.locator('[name=reservationExpires]').fill(expires);
            await panel.locator('[name=admissionReason]').fill('邀请赛');
            expect(await panel.locator('b').count()).toBe(0);
            expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
            await button('确认预留').click();
            await button('取消预留').waitFor();
        }
        await reserve();
        expect(posts[0]).toEqual({ action: 'preview-admission', revision: 3, uid });
        expect(posts[1]).toEqual({ action: 'reserve-team', revision: 3, confirm: true, siteId: 'west', uid,
            version, reason: '邀请赛', expires: +new Date(expires) });
        await button('取消预留').click();
        await status('已取消考点预留');
        expect(posts[2]).toEqual({ action: 'cancel-reservation', revision: 4, id: 'test-hold', confirm: true });
        await reserve();
        await button('办理补录').click();
        await panel.locator('[name=admissionReason]').fill('现场核对');
        await button('确认补录').click();
        await status('补录至西校区');
        expect(posts.at(-1)).toEqual({ action: 'admit-team', revision: 6, confirm: true, siteId: 'west', uid,
            version, reason: '现场核对' });
        expect(await page.inputValue('[name=invitedTeams]')).toBe('-103');
        expect(await page.locator('#hs-roster').innerText()).toContain(name);
    });

    it('fits both phone and desktop layouts with collapsed and expanded controls in both themes', async () => {
        const data = { ...initial(), services: disabled };
        await open(data);
        await page.getByText('常用考点模板').click();
        await page.getByText(/^线上资格组/).click();
        await page.getByText(/^线上 UID 名单/).click();
        await page.getByText(/限制报名组/).click();
        await page.getByLabel(/旭日队/).check();
        for (const width of [320, 390, 768, 1260]) {
            await page.setViewportSize({ width, height: 790 });
            for (const dark of [false, true]) {
                await page.evaluate(enabled => document.documentElement.classList.toggle('theme--dark', enabled), dark);
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
                expect(await page.locator('#hcb-sites').innerText()).not.toMatch(/undefined|NaN|\[object Object\]/);
            }
        }
    });
});
