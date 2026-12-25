// Exercise actual saves on a fresh preview, including features disabled by a preset.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sections = {
    venue: ['print', 'balloons', 'presence', 'submit'], jury: ['desk', 'jury', 'monitor'],
    media: ['capture', 'live'], recording: ['recording', 'reactions'], screens: ['screens'],
    results: ['results', 'archive', 'resolver'], work: ['overview', 'perspective'], awards: ['board'],
};

export async function serviceAccess(browser, base) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = async () => (await context.request.get(base + '/control/data')).json();
    const operation = async (operation, payload) => {
        const response = await context.request.post(base + '/control', { data: { operation, payload: JSON.stringify(payload) } });
        assert.equal(response.status(), 200, await response.text());
    };
    const off = async () => {
        const { services: { current: { kind, features, revision } }, versions } = await state();
        const flags = Object.fromEntries(Object.keys(features).map(k => [k, false]));
        await operation('features', { kind, revision, features: flags, _versions: versions });
        return flags;
    };
    const turnOn = async (key, start = true, scope = page) => {
        const url = page.url();
        const trigger = scope.locator('[data-enable-feature="' + key + '"]');
        if (scope === page) await trigger.click();
        const confirm = scope === page ? scope.locator('dialog[open]:not(.hcb-settings-panel)')
            : scope.locator('.control-inline[data-service="' + key + '"]');
        if (!start) await confirm.getByRole('checkbox').uncheck();
        await confirm.getByRole('button', { name: '确认开启' }).click();
        await confirm.waitFor({ state: 'detached' });
        assert.equal(page.url(), url, 'must stay on ' + key);
    };
    const layout = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), page.url());
    try {
        const initial = await state();
        assert.deepEqual(Object.values(sections).flat().sort(), Object.keys(initial.services.names).sort());
        let index = 0;
        for (const [section, keys] of Object.entries(sections)) {
            for (const key of keys) {
                const expected = await off();
                const width = index++ % 2 ? 390 : 1280;
                await page.setViewportSize({ width, height: 840 });
                await page.goto(base + '/control?setup=' + key + '#' + section);
                await page.locator('#control-nav [aria-current][href="#' + section + '"]').waitFor();
                await page.locator('[data-enable-feature="' + key + '"]').waitFor();
                assert.equal(await page.locator('#control-nav a').count(), 13);
                await layout();
                await turnOn(key);
                expected[key] = true;
                const parent = initial.services.prerequisites[key];
                if (parent) expected[parent] = true;
                const saved = await state();
                assert.deepEqual(saved.services.current.features, expected, 'only requested feature and prerequisites for ' + key);
                assert.equal(saved.contest.allowPrint, key === 'print');
                assert.equal(saved.balloons.enabled, key === 'balloons');
                assert.deepEqual(saved.capture, initial.capture);
                assert.deepEqual(saved.board, initial.board);
                assert.equal(await page.locator('[data-enable-feature="' + key + '"]').count(), 0);
                assert.equal(await page.locator('#control-nav [aria-current]').getAttribute('href'), '#' + section);
                if (section === 'recording') {
                    const archive = page.getByLabel('录制全程留档', { exact: true });
                    const clips = page.getByLabel('录制提交片段', { exact: true });
                    await (key === 'recording' ? archive : clips).waitFor();
                    assert.equal(await (key === 'recording' ? clips : archive).count(), 0);
                }
                await layout();
            }
        }

        // Setup without opening intake. Continue editing on the same page.
        await off();
        await page.goto(base + '/control#venue');
        await turnOn('balloons', false);
        await page.getByRole('checkbox', { name: '小票', exact: true }).click();
        await page.locator('#control-status').filter({ hasText: '已保存' }).waitFor();
        await turnOn('print', false);
        const idle = await state();
        assert.equal(idle.balloons.enabled, false);
        assert.equal(idle.contest.allowPrint, false);
        assert.notEqual(idle.balloons.tickets, initial.balloons.tickets);
        await page.getByRole('checkbox', { name: '允许选手打印' }).check();
        await page.locator('#control-status').filter({ hasText: '已保存' }).waitFor();
        assert.equal((await state()).contest.allowPrint, true);
        assert.equal((await state()).balloons.enabled, false);
        const inventory = page.getByRole('link', { name: '打印设备与队列' });
        await inventory.click();
        await page.frameLocator('.hcb-settings-panel iframe').locator('#inventory-refresh').waitFor();
        await page.getByRole('button', { name: '返回原页' }).click();
        assert.ok(page.url().endsWith('#venue'));
        await page.waitForFunction(() => document.activeElement?.textContent === '打印设备与队列');

        // A draft is local to the operator. Do not apply it with a single enable.
        await page.locator('#control-nav a[href="#features"]').click();
        await page.locator('[data-feature=monitor]').check();
        await page.locator('#control-nav a[href="#jury"]').click();
        await turnOn('desk');
        assert.equal((await state()).services.current.features.monitor, false);
        await page.locator('#control-nav a[href="#features"]').click();
        assert.equal(await page.locator('[data-feature=monitor]').isChecked(), true);
        assert.equal(await page.locator('[data-feature=desk]').isChecked(), true);
        await page.getByRole('button', { name: '恢复当前功能' }).click();

        // Reopening the second track may not discard the first one's draft.
        await page.locator('#control-nav a[href="#recording"]').click();
        await turnOn('recording');
        const bandwidth = page.getByLabel('上行 / Mbps', { exact: true });
        const changedRate = await bandwidth.inputValue() === '83' ? '84' : '83';
        await bandwidth.fill(changedRate);
        await page.locator('[data-enable-feature=reactions]').click();
        await page.locator('#control-status').filter({ hasText: '请先保存' }).waitFor();
        assert.equal(await bandwidth.inputValue(), changedRate);
        await page.getByRole('button', { name: '保存录制设置' }).click();
        await page.getByText('录制设置已保存', { exact: true }).waitFor();
        await turnOn('reactions');
        await page.getByLabel('录制提交片段', { exact: true }).waitFor();
        assert.equal(await bandwidth.inputValue(), changedRate);

        // A second editor changed the contest between opening and confirming.
        await page.goto(base + '/control#screens');
        await page.locator('[data-enable-feature=screens]').click();
        await off();
        await page.getByRole('button', { name: '确认开启' }).click();
        await page.locator('#control-status').filter({ hasText: '重新加载' }).waitFor();
        assert.equal((await state()).services.current.features.screens, false);
        await turnOn('screens');

        // Simulate the restricted projections returned for different site capabilities.
        await page.route('**/control/data*', async route => {
            const response = await route.fetch();
            const json = await response.json();
            json.services.unavailable = { live: '站点未启用直播导播' };
            await route.fulfill({ response, json });
        }, { times: 1 });
        await page.goto(base + '/control?setup=live#media');
        await page.getByText(/站点未启用直播导播/).waitFor();
        assert.equal(await page.locator('[data-enable-feature=live]').count(), 0);
        await page.route('**/control/data*', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), manager: false } });
        }, { times: 1 });
        await page.goto(base + '/control#venue');
        await page.locator('#control-kind').filter({ hasText: '已启用' }).waitFor();
        assert.equal(await page.locator('[data-enable-feature]').count(), 0);
        assert.equal(await page.locator('#control-nav a[href="#venue"]').count(), 0);

        // Secondary management pages used to drop links and show unusable screen URLs.
        const panel = page.frameLocator('.hcb-settings-panel iframe');
        const leavePanel = async () => {
            await page.getByRole('button', { name: '返回原页' }).click();
            await page.locator('.hcb-settings-panel').waitFor({ state: 'detached' });
        };
        await page.setViewportSize({ width: 1200, height: 780 });
        await off();
        await prepareBeforeOpening(page, base, panel, leavePanel);
        const paused = (await state()).services.current.features;
        assert.ok(!paused.print && !paused.monitor && !paused.presence, 'preparing equipment must not enable a service');
        // Escape from a focused frame must return to the originating action, without a write.
        await page.goto(base + '/control?phase=running#work');
        await page.getByRole('link', { name: '开启答疑与公告', exact: true }).press('Enter');
        await panel.getByRole('button', { name: '确认开启', exact: true }).press('Escape');
        await page.locator('.hcb-settings-panel').waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.textContent === '开启答疑与公告');
        assert.equal((await state()).services.current.features.desk, false);

        await page.goto(base + '/control?phase=before#work');
        await page.getByRole('button', { name: '一键检查', exact: true }).click();
        await page.getByRole('link', { name: '设置文档打印' }).click();
        const begin = panel.getByRole('checkbox', { name: '同时允许选手申请打印' });
        const confirmPrint = panel.getByRole('button', { name: '确认开启', exact: true });
        await begin.uncheck();
        assert.equal(await panel.locator('#control-save-hint').isVisible(), false);
        // A failed request keeps the operator's choice. A second click while saving must not write twice.
        let attempts = 0, release;
        const waitForWrite = new Promise(resolve => { release = resolve; });
        const intercept = async route => {
            const request = route.request();
            if (request.method() !== 'POST' || !request.postData()?.includes('enable_feature')) return route.continue();
            if (++attempts === 1) return route.fulfill({ status: 503, json: { error: '请稍后重试' } });
            await waitForWrite;
            await route.continue();
        };
        await page.route('**/control*', intercept);
        try {
            await confirmPrint.click();
            await panel.getByRole('alert').filter({ hasText: '请稍后重试' }).waitFor();
            assert.equal(await begin.isChecked(), false);
            await confirmPrint.evaluate(button => { button.click(); button.click(); });
            await panel.locator('#manage-root[aria-busy=true]').waitFor();
            await page.getByRole('button', { name: '返回原页' }).click();
            assert.equal(await page.locator('dialog.hcb-settings-panel[open]').count(), 1);
        } finally { release(); }
        await panel.getByRole('checkbox', { name: '允许选手打印' }).waitFor();
        await panel.getByRole('status').filter({ hasText: '暂不接受新申请' }).waitFor();
        await page.unroute('**/control*', intercept);
        assert.equal(attempts, 2);
        await panel.getByRole('link', { name: '打印设备与队列' }).click();
        const nestedInventory = page.frameLocator('.hcb-settings-panel iframe:visible');
        await nestedInventory.locator('#inventory-refresh').waitFor();
        assert.equal(await page.locator('dialog.hcb-settings-panel').count(), 1);
        await page.setViewportSize({ width: 390, height: 815 });
        await nestedInventory.locator('#inventory-empty').waitFor();
        await page.waitForFunction(() => document.querySelector('.hcb-settings-panel').offsetHeight < innerHeight * .8);
        assert.ok(await nestedInventory.locator('#inventory-empty td').evaluate(cell =>
            cell.clientWidth > innerWidth * .75 && cell.scrollHeight <= cell.clientHeight + 1));
        await page.getByRole('button', { name: '上一步' }).click();
        await panel.getByRole('checkbox', { name: '允许选手打印' }).waitFor();
        await leavePanel();
        await page.getByRole('button', { name: '一键检查', exact: true, pressed: true }).waitFor();
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '设置文档打印');
        const pausedRow = page.locator('.control-probe').filter({ has: page.getByRole('link', { name: '设置文档打印' }) });
        await pausedRow.getByText('已暂停', { exact: true }).waitFor();
        assert.match(await pausedRow.textContent(), /暂不接受新申请/);
        assert.ok(await page.evaluate(() => {
            const rect = document.activeElement.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight;
        }), 'the focused checklist item should be visible after resizing');
        assert.equal((await state()).contest.allowPrint, false);
        await page.setViewportSize({ width: 1200, height: 780 });
        await page.getByRole('button', { name: '处理意外' }).click();
        const incident = page.locator('#control-incident');
        await incident.getByRole('link', { name: '开启裁判操作' }).click();
        await turnOn('jury', true, panel);
        await leavePanel();
        await incident.getByRole('link', { name: '处理争议题' }).waitFor();
        await page.waitForFunction(() => document.activeElement?.textContent === '处理争议题');
        assert.ok(page.url().endsWith('/control?phase=before#work'));

        // Browser contests offer the Agent. CC uses distinct permissions and locks on admission.
        await page.goto(base + '/control#venue');
        await turnOn('submit');
        await page.getByRole('link', { name: /下载 Agent/ }).click();
        await panel.locator('#install').waitFor();
        await leavePanel();
        const web = await state();
        await operation('participation', { mode: 'cc', revision: web.participation.revision, cliPrint: true, rear: true,
            contact: '现场举手', retention: '赛后清理', warmup: 42, _versions: web.versions });
        await page.reload();
        const command = page.getByRole('checkbox', { name: '允许 CC 命令行交题' });
        await command.waitFor();
        assert.ok(!await command.isChecked());
        const cc = await state();
        await command.click();
        await page.getByRole('button', { name: '确认修改', exact: true }).click();
        await page.locator('dialog[open]').waitFor({ state: 'detached' });
        const granted = await state();
        assert.deepEqual(granted.participation, { ...cc.participation, cliSubmit: true, revision: cc.participation.revision + 1 });
        assert.deepEqual(granted.services.current, cc.services.current);
        await page.getByRole('checkbox', { name: '允许 CC 命令行打印' }).click();
        await page.getByRole('button', { name: '确认修改', exact: true }).click();
        await page.locator('dialog[open]').waitFor({ state: 'detached' });
        const blocked = await state();
        assert.equal(blocked.participation.cliSubmit, true);
        assert.ok(!blocked.participation.cliPrint);
        assert.equal(blocked.contest.allowPrint, false);
        await operation('participation', { mode: 'web', revision: blocked.participation.revision, _versions: blocked.versions });
        await page.goto(base + '/xcpcio-settings#board-access');
        const toggle = page.locator('#xp-public-access');
        await toggle.click();
        const draft = await toggle.isChecked();
        await page.locator('#xp-public-disabled [data-hcb-service=board]').click();
        await turnOn('board', true, panel);
        await leavePanel();
        await page.locator('[data-hcb-enabled=board]').first().waitFor();
        assert.equal(await toggle.isChecked(), draft);
        assert.equal((await state()).board.publicAccess, !draft);
        await toggle.click();
        await page.locator('[data-hcb-service=screens]').click();
        await turnOn('screens', true, panel);
        await leavePanel();
        await page.getByRole('link', { name: '大屏', exact: true }).click();
        await page.locator('a[href="#screen-resolver"]').click();
        const card = page.locator('#screen-card-resolver');
        assert.equal(await card.locator('input[readonly]').count(), 0);
        await card.locator('[data-hcb-service=resolver]').click();
        await turnOn('resolver', true, panel);
        await leavePanel();
        const url = await card.locator('input[readonly]').inputValue();
        assert.ok((await context.request.get(url)).ok());
        await card.getByRole('button', { name: '预览', exact: true }).click();
        await page.locator('#screen-preview[open]').waitFor();
        await page.locator('#screen-preview').getByRole('button', { name: '关闭' }).click();
        await page.goto(base + '/resolver');
        await page.locator('[data-hcb-service=results]').click();
        await turnOn('results', true, panel);
        await leavePanel();
        await page.getByRole('link', { name: /下载全场 CDP/ }).waitFor();
        await page.goto(base + '/results#standings');
        await page.locator('[data-hcb-service=archive]').click();
        await turnOn('archive', true, panel);
        await leavePanel();
        await page.locator('#bundle-code').waitFor();
        assert.ok(page.url().endsWith('/results#standings'));
        await page.goto(base + '/control#media');
        await turnOn('capture');
        await page.goto(base + '/live/capture#capture');
        await page.getByRole('link', { name: '开启直播导播' }).click();
        await turnOn('live', true, panel);
        await leavePanel();
        await page.getByRole('checkbox', { name: /允许导播台/ }).waitFor();
        await page.goto(base + '/live/capture#recordings');
        await page.getByRole('link', { name: '开启全程录制' }).click();
        await turnOn('recording', true, panel);
        await leavePanel();
        assert.ok(page.url().endsWith('/live/capture#recordings'));
        await page.locator('#record-tab-settings').click();
        await page.getByRole('link', { name: '开启反应视频' }).click();
        await turnOn('reactions', true, panel);
        await leavePanel();
        await page.getByLabel('录制提交片段', { exact: true }).waitFor();
        const current = await state();
        await operation('capture', { monitorOnly: true, _versions: current.versions });
        await page.goto(base + '/control#recording');
        await page.getByRole('link', { name: '调整仅监考模式' }).click();
        await panel.getByRole('checkbox', { name: /仅监考，不录像/ }).uncheck();
        await panel.getByRole('checkbox', { name: /允许导播台/ }).waitFor();
        await leavePanel();
        await page.getByLabel('录制提交片段', { exact: true }).waitFor();
        const { capture } = await state();
        assert.ok(!capture.monitorOnly && !capture.allowBroadcast && !capture.archive && !capture.clips);
        await off();
        await sidebar(page, base, turnOn);
        assert.deepEqual(errors, []);
        console.log('Service activation verified for all 18 features, draft recovery, permissions, intake and Hydro sidebar.');
    } finally { await context.close(); }
}

async function prepareBeforeOpening(page, base, panel, leavePanel) {
    // Preview uses a site-wide roster. Use the contest-specific Hydro template and
    // a blank roster here to exercise the real administrator tabs and draft guard.
    const seats = base + '/workstations';
    const source = await readFile(new URL('../templates/hcb_venue.html', import.meta.url), 'utf8');
    const assets = await page.locator('script[src$="/js/hydro-control.js"]').evaluate(node => new URL('../', node.src).href.slice(0, -1));
    const body = source.split('{% block content %}')[1].split('{% endblock %}')[0]
        .replaceAll('{{ base }}', base).replaceAll('{{ codeBase }}', assets);
    await page.route(seats, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' + body }), { times: 1 });
    await page.route(seats + '/data', route => route.fulfill({ json: {
        canGrant: true, seats: [], staff: [], jobs: { print: '打印' }, policy: 'manual', revision: 1,
    } }), { times: 1 });
    await page.route('**/control/data*', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.links.seats = seats;
        await route.fulfill({ response, json });
    }, { times: 1 });
    await page.goto(base + '/control?phase=before#venue');
    await page.getByRole('link', { name: '分配机位', exact: true }).click();
    await panel.locator('[data-panel="seats"][aria-pressed="true"]').waitFor();
    const uid = panel.locator('#hv-one-uid');
    await uid.fill('104');
    const warning = page.waitForEvent('dialog').then(async dialog => {
        const message = dialog.message();
        await dialog.dismiss();
        return message;
    });
    await uid.press('Escape');
    assert.match(await warning, /未保存/);
    assert.equal(await uid.inputValue(), '104');
    await panel.locator('#hv-cancel').click();
    await leavePanel();
    await page.getByRole('link', { name: '打印设备与队列', exact: true }).click();
    await panel.locator('#inventory-refresh').waitFor();
    await leavePanel();
    await page.goto(base + '/control#jury');
    await page.getByRole('link', { name: '评测机与调度', exact: true }).click();
    await panel.locator('#hydro-resolver-config[data-page=judges]').waitFor();
    await leavePanel();
}

async function sidebar(page, base, turnOn) {
    const detail = new URL('/contest/' + 'a'.repeat(24), base).href;
    const module = await readFile(new URL('../frontend/resolver-entry.js', import.meta.url), 'utf8');
    const panel = await readFile(new URL('../frontend/management-panel.js', import.meta.url), 'utf8');
    await page.route(detail, route => route.fulfill({ contentType: 'text/html', body:
        '<link rel="stylesheet" href="/preview-hydro/theme.css"><section class="section side visible" style="width:240px">' +
        '<ul class="menu"><li class="menu__item"><a href="' + detail + '/management">比赛管理</a></li></ul></section>' }));
    // The preview uses a short contest id. Only translate its URL, leaving the real page and operations in place.
    await page.route(detail + '/control**', async route => {
        const response = await route.fetch({ url: route.request().url().replace(detail, base) });
        const body = (await response.text()).replaceAll('/contest/demo/control', new URL(detail).pathname + '/control');
        await route.fulfill({ response, body });
    });
    await page.goto(detail);
    await page.addScriptTag({ type: 'module', content: panel + '\n' + module +
        '\ninstallResolverEntry(location.pathname + "/resolver", { capture:true, openPanel:openManagementPanel, features:{balloons:false,desk:false} });' });
    await page.getByText('现场服务', { exact: true }).click();
    assert.equal(await page.locator('li[id^="xcpcio-"][id$="-entry"]:not(#xcpcio-control-entry)').count(), 18);
    await page.locator('#xcpcio-submit-settings-entry a').waitFor();
    const balloon = page.locator('#xcpcio-balloons-entry a');
    await balloon.getByText('未开启').waitFor();
    assert.match(await balloon.getAttribute('href'), /setup=balloons#venue/);
    await balloon.click();
    const frame = page.frameLocator('.hcb-settings-panel iframe');
    await turnOn('balloons', false, frame);
    await frame.getByRole('checkbox', { name: '气球配送', exact: true }).waitFor();
    await page.getByRole('button', { name: '返回原页' }).click();
    await page.locator('#xcpcio-balloons-entry a[href$="/balloons"]').waitFor();
    assert.equal(page.url(), detail);
    // While confirming, do not mix in other links from these services' shared groups.
    const single = async key => {
        await page.locator('a[href*="?setup=' + key + '#"]').click();
        await frame.locator('.control-inline[data-service="' + key + '"]').waitFor();
        assert.equal(await frame.locator('#manage-root > section:visible').count(), 1, key);
        assert.equal(await frame.locator('#manage-root a:visible').count(), 0, key);
    };
    await page.getByText('赛场运行', { exact: true }).click();
    for (const key of ['overview', 'perspective']) {
        await single(key);
        await frame.getByRole('button', { name: '确认开启', exact: true }).press('Escape');
        await page.locator('.hcb-settings-panel').waitFor({ state: 'detached' });
    }
    await page.getByText('成绩与颁奖', { exact: true }).click();
    await single('resolver');
    await turnOn('resolver', true, frame);
    await frame.getByRole('link', { name: '核对奖项' }).click();
    const nested = page.frameLocator('.hcb-settings-panel iframe:visible');
    await nested.locator('.control-inline[data-service=board]').waitFor();
    await page.getByRole('button', { name: '上一步' }).click();
    await frame.getByRole('link', { name: '核对奖项' }).waitFor();
    await page.getByRole('button', { name: '返回原页' }).click();
    await page.locator('.hcb-settings-panel').waitFor({ state: 'detached' });

    await page.getByText('直播与大屏', { exact: true }).click();
    await single('reactions');
    await turnOn('reactions', true, frame);
    await frame.getByRole('link', { name: '提交片段录制设置' }).click();
    await nested.getByLabel('录制提交片段', { exact: true }).waitFor();
    await page.getByRole('button', { name: '上一步' }).click();
    await frame.getByRole('link', { name: '提交片段录制设置' }).waitFor();
    await page.getByRole('button', { name: '返回原页' }).click();
    await page.locator('.hcb-settings-panel').waitFor({ state: 'detached' });
    assert.equal(page.url(), detail);
}
