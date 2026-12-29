import assert from 'node:assert/strict';
import path from 'node:path';

async function checkLayout(page, screen) {
    const problems = await page.evaluate(() => {
        const root = document.getElementById('hcb-center');
        const overflows = [document.documentElement, ...root.querySelectorAll('dialog[open], section, .section__table-container')]
            .filter(node => node.clientWidth && node.scrollWidth > node.clientWidth + 1)
            .map(node => node.id || node.tagName);
        const stray = root.innerText.match(/\bnull\b|\bundefined\b|\bNaN\b|\[object \w+\]/);
        return [...overflows, ...(stray || [])];
    });
    assert.deepEqual(problems, [], screen);
}

async function exercise(browser, base, width) {
    const narrow = width < 600;
    const size = narrow ? 'narrow' : 'desktop';
    const context = await browser.newContext({ viewport: { width, height: narrow ? 844 : 960 } });
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const center = base + '/control/center';
    const errors = [], reads = [], writes = [];
    const field = key => page.locator('#hc-' + key);
    const tab = async name => {
        const link = page.getByRole('link', { name, exact: true });
        await link.click();
        if (name !== '办赛中心') await page.locator('[data-section-nav] a[aria-current="page"]').filter({ hasText: name }).waitFor();
    };
    const capture = async screen => {
        await checkLayout(page, size + ' ' + screen);
        if (!process.env.HCB_CENTER_REVIEW_DIR) return;
        const target = ['teams', 'detail', 'list'].includes(screen) ? page : page.locator('#hcb-center');
        await target.screenshot({
            path: path.join(process.env.HCB_CENTER_REVIEW_DIR, 'center-' + screen + '-' + size + '.png'), animations: 'disabled',
        });
    };
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
        const url = new URL(request.url());
        if (!request.url().startsWith(center) || url.searchParams.get('view') === 'page') return;
        if (request.method() === 'POST') writes.push(request.postDataJSON());
        else reads.push(url.searchParams.get('view') || 'all');
    });
    try {
        await page.clock.install();
        await page.goto(base + '/control');
        await tab('办赛中心');
        await field('summary').waitFor();
        assert.equal(page.url(), center + '?view=page');
        assert.equal(await field('rows').getByRole('row').count(), 20);
        await capture('teams');
        await field('next').click();
        assert.equal(await field('rows').getByRole('row').count(), 4);
        await field('summary').locator('[data-state=blocked]').click();
        assert.equal(await field('rows').getByRole('row').count(), 2);
        await field('site').selectOption({ label: '东校区' });
        await field('topic').selectOption('device');
        await field('search').fill('星海大学 lab-a01');
        assert.equal(await field('rows').getByRole('row').count(), 1);
        await field('refresh').click();
        await page.locator('#hc-refresh:enabled').waitFor();
        assert.equal(await field('state').inputValue(), 'blocked');
        assert.equal(await field('topic').inputValue(), 'device');
        await page.getByRole('button', { name: '星河队', exact: true }).click();
        const dialog = page.getByRole('dialog');
        assert.match(await dialog.innerText(), /换机后待确认/);
        assert.equal(await dialog.getByRole('link', { name: '查看机房' }).getAttribute('href'), base + '/presence');
        await capture('detail');
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await field('search').fill('2302');
        assert.match(await field('rows').innerText(), /没有匹配/);
        await field('clear').click();
        await field('state').selectOption('unknown');
        assert.match(await field('rows').innerText(), /二叉森林/);
        await field('clear').click();
        await tab('比赛服务');
        assert.match(await field('services').innerText(), /备用线路离线/);
        await checkLayout(page, size + ' services');

        await tab('CC 版本');
        const stable = field('change-stable');
        await stable.click();
        assert.match(await dialog.innerText(), /最新签名清单/);
        await field('close').click();
        assert.equal(writes.length, 0);
        await stable.click();
        await field('apply').click();
        await stable.filter({ hasText: '撤销冻结' }).waitFor();
        const snapshot = await (await context.request.get(center)).json();
        const version = snapshot.cc.channels.find(channel => channel.channel === 'stable');
        assert.equal(version.state, 'frozen');
        assert.deepEqual(writes[0], { action: 'freeze', channel: 'stable', beginAt: snapshot.cc.beginAt });
        await stable.click();
        assert.match(await dialog.innerText(), /原冻结时间/);
        await field('apply').click();
        await stable.filter({ hasText: '提前冻结' }).waitFor();
        assert.deepEqual(writes[1], { ...writes[0], action: 'release', frozenAt: version.frozenAt });
        assert.match(await field('result').innerText(), /已撤销本场冻结/);
        await capture('cc');

        // Hold one request across a second refresh interval. Changing tabs
        // and manually refreshing must not start a concurrent sample.
        let resume;
        const held = new Promise(resolve => { resume = resolve; });
        await page.route(center + '?view=host', async route => { await held; await route.continue(); }, { times: 1 });
        const request = page.waitForRequest(center + '?view=host');
        await tab('服务器状态');
        await page.clock.fastForward(4500);
        await request;
        try {
            assert.ok(await field('refresh').isDisabled());
            await page.clock.fastForward(4500);
            assert.equal(reads.filter(kind => kind === 'host').length, 1);
        } finally { resume(); }
        await page.locator('#hc-refresh:enabled').waitFor();
        await page.locator('#hc-metrics .hc-curve').first().waitFor();
        const metrics = await field('metrics').innerText();
        for (const text of ['CPU', '内存', '硬盘', '显卡', 'NVIDIA L4', '显存', '网络接收', '网络发送', 'GiB', 'MiB/s'])
            assert.ok(metrics.includes(text), 'missing ' + text);
        assert.match(await field('scope').innerText(), /场馆主机-01/);
        assert.match(await field('system').innerText(), /CPU 配额 4 核，内存上限 8192 MiB/);
        await capture('host');
        // Load-balanced workers must never share a trend line, even if
        // both sampling endpoints are returning plausible measurements.
        const other = await (await context.request.get(center + '?view=host')).json();
        other.host.nodeLabel = '备用主机';
        await page.route(center + '?view=host', route => route.fulfill({ json: other }), { times: 1 });
        await page.clock.fastForward(4500);
        await page.waitForFunction(() => document.querySelector('#hc-scope').textContent.includes('备用主机'));
        assert.match(await field('scope').innerText(), /近 4 分钟共 1 次/);
        assert.equal(await field('metrics').locator('.hc-curve').count(), 0);
        const count = reads.length;
        await page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, value: true });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.clock.fastForward(26000);
        assert.equal(reads.length, count, 'hidden page still polling');
        const resumed = page.waitForResponse(center);
        await page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await resumed;
        await page.locator('#hc-refresh:enabled').waitFor();
        await tab('队伍状态');
        const before = reads.length;
        await page.clock.fastForward(5000);
        assert.equal(reads.length, before, 'inactive host panel still polling');

        await page.goto(center + '?view=page&fixture=partial&theme=dark#host');
        await page.getByText('未检测到可访问的显卡或驱动未提供监控数据').waitFor();
        assert.match(await field('metrics').innerText(), /等待下一次采样计算网络速率/);
        assert.equal(await page.locator('.hc-rx strong').innerText(), '—');
        await capture('partial');

        const hostCount = reads.filter(kind => kind === 'host').length;
        await page.goto(center + '?view=page&role=manager&theme=dark#host');
        await field('summary').waitFor();
        assert.equal(await page.locator('#host, a[href="#host"]').count(), 0);
        await page.clock.fastForward(6000);
        assert.equal(reads.filter(kind => kind === 'host').length, hostCount);
        assert.equal((await context.request.get(center + '?view=host&role=manager')).status(), 403);
        await tab('比赛服务');
        assert.match(await field('services').innerText(), /服务器状态仅系统管理员可见/);
        assert.match(await field('services').innerText(), /评测机/);
        await checkLayout(page, size + ' manager');

        const list = new URL('/d/system/hcb/center', base).href;
        const rows = field('results').locator('tr');
        const phase = key => field('phases').locator('[data-phase=' + key + ']');
        await page.getByRole('link', { name: '我的比赛' }).click();
        await rows.first().waitFor();
        assert.equal(page.url(), list + '?role=manager');
        assert.equal(await page.locator('#host, #hc-create').count(), 0);
        assert.equal((await context.request.get(list + '/host?role=manager')).status(), 403);
        await page.goto(list);
        await rows.first().waitFor();
        assert.equal(await rows.count(), 20);
        assert.match(await rows.first().innerText(), /进行中/);
        assert.equal(await field('create').getAttribute('href'), '/d/system/contest/create');
        const demo = rows.filter({ hasText: 'Hydro XCPCIO' });
        assert.equal(await demo.getByText('比赛配置').getAttribute('href'), base + '/control');
        assert.equal(await demo.getByText('考点与分区').getAttribute('href'), base + '/sites');
        await capture('list');
        for (const name of ['新建比赛', '浏览比赛']) {
            await page.getByRole('link', { name, exact: true }).click();
            await page.getByRole('heading', { name, exact: true }).waitFor();
            assert.equal(await page.getByRole('link', { name: '配置示例比赛' }).evaluate(link => link.href), base + '/control');
            await page.getByRole('link', { name: '返回办赛中心' }).click();
            await rows.first().waitFor();
        }
        await field('search').fill('校园选拔赛');
        await field('search').press('Enter');
        await phase('all').locator('strong').filter({ hasText: '25' }).waitFor();
        await field('next').click();
        await field('page').filter({ hasText: '2 / 2' }).waitFor();
        assert.equal(await rows.count(), 5);
        assert.equal(new URL(page.url()).searchParams.get('q'), '校园选拔赛');
        await phase('upcoming').click();
        await rows.first().getByText('即将开始').waitFor();
        assert.equal(await rows.count(), 4);
        await phase('ended').click();
        await rows.first().getByText('已结束').waitFor();
        await phase('running').click();
        await rows.first().getByText('进行中').waitFor();
        assert.equal(await rows.count(), 1);
        await rows.first().getByText('进入管理').click();
        await field('summary').waitFor();
        assert.equal(await field('title').innerText(), '校园选拔赛 · 第 1 场');
        const selected = await (await context.request.get(center + '?event=1')).json();
        assert.equal(selected.cc.enabled, false);
        assert.equal(selected.cc.beginAt, selected.contest.beginAt);
        assert.equal((await context.request.post(center + '?event=1', {
            data: { action: 'freeze', channel: 'stable', beginAt: selected.cc.beginAt },
        })).status(), 409);

        const listReads = [];
        page.on('request', r => { if (r.url().startsWith(list + '/')) listReads.push(new URL(r.url()).pathname); });
        await page.goto(list + '?fixture=empty#host');
        await field('metrics').getByText('CPU', { exact: true }).waitFor();
        assert.deepEqual(listReads, ['/d/system/hcb/center/host']);
        await tab('我的比赛');
        await field('results').getByText(/创建第一场/).waitFor();
        await page.clock.fastForward(22000);
        assert.equal(listReads.length, 2, 'idle contest list should not poll');
        await page.goto(list + '?fixture=empty&role=manager&theme=dark');
        await field('results').getByText(/联系域管理员/).waitFor();
        assert.equal(await page.locator('#host, #hc-create').count(), 0);
        await capture('list-empty');
        // A link from a CC receipt points to the actual incident check.
        await page.goto(base + '/control#incident');
        await page.locator('#control-incident:visible').waitFor();
        await page.locator('#control-incident').getByRole('button', { name: '核对机位与回执' }).waitFor();
        assert.equal(new URL(page.url()).hash, '#work');
        await page.getByRole('button', { name: '收起处理步骤' }).click();
        await page.locator('#control-incident').waitFor({ state: 'hidden' });
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}

export async function centerWorkflows(browser, base) {
    for (const width of [1440, 390]) await exercise(browser, base, width);
}
