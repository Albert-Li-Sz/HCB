import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { tsImport } from 'tsx/esm/api';
import { buildShell, fingerprintText } from '../cc/bundle.mjs';

function verifyBuildInputs() {
    const lock = '[[package]]\nname = "nsh-core"\nversion = "0.10.1"\n';
    const extras = ['nsh-dev', 'nsh-platform-linux']
        .map(name => '\n[[patch.unused]]\nname = "' + name + '"\nversion = "0.10.1"\n').join('');
    assert.equal(fingerprintText('Cargo.lock', (lock + extras).replaceAll('\n', '\r\n')), lock);
    assert.notEqual(fingerprintText('Cargo.lock', lock.replace('0.10.1', '0.10.2') + extras), lock);
    assert.equal(fingerprintText('Cargo.lock', lock + extras.replaceAll('patch.unused', 'package')),
        lock + extras.replaceAll('patch.unused', 'package'));
    assert.equal(fingerprintText('cli/main.go', lock + extras), lock + extras);
}

// Exercise the actual pre-load guard separately from the mocked shell bridge.
async function verifyPanelGuard(browser, base) {
    const { guardFor } = await tsImport('../cc/src/internal.ts', import.meta.url);
    const contest = base + '/d/trial/contest/000000000000000000000001';
    const context = await browser.newContext();
    try {
        await context.route('**/*', route => route.fulfill({
            contentType: 'text/html',
            body: '<form method="post"><button>确认</button></form><a href="/login">登录</a>',
        }));
        const page = await context.newPage();
        await page.addInitScript({ content: guardFor(contest, 'approval') });
        await page.goto(contest + '/cc');
        const decisions = await page.evaluate(() => {
            const form = document.querySelector('form'), submitter = document.querySelector('button');
            const submit = () => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }));
            const results = [submit()];
            for (const path of ['/d/trial/login', '/login', '/d/other/login', location.pathname + '-board',
                'https://example.invalid/login', location.protocol + '//user@' + location.host + '/login']) {
                submitter.formAction = path;
                results.push(submit());
            }
            submitter.formAction = '/login';
            submitter.formTarget = '_blank';
            results.push(submit());
            const a = document.querySelector('a');
            results.push(a.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })));
            results.push(window.open('/login') !== null);
            return results;
        });
        assert.deepEqual(decisions, [true, true, true, false, false, false, false, false, false, false]);
        for (const [panel, path] of [['board', '/cc-board'], ['capture', '/cc-camera']]) {
            const view = await context.newPage();
            await view.goto(contest + path);
            await view.evaluate(() => { window.nsh = { postMessage: msg => { window.report = msg; } }; });
            await view.evaluate(guardFor(contest, panel));
            assert.equal(await view.evaluate(() => window.report), undefined);
            await view.evaluate(guardFor(contest.replace(base, 'https://example.invalid'), panel));
            assert.equal(await view.evaluate(() => window.report), 'blocked');
        }
    } finally {
        await context.close();
    }
}

// Exercise the shipped WebView document and its isolated Hydro frame. The NSH host
// is replaced here only. test/cc-hydro.cjs exercises the matching Hydro routes.
export async function verifyCC(browser, base, profile = null) {
    if (!profile) {
        verifyBuildInputs();
        await verifyPanelGuard(browser, base);
    }
    const html = profile?.html ?? await buildShell();
    const context = await browser.newContext({ viewport: { width: 1230, height: 740 } });
    const url = base + '/test-cc';
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    const tabs = [];
    page.on('pageerror', (error) => {
        errors.push(error.message);
        console.error(error.stack?.slice(0, 640));
    });
    page.on('popup', (tab) => tabs.push(tab));
    await page.route(url, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    await page.addInitScript(() => {
        if (top !== window) return;
        const tid = '0123456789abcdef01234567',
            prefix = '/d/demo/contest/' + tid;
        const summary = {
            title: '测试赛',
            account: 'player',
            team: '水豚队',
            editor: 'internal',
            problems: ['A', 'B'],
            can: { board: true, desk: true, print: true },
        };
        let stage = 'confirm';
        window.endContest = () => { stage = 'ended'; };
        let channel = 'stable';
        window.operations = [];
        window.setupSharing = (settings) => Object.assign(summary, settings);
        const request = (op, arg) => {
            if (op === 'rear') return { url: location.origin + prefix + '/cc-camera#' + 'a'.repeat(64) };
            if (op === 'ready') return { version: '0.2.0' };
            if (op === 'update') {
                if (['stable', 'preview'].includes(arg.op)) channel = arg.op;
                return { channel, current: channel === 'stable', source: 'official',
                    version: channel === 'preview' ? '0.3.0-rc.1' : undefined, ready: arg.op === 'download' };
            }
            if (op === 'tools') return { cpp: 'Clang 18' };
            if (op === 'connect') {
                stage = 'confirm';
                return { base: location.origin + prefix, expires: Date.now() + 180000 };
            }
            if (op === 'enter') stage = 'running';
            if (op === 'status' || op === 'enter') return {
                ...summary, stage, end: Date.now() + 3600000,
                summary: stage === 'ended' ? { count: 2, rid: 'b'.repeat(24), time: Date.now(), problem: 'A', verdict: 'Accepted' } : undefined,
            };
            if (op === 'problem')
                return {
                    label: arg.problem,
                    title: '求和',
                    pictures: window.nativeDesk?.pictures || [{ name: 'diagram a.png',
                        src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
                    content: '两个数的和\n```input1\n2 3\n```\n```output1\n5\n```\n```input2\n6 7\n```\n```output2\n13\n```',
                    books: ['statement.pdf'],
                    languages: [
                        { key: 'cc', display: 'C++', ext: 'cpp' },
                        { key: 'py', display: 'Python', ext: 'py' },
                        { key: 'java', display: 'Java', ext: 'java' },
                        { key: 'c', display: 'C', ext: 'c' },
                    ],
                };
            if (op === 'pdfPage' || (op === 'file' && arg.view)) {
                const canvas = document.createElement('canvas');
                canvas.width = 240;
                canvas.height = 336;
                canvas.getContext('2d').fillText('Page ' + (arg.index + 1), 20, 32);
                return { id: 'book-test', total: 9, index: arg.index, image: canvas.toDataURL(), ratio: 1.4 };
            }
            if (op === 'pretest') {
                window.currentPretest = arg;
                window.waiting = true;
                return { rid: 'c'.repeat(24) };
            }
            if (op === 'pretestResult' && arg.rid === 'c'.repeat(24) && arg.problem === window.currentPretest?.problem) {
                if (window.waiting) {
                    window.waiting = false;
                    return { pending: true, code: 'COMPILING', text: '编译中' };
                }
                return { pending: false, code: 'AC', ms: 7,
                    out: window.testStdout ?? String(window.currentPretest.input.trim().split(/\s+/).reduce((n, v) => n + Number(v), 0)) };
            }
            if (op === 'pick') return { name: 'review.cpp', text: 'int sum(int a, int b) { return a + b; }' };
            if (op === 'submit') return { state: 'received', rid: 'b'.repeat(24) };
            if (op === 'print') {
                window.printNonce = arg.nonce;
                return { error: '打印回执传输中断' };
            }
            if (op === 'printStatus' && arg.nonce)
                return arg.nonce === window.printNonce ? { queued: true, taskId: 'abc123' } : { queued: false };
            if (op === 'printStatus') return { tasks: [] };
            if (op === 'read' && arg.delivered) return { delivered: arg.ids };
            if (op === 'read' && arg.opened) {
                window.opened = [...new Set([...(window.opened || []), ...arg.ids])];
                return { opened: arg.ids };
            }
            if (op === 'messages') {
                const items = (window.nativeDesk?.items || [{ id: 'desk-1', announcement: false,
                    claimed: false, topic: '设备求助', time: Date.now(), text: '鼠标故障',
                    replies: ['技术员已出发，请继续答题。'], unread: true }]).map(item =>
                    ({ ...item, unread: item.unread && !window.opened?.includes(item.id) }));
                return { items, unread: items.filter(item => item.unread).length };
            }
            if (op === 'theme') return { css: window.hydroTheme };
            if (op === 'page' && ['messages', 'print'].includes(arg.view)) {
                const key = arg.view === 'print' ? 'printer' : arg.inbox ? 'inbox' : 'form';
                const html = key === 'printer'
                    ? '<div class="section"><div class="section__header"><h1 class="section__title">Print Request - HCB CC</h1><div class="section__tools"><button name="enable_print_kiosk">管理打印机</button><button class="button primary rounded" name="add_print_task">Print New File</button></div></div><div class="section__body no-padding" id="printKioskContainer" data-is-admin="true"></div></div>'
                    : '<div class="section section--clarifications"><div class="section__header">赛时答疑</div><div class="section__body">暂无消息<button data-desk="pick-print">伪造操作</button></div>' +
                      '<div class="section__header"><h1 class="section__title">提问</h1></div><div class="section__body typo"><form method="post"><div class="row"><div class="columns form__item"><label>主题<select name="subject" class="select"><option value="0">一般问题</option><option value="-1">技术问题</option><option value="77001">A. 求和</option></select></label></div>' +
                      '<div class="columns form__item"><label>内容<textarea name="content" class="textbox"></textarea></label></div></div><button type="submit" class="primary rounded button">提交</button></form></div></div>';
                return { view: arg.view, name: arg.view === 'print' ? 'contest_print' : 'contest_problemlist',
                    problems: [77001], html, ...window.nativeDesk?.[key], tid, domainId: 'demo', theme: 'theme-test.css' };
            }
            if (op === 'page' && arg.view === 'problems' && window.nativeDesk?.listPage) {
                const list = window.nativeDesk.listPage;
                return { ...list, tid, domainId: 'demo', theme: 'theme-test.css',
                    html: list.html.replaceAll(list.tid, tid).replaceAll('/d/trial/', '/d/demo/') };
            }
            if (op === 'page' && arg.view === 'problems')
                return {
                    tid, view: 'problems', name: 'contest_problemlist', problems: [7, 8], aliases: ['LOJ3000', 'LOJ3001'],
                    html: '<div class="main"><div class="section"><table class="data-table"><tbody>' +
                        '<tr><td>未提交</td><td class="col--problem-name"><a href="/p/LOJ3000?tid=' + tid +
                        '"><b>A</b> Road Development</a><a class="typo-a" target="_blank" href="/p/7/submit?tid=' + tid + '">递交</a></td></tr>' +
                        '<tr><td>未提交</td><td class="col--problem-name"><a href="/d/DeMo/p/LOJ%33%30%30%31?tid=' + tid.toUpperCase() +
                        '"><b>B</b> Building</a></td></tr></tbody></table>' +
                        '<a href="/d/another/p/8">跨域</a><a href="/p/7?tid=other">跨场</a>' +
                        '<a href="/p/7?tid=' + tid + '&tid=other">重复参数</a><a href="/p/9">场外题目</a>' +
                        '<a href="https://example.invalid/p/7">外部</a><a href="/record/' + 'b'.repeat(24) + '">记录详情</a></div></div>',
                };
            if (op === 'page' && arg.view === 'problem' && window.nativeDesk?.statementPage) {
                const native = window.nativeDesk.statementPage;
                return { ...native, tid, domainId: 'demo', theme: 'theme-test.css',
                    html: native.html.replaceAll(native.tid, tid).replaceAll('/d/trial/', '/d/demo/') };
            }
            if (op === 'page' && arg.view === 'problem')
                return {
                    view: arg.view, tid, name: 'contest_detail_problem', problems: [7, 8], theme: 'theme-test.css',
                    html: '<div class="main"><div class="section"><div class="section__header"><h1 class="section__title">求和</h1></div>' +
                        '<div class="section__body typo richmedia" data-fragment-id="problem-description"><p>给定两个整数，输出它们的和。</p>' +
                        (window.testMath || '') + '<h2>输入格式</h2><p>一行两个整数，以空格分隔。</p><h2>输出格式</h2><p>输出一个整数。</p>' +
                        '<pre><code class="language-input1">2 3\n</code></pre><pre><code class="language-output1">5\n</code></pre>' +
                        '<pre><code class="language-input2">6 7\n</code></pre><pre><code class="language-output2">13\n</code></pre>' +
                        '<pre><code class="language-cpp">int main() {}</code></pre>' +
                        '<img alt="示意图" src="./7/file/diagram%20a.png?tid=' + tid + '">' +
                        '<img alt="另一题" src="./8/file/diagram%20a.png"><img alt="另一场" src="./7/file/diagram%20a.png?tid=wrong"></div></div></div>',
                };
            if (op === 'page' && arg.view === 'submit')
                return {
                    view: arg.view,
                    tid,
                    theme: 'theme-test.css',
                    name: 'contest_detail_problem_submit',
                    problems: [7, 8],
                    languages: window.onlyCppOnB && arg.problem === 'B' ? [{ key: 'cc', display: 'C++' }] : [
                        { key: 'cc', display: 'C++' },
                        { key: 'py', display: 'Python' },
                        { key: 'java', display: 'Java' },
                        { key: 'c', display: 'C', monaco: 'cpp' },
                    ],
                    html:
                        '<div class="main"><div class="section"><div name="submit_section"><form method="post">' +
                        '<select name="lang"><option value="cc">C++</option><option value="py">Python</option><option value="java">Java</option><option value="c">C</option></select>' +
                        '<textarea name="code"></textarea><div class="row"><input type="file"></div>' +
                        '<input type="submit" value="递交"></form></div></div></div>',
                };
            if (op === 'page' && arg.view === 'records')
                return {
                    view: arg.view,
                    tid,
                    name: 'record_main',
                    problems: [7, 8],
                    languages: [{ key: 'cc', display: 'C++' }],
                    html:
                        '<div class="main"><form method="get"><input name="uidOrName" value="5"><input name="tid" value="' +
                        tid +
                        '"><input name="pid"><select name="lang"><option value="">全部</option></select><select name="status">' +
                        '<option value="">全部</option><option value="0">Waiting</option></select><button type="submit">筛选</button></form>' +
                        '<table class="record_main__table"><tbody><tr data-rid="' +
                        'b'.repeat(24) +
                        '"><td><a href="/d/demo/record/' +
                        'b'.repeat(24) +
                        '">Waiting</a></td></tr></tbody></table><a class="pager__item next" href="?page=2">下一页</a></div>',
                };
            if (op === 'page' && arg.view === 'record')
                return {
                    view: arg.view,
                    tid,
                    name: 'record_detail', problem: 'A', lang: 'cc',
                    problems: [7, 8],
                    html:
                        '<div class="main"><div id="status">Accepted</div><pre class="line-numbers"><code class="language-cpp">int main() { return 7; }</code></pre>' +
                        '<a href="?download=true">下载</a></div>',
                };
            if (op === 'page')
                return {
                    tid,
                    view: arg.view,
                    name: 'contest_detail',
                    problems: [7, 8],
                    html:
                        '<div class="main"><nav class="nav">站点导航</nav><div class="section"><h1>求和</h1>' +
                        '<a href="https://example.invalid" target="_blank">外站</a>' +
                        '<a href="/d/demo/contest/000000000000000000000000/scoreboard">其他比赛</a>' +
                        '<a href="' +
                        prefix +
                        '/scoreboard" target="_blank">成绩表</a>' +
                        '<a href="/d/demo/p/7?tid=' +
                        tid +
                        '">打开 A</a></div></div>',
                };
            if (op === 'downloadRecord') return { path: '/demo/HCB CC/Submissions/A-' + arg.rid + '.cpp' };
            if (op === 'history')
                return {
                    records: [{ rid: '123', problem: 'A', lang: 'cc', language: 'C++', time: 1000, text: '等待评测' }],
                    more: false,
                };
            return {};
        };
        window.nsh = {
            postMessage(value) {
                const { action, arg, seal, id } = JSON.parse(value);
                const params = JSON.parse(arg);
                window.operations.push({ action, ...params });
                const result = JSON.stringify(request(action, params));
                const answer = () => window.postMessage(JSON.stringify({ seal, id, result }), '*');
                if (action === 'update' && params.op === 'download') window.finishDownload = answer;
                else if (action === 'pick') setTimeout(answer, 60000);
                else answer();
            },
        };
    });
    const shot = async (name, target = page) => {
        if (process.env.CC_REVIEW_DIR) {
            await page.evaluate(() => document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))));
            await target.screenshot({ path: path.join(process.env.CC_REVIEW_DIR, name + '.png'), animations: 'disabled' });
        }
    };
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    const enter = async () => {
        await page.getByLabel('比赛链接').fill(base + '/d/demo/contest/0123456789abcdef01234567');
        await click('连接比赛');
        await click('确认入场');
    };
    const frame = page.frameLocator('#hydro');
    const open = () => frame.getByRole('link', { name: '打开 A' }).click();
    const sidebar = page.frameLocator('#submission');
    const editor = sidebar.locator('.monaco-editor :is(textarea.inputarea, .native-edit-context)');
    const nav = (detail) =>
        page.evaluate((action) => window.dispatchEvent(new CustomEvent('cc-nav', { detail: action })), detail);
    const value = async (expected) => {
        await editor.waitFor({ state: 'attached' });
        await sidebar.locator('.view-lines').waitFor();
        const source = () => editor.evaluate((el) => el.ownerDocument.defaultView.editor.getValue());
        for (let n = 0; n < 50 && (await source()) !== expected; n++) await page.waitForTimeout(20);
        assert.equal(await source(), expected);
    };
    try {
        if (profile) {
            await profile.run({ page, url, enter, frame, open, sidebar, editor, click, value, nav });
            assert.deepEqual(errors, []);
            return;
        }
        await page.goto(url);
        await page.locator('#address').waitFor();
        assert.doesNotMatch(await page.locator('main').innerText(), /构建|更新源|当前为最新版/);
        await shot('home');
        await page.setViewportSize({ width: 390, height: 720 });
        assert.ok(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth));
        await shot('home-narrow');
        await page.setViewportSize({ width: 1230, height: 740 });
        const address = page.locator('#address');
        const warning = page.locator('#http-warning');
        await address.fill('HTTP://192.168.1.5:8888/d/demo/contest/0123456789abcdef01234567');
        await warning.filter({ hasText: 'HTTP 明文连接' }).waitFor();
        await shot('http-warning');
        await address.fill('https://oj.example.org/contest/0123456789abcdef01234567');
        await warning.waitFor({ state: 'hidden' });
        await click('清空链接');
        assert.equal(await address.inputValue(), '');
        await click('版本与更新');
        await page.getByRole('dialog', { name: '版本与更新' }).filter({ hasText: '官方更新源已核验' }).waitFor();
        await click('切换到预览版');
        await click('下载更新');
        await page.getByText('正在下载并校验安装包…').waitFor();
        // A native close request during download must not rebound as an
        // unconditional quit through the embedded home page.
        const quitDuringDownload = await page.evaluate(() => {
            window.dispatchEvent(new Event('cc-close'));
            return window.operations.some(op => op.action === 'quit');
        });
        assert.equal(quitDuringDownload, false, 'closing the window interrupted an update');
        await page.evaluate(() => window.finishDownload());
        await page.getByText('安装包已通过校验。').waitFor();
        await click('返回连接页');
        await click('赛前自测');
        await click('检查环境');
        await page.getByText('Clang 18').waitFor();
        await shot('practice');
        await click('返回');
        const register = (settings) => page.evaluate(data => window.setupSharing(data), settings);
        const devices = { webcam: true, audio: true, rear: true, policyId: 'test-main', recording: true, archive: true, relay: true };
        await register({ sharing: devices, title: '校园程序设计竞赛', seat: '东楼 201 · A-17', revision: 0 });
        await page.getByLabel('比赛链接').fill(base + '/d/demo/contest/0123456789abcdef01234567');
        await click('连接比赛');
        await page.getByRole('button', { name: '检查共享' }).waitFor();
        assert.equal(await page.getByRole('button', { name: '确认入场' }).isEnabled(), false);
        await shot('admission');
        await page.setViewportSize({ width: 395, height: 645 });
        await shot('admission-narrow');
        assert.equal(await page.evaluate(() => document.querySelector('main').scrollWidth <= innerWidth), true);
        await click('检查共享');
        await click('选择共享设备');
        await page.waitForFunction(() => window.operations.some(o => o.action === 'capture'));
        const acquired = { ...devices, webcamOn: true, audioOn: true, screenOn: true, ready: true };
        await register({ seat: '新机房', sharing: acquired, takeover: true, revision: 1 });
        await nav('media-change');
        await page.getByRole('button', { name: '查看共享' }).waitFor();
        await click('返回入场');
        await page.getByRole('button', { name: '确认接替原机位' }).waitFor();
        assert.equal(await page.evaluate(() => window.operations.some(o => o.action === 'enter')), false);
        await register({ seat: 'A-17', takeover: false });
        await click('刷新');
        await register({ notifications: [{ id: 'v1', announcement: true, topic: '全场', text: '模拟赛延长十分钟' }] });
        await click('确认入场');
        await frame.getByRole('link', { name: '打开 A' }).waitFor();
        await page.locator('#rear').click();
        await page.getByRole('button', { name: '生成配对码' }).click();
        await page.getByAltText('本队后置机位一次性配对码').waitFor();
        assert.equal(await page.locator('#rear-dialog').getByRole('img').evaluate(node => node.naturalWidth > 80), true);
        await page.locator('#rear-dialog').getByText('返回').click();
        const broadcast = page.locator('#broadcast');
        await broadcast.getByText('模拟赛延长十分钟').waitFor();
        await page.waitForFunction(() => window.operations.some(o => o.action === 'read' && o.delivered && o.ids[0] === 'v1'));
        await broadcast.getByText('收起').click();
        await nav('refresh');
        await page.waitForFunction(() => document.getElementById('broadcast').hidden && document.getElementById('network').textContent === '已连接');
        await frame.getByRole('link', { name: '打开 A' }).waitFor();
        await register({ notifications: [{ id: 'v2', announcement: false, topic: 'A 题', text: '回复内容' }] });
        await nav('refresh');
        await broadcast.getByText(/收到 1 条回复/).waitFor();
        assert.equal(await broadcast.getByText('回复内容').count(), 0);
        assert.equal(await page.getByRole('dialog').count(), 0);
        assert.equal(await page.evaluate(() => window.operations.filter(o => o.action === 'read' && o.ids[0] === 'v1').length), 1);
        assert.equal(await page.evaluate(() => window.operations.filter(o => o.action === 'enter').length), 1);
        await page.setViewportSize({ width: 1230, height: 740 });
        await page.reload();
        const dir = path.resolve(import.meta.dirname, '../node_modules/@hydrooj/ui-default/public');
        const theme = readdirSync(dir).find(file => /^theme-.*\.css$/.test(file));
        await page.evaluate(css => { window.hydroTheme = css; }, readFileSync(path.join(dir, theme), 'utf8'));
        // Use the same HTML as Hydro's server-side math renderer, plus raw TeX.
        const katex = createRequire(path.resolve(dir, '../package.json'))('katex');
        const inline = katex.renderToString('A_i');
        const display = katex.renderToString('\\frac{T_i}{\\sqrt{N^2+1}}', { displayMode: true });
        await page.evaluate(html => { window.testMath = html; },
            '<ul><li style="position:fixed">如果 ' + inline + ' 和 $B_i$ 不连通，加入一条白色边。</li></ul>' +
            display + '<p>代码示例 <code>$A_i$</code></p>');
        await enter();
        assert.equal(await page.locator('[data-do=update]').count(), 0);
        await frame.getByRole('link', { name: '成绩表' }).waitFor();
        assert.equal(await frame.locator('nav, a[href], a[target]').count(), 0);
        assert.equal(await frame.getByRole('link').count(), 2);
        await frame.getByRole('link', { name: '成绩表' }).click();
        await page.waitForFunction(() => window.operations.some((o) => o.action === 'board'));
        await nav('problems');
        await frame.getByRole('link', { name: '记录详情' }).waitFor();
        assert.equal(await frame.getByRole('link').count(), 4);
        assert.equal(await frame.locator('a[href], a[target]').count(), 0);
        await frame.getByText('未提交', { exact: true }).first().click();
        await sidebar.getByLabel('A 题在线编程', { exact: false }).first().waitFor({ state: 'attached' });
        await nav('problems');
        const building = frame.getByRole('link', { name: /Building/ });
        await building.focus();
        await page.keyboard.press('Enter');
        await sidebar.getByLabel('B 题在线编程', { exact: false }).first().waitFor({ state: 'attached' });
        await nav('problems');
        await frame.getByRole('link', { name: '递交' }).click();
        await value('');
        assert.equal(await page.locator('#readPane').count(), 0);
        await nav('problems');
        await frame.getByRole('link', { name: /Road Development/ }).click();
        await frame.getByText('求和').waitFor();
        const statement = frame.locator('[data-fragment-id="problem-description"]');
        assert.equal(await statement.locator('li .katex').count(), 2);
        assert.equal(await statement.locator('li').getAttribute('style'), null);
        assert.equal(await statement.locator('p code').textContent(), '$A_i$');
        await statement.locator('.sample code.language-output2').waitFor();
        assert.equal(await statement.locator('.row > .sample').count(), 4);
        assert.deepEqual(await statement.locator('.sample h2').allTextContents(),
            ['输入数据 1', '输出数据 1', '输入数据 2', '输出数据 2']);
        assert.equal(await statement.locator('.sample .toolbar-item:not(.scratchpad-fill-button) a').count(), 4);
        assert.equal(await statement.locator('.scratchpad-fill-button').count(), 2);
        assert.equal(await statement.locator('code.language-cpp .token.keyword').first().textContent(), 'int');
        assert.equal(await statement.locator('img').count(), 1);
        assert.equal(await statement.locator('img[alt="示意图"]').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1);
        assert.equal(await statement.locator('.katex-display .mfrac .sqrt svg').count(), 1);
        const positions = await statement.locator('li .katex .msupsub .vlist-r:first-child > .vlist > span').evaluateAll(elements =>
            elements.map(el => el.style.top));
        assert.ok(positions.length >= 2 && positions.every(top => top.endsWith('em')), JSON.stringify(positions));
        await shot('markdown');
        await value('');
        await sidebar.locator('.view-lines').click({ position: { x: 4, y: 10 } });
        await page.keyboard.type('vec');
        await sidebar.locator('.suggest-widget.visible').getByText('vector', { exact: true }).first().waitFor();
        await shot('completion');
        await page.keyboard.press('Tab');
        await value('vector');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('retu');
        await sidebar.locator('.suggest-widget.visible').getByText('return', { exact: true }).first().waitFor();
        await page.keyboard.press('Escape');
        await value('retu');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('int numberCount;');
        await page.keyboard.press('Enter');
        await page.keyboard.type('numbe');
        await sidebar.locator('.suggest-widget.visible').getByText('numberCount', { exact: true }).first().waitFor();
        await page.keyboard.press('Tab');
        await value('int numberCount;\nnumberCount');
        const typeMember = async (language, before, fragment, label) => {
            await sidebar.locator('[name=lang]').selectOption(language);
            await editor.evaluate((el, code) => {
                const ed = el.ownerDocument.defaultView.editor;
                ed.setValue(code);
                ed.setPosition(ed.getModel().getPositionAt(code.length));
                ed.focus();
            }, before);
            await page.keyboard.type(fragment);
            const options = sidebar.locator('.suggest-widget.visible');
            if (!label) {
                await page.waitForTimeout(350);
                assert.equal(await options.count(), 0);
                return;
            }
            await options.getByText(label, { exact: true }).first().waitFor();
            assert.equal(await options.getByText('pushWrong', { exact: true }).count(), 0);
            await shot('member-' + language);
            await page.keyboard.press('Tab');
            await value(before + label);
        };
        await typeMember('cc', 'int pushWrong;\nstd::vector<int> scores;\nscores.', 'pus', 'push_back');
        await typeMember('java', 'System.out.', 'printl', 'println');
        await typeMember('py', 'answers = []\nanswers.', 'app', 'append');
        await typeMember('c', '', 'vec', null);
        const typeCall = async (language, before, fragment, expectedParam) => {
            await sidebar.locator('[name=lang]').selectOption(language);
            await editor.evaluate((el, code) => {
                const ed = el.ownerDocument.defaultView.editor;
                ed.setValue(code);
                ed.setPosition(ed.getModel().getPositionAt(code.length));
                ed.focus();
            }, before);
            await page.keyboard.type(fragment);
            const hint = sidebar.locator('.parameter-hints-widget.visible .parameter.active');
            if (expectedParam) {
                await hint.waitFor({ timeout: 3500 });
                assert.equal(await hint.textContent(), expectedParam);
                await shot('parameters-' + language);
                if (language === 'cc') await shot('parameters-detail', sidebar.locator('.monaco-editor').first());
                await page.keyboard.press('Escape');
                await hint.waitFor({ state: 'hidden' });
            } else {
                await page.waitForTimeout(380);
                assert.equal(await hint.count(), 0);
            }
        };
        await typeCall('cc', 'int add(int a, int b) { return a + b; }\nadd(1', ',', 'int b');
        await typeCall('java', 'Arrays.binarySearch(a', ',', 'key');
        await typeCall('py', 'range(1, 10', ',', 'step');
        await typeCall('c', 'int add(int a, int b);\nadd', '(', '');
        await typeCall('py', '# range', '(', '');
        await sidebar.locator('[name=lang]').selectOption('cc');
        await editor.evaluate(el => el.ownerDocument.defaultView.editor.focus());
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
        await value('');
        await frame.getByText('求和').click();
        await page.keyboard.press('ControlOrMeta+f');
        await page.locator('#search').fill('求和');
        await frame.locator('mark').first().waitFor();
        await page.locator('#search').fill('');
        await sidebar.locator('.view-lines').click({ position: { x: 4, y: 10 } });
        assert.equal(await sidebar.locator('[type=file]').count(), 0);
        await page.keyboard.type('int draft;');
        await value('int draft;');
        await shot('work');
        await page.keyboard.press('End');
        await page.keyboard.insertText(' // test');
        await value('int draft; // test');
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('int draft;');
        await value('int draft;');
        const original = await editor.elementHandle();
        await page.keyboard.press('Alt+p');
        const testPanel = sidebar.getByRole('region', { name: 'Hydro 自测' });
        await testPanel.waitFor();
        const layout = await sidebar.locator('.monaco-editor').first().evaluate(el => ({
            editorEnd: el.getBoundingClientRect().bottom,
            panelTop: el.ownerDocument.querySelector('.cc-pretest').getBoundingClientRect().top,
        }));
        assert.ok(layout.editorEnd <= layout.panelTop + 1, JSON.stringify(layout));
        const input = sidebar.getByLabel('自测输入');
        const expected = sidebar.getByRole('textbox', { name: '标准输出' });
        const output = testPanel.getByRole('group', { name: '程序输出' });
        const assertLines = async (states, dark = false) => {
            const lines = await output.locator('.cc-diff-row').evaluateAll(nodes => nodes.map(node => {
                const line = node.querySelector('.cc-stdout');
                const mark = getComputedStyle(line, '::after');
                return [node.textContent, mark.borderBottomWidth, mark.borderBottomWidth === '0px' ? '' : mark.borderBottomColor];
            }));
            const grey = dark ? 'rgb(129, 136, 146)' : 'rgb(191, 196, 202)';
            const red = dark ? 'rgb(255, 170, 170)' : 'rgb(252, 165, 165)';
            assert.deepEqual(lines, states.map(([text, match]) =>
                match === undefined ? [text, '0px', ''] : match ? [text, '1px', grey] : [text, '2px', red]));
            assert.doesNotMatch(await testPanel.innerText(), /首处不同|输出一致|行相同|应为|多了|少了|缺行|空行/);
        };
        const assertColumns = async () => {
            const columns = await testPanel.locator('.cc-io > *').evaluateAll(nodes => nodes.map(node => {
                const { x, y, width } = node.getBoundingClientRect();
                return { x, y, width };
            }));
            assert.equal(columns.length, 3);
            const fields = await testPanel.locator('.cc-io textarea, .cc-output').evaluateAll(nodes =>
                nodes.map(node => {
                    const style = getComputedStyle(node);
                    return [node.getBoundingClientRect().top, style.fontFamily, style.lineHeight];
                }));
            assert.deepEqual(fields[0], fields[2]);
            assert.deepEqual(fields[1], fields[2]);
            columns.forEach(({ x, y, width }, i) => {
                assert.equal(y, columns[0].y);
                assert.ok(width > 75 && Math.abs(width - columns[0].width) < 1);
                if (i > 0) assert.ok(x >= columns[i - 1].x + columns[i - 1].width - 1);
            });
        };
        await assertColumns();
        assert.equal(await testPanel.locator('select').count(), 0);
        assert.equal(await testPanel.getByText('全部样例').count(), 0);
        assert.equal(await input.inputValue(), '');
        assert.equal(await expected.inputValue(), '');
        await expected.fill('41');
        await statement.locator('.scratchpad-fill-button a').nth(1).click();
        await sidebar.locator('.cc-io textarea').first().evaluate(async el => {
            for (let attempt = 0; attempt < 30 && el.value !== '6 7\n'; attempt++)
                await new Promise(resolve => requestAnimationFrame(resolve));
            if (el.value !== '6 7\n') throw Error('Sample input did not reach the editor');
        });
        assert.equal(await expected.inputValue(), '41');
        assert.equal(await page.evaluate(() => window.operations.some(o => o.action === 'pretest')), false);
        await input.fill('17 25');
        await page.keyboard.press('F9');
        await output.getByText('42', { exact: true }).waitFor();
        assert.equal(await testPanel.locator('.cc-verdict').innerText(), '7 ms');
        await assertLines([['42', false]]);
        await expected.fill('42 ');
        await assertLines([['42', false]]);
        const trim = testPanel.getByRole('button', { name: '忽略行尾空白' });
        await trim.click();
        await assertLines([['42', true]]);
        await trim.click();
        await expected.fill('42\n43');
        await assertLines([['42', true], ['', false]]);
        await expected.fill('');
        await assertLines([['42']]);
        await expected.fill('42');
        await assertLines([['42', true]]);
        const runs = await page.evaluate(() => window.operations.filter(o => o.action === 'pretest'));
        assert.deepEqual(runs.map(r => [r.problem, r.lang, r.code, r.input]), [['A', 'cc', 'int draft;', '17 25']]);
        assert.equal(await page.evaluate(() => window.operations.filter(o => o.action === 'pretestResult').length), 2);
        assert.equal(await page.evaluate(() => window.operations.some(o => o.action === 'run')), false);
        assert.ok(!Object.hasOwn(runs[0], 'expected'));
        await shot('pretest');
        const run = testPanel.getByRole('button', { name: '运行', exact: true });
        const setCode = code => editor.evaluate((el, text) => el.ownerDocument.defaultView.editor.setValue(text), code);
        await setCode('#include <iostream>\n#include <cstdlib>\nusing namespace std;\n\nint main() {\n    int a, b;\n    while (cin >> a >> b) {\n        cout << abs(a + b) << \'\\n\';\n    }\n}\n');
        await input.fill('2 3\n6 -9\n17 25\n7 4');
        await expected.fill('5\n-3\n42\n11');
        await page.evaluate(() => { window.testStdout = '5\n3\n42\n11\n'; });
        await run.click();
        await output.locator('.cc-diff-row').nth(3).waitFor();
        await assertLines([['5', true], ['3', false], ['42', true], ['11', true]]);
        const rowHeights = await output.locator('.cc-diff-row').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        const lineHeight = await expected.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
        assert.ok(rowHeights.every(height => Math.abs(height - lineHeight) < 0.1));
        await shot('pretest-diff');
        await shot('pretest-diff-panel', testPanel);
        await output.getByRole('button', { name: '首处差异' }).click();
        await assertLines([['3', false], ['42', true], ['11', true]]);
        await expected.fill('5\n3\n\n11');
        await assertLines([['5', true], ['3', true], ['42', false], ['11', true]]);
        await page.evaluate(() => { window.testStdout = '5 \n\n3\t4\n11\n'; });
        await expected.fill('5\n\n3\t4');
        await run.click();
        await output.locator('.cc-space').waitFor();
        await assertLines([['5 ', false], ['', true], ['3\t4', true], ['11', false]]);
        await trim.click();
        await assertLines([['5 ', true], ['', true], ['3\t4', true], ['11', false]]);
        await trim.click();
        // Keep both columns on the same page. No text may enter the raw
        // output through a whitespace decoration, even on very long lines.
        const prefix = 'ab '.repeat(8400);
        const many = Array.from({ length: 90 }, (_, i) => String(i + 1));
        many[64] = prefix + '  1';
        many[70] = 'oops';
        const raw = many.join('\n');
        await page.evaluate(out => { window.testStdout = out; }, raw);
        many[64] = prefix + ' 1';
        many[70] = '71';
        await expected.fill(many.join('\n'));
        await run.click();
        await output.locator('[data-line="60"]').waitFor();
        await output.getByRole('button', { name: '首处差异' }).click();
        const standard = sidebar.locator('.cc-standard-lines');
        await output.locator('[data-line="65"] .cc-diff-point').waitFor();
        const positionsOf = async (selector) => selector.evaluate(el => {
            const line = el.querySelector('[data-line="65"]');
            const point = line.querySelector('.cc-diff-point').getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return [Math.round(line.getBoundingClientRect().top), point.left - box.left, box.width, el.scrollLeft,
                line.querySelectorAll('.cc-space').length, line.innerText.length];
        });
        const pos = await positionsOf(output);
        const std = await positionsOf(standard);
        assert.equal(pos[0], std[0]);
        assert.ok(pos[1] > 10 && pos[1] < pos[2] && pos[3] > 100000, JSON.stringify({ pos, std }));
        assert.equal(pos[3], std[3]);
        assert.ok(pos[4] > 2 && pos[4] < 200, JSON.stringify(pos));
        assert.equal(await output.locator('[data-line="65"]').textContent(), prefix + '  1');
        assert.equal(await standard.locator('[data-line="65"]').textContent(), prefix + ' 1');
        assert.equal(await output.locator('[data-line="65"] .cc-space').count() > 0, true);
        await output.getByRole('button', { name: '下一处差异' }).click();
        await standard.locator('[data-line="71"]').first().waitFor();
        assert.equal(await standard.locator('.cc-diff-row').first().getAttribute('data-line'), '71');
        await output.getByRole('button', { name: '上一处差异' }).click();
        await output.locator('[data-line="65"]').waitFor();
        assert.equal(await output.evaluate(el => {
            const doc = el.ownerDocument, original = doc.execCommand;
            let copied = '';
            doc.execCommand = () => {
                const transfer = new doc.defaultView.DataTransfer();
                doc.dispatchEvent(new doc.defaultView.ClipboardEvent('copy', { clipboardData: transfer, cancelable: true }));
                copied = transfer.getData('text/plain');
                return true;
            };
            try { [...el.querySelectorAll('button')].find(b => b.textContent === '复制原文').click(); }
            finally { doc.execCommand = original; }
            return copied;
        }), raw);
        await page.evaluate(() => { delete window.testStdout; });
        await setCode('int draft;');
        await expected.fill('42');
        await input.fill('17 25');
        await run.click();
        await output.getByText('42', { exact: true }).waitFor();
        await input.fill('23 2');
        await testPanel.getByText('输入已修改，请重新运行').waitFor();
        await assertLines([['42']]);
        await input.fill('17 25');
        await testPanel.getByRole('button', { name: '运行', exact: true }).click();
        await testPanel.getByText('7 ms', { exact: true }).waitFor();
        await assertLines([['42', true]]);
        await testPanel.getByRole('separator').press('ArrowUp');
        await testPanel.getByRole('button', { name: '收起自测' }).click();
        await testPanel.waitFor({ state: 'hidden' });
        await editor.press('Alt+p');
        assert.equal(await input.inputValue(), '17 25');
        await value('int draft;');
        assert.equal(await original.evaluate(el => el.isConnected), true);
        await testPanel.getByRole('button', { name: '收起自测' }).click();
        assert.equal(await page.evaluate(() => window.operations.some(o => o.action === 'submit')), false);
        // A new purpose must interrupt the board/editor, not grant camera access silently.
        const consent = page.getByRole('dialog', { name: '比赛共享要求已更新' });
        const cameraCalls = () => page.evaluate(() => window.operations.filter(o => o.action === 'capture').length);
        await register({ sharing: { ...devices, broadcast: true, policyId: 'public' } });
        await nav('refresh');
        await consent.getByText('整个屏幕、摄像头、麦克风').waitFor();
        await consent.getByText('允许公开播出').waitFor();
        await shot('consent');
        await page.keyboard.press('Escape');
        await nav('history');
        assert.equal(await consent.isVisible(), true);
        assert.equal(await cameraCalls(), 0);
        await click('确认开启');
        await consent.getByText(/等待设备就绪/).waitFor();
        assert.equal(await cameraCalls(), 1);
        await register({ sharing: { ...acquired, broadcast: true, policyId: 'public' } });
        await nav('media-change');
        await consent.waitFor({ state: 'hidden' });
        assert.equal(await original.evaluate(el => el.isConnected), true);
        await value('int draft;');
        await register({ sharing: { ...acquired, broadcast: true, policyId: 'public', ready: false, audioOn: false } });
        await nav('refresh');
        await page.getByText(/麦克风共享中断/).waitFor();
        assert.equal(await consent.count(), 0);
        await register({ sharing: undefined });
        await nav('refresh');
        await page.locator('#notice').waitFor({ state: 'hidden' });
        const divider = page.getByRole('separator');
        await divider.press('ArrowLeft');
        assert.equal(await divider.getAttribute('aria-valuenow'), '51');
        await click('设置');
        const options = page.getByRole('dialog', { name: '答题设置' });
        await options.locator('[name=size]').selectOption('18');
        await options.locator('[name=dark]').check();
        await options.locator('[name=completion]').uncheck();
        await options.locator('[name=run]').selectOption('f10');
        await click('应用设置');
        await options.getByText('运行和提交不能使用相同的快捷键。').waitFor();
        await options.locator('[name=run]').selectOption('f7');
        await click('应用设置');
        await sidebar.locator('[data-global-hotkey=f9]').filter({ hasText: 'F7' }).waitFor();
        assert.equal(await page.locator('html.night').count(), 1);
        await value('int draft;');
        assert.equal(await editor.evaluate(el => el.ownerDocument.defaultView.ccKeys.completion), false);
        await editor.press('Alt+p');
        await testPanel.waitFor();
        assert.equal(await testPanel.locator('.cc-stdout').first().evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
        await expected.fill('42\n43');
        await assertLines([['42', true], ['', false]], true);
        await shot('work-night');
        await expected.fill('42');
        await testPanel.getByRole('button', { name: '收起自测' }).click();
        await click('设置');
        await options.locator('[name=dark]').uncheck();
        await options.locator('[name=completion]').check();
        assert.equal(await options.locator('[name=replyPopup]').isChecked(), false);
        await options.locator('[name=replyPopup]').check();
        await options.locator('[name=run]').selectOption('f9');
        await click('应用设置');
        await editor.evaluate(el => el.ownerDocument.defaultView.editor.focus());
        await register({ notifications: [{ id: 'v3', announcement: false, topic: 'B 题', text: '请核对样例 <1>' }] });
        await nav('refresh');
        await broadcast.getByText('请核对样例 <1>').waitFor();
        assert.equal(await editor.evaluate(el => el.ownerDocument.defaultView.editor.hasTextFocus()), true);
        assert.equal(await broadcast.evaluate(el => el.classList.contains('public')), true);
        await broadcast.getByText('收起').click();
        await nav('refresh');
        await value('int draft;');
        assert.equal(await broadcast.isHidden(), true);
        await register({ notifications: [] });
        const measure = performance.now();
        const requests = () => page.evaluate(() => window.operations.filter(o => o.view === 'submit').length);
        const initial = await requests();
        for (const label of ['☆ 标记', '★ 已标记', '代码', '分栏']) {
            await click(label);
            await value('int draft;');
        }
        const mounts = await requests() - initial;
        console.log('CC workspace switches', Math.round(performance.now() - measure), 'ms, extra submit requests', mounts);
        assert.equal(mounts, 0);
        assert.equal(await original.evaluate(el => el.isConnected), true);
        // A resize, a nested scrollbar or a replaced editor must not lose a
        // contestant's page, selection or draft while reading the booklet.
        await click('PDF 题面');
        const mode = page.getByLabel('PDF 阅读模式');
        await mode.selectOption('scroll');
        await page.locator('#book [data-index="3"]').evaluate(cell => {
            cell.scrollIntoView({ block: 'start', behavior: 'instant' });
        });
        await page.getByText('4 / 9', { exact: true }).waitFor();
        await click('下一页');
        await page.getByText('5 / 9', { exact: true }).waitFor();
        await mode.selectOption('pair');
        await page.locator('.cc-pair-pages').getByAltText('PDF 第 5 页').waitFor();
        await page.getByAltText('PDF 第 6 页').waitFor();
        await mode.selectOption('thumb');
        await page.getByRole('button', { name: '第 7 页', exact: true }).click();
        await page.locator('#book > img[alt="PDF 第 7 页"]').waitFor();
        assert.equal(await mode.inputValue(), 'page');
        await click('Hydro 题面');
        await frame.getByText('求和').waitFor();
        await click('题目工具');
        const readingSize = () => statement.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        const originalSize = await readingSize();
        await click('字号 +');
        await statement.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await readingSize(), originalSize + 1);
        await click('字号 −');
        await statement.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await readingSize(), originalSize);
        assert.equal(await original.evaluate(el => el.isConnected), true);
        await value('int draft;');
        await nav('media-change');
        await page.getByText('核对最新题面').waitFor();
        assert.equal(await original.evaluate(el => el.isConnected), true);
        await click('核对最新题面');
        await page.getByText('已核对最新题面').waitFor();
        assert.equal(await original.evaluate(el => el.isConnected), true);
        await value('int draft;');
        await sidebar.locator('[name=lang]').selectOption('py');
        await editor.evaluate(el => {
            const win = el.ownerDocument.defaultView;
            win.previousModel = win.editor.getModel();
            win.previousGeneration = win.ccGeneration;
        });
        assert.equal(await page.getByRole('button', { name: '上一题', exact: true }).isDisabled(), true);
        await click('下一题');
        await sidebar.locator(':is(textarea.inputarea, .native-edit-context)[aria-label*="B 题在线编程"]').waitFor({ state: 'attached' });
        await value('');
        assert.deepEqual(await editor.evaluate(el => {
            const win = el.ownerDocument.defaultView;
            // Queued events from problem A must not overwrite the new draft.
            win.parent.postMessage({ type: 'code', value: 'late from A', generation: win.previousGeneration }, '*');
            return [win.previousModel?.isDisposed(), win.ccGeneration > win.previousGeneration,
                win.monaco.editor.getModels().length, win.editor.getModel().canUndo()];
        }), [true, true, 1, false]);
        assert.equal(await page.getByRole('button', { name: '下一题', exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole('button', { name: 'B', exact: true }).getAttribute('aria-pressed'), 'true');
        await click('上一题');
        await sidebar.locator(':is(textarea.inputarea, .native-edit-context)[aria-label*="A 题在线编程"]').waitFor({ state: 'attached' });
        await value('int draft;');
        // The upstream toolbar caches its language menu. A narrower list
        // requires a clean document, even on a quick return to the same task.
        await page.evaluate(() => { window.onlyCppOnB = true; });
        await click('B');
        await sidebar.locator(':is(textarea.inputarea, .native-edit-context)[aria-label*="B 题在线编程"]').waitFor({ state: 'attached' });
        await value('');
        assert.equal(await sidebar.locator('[name=lang] option').count(), 1);
        assert.equal(await sidebar.locator('[name=lang]').inputValue(), 'cc');
        assert.equal(await editor.evaluate(el => !!el.ownerDocument.defaultView.previousModel), false);
        await page.evaluate(() => { window.onlyCppOnB = false; });
        await sidebar.locator('[data-global-hotkey="alt+p"]').click();
        assert.equal(await input.inputValue(), '');
        assert.equal(await expected.inputValue(), '');
        await click('A');
        await sidebar.locator(':is(textarea.inputarea, .native-edit-context)[aria-label*="A 题在线编程"]').waitFor({ state: 'attached' });
        await value('int draft;');
        assert.equal(await sidebar.locator('[name=lang]').inputValue(), 'py');
        await page.setViewportSize({ width: 840, height: 532 });
        await sidebar.locator('[data-global-hotkey="alt+p"]').click();
        assert.equal(await input.inputValue(), '17 25');
        assert.equal(await expected.inputValue(), '42');
        await assertColumns();
        await testPanel.getByText('代码或语言已修改，请重新运行').waitFor();
        await output.getByText('42', { exact: true }).waitFor();
        await assertLines([['42']]);
        await testPanel.getByRole('button', { name: '运行', exact: true }).click();
        await testPanel.getByText('7 ms', { exact: true }).waitFor();
        await assertLines([['42', true]]);
        await shot('pretest-narrow');
        assert.ok(await testPanel.evaluate(el => el.scrollWidth <= el.clientWidth));
        await testPanel.getByRole('button', { name: '收起自测' }).click();
        assert.equal(await page.evaluate(() => document.querySelector('main').scrollWidth <= innerWidth), true);
        await shot('work-narrow');
        await sidebar.getByRole('button', { name: /记录/ }).click();
        await frame.getByRole('link', { name: 'Waiting' }).waitFor();
        for (const name of ['tid', 'uidOrName'])
            assert.equal(await frame.locator('[name=' + name + ']').isEditable(), false);
        assert.equal(await frame.locator('select[name=pid]').inputValue(), 'A');
        await frame.locator('select[name=status]').selectOption('0');
        await frame.getByRole('button', { name: '筛选' }).click();
        await page.waitForFunction(() =>
            window.operations.some((o) => o.view === 'records' && o.status === 0 && o.problem === 'A'),
        );
        await frame.getByRole('link', { name: '下一页' }).click();
        await click('上一页');
        assert.equal(await page.evaluate(() => window.operations.some((o) => o.view === 'record')), false);
        await frame.getByRole('link', { name: 'Waiting' }).click();
        await frame.getByText('Accepted').waitFor();
        await nav('board');
        await nav('leave');
        await click('继续留场');
        await frame.getByText('Accepted').waitFor();
        assert.equal(await frame.locator('code').textContent(), 'int main() { return 7; }');
        assert.equal(await frame.getByText('下载', { exact: true }).count(), 0);
        assert.equal(await frame.locator('a[href*="download="]').count(), 0);
        await frame.getByRole('button', { name: '下载代码' }).click();
        await page.getByText('代码已下载到 /demo/HCB CC/Submissions/A-' + 'b'.repeat(24) + '.cpp').waitFor();
        assert.deepEqual(await page.evaluate(() => window.operations.filter(o => o.action === 'downloadRecord')),
            [{ action: 'downloadRecord', rid: 'b'.repeat(24) }]);
        assert.equal(await frame.locator('code .line-numbers-rows > span').count(), 1);
        assert.ok(await frame.locator('code .token.keyword').count());
        await frame.getByRole('button', { name: '复制代码' }).click();
        await page.waitForFunction(() =>
            window.operations.some((o) => o.action === 'copyRecord' && o.value === 'int main() { return 7; }'),
        );
        await frame.getByRole('button', { name: '对比' }).click();
        await page.getByText(/已选中 A 题/).waitFor();
        await frame.getByRole('button', { name: '恢复到答题区' }).click();
        await page.getByRole('dialog').getByText('确认替换草稿').waitFor();
        await page.keyboard.press('Escape');
        await click('返回提交记录');
        assert.equal(await frame.locator('select[name=status]').inputValue(), '0');
        await click('返回');
        await value('int draft;');
        const capture = process.env.CC_REVIEW_DIR && path.join(process.env.CC_REVIEW_DIR, 'services.json');
        const nativeDesk = capture && existsSync(capture) ? JSON.parse(readFileSync(capture, 'utf8')) : undefined;
        await page.evaluate(desk => { window.nativeDesk = desk; }, nativeDesk);
        if (nativeDesk?.listPage) {
            await nav('problems');
            await frame.locator('td.col--problem-name a[data-route]').first().waitFor();
            await shot('hydro-problems-narrow');
            await frame.locator('td.col--problem-name a[data-route]').first().click();
            await value('int draft;');
            if (nativeDesk.statementPage) {
                await click('题目工具');
                await click('核对最新题面');
                await frame.locator('.problem-content .sample code.language-input1').waitFor();
                if (nativeDesk.pictures?.length)
                    assert.equal(await statement.locator('img[alt="示意图"]').evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1);
                const sampleRects = () => frame.locator('.sample').evaluateAll(elements =>
                    elements.map(el => el.getBoundingClientRect().toJSON()));
                const [smallInput, smallOutput] = await sampleRects();
                assert.ok(smallInput.bottom <= smallOutput.top + 1);
                await shot('hydro-statement-narrow');
                await page.setViewportSize({ width: 1536, height: 970 });
                await frame.locator('.sample').first().evaluate(() => new Promise(resolve =>
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
                const [wideInput, wideOutput] = await sampleRects();
                assert.ok(wideInput.right <= wideOutput.left + 1 && wideInput.top === wideOutput.top);
                await shot('hydro-statement');
                await page.setViewportSize({ width: 840, height: 660 });
            }
            await nav('problems');
            await frame.locator('td.col--problem-name a.typo-a').click();
            await value('int draft;');
            await click('分栏');
        }
        const deskClick = name => frame.getByRole('button', { name, exact: true }).click();
        const reviewDesk = async name => {
            await page.setViewportSize({ width: 395, height: 645 });
            await shot(name + '-narrow');
            assert.ok(await frame.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
            await page.setViewportSize({ width: 1230, height: 740 });
            await frame.locator('html').evaluate(() => new Promise(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
            await shot(name);
        };
        await nav('messages');
        await frame.locator('.section--clarifications').waitFor();
        assert.equal(await frame.locator('form, input[type=file], .nav, a[href]').count(), 0);
        await frame.getByLabel('问题类型').selectOption('technical');
        await frame.getByLabel('问题描述').fill('**键盘**');
        assert.equal(await frame.locator('#preview').isVisible(), false);
        const box = await frame.locator('#ask').boundingBox();
        await reviewDesk('ask');
        assert.ok(box.width > 740 && box.height > 290, JSON.stringify(box));
        const sent = () => page.evaluate(() => window.operations.filter((o) => o.action === 'ask').length);
        await deskClick('预览');
        await frame.locator('#preview strong').waitFor();
        await shot('preview');
        assert.equal(await sent(), 0);
        await deskClick('继续编辑');
        assert.equal(await frame.locator('#ask').inputValue(), '**键盘**');
        assert.equal(await page.evaluate(() => window.operations.some(o => o.action === 'read' && o.opened)), false);
        await page.getByRole('button', { name: '公告与回复 (1)' }).click();
        await frame.locator('.section--clarifications').waitFor();
        await frame.getByText('技术员已出发，请继续答题。', { exact: false }).first().waitFor();
        await page.waitForFunction(() => window.operations.some(o => o.action === 'read' && o.opened && o.ids.length === 1));
        await page.getByRole('button', { name: '公告与回复', exact: true }).waitFor();
        assert.equal(await frame.locator('form, [data-desk=pick-print], a[href]').count(), 0);
        if (nativeDesk) await frame.getByText('鼠标故障').waitFor();
        await shot('inbox');
        await click('写问题');
        assert.equal(await frame.locator('#ask').inputValue(), '**键盘**');
        await deskClick('发送');
        await page.waitForFunction(() => window.operations.some((o) => o.action === 'ask' && o.problem === 'technical'));
        await page.getByText('已送达工作人员，回复将在这里显示').waitFor();
        await nav('print');
        assert.equal(await frame.getByRole('button', { name: '粘贴代码' }).count(), 0);
        await frame.locator('#print-code').click();
        await page.keyboard.insertText('text');
        await page.keyboard.press('Home');
        await page.keyboard.insertText('line ');
        assert.equal(await frame.locator('#print-code').inputValue(), 'line text');
        await frame.getByText(/code.txt · 1 行/).waitFor();
        const printBody = '\n    line text\n\treturn 0;\n';
        await frame.locator('#print-code').fill(printBody);
        assert.equal(await frame.locator('[name=enable_print_kiosk], [data-is-admin], input[type=file]').count(), 0);
        await reviewDesk('print');
        await deskClick('清空');
        await frame.getByRole('button', { name: '撤销清空' }).waitFor();
        assert.equal(await frame.locator('#print-code').inputValue(), '');
        assert.ok(await frame.getByRole('button', { name: '预览打印' }).isDisabled());
        assert.equal(await frame.locator('#print-meta').innerText(), '最多 65535 个字符');
        await page.setViewportSize({ width: 390, height: 680 });
        await shot('print-undo-narrow');
        await deskClick('撤销清空');
        await frame.getByText(/code.txt · 4 行/).waitFor();
        assert.equal(await frame.locator('#print-code').inputValue(), printBody);
        await page.setViewportSize({ width: 1230, height: 740 });
        await deskClick('预览打印');
        await frame.locator('.print-page pre').waitFor();
        await shot('print-review');
        assert.equal(await frame.locator('.print-page pre').textContent(), printBody);
        await deskClick('返回修改');
        assert.equal(await frame.locator('#print-code').inputValue(), printBody);
        assert.equal(
            await page.evaluate(() => window.operations.some((o) => ['print', 'submit'].includes(o.action))),
            false,
        );
        await click('返回');
        await value('int draft;');
        await sidebar.getByRole('button', { name: /递交/ }).click();
        await page.waitForFunction(() =>
            window.operations.some(
                (o) => o.action === 'submit' && o.lang === 'py' && o.origin === 'internal' && o.code === 'int draft;',
            ),
        );
        await frame.getByText('Accepted').waitFor();
        assert.equal(await page.getByRole('button', { name: '确认提交' }).count(), 0);
        const operations = await page.evaluate(() => window.operations.map((o) => o.action));
        assert.equal(operations.filter((o) => o === 'submit').length, 1);
        assert.deepEqual(
            operations.filter((o) => ['source', 'paste', 'save', 'load', 'store', 'folder', 'external'].includes(o)),
            [],
        );
        assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
        await page.locator('#save').filter({ hasText: 'Hydro 已收到' }).waitFor();
        assert.equal(await page.locator('#notice').isVisible(), false);
        await register({ sharing: { webcam: false, audio: false, recording: false, broadcast: false } });
        await nav('refresh');
        await consent.getByText('不公开', { exact: true }).waitFor();
        const beforeDecline = await cameraCalls();
        await click('不接受，离场');
        await click('继续留场');
        await consent.waitFor();
        await click('不接受，离场');
        await click('确认离场');
        assert.equal(await cameraCalls(), beforeDecline);
        await register({ sharing: undefined });
        await enter();
        await open();
        await value('');
        await sidebar.locator('.view-lines').click({ position: { x: 4, y: 10 } });
        await page.keyboard.press('F10');
        await page.locator('#notice').filter({ hasText: '非空代码' }).waitFor();
        await sidebar.locator('.view-lines').click({ position: { x: 4, y: 10 } });
        await page.keyboard.type('int main() {}');
        await value('int main() {}');
        await page.keyboard.press('F10');
        await frame.getByText('Accepted').waitFor();
        const submissions = await page.evaluate(() => window.operations.filter((o) => o.action === 'submit'));
        assert.equal(submissions.length, 2);
        assert.equal(submissions[1].code, 'int main() {}');
        await nav('print');
        await frame.locator('#print-code').waitFor();
        assert.equal(await frame.locator('#print-code').inputValue(), '', 'print draft survived a confirmed exit');
        await frame.locator('#print-code').fill('int local;');
        await frame.getByText(/code.txt · 1 行/).waitFor();
        // Monaco measures input latency using the native Performance API.
        // Install the virtual clock only after the editor has been unmounted.
        await page.clock.install();
        await deskClick('选择文件');
        await page.waitForFunction(() => window.operations.some((o) => o.action === 'pick'));
        // A real contestant can leave the native picker open past the transport timeout.
        await page.clock.fastForward(61000);
        await frame.getByText(/review.cpp · 1 行/).waitFor();
        await frame.getByRole('button', { name: '撤销替换' }).waitFor();
        assert.equal(await page.getByText('操作超时，请重新核对').count(), 0);
        await deskClick('预览打印');
        assert.equal(await page.evaluate(() => window.operations.some((o) => o.action === 'print')), false);
        await deskClick('确认发送打印任务');
        await page.waitForFunction(() => window.operations.some((o) => o.action === 'print' && o.code === 'int sum(int a, int b) { return a + b; }'));
        assert.equal(await page.evaluate(() => window.operations.filter((o) => o.action === 'submit').length), 2);
        await frame.getByRole('button', { name: '查收打印申请', exact: true }).waitFor();
        assert.equal(await frame.locator('.print-page pre').textContent(), 'int sum(int a, int b) { return a + b; }');
        assert.equal(await frame.getByRole('button', { name: '确认发送打印任务' }).count(), 0);
        await deskClick('已和打印员核对');
        const recovery = page.getByRole('dialog', { name: '结束本次打印核对' });
        await recovery.getByRole('button', { name: '关闭' }).click();
        await shot('print-lost-receipt');
        await page.setViewportSize({ width: 830, height: 486 });
        await shot('print-check', frame.locator('.print-page > .section').first());
        await page.setViewportSize({ width: 1230, height: 740 });
        await deskClick('查收打印申请');
        await page.getByText('已查到打印任务 abc123，请勿重复发送').waitFor();
        const copies = await page.evaluate(() => window.operations.filter(o => o.action === 'print' || (o.action === 'printStatus' && o.nonce)));
        assert.equal(copies.length, 2);
        assert.match(copies[0].nonce, /^[0-9a-f]{32}$/);
        assert.deepEqual(copies[1], { action: 'printStatus', nonce: copies[0].nonce });
        await frame.locator('#print-code').waitFor();
        assert.equal(await frame.locator('#print-code').inputValue(), '');
        // The shell's existing heartbeat runs on the real clock (installed before
        // the fake picker clock). Allow one 12 s heartbeat plus rendering time.
        const beforeEnd = await page.evaluate(() => {
            window.endContest();
            return window.operations.filter(o => o.action === 'status').length;
        });
        await page.waitForFunction(n => window.operations.filter(o => o.action === 'status').length > n,
            beforeEnd, { timeout: 16000 });
        await page.getByText('比赛结束', { exact: true }).waitFor();
        await page.getByText('2 次', { exact: true }).waitFor();
        await shot('ended');
        await nav('cc-draining');
        await nav('leave');
        await click('上传完成后离场');
        await page.getByText('等待上传完成…').waitFor();
        assert.equal(await page.getByText('确认离场', { exact: true }).count(), 0);
        await nav('cc-incomplete');
        await page.getByText(/录像 · 上传未确认/).waitFor();
        await click('继续留场');
        assert.equal(await page.locator('#submission').count(), 0);
        assert.equal(await page.evaluate(() => window.operations.some(o => o.op === 'install')), false);
        assert.deepEqual(errors, []);
        assert.equal(tabs.length, 0);
        assert.equal(page.url(), url);
        console.log('OK HCB CC internal routes, volatile drafts, Hydro Scratchpad and records, clarifications and printing');
    } finally {
        await context.close();
    }
}
