// Optional Chrome check with the actual plugin assets, Hydro handlers, session
// and Mongo database. Only the outer layout comes from the preview theme.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function sitePages({ ctx, host, browser: auth, request, uid, first }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    assert.match(host, /^http:\/\/127\.0\.0\.1:\d+$/);
    const { ContestModel } = require('hydrooj');
    const { chromium } = require('playwright-core');
    const nunjucks = require('nunjucks');
    const root = global.addons['hydro-scoreboard-xcpcio-plus'];
    const { builtIn } = require(path.join(root, 'lib/contest-features.ts'));
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader([
        path.join(root, 'templates'), path.resolve(__dirname, '../preview/templates'),
    ]), { autoescape: true });
    const browser = await chromium.launch(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH, headless: true } : { channel: 'chrome', headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        const errors = [];
        page.setDefaultTimeout(6500);
        page.on('pageerror', error => errors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        await page.context().addCookies([{ name: 'sid', value: auth.cookie.slice(4), url: host, httpOnly: true }]);
        await page.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== host) return route.abort();
            const key = url.pathname;
            if (key.startsWith('/preview-hydro/')) return route.fulfill({ path: path.join(__dirname,
                '../preview/hydro', key.slice('/preview-hydro/'.length)) });
            if (key.startsWith('/hydro-resolver/')) return route.fulfill({ path: path.join(root, 'public', key) });
            if (route.request().resourceType() === 'document' && /\/(control|sites)$/.test(key)) {
                const data = await request(key.slice('/d/trial'.length) + url.search, auth);
                const template = key.endsWith('/sites') ? 'hcb_sites.html' : 'xcpcio_control.html';
                return route.fulfill({ contentType: 'text/html', body: env.render(template, data) });
            }
            return route.continue();
        });
        for (const [rule, width] of [['ioi', 1280], ['strictioi', 390]]) {
            const tid = await ContestModel.add('trial', '校际邀请赛', 'Trial', 82, rule,
                new Date(Date.now() + 3600_000), new Date(Date.now() + 7200_000), []);
            await ContestModel.edit('trial', tid, { xcpcioProfile: { ...builtIn('casual', rule), revision: 1 } });
            const endpoint = '/contest/' + tid;
            const url = host + '/d/trial' + endpoint;
            await page.setViewportSize({ width, height: 880 });
            await page.goto(url + '/control#rules');
            await page.getByText(rule === 'ioi' ? 'IOI 计分' : '严格 IOI 计分', { exact: true }).first().waitFor();
            assert.doesNotMatch(await page.locator('#control-nav').innerText(), /奖项|滚榜|大屏管理/);
            await page.locator('#control-sites').click();
            const frame = page.frameLocator('dialog iframe:visible');
            const name = frame.getByLabel('考点名称');
            await name.fill('东校区');
            await frame.locator('#hs-enable-team').click();
            await frame.locator('#hs-team-state').filter({ hasText: '已开启' }).waitFor();
            assert.equal(await name.inputValue(), '东校区');
            assert.equal((await request(endpoint + '/sites/data', auth)).enabled, false);
            await frame.getByLabel('考点管理员 UID').fill(String(uid));
            await frame.getByLabel('允许本考点打印').uncheck();
            await frame.getByText('全场 CC 默认设置', { exact: true }).click();
            await frame.getByLabel('全场录像保留期限说明').fill('赛后 30 天');
            await frame.getByRole('button', { name: '添加考点', exact: true }).click();
            await name.fill('网络考点');
            await frame.getByRole('button', { name: '添加分区', exact: true }).click();
            await frame.getByLabel('考点性质').selectOption('online');
            assert.equal(await frame.getByLabel('允许本考点打印').count(), 0);
            assert.equal(await frame.getByLabel('参赛方式（全部分区）').isDisabled(), true);
            await frame.getByText('本考点 CC 设置', { exact: true }).click();
            await frame.getByLabel('本考点录像保留期限说明').fill('赛后 7 天');
            await frame.getByText(/^线上 UID 名单/).click();
            await frame.getByLabel('线上选手 Hydro UID').fill('83，83');
            // Try both intake choices in a nested panel and return to the unsaved draft.
            await frame.getByRole('link', { name: '启用打印' }).click();
            const intake = frame.getByLabel('同时允许选手申请打印');
            if (rule === 'strictioi') await intake.uncheck();
            const allowPrint = await intake.isChecked();
            await frame.locator('button[data-enable-feature=print]').click();
            await frame.locator('#control-status').filter({ hasText: '已开启文档打印' }).waitFor();
            await page.getByRole('button', { name: '上一步' }).click();
            await frame.getByRole('link', { name: '打印设置' }).waitFor();
            assert.equal(await name.inputValue(), '网络考点');
            assert.equal(await frame.getByLabel('线上选手 Hydro UID').inputValue(), '83，83');
            await frame.locator('#hs-save').click();
            await frame.locator('#hs-status').filter({ hasText: '已保存' }).waitFor();
            const state = await request(endpoint + '/sites/data', auth);
            assert.equal(state.allowTeam, true);
            assert.equal(state.services.print, true);
            assert.equal(!!(await ContestModel.get('trial', tid)).allowPrint, allowPrint);
            assert.deepEqual(state.onlineUids, [83]);
            assert.deepEqual(state.sites.map(s => s.name), ['东校区', '网络考点']);
            assert.deepEqual(state.ccDefaults, { retention: '赛后 30 天' });
            assert.equal(state.sites[0].printEnabled, false);
            assert.deepEqual(state.sites[1].cc, { retention: '赛后 7 天' });
            assert.deepEqual(state.sites[1].sections.map(s => [s.kind, s.policy]), [['online', 'cc'], ['online', 'cc']]);
            const local = await request(endpoint + '/sites/data', first);
            assert.deepEqual(local.sites.map(s => s.name), ['东校区']);
            assert.deepEqual(local.onlineUids, []);
            await page.getByRole('button', { name: '返回原页' }).click();
            await page.locator('#control-nav a[href="#results"]').click();
            await page.locator('#manage-root').getByText('成绩与导出', { exact: true }).first().waitFor();
            assert.doesNotMatch(await page.locator('#manage-root').innerText(), /滚榜|一血|罚时/);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        }
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
};
