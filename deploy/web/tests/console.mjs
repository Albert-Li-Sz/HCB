// From the repository root: node deploy/web/tests/console.mjs
// Requires playwright-core and an installed Chrome (or an HCB_BROWSER path).
import assert from 'node:assert/strict';
import { launch, fixture, makeState, mixedState, batch, machineID, contest, plan, output } from './fixture.mjs';

const browser = await launch();
const byAction = (page, key) => page.locator(`[data-do="${key}"]`).first();
const act = (page, key) => byAction(page, key).click();
const title = (page, value) => page.getByRole('heading', { name: value, exact: true }).first().waitFor();
const submit = page => page.locator('dialog [type=submit]').click();
const closed = page => page.locator('dialog').waitFor({ state: 'hidden' });
const set = (page, key, value) => page.locator(`dialog [name="${key}"]`).fill(String(value));
const select = (page, key, value) => page.locator(`dialog [name="${key}"]`).selectOption(value);
const firstMachine = page => page.locator('tbody tr').first();
const dismiss = async page => { await page.keyboard.press('Escape'); await closed(page); };
const settle = async page => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement?.blur());
};
const refresh = async test => {
    test.data.revision++;
    await act(test.page, 'refresh');
    await test.page.locator('[data-do=refresh]:enabled').waitFor();
};

async function setup(test, mode, shots = false) {
    const { page, data } = test;
    await act(page, 'create');
    await title(page, '新建安装批次');
    await set(page, 'name', '主场馆 A 区');
    await set(page, 'area', 'a');
    await select(page, 'imageId', 'iso01');
    for (const [key, value] of Object.entries(contest)) await set(page, key, value);
    await select(page, 'mode', mode);
    if (!['dhcp', 'keep'].includes(mode)) {
        for (const [key, value] of Object.entries(plan)) {
            if (key !== 'exclude') await set(page, key, String(value));
        }
    }
    await page.check('[name=multicast]');
    await set(page, 'group', batch().group);
    if (shots) {
        await settle(page);
        await page.locator('.dialog-body').evaluate(node => node.scrollTop = 0);
        await test.shot('batch');
        await page.locator('.dialog-body').evaluate(node => node.scrollTop = node.scrollHeight);
        await test.shot('network');
    }
    await test.check();
    await submit(page);
    await closed(page);
    assert.equal(data.batches[0].pool.mode, mode);
    assert.equal(data.batches[0].area, 'A');
    assert.equal(data.batches[0].group, batch().group);
    if (['keep', 'dhcp'].includes(mode)) assert.ok(!('start' in data.batches[0].pool));
    else assert.deepEqual(data.batches[0].pool, { ...plan, mode });
}

async function workflow() {
    const test = await fixture(browser);
    const { page, data } = test;
    try {
        await test.shot('login');
        await page.fill('#key', 'wrong');
        await page.click('#login button');
        await page.waitForSelector('#login-error');
        await test.login();
        await settle(page);
        await test.shot('queue');
        assert.equal(await page.locator('tbody tr').count(), 50);
        await act(page, 'pickAll');
        assert.match(await page.locator('.selection').innerText(), /800/);
        await act(page, 'next');
        assert.equal(await page.locator('tbody input:checked').count(), 50);
        await act(page, 'prev');
        await act(page, 'clear');
        await page.fill('input[type=search]', machineID(800));
        assert.equal(await page.locator('tbody tr').count(), 1);
        await page.fill('input[type=search]', '');
        await setup(test, 'sequential', true);
        for (let i = 0; i < 4; i++) await page.locator('.pick').nth(i).check();
        await act(page, 'stage');
        await title(page, '选择安装目标');
        assert.equal(await page.locator('.disk-choice').first().inputValue(), '');
        await page.click('#single');
        await page.locator('.mapping summary').click();
        await page.click('#auto-seat');
        await page.locator('.mapping summary').click();
        await settle(page);
        await test.shot('staging');
        await test.check();
        test.reject = true;
        await submit(page);
        await page.waitForSelector('#dialog-error');
        await submit(page);
        await title(page, '核对分配预览');
        await settle(page);
        await test.shot('preview');
        assert.equal(await page.locator('.review-row').count(), 4);
        await act(page, 'back');
        await title(page, '选择安装目标');
        assert.equal(await page.locator('.seat-choice').last().inputValue(), 'A-04');
        await submit(page);
        await title(page, '核对分配预览');
        await submit(page);
        await closed(page);
        assert.equal(data.machines[0].state, 'staged');
        await act(page, 'pair');
        await title(page, '新建 Desktop 配对');
        await settle(page);
        await test.shot('pairing');
        assert.equal(await page.inputValue('[name=server]'), contest.server);
        await submit(page);
        await title(page, '配对密钥已生成');
        assert.ok((await page.inputValue('#token')) === test.pairKey);
        await dismiss(page);
        assert.equal(await page.locator('#token').count(), 0);
        await page.locator('.pick').first().check();
        await act(page, 'unstage');
        await title(page, '移出批次');
        await dismiss(page);
        await act(page, 'clear');
        for (const m of data.machines.slice(0, 4)) {
            m.revision++;
            m.enrollment = 'pending';
            m.enrollmentExpires = Date.now() + 3_600_000;
        }
        await refresh(test);
        await act(page, 'start');
        await title(page, '审核并授权安装');
        await settle(page);
        await test.shot('approval');
        await test.check();
        await page.check('[data-ack]');
        await set(page, 'confirm', 'ERASE 3');
        assert.ok(await page.locator('dialog [type=submit]').isDisabled());
        await set(page, 'confirm', 'ERASE 4');
        await submit(page);
        await closed(page);
        assert.equal(data.batches[0].state, 'active');
        await act(page, 'send');
        await submit(page);
        await closed(page);
        await settle(page);
        await test.shot('transfer');
        for (const action of ['pause', 'resume']) {
            await act(page, action);
            await submit(page);
            await closed(page);
        }
        assert.equal(data.batches[0].state, 'active');
        data.machines[0].state = 'failed';
        data.machines[0].report = { phase: 'failed', retryable: true, message: '镜像校验失败，请检查装机网连接。' };
        data.machines[0].retryUntil = Date.now() + 900_000;
        data.machines[0].revision++;
        await refresh(test);
        await firstMachine(page).locator('.name').click();
        await title(page, machineID(1));
        await settle(page);
        await test.shot('retry');
        await test.check();
        await act(page, 'retry');
        await title(page, '重试下载');
        await submit(page);
        await closed(page);
        assert.equal(data.machines[0].state, 'approved');
        await act(page, 'pairings');
        await act(page, 'unpair');
        await submit(page);
        await closed(page);
        assert.equal(data.pairings.length, 0);
        for (const target of ['images', 'batches', 'activity']) {
            await act(page, target);
            await settle(page);
            await test.shot(target);
            await test.check();
        }
        await act(page, 'queue');
        const [download] = await Promise.all([page.waitForEvent('download'), act(page, 'export')]);
        assert.equal(download.suggestedFilename(), 'hcb-deploy.csv');
        await act(page, 'refresh');
        await page.locator('[data-do=refresh]:enabled').waitFor();
        assert.ok(test.etags > 0);
        await test.check();
        await act(page, 'logout');
        assert.ok(await page.locator('#login').isVisible());
        assert.equal(await page.locator('.stations').count(), 0);
        assert.equal(await page.inputValue('#key'), '');
    } catch (error) {
        await test.shot('workflow-failure');
        console.error('workflow error', test.errors, await page.locator('#dialog-error').innerText());
        throw error;
    } finally {
        await page.close();
    }
}

async function setupModes() {
    const test = await fixture(browser, makeState(3), { viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const { page } = test;
    try {
        await test.login();
        for (const mode of ['keep', 'dhcp', 'seat-dynamic', 'seat', 'imported']) await setup(test, mode);
        await act(page, 'pickAll');
        await act(page, 'stage');
        await title(page, '选择安装目标');
        await page.click('#single');
        await page.locator('.mapping summary').click();
        const csv = test.data.machines.map((m, i) => [m.mac, '10.20.4.' + (i + 1), 'A-0' + (i + 1)].join(','));
        await page.fill('#mapping-text', [csv[0], csv[0], csv[2]].join('\n'));
        await page.click('#apply-map');
        assert.match(await page.locator('#map-info').innerText(), /重复/);
        assert.equal(await page.locator('.ip-choice').first().inputValue(), '');
        await page.setInputFiles('#mapping-file', {
            name: 'devices.csv', mimeType: 'text/csv',
            buffer: Buffer.from('\uFEFFMAC,IP,座位\n' + csv.reverse().join('\n')),
        });
        await page.getByText('已读取文件，请核对后应用映射。').waitFor();
        await page.click('#apply-map');
        assert.match(await page.locator('#map-info').innerText(), /已填写 3 台/);
        assert.equal(await page.locator('.ip-choice').first().inputValue(), '10.20.4.1');
        assert.equal(await page.locator('.seat-choice').last().inputValue(), 'A-03');
        await test.check();
        await page.locator('.dialog-body').evaluate(node => node.scrollTop = 0);
        await test.shot('import-mobile');
        await submit(page);
        await title(page, '核对分配预览');
        await test.check();
        await submit(page);
        await closed(page);
        await page.locator('.mobile-pick input').check();
        assert.equal(await page.locator('.pick:checked').count(), 3);
        await act(page, 'unstage');
        await submit(page);
        await closed(page);
        assert.ok(test.data.machines.every(m => m.state === 'pending'));
        await act(page, 'cancel');
        await submit(page);
        await closed(page);
        assert.equal(test.data.batches[0].state, 'cancelled');
        await act(page, 'queue');
        await act(page, 'pickAll');
        await act(page, 'stage');
        await title(page, '选择目标批次');
        const dynamic = test.data.batches.find(b => b.pool.mode === 'seat-dynamic');
        await page.locator('dialog [data-id="' + dynamic.id + '"]').click();
        await title(page, '选择安装目标');
        assert.equal(await page.locator('.seat-choice,.ip-choice').count(), 0);
        await page.click('#single');
        await submit(page);
        await title(page, '核对分配预览');
        await submit(page);
        await closed(page);
        assert.ok(await byAction(page, 'start').isDisabled());
        assert.ok(test.data.machines.every(m => m.network.mode === 'dhcp'));
        for (const m of test.data.machines) {
            m.revision++;
            m.enrollment = 'pending';
            m.enrollmentExpires = Date.now() + 300_000;
        }
        await refresh(test);
        assert.ok(await byAction(page, 'start').isEnabled());
        await act(page, 'start');
        await page.check('[data-ack]');
        await set(page, 'confirm', 'ERASE 3');
        await test.check();
        assert.ok(await page.locator('dialog [type=submit]').isEnabled());
        test.data.machines[0].revision++;
        test.data.revision++;
        await page.waitForSelector('#dialog-warning');
        assert.ok(await page.locator('dialog [type=submit]').isDisabled());
        await dismiss(page);
        assert.equal(dynamic.state, 'draft');
        await test.check();
    } finally {
        await page.close();
    }
}

async function recovery() {
    const data = mixedState();
    const test = await fixture(browser, data);
    const { page } = test;
    const open = async index => {
        await page.locator('tbody [data-do="machine"][data-id="' + machineID(index) + '"]').click();
        await title(page, machineID(index));
    };
    try {
        await test.login();
        const wrong = data.machines[2];
        for (const patch of [
            { claimedAt: Date.now() }, { claimedAt: 0, seenAt: Date.now() - 125_000 },
            { seenAt: Date.now(), retryUntil: Date.now() - 10_000 },
            { retryUntil: Date.now() + 60_000, enrollment: 'pending', enrollmentExpires: Date.now() - 1000 },
            { enrollment: '', report: { phase: 'failed', retryable: false } },
        ]) {
            Object.assign(wrong, patch);
            await refresh(test);
            await open(3);
            assert.equal(await page.locator('[data-do=retry]').count(), 0);
            await dismiss(page);
        }
        await open(3);
        await act(page, 'reset');
        await set(page, 'confirm', 'RESET ' + machineID(4));
        assert.ok(await page.locator('dialog [type=submit]').isDisabled());
        await set(page, 'confirm', 'RESET ' + machineID(3));
        await submit(page);
        await closed(page);
        assert.equal(wrong.state, 'reset');
        await open(3);
        await act(page, 'release');
        await set(page, 'confirm', 'RELEASE ' + machineID(3));
        await submit(page);
        await closed(page);
        assert.ok(!data.machines.includes(wrong));
        const stalled = data.machines.find(m => m.order === 4);
        await open(4);
        assert.equal(await page.locator('[data-do=abandon]').count(), 0);
        await dismiss(page);
        stalled.seenAt = Date.now() - 620_000;
        await refresh(test);
        await open(4);
        await act(page, 'abandon');
        await set(page, 'confirm', 'ABANDON ' + machineID(4));
        await submit(page);
        await closed(page);
        assert.equal(stalled.state, 'failed');
        await open(1);
        assert.equal(await page.locator('.checks li').count(), 3);
        await dismiss(page);
        await test.check();
    } finally {
        await page.close();
    }
}

async function safeguards() {
    const data = makeState(4);
    data.batches.push(batch());
    data.images[0].name = '镜像 <原版> & "设备"';
    data.machines[0].disks.push({ ...data.machines[0].disks[0], name: '/dev/vdb', serial: 'SECOND' });
    data.machines[1].disks = [];
    data.machines[2].disks[0].size = 4 * 1024 ** 3;
    data.machines[3].ram = 3 * 1024 ** 3;
    data.machines[3].seenAt = Date.now() - 125_000;
    const test = await fixture(browser, data);
    const { page } = test;
    try {
        await test.login();
        await act(page, 'images');
        await page.getByText(data.images[0].name, { exact: true }).waitFor();
        await act(page, 'queue');
        await page.selectOption('#filter-state', 'stale');
        assert.equal(await page.locator('tbody tr').count(), 1);
        await page.selectOption('#filter-state', 'nodisk');
        assert.equal(await page.locator('tbody .pick').count(), 0);
        await page.selectOption('#filter-state', '');
        await act(page, 'pickAll');
        await act(page, 'stage');
        await page.click('dialog [data-do=stage]');
        await title(page, '部分设备与镜像不兼容');
        await page.getByText(/小于 32 GiB/).waitFor();
        await page.getByText(/内存不足，需可用/).waitFor();
        assert.equal(test.requests.length, 0);
        await dismiss(page);
        await act(page, 'clear');
        await page.locator('.pick').first().check();
        await act(page, 'stage');
        await page.click('dialog [data-do=stage]');
        assert.equal(await page.locator('.disk-choice').first().inputValue(), '');
        await page.locator('.disk-choice').first().selectOption('1');
        await submit(page);
        await title(page, '核对分配预览');
        assert.match(await page.locator('.review-row').first().innerText(), /SECOND/);
        data.machines[0].revision++;
        data.revision++;
        await page.waitForSelector('#dialog-warning');
        assert.ok(await page.locator('dialog [type=submit]').isDisabled());
        await dismiss(page);
        assert.equal(await page.locator('.pick:checked').count(), 0);
        test.offline = true;
        await refresh(test);
        assert.ok(await page.locator('#connection-error').isVisible());
        await act(page, 'create');
        assert.ok(!await page.locator('dialog').isVisible());
        test.offline = false;
        await refresh(test);
        assert.ok(!await page.locator('#connection-error').isVisible());
        await act(page, 'pairings');
        await act(page, 'pair');
        await select(page, 'source', data.batches[0].id);
        await submit(page);
        await title(page, '配对密钥已生成');
        test.unauthorized = true;
        await page.waitForSelector('#login-error');
        assert.ok(await page.locator('#login').isVisible());
        assert.equal(await page.locator('#token').count(), 0);
        assert.equal(await page.inputValue('#key'), '');
        await test.check();
    } finally {
        await page.close();
    }
}

async function responsive() {
    const data = mixedState();
    const test = await fixture(browser, data);
    const { page } = test;
    try {
        await test.login();
        await settle(page);
        await test.shot('dashboard');
        await act(page, 'theme');
        await test.shot('dark');
        await act(page, 'theme');
        await act(page, 'theme');
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
        await page.setViewportSize({ width: 390, height: 844 });
        await test.shot('mobile-dark');
        assert.equal(await page.locator('html').evaluate(n => getComputedStyle(n).colorScheme), 'dark');
        assert.ok(await page.locator('nav button').first().evaluate(n => getComputedStyle(n).transitionDuration === '0s'));
        await page.locator('tbody .name').first().click();
        await test.shot('checks-mobile');
        await test.check();
        await dismiss(page);
        await page.emulateMedia({ colorScheme: 'light' });
        await settle(page);
        await test.shot('mobile');
        await page.keyboard.press('/');
        assert.ok(await page.locator('input[type=search]').evaluate(n => n === document.activeElement));
        await page.keyboard.type('HCB-A-001');
        assert.equal(await page.locator('tbody tr').count(), 1);
        await page.keyboard.press('Escape');
        await page.fill('input[type=search]', '');
        for (const width of [320, 375, 390, 540, 700, 768, 880, 881, 1024, 1280, 1366, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            await test.check();
        }
        await page.setViewportSize({ width: 320, height: 700 });
        for (const tab of ['images', 'batches', 'pairings', 'activity', 'queue']) {
            await act(page, tab);
            await test.check();
        }
        await act(page, 'batches');
        await act(page, 'batchInfo');
        await test.check();
        await dismiss(page);
        await act(page, 'view');
        await test.check();
        await act(page, 'group');
        await act(page, 'logout');
        await test.check();
    } finally {
        await page.close();
    }
}

async function capacity() {
    const data = makeState(1100);
    data.batches.push(batch());
    for (const m of data.machines.slice(0, 975)) {
        m.state = 'staged';
        m.batchId = data.batches[0].id;
        m.disk = m.disks[0];
    }
    const test = await fixture(browser, data);
    const { page } = test;
    try {
        await test.login();
        await act(page, 'batches');
        await act(page, 'view');
        await act(page, 'add');
        await page.getByText('选择前 25 台').waitFor();
        await act(page, 'pickAll');
        assert.equal(await page.locator('.pick:checked').count(), 25);
        assert.equal(await page.locator('.pick:disabled').count(), 25);
        await act(page, 'stage');
        await title(page, '选择安装目标');
        assert.equal(await page.locator('.disk-choice').count(), 25);
        await dismiss(page);
        await act(page, 'clear');
        await test.check();
    } finally {
        await page.close();
    }
}

async function emptyRegistry() {
    const data = makeState(0);
    data.images = [];
    const test = await fixture(browser, data);
    const { page } = test;
    try {
        await test.login();
        await page.getByText('等待设备登记').waitFor();
        await act(page, 'create');
        await title(page, '请先注册镜像');
        await page.click('dialog [data-do=images]');
        await page.getByText('镜像库为空').waitFor();
        await test.check();
    } finally {
        await page.close();
    }
}

try {
    await workflow();
    await setupModes();
    await recovery();
    await safeguards();
    await responsive();
    await capacity();
    await emptyRegistry();
    console.log('Deploy console workflow passed. Screenshots in ' + output);
} finally {
    await browser.close();
}
