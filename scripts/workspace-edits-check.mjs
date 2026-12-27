// End-to-end safeguards in the plugin's workspaces. Run with UI_SMOKE=edits.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function sidebars(page, base) {
    await page.setViewportSize({ width: 1280, height: 520 });
    // The preview has no Hydro contest detail page. Mount the real entries with its menu CSS.
    const detail = new URL('/contest/' + 'a'.repeat(24), base).href;
    await page.route(detail, route => route.fulfill({ contentType: 'text/html', body:
        '<link rel="stylesheet" href="/preview-hydro/theme.css"><div class="section side visible" style="width:270px">' +
        '<ul class="menu"><li class="menu__item"><a href="' + detail + '/management">比赛管理</a></li></ul></div>' }));
    await page.goto(detail);
    const source = await readFile(new URL('../frontend/resolver-entry.js', import.meta.url), 'utf8');
    await page.addScriptTag({ type: 'module', content: source + '\ninstallResolverEntry(location.pathname + "/resolver", { capture: true });' });
    const groups = page.locator('summary.menu__link');
    await groups.first().waitFor();
    for (const group of await groups.all()) await group.click();
    await page.locator('#xcpcio-awards-entry a').hover();
    const overflow = await page.locator('.menu__link').evaluateAll(links => links.filter(link =>
        link.getBoundingClientRect().right > link.closest('li').getBoundingClientRect().right + 1).map(link => link.textContent));
    assert.deepEqual(overflow, []);

    // Switch from a scrolled tall panel to a short one with the sidebar itself scrolled.
    const side = page.locator('aside.columns');
    const position = () => side.evaluate(node => [Math.round(node.getBoundingClientRect().top), node.scrollTop]);
    await page.goto(base + '/control#recording');
    await page.getByLabel('提交前 / 秒', { exact: true }).waitFor();
    await side.evaluate(node => { node.scrollTop = node.scrollHeight; window.scrollTo(0, 330); });
    const before = await position();
    assert(before[0] >= 45 && before[1] > 0);
    for (const key of ['screens', 'recording', 'history']) {
        await page.locator('#control-nav a[href="#' + key + '"]').click();
        await page.locator('#control-nav a[aria-current][href="#' + key + '"]').waitFor();
        assert.deepEqual(await position(), before, key + ' moved the sidebar');
    }

    // Hydro's footer is much taller than the preview footer. Reproduce its
    // boundary while switching categories and traversing desktop history.
    await page.goto(base + '/resolver?theme=dark#display');
    await page.addStyleTag({ content: '.preview-footer { min-height: 280px }' });
    const menu = page.locator('nav[data-section-nav]');
    await menu.locator('a[href="#sessions"]').click();
    await page.locator('#sessions').waitFor();
    assert(page.url().endsWith('/resolver?theme=dark#sessions'));
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelector('aside.columns').getBoundingClientRect().top >= 63);
    const top = (await position())[0];
    await menu.locator('a[href="#display"]').click();
    assert.equal((await position())[0], top);
    await page.goBack();
    await menu.locator('a[href="#sessions"][aria-current]').waitFor();
    assert.equal((await position())[0], top);
    await page.goForward();
    await menu.locator('a[href="#display"][aria-current]').waitFor();
    assert.equal((await position())[0], top);
}

async function resolver(page, base) {
    const writes = [];
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/resolver/sessions')) writes.push(request);
    });
    await page.goto(base + '/resolver?theme=dark');
    assert.equal(await page.locator('footer a[href*="/licenses/"]').count(), 0);
    const minutes = page.locator('[name=freezeMinutes]');
    await page.locator('[name=freezeMode]').selectOption('custom');
    await minutes.fill('1.5');
    await page.getByRole('link', { name: '前往滚榜预览' }).click();
    await page.locator('#preview-fix').waitFor();
    assert(await page.locator('#start-btn').isDisabled());
    assert(await page.locator('#preview-frame').isHidden());
    await page.locator('#preview-fix').click();
    await page.locator('[name=freezeMinutes]:focus').waitFor();
    await minutes.fill('60');
    await page.locator('[name=rehearsal]').check();
    await page.locator('a[href="#display"]').click();
    const rows = page.locator('[name=rowsPerScreen]');
    await rows.fill('12');
    await page.locator('[name=startScreen]').selectOption('scoreboard');
    assert(await page.locator('#resolver-opening').isHidden());
    await page.locator('[name=startScreen]').selectOption('splash');
    assert(await page.locator('#resolver-opening').isVisible());
    await page.locator('#start-btn:enabled').waitFor({ state: 'attached' });
    await rows.press('Enter');
    await page.locator('a[href="#playback"]').click();
    const autoplay = page.locator('[name=autoplay]');
    await autoplay.check();
    await page.locator('[name=autoplaySpeed]').fill('0');
    await autoplay.uncheck();
    assert(await page.locator('[name=autoplaySpeed]').isDisabled());
    await page.locator('a[href="#team-photos"]').click();
    await page.locator('#photo-teams tr').first().waitFor();
    const count = await page.locator('#photo-teams tr').count();
    await page.locator('#photo-search').fill('no matching team 123456789');
    assert.equal(await page.locator('#photo-teams tr').count(), 0);
    await page.locator('#photo-search').clear();
    assert.equal(await page.locator('#photo-teams tr').count(), count);
    await page.locator('#photo-missing').check();
    assert.equal(await page.locator('#photo-teams img').count(), 0);
    await page.getByRole('link', { name: '预览当前设置' }).click();
    await page.getByRole('button', { name: '开始彩排' }).waitFor();
    assert.equal(writes.length, 0);
    await page.locator('#start-btn').click();
    await page.waitForURL('**/resolver/sessions/*');
    assert.equal(writes.length, 1);
    await page.goBack();
    await page.locator('#start-btn:enabled').waitFor();
    assert.equal(await page.locator('#start-btn').innerText(), '开始彩排');
    assert.equal(await rows.inputValue(), '12');
    assert.equal(await minutes.inputValue(), '60');
    assert.equal(await page.locator('#resolver-form').getAttribute('inert'), null);
    assert.equal(writes.length, 1);
    await page.locator('a[href="#sessions"]').click();
    await page.locator('#session-list a.primary').first().waitFor();
    await page.locator('#session-list button.xc-danger').first().click();
    await page.locator('#resolver-delete-confirm[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#resolver-delete-confirm[open]').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#session-list a.primary').count(), 1);

    let previews = 0;
    page.on('request', req => { if (new URL(req.url()).pathname.endsWith('/resolver/preview')) previews++; });
    await page.goto(base + '/resolver?source=current');
    await page.locator('[name=freezeMode]').selectOption('custom');
    await minutes.fill('60');
    await page.getByRole('button', { name: '开始正式滚榜' }).click();
    await page.waitForURL('**/resolver/sessions/*');
    assert.equal(previews, 0);
    assert.equal(writes.length, 2);
    const body = writes[1].postDataJSON();
    assert.equal(body.version, undefined);
    assert.equal(JSON.parse(body.config).source, undefined);
    assert.equal(JSON.parse(body.config).rehearsal, false);
}

async function screenPicker(page, base) {
    await page.setViewportSize({ width: 1272, height: 716 });
    await page.goto(base + '/screens#screen-message');
    const menu = page.locator('#screen-menu');
    const select = page.locator('#screen-type');
    await page.locator('#screen-card-message').waitFor();
    assert.equal(await page.locator('#hydro-screens aside').count(), 0);
    const { types, labels, categories } = await page.locator('#screens-runtime').evaluate(node => JSON.parse(node.textContent));
    assert.equal(await menu.getByRole('group').count(), categories.length);
    assert.equal(await menu.getByRole('link').count(), types.length);
    const groupTops = await menu.getByRole('group').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
    assert.equal(new Set(groupTops).size, 1, 'screen categories should start on the same row');
    assert(await page.locator('#screen-card-message td:has(input[readonly])').getByRole('button', { name: '复制链接' }).isVisible());
    assert.equal(await select.locator('option').count(), types.length);
    const pickerTop = () => menu.evaluate(node => node.getBoundingClientRect().top);
    const top = await pickerTop();
    for (const type of types) {
        const link = menu.getByRole('link', { name: labels[type], exact: true });
        await link.click();
        await page.locator('#screen-card-' + type).waitFor();
        assert.equal(await page.locator('.screen-card:visible').count(), 1);
        assert.equal(await link.getAttribute('aria-current'), 'page');
        assert.equal(await select.inputValue(), type);
        assert.equal(new URL(page.url()).hash, '#screen-' + type);
        assert.equal(await pickerTop(), top, type + ' moved the chooser');
    }
    await page.setViewportSize({ width: 800, height: 790 });
    assert(await menu.locator('a').evaluateAll(links => links.every(link =>
        link.scrollWidth <= link.clientWidth && link.clientHeight < 2 * parseFloat(getComputedStyle(link).lineHeight))));
    await menu.getByRole('link', { name: '文字公告' }).press('Enter');
    await page.locator('#screen-card-message').waitFor();
    await page.getByRole('link', { name: '大屏设备' }).click();
    await page.waitForURL('**/screens#screen-devices');
    await page.goBack();
    await page.waitForURL('**/screens#screen-message');
    assert.equal(await select.inputValue(), 'message');
    for (const width of [320, 375]) {
        await page.setViewportSize({ width, height: 812 });
        assert(await menu.isHidden() && await select.isVisible());
        assert(await page.locator('#screen-card-message').evaluate(card => {
            const text = card.querySelector('textarea').getBoundingClientRect();
            const link = card.querySelector('input[readonly]');
            const label = link.labels[0].getBoundingClientRect();
            const copy = link.closest('td').querySelector('button').getBoundingClientRect();
            return text.bottom <= label.top && label.bottom <= copy.top && copy.bottom <= card.getBoundingClientRect().bottom
                && copy.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
        }), 'message and link controls overlap or overflow at ' + width);
    }
    await select.selectOption('problem-list');
    await page.locator('#screen-card-problem-list').waitFor();
    await page.goBack();
    await page.locator('#screen-card-message').waitFor();
    await page.goForward();
    await page.locator('#screen-card-problem-list').waitFor();
    await page.setViewportSize({ width: 1280, height: 480 });
    assert(await menu.isHidden() && await select.isVisible());
    assert.equal(await select.inputValue(), 'problem-list');
    await page.setViewportSize({ width: 1280, height: 720 });
    await menu.locator('a[aria-current][href="#screen-problem-list"]').waitFor();
    await page.goto(base + '/screens?theme=dark#screen-devices');
    await page.waitForFunction(() => {
        const box = document.querySelector('#screen-connect').getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
    });
    assert(page.url().endsWith('/screens?theme=dark#screen-devices'));
    await menu.getByRole('link', { name: '实时榜单' }).click();
    assert(page.url().endsWith('/screens?theme=dark#screen-scoreboard'));
}

async function screens(page, base) {
    await page.goto(base + '/screens#screen-countdown');
    assert.equal(await page.locator('footer a[href*="/licenses/"]').count(), 0);
    await page.getByLabel('倒计时到').selectOption('custom');
    const time = page.locator('#screen-card-countdown input[type=datetime-local]');
    await time.clear();
    await page.locator('#fix-screen').waitFor();
    await page.locator('#screen-type').selectOption('message');
    const response = page.waitForResponse(r => r.url().endsWith('/screens') && r.request().method() === 'POST');
    await page.getByLabel('公告文字').fill('独立保存测试');
    await page.locator('#screen-card-message').getByRole('button', { name: '预览' }).click();
    await page.locator('#screen-preview[open]').waitFor();
    for (const [width, height] of [[1272, 716], [320, 690], [844, 390]]) {
        await page.setViewportSize({ width, height });
        const frame = await page.locator('#screen-preview-frame').boundingBox();
        assert(Math.abs(frame.height - frame.width * 9 / 16) < 1, 'distorted screen preview at ' + width);
        assert(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= width && frame.y + frame.height <= height);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    const result = await (await response).json();
    assert.equal(result.config.items.message.text, '独立保存测试');
    assert.notEqual(result.config.items.countdown.target, 'custom');
    await page.locator('#screen-preview button').click();
    await page.locator('#screen-card-message').getByRole('button', { name: '复制链接' }).click();
    await page.getByRole('button', { name: /已复制|请手动复制/ }).waitFor();
    const popup = page.waitForEvent('popup');
    await page.locator('#screen-card-message a[target=_blank]').click();
    const preview = await popup;
    await preview.waitForURL(url => url.pathname.includes('message'));
    await preview.close();
    await page.locator('#fix-screen').click();
    await page.locator('#screen-card-countdown input[type=datetime-local]:focus').waitFor();
    await time.fill('2030-01-01T10:15');
    await page.locator('#fix-screen').waitFor({ state: 'hidden' });
    await page.locator('#save-status').filter({ hasText: /^已保存$/ }).waitFor();
    await checkTokenDialog(page, '#reset-status');
}

async function checkTokenDialog(page, status) {
    let writes = 0;
    page.on('request', request => {
        if (request.method() === 'POST' && request.postData()?.includes('reset_token')) writes++;
    });
    await page.locator('#reset-token').click();
    await page.locator('#reset-confirm [value=confirm]').click();
    await page.locator(status).filter({ hasText: '已生成新链接' }).waitFor();
    assert.equal(writes, 1);
    // Escape must not re-use a previous confirmation.
    await page.locator('#reset-token').click();
    await page.locator('#reset-confirm[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#reset-confirm[open]').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.getElementById('reset-token').disabled === false);
    assert.equal(writes, 1);
}

async function riskActions(page, base) {
    await page.goto(base + '/live#obs');
    await checkTokenDialog(page, '#save-status');
    await page.goto(new URL('/manage/xcpcio-judges', base).href);
    const confirmations = [];
    const writes = [];
    page.on('dialog', dialog => {
        confirmations.push(dialog.message());
        return dialog.dismiss();
    });
    page.on('request', request => { if (request.method() === 'POST') writes.push(request.url()); });
    const reset = page.getByRole('button', { name: '重置密码并复制配置' });
    await reset.nth(1).waitFor();
    await reset.nth(0).click();
    await reset.nth(1).click();
    assert.equal(confirmations.length, 2);
    assert(confirmations.some(s => s.includes('现有连接')));
    assert(confirmations.some(s => s.includes('旧配置')));
    assert.deepEqual(writes, []);
}

async function settings(page, base, update) {
    await update('board', { publicAccess: false, ccsApi: false, podiumEnabled: false });
    await page.goto(base + '/xcpcio-settings#ranking');
    assert.equal(await page.locator('#xp-reason').count(), 0);
    const field = label => page.locator('#xp-default-award-options').getByLabel(label, { exact: true });
    await field('奖杯').check();
    await field('奖杯名称').clear();
    await field('奖杯').uncheck();
    assert(await field('奖杯名称').isDisabled());
    await field('Honors').check();
    const threshold = page.locator('#xp-default-award-options .xp-honors input[type=number]').first();
    await threshold.fill('0');
    await field('Honors').uncheck();
    assert(await threshold.isDisabled());
    await page.locator('a[href="#board-awards"]').click();
    const board = page.locator('#xp-board-awards details').first();
    await board.locator('summary').click();
    const override = board.getByLabel(/单独设置.*奖项/);
    await override.check();
    await board.getByLabel('奖杯', { exact: true }).check();
    const names = board.getByLabel('奖杯名称');
    await names.clear();
    await board.locator('summary').click();
    await page.locator('a[href="#freeze"]').click();
    await page.getByRole('button', { name: '保存设置' }).click();
    await names.waitFor();
    assert(await names.evaluate(node => node === document.activeElement));
    await override.uncheck();
    assert(await names.isDisabled());
    await page.locator('a[href="#board-mode"]').click();
    await page.locator('#xp-ccpc-board').check();
    await page.locator('#xp-ccpc-reveal-value').fill('0');
    await page.locator('#xp-ccpc-board').uncheck();
    await page.locator('a[href="#special-awards"]').click();
    await page.locator('#xp-add-special').click();
    const award = page.locator('.xp-special-card').last();
    await award.getByLabel('特别奖名称').fill('测试奖项');
    await award.getByLabel('名次', { exact: true }).fill('0');
    await award.getByLabel('获奖方式').selectOption('lastAccept');
    assert(await award.getByLabel('名次', { exact: true }).isDisabled());
    await page.locator('a[href="#board-access"]').click();
    await page.locator('#xp-public-access').check();
    await page.locator('#xp-ccs-api').check();
    assert(await page.locator('#xp-ccs-url').isHidden());
    assert(await page.locator('#xp-ccs-finalize').isDisabled());
    assert(await page.locator('#xp-public-url').isHidden());
    assert.match(await page.locator('#xp-public-disabled').innerText(), /请先保存/);
    await page.getByRole('button', { name: '保存设置' }).click();
    await page.locator('#xp-saved').waitFor();
    await page.locator('a[href="#board-access"]').click();
    await page.locator('#xp-ccs-url').waitFor();
    await page.locator('#xp-public-url').waitFor();
    assert(await page.locator('#xp-ccs-finalize').isEnabled());
}

async function drafts(page, base) {
    await page.goto(base + '/clarification-desk');
    const questions = page.locator('[data-question]');
    const reply = page.locator('#desk-reply-text');
    await questions.nth(0).click();
    await reply.fill('仅限第一支队伍');
    await page.locator('#desk-public').check();
    await page.locator('#desk-public-text').fill('公开补充');
    await questions.nth(1).click();
    assert.equal(await reply.inputValue(), '');
    assert(!(await page.locator('#desk-public').isChecked()));
    await reply.fill('第二份草稿');
    await questions.nth(0).click();
    assert.equal(await reply.inputValue(), '仅限第一支队伍');
    assert.equal(await page.locator('#desk-public-text').inputValue(), '公开补充');
    assert(await page.locator('#desk-public').isChecked());
    await questions.nth(1).click();
    assert.equal(await reply.inputValue(), '第二份草稿');
}

async function media(page, base) {
    await page.goto(base + '/live/capture#settings');
    const field = page.getByLabel('提交前 / 秒', { exact: true });
    await field.fill('37');
    await page.getByText('有未保存的录制设置', { exact: true }).waitFor();
    await page.locator('#record-tab-recordings').click();
    await field.waitFor({ state: 'hidden' });
    await page.locator('#record-tab-settings').click();
    assert.equal(await field.inputValue(), '37');
    await page.getByRole('button', { name: '保存录制设置' }).click();
    await page.getByText('录制设置已保存', { exact: true }).waitFor();
    const capture = base + '/live/capture';
    const loads = [];
    const collect = req => { if (req.url() === capture + '/data') loads.push(req); };
    page.on('request', collect);
    await page.reload();
    assert.equal(await field.inputValue(), '37');
    page.off('request', collect);
    assert.equal(loads.length, 1, 'a deep link must share the initial capture request');

    // A second operator saves first. Keep the rejected edit until explicitly
    // discarded, then keep the new draft (not the discarded form) across tabs.
    await field.fill('38');
    const { versions } = await (await page.request.get(capture + '/data')).json();
    const settings = { recording: { clips: { beforeSeconds: 39 } } };
    await page.request.post(capture, {
        data: { operation: 'settings', payload: JSON.stringify({ settings, versions }) }, failOnStatusCode: true,
    });
    await page.getByRole('button', { name: '保存录制设置' }).click();
    await page.getByText(/其他管理员已修改/).waitFor();
    assert.equal(await field.inputValue(), '38');
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '重新加载', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="提交前 / 秒"]')?.value === '39');
    await field.fill('40');
    await page.locator('#record-tab-recordings').click();
    await field.waitFor({ state: 'hidden' });
    await page.locator('#record-tab-settings').click();
    assert.equal(await field.inputValue(), '40');
    await page.getByRole('button', { name: '保存录制设置' }).click();
    await page.getByText('录制设置已保存', { exact: true }).waitFor();
    await page.locator('#record-tab-recordings').click();
    await field.waitFor({ state: 'hidden' });
    await page.locator('#record-tab-settings').click();
    await field.fill('41');
    await page.getByRole('button', { name: '保存录制设置' }).click();
    await page.getByText('录制设置已保存', { exact: true }).waitFor();
    assert.equal((await (await page.request.get(capture + '/data')).json()).settings.recording.clips.beforeSeconds, 41);

    await page.route(capture + '/data', route => route.fulfill({ status: 503, json: { error: '暂时无法读取采集设置' } }), { times: 1 });
    await page.reload();
    const panel = page.locator('#record-panel');
    await panel.getByRole('button', { name: '重试' }).click();
    assert.equal(await field.inputValue(), '41');
    await page.goto(base + '/reactions/manage#public');
    const publish = page.getByLabel('开启公开页');
    const previous = await publish.isChecked();
    await publish.click();
    await page.locator('#rx-tabs a[href="#queue"]').click();
    await publish.waitFor({ state: 'hidden' });
    await page.locator('#rx-tabs a[href="#public"]').click();
    await page.getByText('有未保存的公开设置').waitFor();
    assert.equal(await publish.isChecked(), !previous);
    await page.getByRole('button', { name: '保存公开设置' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    await page.reload();
    assert.equal(await publish.isChecked(), !previous);
}

// Only the node registry and selection are simulated. The HTTP state transitions and
// the failure detector are covered against two processes in contest-mongo.test.ts.
async function standby(page, base) {
    const path = base + '/live/capture';
    const nodes = [{id:'default',name:'本地主节点'}, {id:'b'.repeat(24),name:'备用机房'}, {id:'c'.repeat(24),name:'第三机房'}];
    const relay = {enabled:true, online:false, nodes, selected:'default',
        plan:{primary:'default',standby:'',automatic:false,revision:0}};
    const writes = [];
    await page.route(path + '/data', async route => {
        const response = await route.fetch();
        return route.fulfill({response,json:{...await response.json(),relay}});
    });
    await page.route(path, async route => {
        if (route.request().method() !== 'POST') return route.continue();
        const data = route.request().postDataJSON();
        if (data.operation !== 'relay') return route.abort();
        const body = JSON.parse(data.payload);
        writes.push(body);
        relay.selected = body.id;
        relay.plan = {...(body.plan || relay.plan),revision:relay.plan.revision+1};
        return route.fulfill({json:{ok:true}});
    });
    await page.goto(path);
    const button = name => page.getByRole('button',{name,exact:true});
    const dialog = page.getByRole('dialog');
    await button('主备设置').click();
    const automatic = dialog.getByRole('checkbox');
    assert.equal(await automatic.isDisabled(),true);
    await dialog.getByLabel('备用节点',{exact:true}).selectOption(nodes[1].id);
    assert.equal(await automatic.isChecked(),false);
    await automatic.check();
    await button('保存主备设置').click();
    await dialog.waitFor({state:'hidden'});
    await page.getByText(/备用机房 · 自动接管/).first().waitFor();
    assert.deepEqual(writes[0],{previous:'default',id:'default',revision:0,plan:{primary:'default',standby:nodes[1].id,automatic:true}});
    await button('切换节点').click();
    assert.deepEqual(await dialog.locator('option').allTextContents(),['备用机房']);
    await dialog.getByRole('button',{name:'切换节点',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(writes[1],{previous:'default',id:nodes[1].id,revision:1});
    await button('主备设置').click();
    await automatic.uncheck();
    await button('保存主备设置').click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(writes.length,3);
    assert.equal(writes[2].id,nodes[1].id,'disarming an active backup must not switch back');
    assert.equal(writes[2].plan.automatic,false);
}

async function control(page, base, update) {
    await update('board', { medalBasis: 'ratio', medals: { gold: 10, silver: 20, bronze: 30 }, podiumEnabled: false });
    await update('capture', { enabled: true });
    const state = async () => (await page.request.get(base + '/control/data')).json();
    await page.goto(base + '/control');
    const convert = page.getByRole('button', { name: '改为固定数量' });
    await page.locator('#control-nav a[href="#rules"]').click();
    assert.equal(await page.getByLabel('冠军奖杯数量').count(), 0);
    const cancel = page.getByRole('button', { name: '取消', exact: true });
    await page.getByRole('radio', { name: 'CCPC', exact: true }).click();
    await page.locator('dialog table').getByText('冠亚季军奖杯').waitFor();
    await cancel.click();
    await page.locator('#control-nav a[href="#awards"]').click();
    await convert.waitFor();
    await convert.click();
    await cancel.click();
    const original = await state();
    assert.equal(original.board.medalBasis, 'ratio');
    await convert.click();
    await page.getByRole('button', { name: '确认转换' }).click();
    await page.getByLabel('金牌数量', { exact: true }).waitFor();
    const after = await state();
    assert.equal(after.board.medalBasis, 'count');
    assert.deepEqual(after.board.medals, original.board.medalCounts);
    await page.getByLabel('冠亚季军奖杯').check();
    await page.getByLabel('冠军奖杯数量').waitFor();
    await page.locator('#control-nav a[href="#media"]').click();
    const capture = page.getByRole('checkbox', { name: '画面采集', exact: true });
    await capture.click();
    await cancel.click();
    assert(await capture.isChecked());
    assert.equal((await state()).capture.enabled, true);
    await capture.click();
    await page.getByRole('button', { name: '确认停用' }).click();
    await page.locator('#control-status').filter({ hasText: '画面采集已停用' }).waitFor();
    assert.equal((await state()).capture.enabled, false);
}

async function operations(page, base, update) {
    await page.goto(base + '/control?phase=before');
    await page.locator('#control-nav [aria-current][href="#work"]').waitFor();
    await page.getByText('座位分配', { exact: true }).waitFor();
    const pending = page.getByRole('button', { name: '只看待核对' });
    if (await pending.isVisible()) {
        const all = await page.locator('.control-probe').count();
        await pending.click();
        assert.equal(await page.locator('.control-probe:not(:has(.manage-tag--warn))').count(), 0);
        await page.getByRole('button', { name: '显示全部' }).click();
        assert.equal(await page.locator('.control-probe').count(), all);
    }
    await page.getByRole('button', { name: '赛中检查' }).click();
    await page.getByText('未完成评测', { exact: true }).waitFor();
    await page.getByRole('button', { name: '赛后检查' }).click();
    await page.getByText('滚榜准备', { exact: true }).waitFor();
    await page.getByRole('button', { name: '一键检查', exact: true }).click();
    await page.getByText('题目可用性', { exact:true }).waitFor();
    await page.locator('.control-summary').filter({hasText:'未核实'}).waitFor();
    const category = id => page.locator('#control-nav a[href="#' + id + '"]').click();
    await category('copy');
    const reuse = page.getByRole('checkbox', {name:/复用本场/});
    await reuse.waitFor();
    assert.equal(await reuse.isChecked(),false);
    await page.getByLabel('复制方式').selectOption('existing');
    await page.getByLabel('目标比赛').selectOption('1'.repeat(24));
    assert.equal(await reuse.isVisible(),false);
    await page.getByRole('button', {name:'加载更多比赛'}).click();
    await page.getByRole('button', {name:'加载更多比赛'}).waitFor({state:'hidden'});
    assert.equal(await page.getByLabel('目标比赛').inputValue(), '1'.repeat(24));
    await page.getByLabel('目标比赛').selectOption('3'.repeat(24));
    assert.equal(await reuse.isVisible(),true);
    await page.getByLabel('目标比赛').selectOption('2'.repeat(24));
    await reuse.check();
    await page.getByRole('button', {name:'预览复制'}).click();
    const preview = page.getByRole('dialog',{name:'核对复制范围'});
    await preview.getByText(/复用原题/).waitFor();
    await preview.getByRole('button',{name:'取消'}).click();
    await category('rules');
    assert.equal(await page.locator('#control-reason').count(), 0);
    const field = page.getByLabel('自动解封条件', { exact: true });
    const status = page.locator('#control-status');
    const url = base + '/control?phase=before';
    await page.route(url, route => route.request().method() === 'POST'
        ? route.fulfill({ status: 503, json: { error: '模拟服务暂时不可用' } }) : route.continue(), { times: 1 });
    await field.selectOption('reviewed');
    await status.filter({ hasText: '保存失败' }).waitFor();
    assert.equal(await field.inputValue(), 'reviewed');
    await page.locator('#control-retry').click();
    await status.filter({ hasText: '已保存' }).waitFor();
    assert.equal(await field.inputValue(), 'reviewed');
    await category('history');
    await page.locator('.control-audit .control-probe').first().waitFor();
    await page.getByLabel('操作人 UID').fill('98');
    await page.locator('.control-audit').getByRole('button',{name:'查询'}).click();
    await page.getByText('没有符合条件的操作。',{exact:true}).waitFor();
    await page.locator('.control-history summary').filter({ hasText: '工作台快捷设置' }).first().click();
    await page.locator('.control-diff b').filter({ hasText: '自动解封条件' }).waitFor();
    await category('rules');
    await update('board', { unfreezePolicy: 'scheduled' });
    await field.selectOption('judged');
    await status.filter({ hasText: '其他管理员已修改自动解封条件' }).waitFor();
    assert.equal(await field.inputValue(), 'judged');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#control-reload').click();
    await status.filter({ hasText: '已重新加载' }).waitFor();
    assert.equal(await field.inputValue(), 'scheduled');
    await category('results');
    const link = page.getByRole('link', { name: /CDP/ });
    const response = await page.request.get(new URL(await link.getAttribute('href'), page.url()).href);
    assert(response.ok() && response.headers()['content-type'].includes('zip'));
}

async function results(page, base) {
    await page.goto(base + '/results');
    const after = page.locator('#results-after');
    const links = page.locator('[data-results-export][href]');
    await links.first().waitFor();
    await after.selectOption('demo-manual-snapshot');
    assert.equal(await links.count(), 0);
    assert.match(await page.locator('#results-export-source').innerText(), /请先应用/);
    await after.selectOption('current');
    assert.equal(await links.count(), 7);
    const roll = page.locator('[data-results-export][href*="/resolver?"]');
    assert.equal(new URL(await roll.getAttribute('href'), base).searchParams.get('source'), 'current');
    const pinned = await page.locator('[data-results-export][href]:not([href*="/resolver?"])').evaluateAll(list => list.map(a => new URL(a.href).searchParams.get('source')));
    assert.equal(new Set(pinned).size, 1);
    assert.match(pinned[0], /\/view-/);
    const bundle = page.locator('#bundle-preview');
    const download = page.locator('#bundle-details a');
    const summary = page.locator('#bundle-details');
    assert.equal(await bundle.getAttribute('data-source'), pinned[0]);
    await bundle.click();
    await download.waitFor();
    assert.match(await summary.innerText(), /全部提交源代码.*取消资格/);
    await page.locator('#bundle-code').uncheck();
    assert.equal(await download.count(), 0);
    await page.locator('#bundle-dq').uncheck();
    await bundle.click();
    await download.waitFor();
    assert.doesNotMatch(await summary.innerText(), /含受限内容/);
    const zip = await page.request.get(new URL(await download.getAttribute('href'), page.url()).href);
    assert.equal((await zip.body()).readUInt32LE(), 0x04034b50);
    await after.selectOption('demo-manual-snapshot');
    assert.equal(await download.count(), 0);
    assert.ok(await bundle.isDisabled());
    await page.getByRole('button', { name: '应用', exact: true }).click();
    await page.locator('[data-results-export][href*="source=demo-manual-snapshot"]').first().waitFor();
    assert.match(await page.locator('#results-export-source').innerText(), /示例快照/);
    assert.equal(new URL(await roll.getAttribute('href'), base).searchParams.get('source'), 'demo-manual-snapshot');
    for (const url of await links.evaluateAll(list => list.map(link => link.href))) {
        const response = await page.request.get(url);
        assert(response.ok());
        const zip = url.includes('/export/cdp') || url.includes('/export/code');
        assert(response.headers()['content-type'].includes(zip ? 'zip' : url.includes('/resolver?') ? 'html' : 'csv'));
        if (zip) assert.equal((await response.body()).readUInt32LE(), 0x04034b50);
    }
}

export async function workspaceEdits(browser, base) {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    context.setDefaultTimeout(8000);
    const update = (operation, payload) => context.request.post(base + '/control', {
        data: { operation, payload: JSON.stringify(payload) }, failOnStatusCode: true,
    });
    const errors = [];
    try {
        for (const check of [sidebars, resolver, screenPicker, screens, settings, drafts, media, standby, results, control, operations, riskActions]) {
            const page = await context.newPage();
            page.on('pageerror', error => errors.push(check.name + ': ' + error.message));
            try {
                await check(page, base, update);
                assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal overflow');
                console.log('Passed edits:', check.name);
            } catch (error) {
                errors.push(check.name + ': ' + error.stack);
            } finally {
                await page.close();
            }
        }
    } finally { await context.close(); }
    assert.equal(errors.length, 0, errors.join('\n'));
}
