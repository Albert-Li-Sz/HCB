import {streamFixture} from './desktop-surface-check.mjs';
// UI smoke test: starts its own preview server and drives the pages in the system Chrome.
// Every page is opened at phone and desktop widths in light and dark; script errors, failed
// requests, horizontal overflow and stray "null"/"[object …]" text fail the run. Then the main
// interactions are exercised: capture (seat filter, settings, a recording contestant and a
// preview), screens autosave, resolver freeze options, user search and the announce screen.
//
//   pnpm test:ui            CHROME_PATH=/path/to/chrome pnpm test:ui            UI_SMOKE=interactions pnpm test:ui
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { boardFilterCheck } from './board-filter-check.mjs';
import { checkBoardDialogs, checkLiveDocument } from './client-ui-check.mjs';
import { testRelay, verifyRelayPage, verifyFanout, verifyMonitorOnly, verifyScale, verifyUplink, verifyObs, verifyMonitorGrid } from './check-video-relay.mjs';
import { recordingWorkflow, venueWorkflow } from './recording-workflow-check.mjs';
import { captureContinuity } from './capture-continuity-check.mjs';
import { closingCeremony } from './closing-ceremony-check.mjs';
import { venueOps } from './venue-ops-check.mjs';
import { resolverCcpcoj } from './resolver-ccpcoj-check.mjs';
import { checkScreenWall } from './screen-wall-check.mjs';
import { resolverAudience, screenSwitch } from './resolver-audience-check.mjs';
import { contestFeatures } from './contest-features-check.mjs';
import { workspaceEdits } from './workspace-edits-check.mjs';
import { liveOverlays, liveOverview, liveResync } from './live-overlays-check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contest = '/contest/demo';
const themed = [
    `${contest}/scoreboard/xcpcio-plus`, `${contest}/scoreboard/xcpcio-plus?view=audience&running=1`, `${contest}/perspective`, `${contest}/xcpcio-settings`, `${contest}/resolver`, `${contest}/screens`,
    `${contest}/live`, `${contest}/live/capture`, `${contest}/monitor`, `${contest}/presence`, `${contest}/overview`, `${contest}/balloons`, `${contest}/submit-client`,
    '/manage/xcpcio-onsite', '/manage/xcpcio-logos', '/manage/xcpcio-users', '/manage/xcpcio-users#seats', '/manage/xcpcio-judges', '/manage/xcpcio-printers',
    `${contest}/clarification-desk`, ...['recordings', 'settings', 'tests'].map((tab) => `${contest}/live/capture#${tab}`),
    `${contest}/reactions/manage`, `${contest}/reactions/manage/layouts`, `${contest}/reactions`,
    `${contest}/jury`,
    `${contest}/results`, `${contest}/results#reconcile`, `${contest}/control`, ...['rules', 'awards', 'access', 'venue', 'jury', 'media', 'recording', 'screens', 'results', 'history'].map(key => `${contest}/control#${key}`),
    `${contest}/live/admin`, ...['controls', 'capture', 'scoreboard', 'ticker', 'teamSpotlight', 'contestInfo'].map(page => `${contest}/live/admin/${page}`),
];
const plain = ['/xcpcio-screen', `${contest}/live-capture/me?as=1`, `${contest}/problems?as=1`, `${contest}/presence?phase=before`];
const screens = ['scoreboard', 'leaders', 'tiles', 'first-solves', 'queue', 'clock', 'countdown', 'message', 'resolver', 'problem-stats',
    'rank-trend', 'outcomes', 'groups', 'logo-wall', 'team-intro', 'floor', 'balloons', 'announce', 'judges', 'poster',
    'clarifications', 'problem-list', 'reactions'];
const ignoredConsole = /favicon|404 \(Not Found\)|NotAllowedError|Permission denied|Could not start video/;

const failures = [];
const fail = (where, message) => failures.push(`${where}: ${message}`);

const check = (where, ok, message) => { if (!ok) fail(where, message); };

function freePort() {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
        server.on('error', reject);
    });
}

async function startPreview(port, statePath) {
    const child = spawn(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'scripts/preview.ts'], {
        cwd: root, env: { ...process.env, HCB_UI_SMOKE:'1', XCPCIO_PREVIEW_PORT: String(port), XCPCIO_PREVIEW_STATE: statePath }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    for (let i = 0; i < 120; i++) {
        if (child.exitCode !== null) throw new Error(`preview exited:\n${output}`);
        try { if ((await fetch(`http://127.0.0.1:${port}${contest}/live`)).ok) return child; } catch { /* not up yet */ }
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    child.kill();
    throw new Error(`preview did not start:\n${output}`);
}

/** A page whose errors are recorded against `where`. */
async function open(context, base, url, where) {
    const page = await context.newPage();
    page.on('pageerror', (error) => fail(where, `script error: ${error.message}`));
    page.on('console', (message) => { if (message.type() === 'error' && !ignoredConsole.test(message.text())) fail(where, `console: ${message.text().slice(0, 160)}`); });
    page.on('response', (response) => { if (response.status() >= 400 && !/favicon/.test(response.url())) fail(where, `HTTP ${response.status()} ${response.url().replace(base, '')}`); });
    await page.goto(base + url, { waitUntil: 'load', timeout: 30000 });
    return page;
}

async function checkLayout(page, where, { tall = false } = {}) {
    const result = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const text = document.body.innerText;
        return {
            scroll: document.documentElement.scrollWidth, width,
            scrollHeight: document.documentElement.scrollHeight, height: document.documentElement.clientHeight,
            stray: text.match(/.{0,24}(\bnull\b|\bundefined\b|\bNaN\b|\[object \w+\]).{0,24}/)?.[0] || '',
        };
    });
    if (result.scroll > result.width + 1) fail(where, `wider than the screen (${result.scroll} > ${result.width})`);
    if (tall && result.scrollHeight > result.height + 1) fail(where, `taller than the screen (${result.scrollHeight} > ${result.height})`);
    if (result.stray) fail(where, `stray text "${result.stray}"`);
}

// Contract for the plugin workspaces. Hydro chrome and authored Markdown own their links.
async function checkWorkspaceControls(page, where) {
    const issues = await page.evaluate(() => {
        const root = document.querySelector('.xcpcio-workspace, .xcpcio-actions-scope, .xcpcio-manage:not(.xcpcio-control)');
        if (!root) return [];
        const visible = node => node.getClientRects().length > 0;
        const messages = [];
        if (![...root.querySelectorAll('table')].some(visible)) messages.push('no visible data or settings table');
        for (const node of root.querySelectorAll('tbody > :not(tr), tr > :not(th):not(td)')) messages.push('invalid table child ' + node.tagName);
        for (const node of root.querySelectorAll('a[href]')) {
            if (!visible(node) || node.closest('.richmedia')) continue;
            if (!node.matches('.button, .menu__link')) messages.push('inline link ' + node.textContent.trim());
        }
        return messages;
    });
    for (const issue of issues) fail(where, issue);
}

async function checkNativeBorders(page, where) {
    const differences = await page.locator('#install a.button, [data-section-nav] a.menu__link').evaluateAll(controls => {
        return controls.flatMap(control => {
            const reference = control.cloneNode(false);
            document.body.append(reference);
            const actual = getComputedStyle(control);
            const native = getComputedStyle(reference);
            const mismatch = ['Top', 'Right', 'Bottom', 'Left'].some(side =>
                actual['border' + side + 'Width'] !== native['border' + side + 'Width']
                || (native['border' + side + 'Width'] !== '0px' && actual['border' + side] !== native['border' + side]));
            reference.remove();
            return mismatch ? [control.textContent.trim()] : [];
        });
    });
    check(where, !differences.length, 'borders differ from the Hydro theme: ' + differences.join(', '));
}

async function onsiteContestPicker(browser, base) {
    const where = 'Onsite contest selection';
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    context.setDefaultTimeout(5000);
    try {
        const page = await open(context, base, '/manage/xcpcio-onsite', where);
        await page.getByRole('button', { name: '导入名单' }).click();
        const dialog = page.getByRole('dialog');
        const formal = dialog.getByRole('checkbox', { name: '2026 校赛正式赛' });
        const warmup = dialog.getByRole('checkbox', { name: '2026 校赛热身赛' });
        const preview = dialog.getByRole('button', { name: '预览导入' });
        const confirm = dialog.getByRole('button', { name: '确认导入' });
        const choose = dialog.getByText('选择比赛（可多选）', { exact: true });
        check(where, !await formal.isVisible(), 'contest list should start collapsed');
        await choose.click();
        await formal.check();
        await dialog.getByLabel('JSON 名单').fill(JSON.stringify([{ id: 'ui-onsite', name: 'ui-onsite' }]));
        await preview.click();
        await dialog.getByText('新建', { exact: true }).waitFor();
        check(where, await confirm.isEnabled(), 'valid preview did not enable import');
        await warmup.press('Space');
        check(where, !await confirm.isEnabled(), 'changing contests did not invalidate the preview');
        const summary = dialog.getByText('已选 2 场比赛', { exact: true });
        await summary.click();
        check(where, !await warmup.isVisible(), 'contest list did not collapse');
        await summary.press('Enter');
        await warmup.waitFor();
        await preview.click();
        await dialog.getByText('新建', { exact: true }).waitFor();
        await confirm.click();
        await page.getByText('已导入 1 条名单').waitFor();
        const row = page.getByRole('row').filter({ hasText: 'ui-onsite' });
        await row.getByText('2026 校赛正式赛（正式）、2026 校赛热身赛（正式）').waitFor();

        await row.getByRole('button', { name: '修改' }).click();
        await choose.click();
        await warmup.check();
        await dialog.getByLabel('所选比赛参赛资格').selectOption('no');
        await dialog.getByRole('button', { name: '保存' }).click();
        await row.getByText('2026 校赛正式赛（正式）、2026 校赛热身赛（打星）').waitFor();
        await checkLayout(page, where);
    } catch (error) { fail(where, error.message); } finally { await context.close(); }
}

async function usersSelectAll(browser, base) {
    const where = 'Users select all';
    const context = await browser.newContext();
    context.setDefaultTimeout(5000);
    try {
        const page = await open(context, base, '/manage/xcpcio-users', where);
        const all = page.getByRole('checkbox', { name: '选择本页全部', exact: true });
        const table = page.locator('table').filter({ has: all });
        const boxes = table.locator('tbody input[type=checkbox]:enabled');
        const selected = table.locator('tbody input[type=checkbox]:checked');
        const remove = (count, kind = '个用户') => page.getByRole('button', { name: count ? `删除 ${count} ${kind}` : '删除', exact: true });
        await all.waitFor();
        const firstPage = await boxes.count();
        await all.click();
        const picked = await selected.count();
        check(where, firstPage > 1 && picked === firstPage, `selected ${picked} of ${firstPage} eligible users`);
        check(where, !await table.locator('tbody input:disabled:checked').count(), 'selected a protected account');
        check(where, await remove(firstPage).isEnabled(), 'batch action shows the wrong count');
        await boxes.first().uncheck();
        check(where, await all.evaluate(box => box.indeterminate), 'one unchecked row did not make the header mixed');
        await all.press('Space');
        check(where, await selected.count() === firstPage, 'keyboard selection from mixed state missed rows');

        await page.getByRole('button', { name: '下一页' }).click();
        await page.getByText(/第 2 \/ 2 页/).waitFor();
        check(where, !await selected.count(), 'select all changed a later page');
        const secondPage = await boxes.count();
        await all.click();
        check(where, await remove(firstPage + secondPage).isEnabled(), 'selecting page two lost the first page selection');
        await all.click();
        check(where, !await selected.count() && await remove(firstPage).isEnabled(), 'clearing page two changed selections from page one');
        await page.getByRole('button', { name: '上一页' }).click();
        await page.getByText(/第 1 \/ 2 页/).waitFor();
        await all.click();
        check(where, !await selected.count() && !await remove(0).isEnabled(), 'clearing page one left users selected');

        const search = page.getByRole('searchbox', { name: '搜索', exact: true });
        await search.fill('organizer');
        await page.getByText(/共 1 个用户/).waitFor();
        check(where, !await all.isEnabled(), 'header is enabled when only a protected account matches');
        await search.fill('player1');
        await page.getByRole('checkbox', { name: '选择 player10', exact: true }).waitFor();
        const filtered = await boxes.count();
        await all.click();
        check(where, filtered > 1 && filtered < firstPage && await remove(filtered).isEnabled(), 'filtered select all missed or added users');
        await page.getByRole('tab', { name: '队伍', exact: true }).click();
        await page.getByText(/共 \d+ 支队伍/).waitFor();
        check(where, !await selected.count() && !await remove(0).isEnabled(), 'user selection carried over to teams');
        const teams = await boxes.count();
        await all.click();
        check(where, teams > 1 && await selected.count() === teams && await remove(teams, '支队伍').isEnabled(), 'selecting all teams missed rows');
    } catch (error) { fail(where, error.message); } finally { await context.close(); }
}

// Exercise each static category in its actual page, including shared panels and browser history.
async function workspaceNavigation(browser, base) {
    const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
    try {
        await context.addInitScript(function hydroSmoothScrollNavigation() {
            document.addEventListener('DOMContentLoaded', () => {
                document.body.addEventListener('click', event => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    const href = event.target.closest('a')?.getAttribute('href');
                    if (!/^#[^ ]+$/.test(href) || !document.getElementById(href.slice(1))) return;
                    history.pushState({}, document.title, location.pathname + href);
                    event.preventDefault();
                });
            });
        });
        for (const route of ['submit-client', 'overview', 'monitor', 'presence', 'results', 'resolver', 'xcpcio-settings', 'live']) {
            const page = await open(context, base, contest + '/' + route + '?theme=dark', route);
            const pageUrl = page.url();
            const timeOrigin = await page.evaluate(() => performance.timeOrigin);
            const menu = page.locator('nav[data-section-nav]');
            const entries = menu.locator('a[href^="#"]');
            const hashes = await entries.evaluateAll(links => links.map(link => link.hash));
            check(route, hashes.length > 1, 'missing category navigation');
            if (route === 'resolver') {
                // The preview may be ready while hidden. Exercise every shortcut with valid data.
                await page.locator('[name=freezeMode]').selectOption('custom');
                await page.locator('[name=freezeMinutes]').fill('60');
                for (const [section, label] of [['contest', '前往滚榜预览'], ['display', '预览当前设置'], ['playback', '预览当前设置'], ['awards', '预览当前设置'], ['team-photos', '预览当前设置']]) {
                    await menu.locator('a[href="#' + section + '"]').click();
                    const shortcut = page.getByRole('link', { name: label, exact: true });
                    await shortcut.waitFor({ state: 'visible', timeout: 3000 });
                    if (section === 'display') await shortcut.press('Enter');
                    else await shortcut.click();
                    await page.locator('#preview-screen').waitFor({ state: 'visible', timeout: 3000 });
                    await menu.locator('a[href="#preview"][aria-current="page"]').waitFor({ timeout: 3000 });
                    check(label, page.url() === pageUrl + '#preview', 'preview lost the page query or hash');
                    check(label, await page.evaluate(() => performance.timeOrigin) === timeOrigin, 'preview reloaded the page');
                    await page.goBack();
                    await shortcut.waitFor({ state: 'visible', timeout: 3000 });
                    await page.goForward();
                    await page.locator('#preview-screen').waitFor({ state: 'visible', timeout: 3000 });
                }
                // A scrolled preview used to put several categories behind Hydro's fixed top bar.
                await page.setViewportSize({ width: 1280, height: 720 });
                await page.locator('#preview').evaluate(node => node.scrollIntoView({ block: 'start' }));
                const unavailable = await entries.evaluateAll(links => links.filter(link => {
                    const box = link.getBoundingClientRect();
                    return box.top < 45 || !link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
                }).map(link => link.textContent));
                check(route, !unavailable.length, 'unreachable after preview scroll: ' + unavailable.join(', '));
                await menu.locator('a[href="#display"]').click();
                await page.locator('#display').waitFor();
                await page.setViewportSize({ width: 375, height: 812 });
            }
            for (const [index, hash] of hashes.entries()) {
                const item = menu.locator(`a[href="${hash}"]`);
                if (index === 1 && route !== 'submit-client') await item.press('Enter');
                else await item.click();
                await menu.locator(`[href="${hash}"][aria-current="page"]`).waitFor({ timeout: 3000 });
                check(route + hash, page.url() === pageUrl + hash, 'category navigation changed the page URL or query');
                check(route + hash, await page.evaluate(() => performance.timeOrigin) === timeOrigin, 'category navigation reloaded the page');
                const categories = await page.locator('[data-section-view]:visible').evaluateAll(nodes => nodes.map(n => n.dataset.sectionView));
                check(route + hash, categories.length > 0 && categories.every(key => '#' + key === hash), 'wrong category visible');
                await checkWorkspaceControls(page, route + hash);
                await checkLayout(page, route + hash);
            }
            await page.goBack();
            await menu.locator(`[href="${hashes.at(-2)}"][aria-current="page"]`).waitFor();
            await page.goForward();
            await menu.locator(`[href="${hashes.at(-1)}"][aria-current="page"]`).waitFor();
            await page.close();
        }
        const tools = [
            'jury#holds', 'jury#verdicts', 'jury#log', 'clarification-desk#announcements', 'clarification-desk#settings',
            'screens#screen-message', 'perspective', 'balloons', 'live/capture', 'live/capture#tests',
            'reactions', 'reactions/manage#public', 'reactions/manage#queue', 'reactions/manage/layouts',
        ];
        const domains = ['users', 'judges', 'onsite', 'logos', 'printers'];
        for (const path of [...tools.map(route => contest + '/' + route), ...domains.map(name => '/manage/xcpcio-' + name)]) {
            const page = await open(context, base, path, path);
            try {
                await page.locator(':is(.xcpcio-workspace,.xcpcio-manage) table:visible').first().waitFor({ timeout: 5000 });
                await checkWorkspaceControls(page, path);
                await checkLayout(page, path);
            } catch (err) { fail(path, err.message.split('\n')[0]); }
            await page.close();
        }
    } finally { await context.close(); }
}

async function sweep(browser, base) {
    const visit = async (url, width, height, theme, options) => {
        const where = `${url} @${width}${theme === 'dark' ? ' dark' : ''}`;
        const context = await browser.newContext({ viewport: { width, height } });
        try {
            const target = new URL(url, base);
            if (theme === 'dark') target.searchParams.set('theme', 'dark');
            const page = await open(context, base, target.pathname + target.search + target.hash, where);
            if (target.pathname.endsWith('/submit-client')) await checkNativeBorders(page, where);
            if (target.pathname.endsWith('/control')) {
                const key = target.hash || '#work';
                await page.locator('#control-nav a[aria-current="page"][href="' + key + '"]').waitFor();
                check(where, await page.locator('html').evaluate(e => e.classList.contains('theme--dark')) === (theme === 'dark'), 'wrong theme');
            }
            await page.waitForTimeout(1500);
            await checkLayout(page, where, options);
            await checkWorkspaceControls(page, where);
        } catch (error) { fail(where, error.message.split('\n')[0]); } finally { await context.close(); }
    };
    // Only read-only page checks can run together. Each visit has its own browser context.
    const pages = [];
    for (const url of themed) for (const [width, height] of [[375, 812], [1440, 900]]) for (const theme of ['light', 'dark']) pages.push([url, width, height, theme]);
    for (const url of plain) for (const [width, height] of [[375, 812], [1440, 900]]) pages.push([url, width, height, 'light']);
    const settings = await fetch(base + contest + '/screens');
    const match = /<script type="application\/json" id="screens-runtime">([^<]+)<\/script>/.exec(await settings.text());
    const { links } = JSON.parse(match[1]);
    for (const type of screens) pages.push([links[type], 1920, 1080, 'light', { tall: true }]);
    const jobs = Math.max(1, Math.min(4, Number.parseInt(process.env.UI_SWEEP_JOBS, 10) || 1));
    await Promise.all(Array.from({ length: jobs }, async () => {
        while (pages.length) await visit(...pages.shift());
    }));
}

async function directorNavigation(browser, base) {
    const path = contest + '/live/admin';
    for (const width of [390, 1440]) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        try {
            await context.route('**/live/api/admin/visualConfig', route => route.fulfill({
                json: { CONTEST_COLOR: '#345678', ADMIN_HIDE_MENU: ['Controls', 'Contest Info'] },
            }));
            const page = await open(context, base, path + '/capture?theme=dark', 'director navigation');
            const toolbar = page.locator('.MuiToolbar-root');
            await page.waitForFunction(() => {
                const bar = document.querySelector('.MuiAppBar-root');
                return bar && getComputedStyle(bar).backgroundColor === 'rgb(52, 86, 120)';
            }, null, { timeout: 5000 });
            for (const [name, destination] of [['配置', 'visualConfig'], ['画面控制', 'titles']]) {
                await toolbar.getByRole('button', { name: '侧边菜单' }).click();
                const drawer = page.getByRole('dialog');
                await drawer.waitFor();
                await checkLiveDocument(page, 'admin');
                await drawer.getByRole('button', { name, exact: true }).click();
                await page.waitForURL(base + path + '/' + destination);
                await drawer.waitFor({ state: 'hidden' });
            }
            await page.goBack();
            await toolbar.getByRole('button', { name: '切换语言' }).waitFor();
            check('director history', page.url() === base + path + '/visualConfig', 'wrong page after Back');
            await page.goForward();
            check('director history', page.url() === base + path + '/titles', 'wrong page after Forward');
            check('director theme', !await toolbar.locator('.button, .menu__link').count(), 'Hydro classes on native controls');
            await checkLayout(page, 'director navigation ' + width);
        } finally { await context.close(); }
    }
}

async function broadcastStyles(browser, base) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    try {
        const controls = await open(context, base, contest + '/live/admin/controls', 'broadcast controls');
        const output = await open(context, base, contest + '/live/preview?noStatus', 'broadcast overlay');
        for (const name of ['评测队列', '首解快报', '奖牌线追踪', '单题战况']) {
            const group = controls.getByRole('heading', { name: '显示 ' + name, exact: true });
            await group.getByRole('button', { name: '显示', exact: true }).click();
        }
        await output.getByRole('heading', { name: /奖牌线追踪/ }).waitFor();
        await output.getByRole('heading', { name: /单题战况/ }).waitFor();
        const headerStyle = (node) => {
            const css = getComputedStyle(node);
            return [css.fontFamily, css.fontSize, css.fontWeight, css.lineHeight].join(' ');
        };
        const original = await output.getByRole('heading', { name: '评测队列', exact: true }).evaluate(headerStyle);
        const medal = await output.getByRole('heading', { name: /奖牌线追踪/ }).evaluate(headerStyle);
        if (original !== medal) fail('broadcast overlay', 'medal line and original queue use different heading styles');
        const boxes = await output.locator('section[aria-label]').evaluateAll((items) => items.map((node) => {
            const r = node.getBoundingClientRect();
            return { left: r.left, right: r.right, bottom: r.bottom, height: node.clientHeight, scroll: node.scrollHeight };
        }).sort((a, b) => a.left - b.left));
        if (boxes.length !== 2 || boxes[0].right > boxes[1].left || boxes.some((r) => r.bottom > 1080 || r.scroll > r.height + 1)) {
            fail('broadcast overlay', 'broadcast graphics overlap or clip at 1920×1080');
        }
        await controls.getByRole('button', { name: '隐藏 单题战况' }).last().click();
        const problem = controls.getByRole('combobox', { name: '题目' });
        await problem.click();
        await controls.getByRole('option', { name: 'B', exact: true }).click();
        await output.getByRole('heading', { name: '单题战况 · B' }).waitFor();
        const api = base + contest + '/live/api/admin/';
        const change = async (path, data = {}) => {
            const response = await context.request.post(api + path, { data });
            if (!response.ok()) throw Error(path + ' returned ' + response.status());
        };
        const teams = await (await context.request.get(api + 'teamView/teams')).json();
        await change('teamView/SINGLE/show_with_settings', { teamId: teams[0].id, mediaTypes: [], showTimeLine: true });
        await output.waitForFunction(() => {
            const team = document.querySelector('.TeamViewContainer')?.getBoundingClientRect();
            const card = document.querySelector('section[aria-label="单题战况"]')?.getBoundingClientRect();
            return team?.height > 0 && card && team.bottom <= card.top + 1;
        });
        await output.locator('.TeamTrendGraph path[data-trend-rank]').waitFor({ state: 'attached' });
        await change('teamView/SINGLE/show_with_settings', { teamId: teams[0].id, mediaTypes: [], bottomBar: 'card' });
        await output.locator('.TeamInfoBanner').waitFor();
        await change('splitScreen/TOP_LEFT/show_with_settings', { teamId: teams[1].id, mediaTypes: [], bottomBar: 'card', showTimeLine: true });
        await output.waitForFunction(() => document.querySelectorAll('.TeamInfoBanner, .TeamTimeLine').length === 0);
        await change('splitScreen/hide');
        await output.locator('.TeamInfoBanner').waitFor();
        await change('teamView/hide');
        await output.locator('.TeamViewContainer').first().waitFor({ state: 'detached' });
        await change('teamPVP/PVP_TOP/show_with_settings', { teamId: teams[0].id, mediaTypes: [], bottomBar: 'timeline', showTimeLine: true });
        await change('teamPVP/PVP_BOTTOM/show_with_settings', { teamId: teams[1].id, mediaTypes: [], bottomBar: 'card', showTimeLine: true });
        // Both PVP views must be on screen before their missing bottom bars mean anything.
        await output.waitForFunction(() => [...document.querySelectorAll('.TeamViewContainer')]
            .filter((node) => node.getBoundingClientRect().height > 0).length === 2);
        check('broadcast overlay', await output.locator('.TeamInfoBanner, .TeamTimeLine, .TeamTrendGraph').count() === 0, 'PVP should not render bottom bar');
        await change('teamPVP/hide');
        // Exercise the Desktop commands against the same renderer that OBS loads.
        const panel = async () => (await context.request.get(api + 'workstation')).json();
        const slots = ['TOP_LEFT', 'TOP_RIGHT', 'BOTTOM_LEFT', 'BOTTOM_RIGHT'].map((position, i) =>
            ({ position, teamId: teams[i].id, mediaTypes: [], showTaskStatus: true }));
        await change('workstation/layout', { group: 'splitScreen', slots, revision: (await panel()).layoutRevision });
        await output.waitForFunction(() => [...document.querySelectorAll('.TeamViewContainer')]
            .filter((node) => node.getBoundingClientRect().height > 0).length === 4);
        const createText = async (part, text) => {
            const settings = { type: 'text', part, text, periodMs: 8000 };
            const { response: id } = await (await context.request.post(api + 'tickerMessage', { data: settings })).json();
            await change('tickerMessage/' + id + '/show?enableTicker=1');
            await output.getByText(text, { exact: true }).first().waitFor({timeout: 10000});
            return { id, settings };
        };
        const short = await createText('short', '现场直击');
        const long = await createText('long', '程序设计竞赛 · 第一比赛现场');
        const item = async (id) => (await panel()).presets.tickerMessage.find((row) => row.id === id);
        const a = await output.getByText(short.settings.text,{exact:true}).first().boundingBox();
        const b = await output.getByText(long.settings.text,{exact:true}).first().boundingBox();
        check('broadcast overlay', a.x < b.x && a.y > 810 && b.y > 810, 'short / long text out of order');
        await change('tickerMessage/'+short.id+'/edit', { revision:(await item(short.id)).revision, settings:{ ...short.settings,text:'正在直播' } });
        await output.getByText('正在直播',{exact:true}).first().waitFor({timeout:10000});
        await output.getByText(short.settings.text,{exact:true}).first().waitFor({state:'hidden',timeout:10000});
        if (process.env.HCB_UI_CAPTURE_DIR) {
            await output.waitForTimeout(650);
            await output.screenshot({path:path.join(process.env.HCB_UI_CAPTURE_DIR, 'live-quad-ticker.png')});
        }
        for (const {id} of [short,long]) {
            await change('tickerMessage/'+id+'/delete',{revision:(await item(id)).revision});
            if (id === short.id) {
                await output.getByText('正在直播',{exact:true}).first().waitFor({state:'hidden',timeout:10000});
                await output.getByText(long.settings.text,{exact:true}).first().waitFor({timeout:10000});
            }
        }
        await change('ticker/hide');
        await change('workstation/layout',{ group:'splitScreen', slots:[], revision:(await panel()).layoutRevision });
        console.log('OK ICPC Live four views and live left / right text, edit and selective removal');
        await controls.getByRole('heading', { name: '隐藏 单题战况', exact: true }).getByRole('button', { name: '隐藏', exact: true }).click();
        await output.getByRole('region', { name: '单题战况' }).waitFor({ state: 'hidden' });
        await change('statistics/show');
        const stats = await (await context.request.get(base + contest + '/live/api/overlay/statistics')).json();
        const code = Object.keys(stats.verdictCounts).find((key) => !['PENDING', 'FROZEN'].includes(key));
        if (!code) throw Error('expected judged submissions in the statistics fixture');
        await output.getByText(code + ' ' + stats.verdictCounts[code], { exact: true }).first().waitFor();
        await change('statistics/hide');
        await change('overview/show');
        const overview = await (await context.request.get(base + contest + '/live/api/overlay/overview')).json();
        const judged = overview.verdicts?.find((v) => v.count > 0 && v.code);
        if (!judged) throw Error('the public overview has no detailed verdict for the judged fixture');
        await output.getByText(judged.code, { exact: true }).and(output.locator('[title]')).first().waitFor();
        await change('overview/hide');
    } finally { await context.close(); }
}

async function liveClockFit(browser, base) {
    const where = 'OBS full-screen clock';
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const clockApi = base + contest + '/live/api/admin/fullScreenClock';
    const initial = await (await context.request.get(clockApi)).json();
    try {
        const settings = await open(context, base, contest + '/live#obs', where);
        const outputUrl = new URL(await settings.locator('#overlay-link').inputValue());
        outputUrl.searchParams.set('onlyWidgets', 'fullScreenClock');
        const show = (clockType) => context.request.post(clockApi + '/show_with_settings', {
            data: { clockType, timeZone: 'UTC', showSeconds: true }, failOnStatusCode: true,
        });
        await show('global');
        const output = await open(context, base, outputUrl.pathname + outputUrl.search, where);
        const fits = async (label) => {
            await label.waitFor({ timeout: 5000 });
            return label.evaluate(node => {
                const text = node.getBoundingClientRect(), clip = node.parentElement.getBoundingClientRect();
                return text.width > 0 && text.left >= clip.left - 1 && text.right <= clip.right + 1;
            });
        };
        check(where, await fits(output.getByText(/^\d{2}:\d{2}:\d{2}$/, { exact: true })), 'time-of-day digits overflow their widget');
        const start = Date.now() + 138 * 60 * 60 * 1000;
        await output.routeWebSocket(/\/contestInfo$/, socket => {
            socket.connectToServer().onMessage(message => {
                const info = JSON.parse(String(message));
                socket.send(JSON.stringify({ ...info, status: { type: 'before', scheduledStartAtUnixMs: start } }));
            });
        });
        await show('countdown');
        await output.reload();
        const countdown = output.getByText(/^-\d{3}:\d{2}:\d{2}$/, { exact: true });
        check(where, await fits(countdown), 'multi-day countdown digits overflow their widget');
        await output.setViewportSize({ width: 390, height: 844 });
        check(where, await fits(countdown), 'multi-day countdown is clipped at a narrow viewport');
    } catch (error) { fail(where, error.message); } finally {
        await context.request.post(initial.shown ? clockApi + '/show_with_settings' : clockApi, { data: initial.settings });
        if (!initial.shown) await context.request.post(clockApi + '/hide');
        await context.close();
    }
}

async function resolverOpeningPng(browser, base) {
    const where = 'Resolver opening image';
    const context = await browser.newContext();
    context.setDefaultTimeout(10000);
    await context.addInitScript(() => {
        const drawImage = CanvasRenderingContext2D.prototype.drawImage;
        window.openingPaint = {};
        CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
            if (['preview-screen', 'screen'].includes(this.canvas.id) && image.src?.includes('/resolver/opening/')) {
                window.openingPaint[this.canvas.id] = new URL(image.src).pathname;
            }
            return drawImage.call(this, image, ...args);
        };
    });
    try {
        const page = await open(context, base, contest + '/resolver#contest', where);
        await page.getByLabel('封榜', { exact: true }).selectOption('custom');
        await page.getByLabel('比赛最后多少分钟封榜').fill('60');
        await page.getByRole('link', { name: '画面设置' }).click();
        const opening = page.locator('#opening-file');
        const status = page.locator('#opening-status');
        const makeImage = (type, transparent) => page.evaluate(({ type, transparent }) => {
            const canvas = document.createElement('canvas');
            canvas.width = 1600;
            canvas.height = 1000;
            const ctx = canvas.getContext('2d');
            const pixels = ctx.createImageData(canvas.width, canvas.height);
            let seed = 123456789;
            for (let i = 0; i < pixels.data.length; i += 4) {
                seed ^= seed << 13;
                seed ^= seed >>> 17;
                seed ^= seed << 5;
                pixels.data[i] = seed & 255;
                pixels.data[i + 1] = (seed >>> 8) & 255;
                pixels.data[i + 2] = (seed >>> 16) & 255;
                pixels.data[i + 3] = !transparent || (i / 4) % canvas.width >= 400 ? 255 : 0;
            }
            ctx.putImageData(pixels, 0, 0);
            return canvas.toDataURL(type).split(',')[1];
        }, { type, transparent });
        const upload = async (type, transparent) => {
            const bytes = Buffer.from(await makeImage(type, transparent), 'base64');
            const saved = page.waitForResponse((res) => new URL(res.url()).pathname === contest + '/resolver/opening'
                && res.request().method() === 'POST', { timeout: 15000 });
            await opening.setInputFiles({ name: type === 'image/png' ? 'cover.png' : 'cover.jpg', mimeType: type, buffer: bytes });
            const response = await saved;
            if (!response.ok()) throw new Error(await response.text());
            await status.getByText('开场照片已更新', { exact: true }).waitFor();
            const { url } = await response.json();
            const file = await context.request.get(new URL(url, base).href);
            check(where, file.ok() && file.headers()['content-type'] === 'image/png' && url.endsWith('.png'),
                `${type} upload did not produce a PNG`);
            check(where, (await file.body()).length <= 1024 ** 2, 'opening exceeds its 1 MiB limit');
            if (transparent) {
                const alpha = await page.locator('#opening-thumb').evaluate(async image => {
                    await image.decode();
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(image, 0, 0);
                    return ctx.getImageData(0, 0, 1, 1).data[3];
                });
                check(where, alpha === 0, 'opening thumbnail lost its alpha channel');
            }
            return url;
        };
        await upload('image/jpeg', false);
        await upload('image/png', false);
        const url = await upload('image/png', true);
        await page.getByLabel('起始画面').selectOption('splash');
        await page.getByRole('link', { name: '预览当前设置' }).click();
        await page.waitForFunction((path) => window.openingPaint['preview-screen'] === path, url);
        await page.getByRole('button', { name: '开始正式滚榜' }).click();
        await page.waitForURL((url) => url.pathname.startsWith(contest + '/resolver/sessions/'));
        await page.waitForFunction((path) => window.openingPaint.screen === path, url);
        check(where, await page.evaluate(() => window.ICPCResolver.game.contest.banner) === url, 'session lost its selected opening');
    } catch (error) { fail(where, error.message); } finally {
        await context.request.post(base + contest + '/resolver/opening', { data: {} });
        await context.close();
    }
}

// The settings and specialist workspaces share one contest and the same save endpoints.
async function configuration(context, base) {
    const where = 'control';
    const control = await open(context, base, `${contest}/control?phase=sealed#awards`, where);
    const category = (label) => control.getByRole('navigation', { name: '比赛配置分类' }).getByRole('link', { name: label });
    const controlUrl = base + contest + '/control';
    const tie = control.getByRole('checkbox', { name: '并列同奖', exact: true });
    const setTies = (medalSameScore, podiumTie) => context.request.post(controlUrl, {
        data: { operation: 'board', payload: JSON.stringify({ medalSameScore, podiumTie }) }, failOnStatusCode: true,
    });
    const { board: initial } = await (await context.request.get(controlUrl + '/data')).json();
    let writes = 0;
    const trackWrite = req => { if (req.method() === 'POST' && req.url().split('?')[0] === controlUrl) writes++; };
    control.on('request', trackWrite);
    for (const medalsShared of [true, false]) {
        await setTies(medalsShared, medalsShared ? 'lastAccept' : 'shared');
        await control.reload();
        await tie.waitFor();
        check(where, await tie.evaluate(box => box.indeterminate), 'different medal and trophy rules should show a mixed checkbox');
        const description = await control.locator('#control-award-ties').innerText();
        check(where, description.includes(medalsShared ? '奖牌并列同奖' : '奖杯并列同奖'), 'mixed award description shows the wrong shared award');
    }
    check(where, writes === 0, 'opening the quick settings wrote a mixed tie policy');
    for (const shared of [true, false]) {
        const loaded = control.waitForResponse(r => r.url().split('?')[0] === controlUrl + '/data');
        await tie.click();
        const { board } = await (await loaded).json();
        await control.locator('#manage-root:not([inert])').waitFor();
        check(where, board.medalSameScore === shared && board.podiumTie === (shared ? 'shared' : 'lastAccept'), 'quick toggle did not persist both award tie rules');
        check(where, await tie.isChecked() === shared && !(await tie.evaluate(box => box.indeterminate)), 'saved award tie rules still show a mixed or incorrect checkbox');
    }
    check(where, writes === 2, 'each tie change should save both rules in one request');
    control.off('request', trackWrite);
    const gold = control.getByLabel('金牌数量', { exact: true });
    const silver = control.getByLabel('银牌数量', { exact: true });
    const goldValue = await gold.inputValue();
    for (const value of [goldValue === '2' ? '3' : '2', goldValue]) {
        const saved = control.waitForResponse(r => r.url().split('?')[0] === controlUrl + '/data');
        await gold.fill(value);
        await gold.press('Tab');
        await saved;
        await control.locator('#manage-root:not([inert])').waitFor();
        check(where, await silver.evaluate(el => el === document.activeElement), 'auto-save lost the next medal field');
    }
    await setTies(initial.medalSameScore, initial.podiumTie);
    await category('公开与访问').click();
    for (const [title, label] of [['榜单与接口', '访问地址与最终结果'], ['画面与视频', '视频公开与下载权限']]) {
        const group = control.locator('section').filter({ has: control.getByRole('heading', { name: title }) });
        await group.locator('.section__footer').getByRole('link', { name: label, exact: true }).and(control.locator('a.button')).waitFor();
    }
    const help = control.getByRole('button', { name: '公开选手屏幕帮助' });
    await help.hover();
    await control.getByRole('tooltip').waitFor();
    await control.emulateMedia({ reducedMotion: 'reduce' });
    check(where, await control.getByRole('tooltip').evaluate(node => getComputedStyle(node).animationName) === 'none', 'help animates with reduced motion');
    check(where, await control.locator('#manage-root').evaluate(node => getComputedStyle(node).animationName) === 'none', 'category animates with reduced motion');
    await control.emulateMedia({ reducedMotion: null });
    await category('公开与访问').hover();
    await control.getByRole('tooltip').waitFor({ state: 'hidden' });
    await help.focus();
    await control.getByRole('tooltip').waitFor();
    await help.press('Escape');
    await control.getByRole('tooltip').waitFor({ state: 'hidden' });
    await category('现场服务').click();
    const venueUrl = control.url();
    await control.getByRole('link', { name: '气球颜色与小票分单' }).click();
    const balloonEditor = control.frameLocator('.hcb-settings-panel iframe');
    await balloonEditor.getByRole('button', { name: '从 Hydro 气球颜色导入' }).waitFor();
    check(where, (await balloonEditor.getByRole('tab', { name: '设置' }).getAttribute('aria-selected')) === 'true', 'balloon settings tab not selected');
    await control.getByRole('button', { name: '返回原页' }).click();
    check(where, control.url() === venueUrl, 'advanced settings left the venue page');
    await category('录制与存储').click();
    const bandwidth = control.getByLabel('上行 / Mbps', { exact: true });
    const previous = await bandwidth.inputValue();
    await bandwidth.fill('80');
    await control.getByRole('button', { name: '保存录制设置' }).click();
    await control.getByText('录制设置已保存', { exact: true }).waitFor();
    const captureSettings = await context.newPage();
    await captureSettings.goto(base + contest + '/live/capture#settings');
    const persisted = captureSettings.getByLabel('上行 / Mbps', { exact: true });
    check(where, await persisted.inputValue() === '80', 'recording settings differ between configuration and capture');
    await captureSettings.close();
    await bandwidth.fill(previous);
    await control.getByRole('button', { name: '保存录制设置' }).click();
    await category('直播与录制').click();
    const mediaUrl = control.url();
    await control.getByRole('link', { name: '渲染队列' }).click();
    const queue = control.frameLocator('.hcb-settings-panel iframe');
    await queue.getByText('队列状态', { exact: true }).first().waitFor();
    check(where, !await queue.getByRole('button', { name: '创建连接' }).count(), 'standalone render connection must be retired');
    await control.getByRole('button', { name: '返回原页' }).click();
    check(where, control.url() === mediaUrl, 'queue left the media page');
    await category('赛制与计分').click();
    await control.getByRole('radiogroup', { name: '赛制', exact: true }).getByRole('radio', { name: 'CCPC', exact: true }).click();
    await control.getByRole('button', { name: '改用', exact: true }).click();
    await control.getByRole('status').filter({ hasText: '已改用 CCPC 赛制' }).waitFor();
    const rule = control.getByRole('combobox', { name: '同分规则', exact: true });
    const fold = control.getByRole('button', { name: '收起「赛制与同分规则」', exact: true });
    await fold.click();
    check(where, !await rule.isVisible(), 'collapsed rule group is still visible');
    await control.getByRole('button', { name: '展开「赛制与同分规则」', exact: true }).press('Enter');
    check(where, await rule.isVisible() && await rule.inputValue() === 'ccpc', 'the rule was lost when the group was reopened');
    check(where, await control.getByLabel('封榜前隐藏题号').isChecked(), 'the CCPC board is off');
    control.on('request', trackWrite);
    const beforeInvalid = writes;
    const threshold = control.getByLabel('过题达到');
    await threshold.fill('');
    await threshold.press('Tab');
    await control.locator('#control-status').filter({ hasText: '「过题达到」未保存' }).waitFor();
    check(where, writes === beforeInvalid && await threshold.isEditable() && !await control.locator('#control-retry').isVisible(),
        'an empty threshold was posted as zero or locked the form');
    control.off('request', trackWrite);
    await threshold.fill('5');
    await threshold.press('Tab');
    await control.getByRole('status').filter({ hasText: '已保存' }).waitFor();
    const hidden = await (await context.request.get(`${base}${contest}/xcpcio-public?json=true&running=1`)).json();
    check(where, JSON.stringify(hidden.contest.problem_id) === JSON.stringify(['A', 'C', '']) && hidden.hiddenFrom === 2, 'the board shows hidden labels');
    await control.getByRole('button', { name: '解除封榜' }).click();
    await control.getByRole('button', { name: '解除封榜', exact: true }).last().click();
    await control.getByRole('status').filter({ hasText: '已解除封榜' }).waitFor();
    await checkLayout(control, where);
    // Simulate a running contest without changing dispatch policy for later checks.
    await control.route('**/control/data*', async route => {
        const response = await route.fetch();
        const json = await response.json();
        json.services.current.features.balloons = true;
        json.balloons = { ...json.balloons, enabled: true, afterFreeze: 'stop' };
        await route.fulfill({ response, json });
    });
    await control.goto(controlUrl);
    await control.getByRole('button', { name: '赛中检查', exact: true }).click();
    await control.locator('.control-probe').filter({ hasText: '气球配送' }).filter({ hasText: '封榜即停发（含积压）' }).waitFor();
}

async function interactions(browser, base) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['camera', 'microphone'] });
    let where = 'capture';
    try {
        // A CC phone is paired on the contestant's machine, never by sharing a reusable link.
        const rear = await context.newPage();
        await rear.route('**/live/capture/data*', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), devices: [
                { id: 'phone', rear: true, name: '后置机位', seat: '', teamUid: null, streams: ['webcam'], online: true },
            ] } });
        });
        await rear.goto(base + contest + '/live/capture');
        await rear.getByText('仅监看，在 CC 中配对').waitFor({ timeout: 7000 });
        check(where, !(await rear.locator('tbody .col-check input, tbody .col-actions button').count()), 'CC phone has generic device controls');
        check(where, await rear.getByRole('button', { name: '导出链接' }).isDisabled(), 'phone pairing must not be exported');
        await rear.close();
        // 画面采集: enable, add devices by seat and one in another zone, filter by seat prefix.
        const manage = await open(context, base, `${contest}/live/capture`, where);
        await manage.waitForTimeout(1000);
        if ((await manage.locator('.capture-switch button').innerText()) === '启用') await manage.locator('.capture-switch button').click();
        await manage.getByRole('button', { name: '按座位添加' }).click();
        await manage.waitForTimeout(800);
        await manage.getByRole('button', { name: '添加', exact: true }).click();
        await manage.locator('dialog[open] input').first().fill('Z9-01');
        await manage.locator('dialog[open] button[type=submit]').click();
        await manage.waitForTimeout(800);
        await manage.getByLabel('按座位前缀筛选').fill('z9');
        const seats = await manage.getByRole('table', { name: '采集设备列表' }).locator('tbody tr td:nth-child(2)').allInnerTexts();
        check(where, seats.length === 1 && seats[0].startsWith('Z9-01'), `seat prefix z9 shows ${JSON.stringify(seats)}`);
        await manage.locator('thead input[type=checkbox]').check();
        check(where, (await manage.getByRole('button', { name: /^删除/ }).innerText()) === '删除 1 台', 'select all does not stay within the filter');
        await manage.getByRole('button', { name: /^删除/ }).click();
        await manage.locator('dialog[open] button[type=submit]').click();
        await manage.waitForTimeout(800);
        await manage.getByLabel('按座位前缀筛选').fill('');
        check(where, (await manage.getByRole('table', { name: '采集设备列表' }).locator('tbody tr').count()) >= 2, 'deleting the filtered device removed others');
        // Settings save as they change.
        await manage.locator('summary', { hasText: '采集设置' }).click();
        const webcam = manage.getByLabel('采集摄像头', { exact: true });
        if (!await webcam.isChecked()) {
            await Promise.all([manage.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/live/capture') && r.ok()), webcam.check()]);
        }
        const audio = manage.locator('label.checkbox', { hasText: '摄像头采集声音' }).locator('input');
        const before = await audio.isChecked();
        await audio.click();
        await manage.waitForTimeout(1200);
        await manage.reload();
        await manage.waitForTimeout(1000);
        await manage.locator('summary', { hasText: '采集设置' }).click();
        check(where, (await manage.locator('label.checkbox', { hasText: '摄像头采集声音' }).locator('input').isChecked()) !== before, 'capture setting did not save');
        // The director console's capture page is open before the contestant connects: the device
        // must appear there by push (its fallback poll is slower than the wait below).
        const director = await open(context, base, `${contest}/live/admin/capture`, 'director capture');
        await director.waitForTimeout(1500);
        // A contestant records; the manager previews it from the table.
        where = 'capture device';
        const device = await open(context, base, `${contest}/live-capture/me?as=1`, where);
        // The page starts capturing once Hydro sends the settings; press start if it waits for a click.
        const recording = device.locator('#recording');
        await recording.waitFor({ state: 'visible', timeout: 10000 }).catch(async () => {
            if (await device.locator('#start').isVisible() && await device.locator('#start').isEnabled()) await device.locator('#start').click();
            await recording.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
        });
        check(where, await recording.isVisible(), `not recording (status: ${await device.locator('#status').innerText()})`);
        where = 'director capture';
        const onAir = await director.getByRole('button', { name: '上屏' }).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
        check(where, onAir && await director.getByText('在线', { exact: true }).first().isVisible(), 'the new device did not appear without reloading');
        where = 'capture preview';
        await manage.bringToFront();
        const row = manage.getByRole('table', { name: '采集设备列表' }).locator('tbody tr', { has: manage.locator('.manage-tag--ok') }).first();
        await manage.reload();
        await row.waitFor({ timeout: 10000 });
        check(where, !(await manage.locator('.capture-grid,video').count()), 'Web configuration must not display live images');
        check(where, (await manage.getByRole('button', { name: '开始轮巡' }).count())===0, 'patrol is Desktop only');
        const screen = await context.newPage();
        try {
            await streamFixture(screen,base+contest);
            if (relayTest) await verifyFanout(relayTest, context, base + contest, screen);
        } finally { await screen.close(); }
        const contestantPage = await open(context, base, contest + '/problems?as=1', 'contestant heartbeat');
        const captureState = async () => {
            const r = await context.request.get(base + contest + '/live/api/admin/capture');
            const info = await r.json();
            const seat = info.devices.find((d) => d.teamId === '1');
            return !seat?.online ? 'disconnected' : seat.streams.includes('screen') ? 'recording' : 'connected';
        };
        if (!relayTest) {
            check('direct', await device.locator('#record-test').isHidden(), 'self-recording requires Relay');
            const denied = await context.request.post(base + contest + '/live/capture/tests', { data: { operation: 'start', payload: '{}' } });
            check('direct', denied.status() === 409, 'trial recording must be refused without Relay');
        } else {
            await recordingWorkflow(manage, device, context, base, contest);
            const stats = await relayTest.status();
            check('relay', stats.uploaded > 0, 'no media reached relay disk');
            console.log('Relay received', stats.uploaded, 'bytes');
            if (process.env.UI_SMOKE === 'recording') await verifyMonitorOnly(context, base + contest);
        }
        if (process.env.UI_SMOKE === 'recording') return;
        await captureContinuity(device, contestantPage, captureState);
        // Screens save themselves.
        where = 'screens';
        const screensPage = await open(context, base, `${contest}/screens#screen-message`, where);
        await screensPage.waitForTimeout(800);
        const text = `smoke ${Date.now()}`;
        await screensPage.locator('#screen-card-message textarea').fill(text);
        await screensPage.waitForTimeout(1800);
        await screensPage.reload();
        await screensPage.waitForTimeout(800);
        check(where, (await screensPage.locator('#screen-card-message textarea').inputValue()) === text, 'message text did not save');
        const { links: screenLinks } = await screensPage.locator('#screens-runtime').evaluate(node => JSON.parse(node.textContent));
        // Resolver: a custom freeze point previews; the minutes field follows the menu.
        where = 'resolver';
        const resolver = await open(context, base, `${contest}/resolver`, where);
        await resolver.waitForTimeout(1200);
        await resolver.selectOption('[name=freezeMode]', 'custom');
        await resolver.fill('[name=freezeMinutes]', '60');
        await resolver.waitForTimeout(3000);
        await resolver.getByRole('link', { name: '前往滚榜预览' }).click();
        await resolver.locator('#preview-screen').waitFor({ state: 'visible', timeout: 3000 });
        check(where, (await resolver.locator('#preview-status').innerText()) === '预览已更新', 'preview did not update');
        check(where, await resolver.locator('#start-btn').isEnabled(), 'start button stays disabled');
        await resolver.getByRole('link', { name: '播放设置' }).click();
        check(where, await resolver.locator('#autoplay-fields').isHidden(), 'autoplay options shown without autoplay');
        // Users are searched as typed.
        where = 'users';
        const users = await open(context, base, '/manage/xcpcio-users', where);
        await users.waitForTimeout(1000);
        const all = await users.locator('tbody tr').count();
        await users.getByLabel('搜索', { exact: true }).fill('player1');
        await users.waitForTimeout(1200);
        const found = await users.locator('tbody tr').count();
        check(where, found > 0 && found < all, `search shows ${found} of ${all}`);
        // 座位与 IP: a contest's seats with its no-login links; the duplicate filter narrows the list.
        where = 'seats';
        const seatPage = await open(context, base, '/manage/xcpcio-users#seats', where);
        await seatPage.waitForTimeout(1000);
        check(where, (await seatPage.locator('.manage-seats tbody tr').count()) > 1, 'the site-wide seat list is empty');
        const scope = seatPage.getByLabel('范围');
        await scope.selectOption({ index: 1 });
        await seatPage.waitForTimeout(1000);
        const kinds = await seatPage.getByRole('region', { name: '免登录链接' }).locator('tbody tr td:first-child').allTextContents();
        await checkWorkspaceControls(seatPage, where + ' contest links');
        for (const label of ['大屏', '大屏设备', '滚榜队伍照片', '气球台', '直播 overlay', '画面采集设备']) {
            check(where, kinds.includes(label), 'missing link kind ' + label);
        }
        await seatPage.locator('.manage-filters button', { hasText: '重复座位' }).click();
        await seatPage.waitForTimeout(800);
        const duplicates = await seatPage.locator('.manage-seats tbody .seat-cell.is-duplicate').count();
        check(where, duplicates === await seatPage.locator('.manage-seats tbody tr').count() && duplicates > 1, `duplicate filter shows ${duplicates}`);
        await seatPage.getByRole('button', { name: '恢复' }).click();
        const listed = await seatPage.getByRole('dialog').locator('table').getByRole('radio').first().waitFor({ timeout: 3000 }).then(() => true, () => false);
        check(where, listed, 'the restore dialog lists no backups');
        await seatPage.keyboard.press('Escape');
        await checkLayout(seatPage, where);
        // 指定队伍 still needs a board so the award belongs to one ceremony.
        where = 'special awards';
        const awardBoard = await open(context, base, `${contest}/xcpcio-public`, where);
        check(where, await awardBoard.locator('#xp-special').isHidden(), 'an award is displayed before it has been configured');
        const settingsPage = await open(context, base, `${contest}/xcpcio-settings`, where);
        await settingsPage.waitForTimeout(800);
        const settingsNav = settingsPage.getByRole('navigation', { name: '榜单配置分类' });
        await settingsNav.getByRole('link', { name: '特别奖', exact: true }).click();
        await settingsPage.getByRole('button', { name: '＋ 添加特别奖' }).click();
        const special = settingsPage.locator('.xp-special-card').last();
        await settingsNav.getByRole('link', { name: '各榜奖项' }).click();
        await settingsPage.getByRole('button', { name: '保存设置', exact: true }).click();
        await special.getByLabel('特别奖名称').waitFor();
        check(where, (await settingsNav.getByRole('link', { name: '特别奖', exact: true }).getAttribute('aria-current')) === 'page',
            'constraint validation did not return to the unfinished award');
        check(where, await special.getByLabel('榜单').isVisible(), 'a rank award shows no board');
        await special.getByLabel('获奖方式').selectOption('manual');
        check(where, await special.getByLabel('添加获奖队伍').isVisible() && await special.getByLabel('榜单').isVisible()
            && await special.getByLabel('名次', { exact: true }).isHidden(), 'manual awards require both a board and a team picker, with no rank');
        await special.getByLabel('获奖方式').selectOption('lastAccept');
        await special.getByLabel('特别奖名称').fill('顽强拼搏奖');
        await settingsPage.getByRole('button', { name: '保存设置', exact: true }).click();
        await settingsPage.locator('#xp-saved').waitFor({ state: 'visible' });
        await checkLayout(settingsPage, where);
        await awardBoard.getByText('顽强拼搏奖', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
        check(where, (await awardBoard.locator('#xp-special').innerText()).includes('陈言'), 'the public board shows the wrong winner');
        const frozenAwardData = await context.request.get(`${base}${contest}/xcpcio-public?json=true&frozen=1`);
        check(where, !(await frozenAwardData.json()).contest.medal.all.hydroSpecialAwards, 'the frozen board published special awards');
        // 机位监控: the seat map, the alerts, and a computer's details.
        where = 'presence';
        const presence = await open(context, base, `${contest}/presence`, where);
        await presence.waitForTimeout(1200);
        check(where, (await presence.locator('.presence-seat').count()) > 10, 'the seat map is empty');
        check(where, (await presence.locator('.presence-alert').count()) > 0, 'no alerts listed');
        await presence.locator('.presence-alert button').first().click();
        check(where, await presence.getByRole('dialog').getByRole('table', { name: '机位详情' }).isVisible(), 'the details did not open');
        await presence.keyboard.press('Escape');
        // 成绩与导出: save an immutable baseline, compare outcomes, and export awards including 特别奖.
        where = 'contest results';
        const results = await open(context, base, `${contest}/results`, where);
        await results.getByRole('navigation', { name: '成绩管理分类' }).getByRole('link', { name: '新建快照' }).click();
        await results.getByLabel('快照名称').fill('冒烟快照');
        await results.getByRole('button', { name: '拍快照' }).click();
        await results.getByRole('status').filter({ hasText: '快照已保存' }).waitFor();
        check(where, await results.locator('#results-no-changes').isVisible(), 'new snapshot differs from the current standings');
        await results.getByLabel('对比基准').selectOption('demo-manual-snapshot');
        await results.getByRole('button', { name: '应用', exact: true }).click();
        await results.locator('#results-submissions').waitFor();
        check(where, await results.getByLabel('对比基准').inputValue() === 'demo-manual-snapshot', 'selected snapshot not retained');
        check(where, (await results.locator('#results-submissions').innerText()).includes('WA → AC'), 'changed judgement is missing');
        check(where, (await results.locator('#results-comparison tbody tr').count()) > 0, 'changed rows are missing');
        const standingsLink = await results.getByRole('link', { name: '下载成绩 CSV' }).getAttribute('href');
        const standingsFile = await context.request.get(base + standingsLink);
        check(where, (await standingsFile.body()).subarray(0, 3).toString('hex') === 'efbbbf', 'standings CSV has no UTF-8 BOM');
        const awardsLink = await results.getByRole('link', { name: '下载获奖名单 CSV' }).getAttribute('href');
        const awardsFile = await context.request.get(base + awardsLink);
        check(where, (await awardsFile.text()).includes('"顽强拼搏奖",3,"陈言"'), 'awards CSV omits the special award winner');
        check(where, (await results.getByRole('link', { name: '下载全部代码' }).getAttribute('href')).endsWith('/code?all=true'), 'full native code export link is missing');
        await checkLayout(results, where);
        // Inventory follows changes made elsewhere before the fallback poll.
        where = 'printers push';
        const printers = await open(context, base, '/manage/xcpcio-printers', where);
        await printers.locator('#inventory-empty').waitFor();
        const other = await open(context, base, '/manage/xcpcio-printers', where);
        const name = `冒烟 ${Date.now() % 100000}`;
        const station = await other.evaluate(async (serverName) => {
            const response = await fetch('/manage/xcpcio-printers', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ operation: 'create', payload: JSON.stringify({ name: serverName, origin: location.origin }) }),
            });
            const { code } = await response.json();
            return JSON.parse(atob(code.split(':')[1].replaceAll('-', '+').replaceAll('_', '/')));
        }, name);
        const report = names => other.evaluate(async ({ id, token, names }) => {
            const res = await fetch('/xcpcio-print/' + id + '/heartbeat', {
                method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: JSON.stringify({ printers: names.map(name => ({ name, status: 'idle', queue: 0 })) }),
            });
            if (!res.ok) throw new Error('preview print heartbeat ' + res.status);
        }, { ...station, names });
        await printers.getByRole('button', { name: '刷新', exact: true }).click();
        await printers.waitForTimeout(550);
        check(where, !(await printers.getByText(name).count()), 'unpaired print host appeared');
        const printer = printers.getByText(name, { exact: true }).first();
        await report(['A4 · ' + name]);
        await printer.waitFor({ timeout: 5000 });
        await checkLayout(printers, where);
        await report([]);
        await printer.waitFor({ state: 'hidden', timeout: 5000 });
        await report(['小票 · ' + name]);
        await printer.waitFor({ timeout: 5000 });
        check(where, !(await printers.getByText('A4 · ' + name).count()), 'removed printer returned');
        await printers.setViewportSize({ width: 390, height: 800 });
        await checkLayout(printers, where + ' narrow');
        check(where, await printer.evaluate(node => {
            const cells = node.closest('tr').cells;
            const boxes = Array.from(cells, cell => cell.getBoundingClientRect());
            return boxes[0].bottom <= boxes[1].top && boxes[1].bottom <= boxes[2].top;
        }), 'printer, station and status overlap on narrow screens');
        await report([]);
        await printers.locator('#inventory-empty').waitFor();
        // 气球配送: enabling lists the balloons; one is delivered from its card; the settings render.
        where = 'balloons';
        const balloons = await open(context, base, `${contest}/balloons`, where);
        await balloons.waitForTimeout(1000);
        const intro = balloons.getByRole('button', { name: '开启气球配送' });
        if (await intro.count()) await intro.click();
        await balloons.waitForTimeout(1500);
        const cards = await balloons.locator('[aria-label="按队伍配送"] tbody tr').count();
        check(where, cards > 0, 'no balloons after enabling');
        if (cards) {
            await balloons.locator('[aria-label="按队伍配送"] button.balloon-pill').first().click();
            await balloons.waitForTimeout(1200);
            check(where, (await balloons.locator('[role=status]').first().innerText()).includes('已标记送达'), 'delivering a balloon did not report');
        }
        await balloons.getByRole('radio', { name: '按时间' }).click();
        await balloons.waitForTimeout(400);
        check(where, (await balloons.locator('.balloon-table tbody tr').count()) > 0, 'the time view is empty');
        await balloons.getByRole('tab', { name: '设置' }).click();
        await balloons.waitForTimeout(500);
        check(where, (await balloons.locator('input[type=color]').count()) > 0, 'the colour settings did not render');
        await checkLayout(balloons, where);
        // The volunteers' link, on a phone.
        where = 'balloon desk';
        const phone = await browser.newContext({ viewport: { width: 375, height: 812 } });
        try {
            const desk = await open(phone, base, `${contest}/balloon-desk/desk00000000000000000000000000000000`, where);
            await desk.waitForTimeout(1500);
            check(where, (await desk.locator('[aria-label="按队伍配送"] tbody tr').count()) > 0, 'the volunteer page lists no balloons');
            check(where, (await desk.getByRole('tab', { name: '设置' }).count()) === 0, 'volunteers see the settings');
            await checkLayout(desk, where);
        } finally { await phone.close(); }
        where = 'jury';
        const judges = await open(context, base, `${contest}/jury`, where);
        await judges.getByLabel('原因', { exact: true }).fill('检查题目');
        await judges.getByRole('button', { name: '暂缓公布' }).click();
        const publish = judges.getByRole('button', { name: '公布', exact: true });
        await publish.waitFor();
        await judges.getByLabel('原因', { exact: true }).fill('另一批复核');
        await judges.getByRole('button', { name: '暂缓公布' }).click();
        await publish.nth(1).waitFor();
        await publish.first().click();
        await judges.locator('#jury-confirm').getByText(/还有其他暂缓记录/).waitFor();
        await judges.locator('#jury-confirm').getByLabel('原因').fill('仅解除第一批');
        await judges.getByRole('button', { name: '恢复公布', exact: true }).click();
        await publish.nth(1).waitFor({ state: 'detached' });
        await judges.getByRole('cell', { name: '另一批复核' }).waitFor();
        await publish.click();
        await judges.locator('#jury-confirm').getByLabel('原因').fill('核对完成');
        await judges.getByRole('button', { name: '恢复公布', exact: true }).click();
        await judges.getByText('已解除本条暂缓。', { exact: true }).waitFor();
        await judges.getByText('当前没有暂缓公布的题目。', { exact: true }).waitFor();
        check(where, !await judges.locator('a[href="#credits"], a[href*="rejudge"]').count(), 'removed jury tools still linked');
        await judges.getByRole('link', { name: '人工改判' }).click();
        await judges.getByRole('button', { name: '改判', exact: true }).first().click();
        await judges.getByLabel('当前账号密码').waitFor();
        await judges.getByRole('button', { name: '取消', exact: true }).click();
        await judges.getByRole('link', { name: '操作记录' }).click();
        await judges.getByRole('cell', { name: '核对完成' }).waitFor();
        await checkLayout(judges, where);
        await judges.close();
        // 答疑台: claim a question through a scoped link, reply and verify what goes public.
        where = 'clarification desk';
        const deskPage = await open(context, base, `${contest}/clarification-desk`, where);
        await deskPage.locator('[data-question]').first().waitFor();
        check(where, await deskPage.locator('.desk-delayed').count() > 0, 'no delayed question was highlighted');
        await deskPage.locator('#desk-subject').selectOption('103');
        await deskPage.getByRole('button', { name: '查看全部 3 条' }).click();
        check(where, await deskPage.locator('[data-question]').count() === 3, 'clearing the subject did not restore the queue');
        await deskPage.setViewportSize({ width: 390, height: 780 });
        const secondQuestion = deskPage.getByRole('button', { name: /热身题.*林澈/ });
        await secondQuestion.click();
        check(where, await deskPage.locator('#desk-question-text').evaluate(node => {
            const rect = node.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight && document.activeElement.id === 'desk-question-title';
        }), 'opening a question left the detail out of view');
        await deskPage.locator('#desk-back-queue').click();
        check(where, await secondQuestion.evaluate(node => document.activeElement === node), 'lost the queue position on return');
        await deskPage.setViewportSize({ width: 1440, height: 900 });
        await deskPage.getByRole('button', { name: '设置', exact: true }).click();
        await deskPage.getByLabel('负责题目').selectOption('101');
        await deskPage.locator('#desk-link-name').fill('A 题裁判');
        await deskPage.getByRole('button', { name: '生成答疑员链接' }).click();
        const juryLink = deskPage.getByRole('link', { name: '打开答疑员链接' });
        await juryLink.waitFor();
        const scopedPath = await juryLink.getAttribute('href');
        const juryPage = await open(context, base, scopedPath, 'scoped clarification desk');
        await juryPage.locator('[data-question]').waitFor();
        check(where, await juryPage.locator('[data-question]').count() === 1 && !await juryPage.getByText('星际旅行').isVisible(), 'delegated scope included other questions');
        await juryPage.locator('[data-question]').click();
        await juryPage.getByRole('button', { name: '标记处理中' }).click();
        await juryPage.getByRole('button', { name: '释放认领' }).waitFor();
        await deskPage.bringToFront();
        await deskPage.getByRole('button', { name: '待回复', exact: true }).click();
        await deskPage.getByRole('button', { name: /热身题.*林澈/ }).click();
        await deskPage.getByRole('button', { name: '解除认领' }).waitFor();
        check(where, !await deskPage.getByRole('button', { name: '发送回复', exact: true }).isEnabled(), 'another judge could reply to a claimed question');
        await deskPage.locator('#desk-reply-text').fill('本机私有草稿');
        await juryPage.bringToFront();
        await juryPage.getByLabel('套用回复模板').selectOption('请仔细阅读题面');
        check(where, await juryPage.locator('#desk-reply-text').inputValue() === '请仔细阅读题面', 'template did not fill the reply');
        await juryPage.locator('#desk-reply-text').fill('请**仔细阅读**题面，使用 `long long`。');
        await juryPage.locator('#desk-reply-preview strong').filter({ hasText: '仔细阅读' }).waitFor();
        check(where, await juryPage.locator('#desk-reply-preview code').innerText() === 'long long', 'private Markdown preview did not render');
        await juryPage.getByLabel('同时向全体发布公告').check();
        await juryPage.getByLabel('公开公告内容').fill('A 题的输入以**题面描述**为准。');
        await juryPage.locator('#desk-public-preview strong').filter({ hasText: '题面描述' }).waitFor();
        check(where, !((await juryPage.locator('#desk-public-preview').innerText()).includes('long long')), 'public preview included private content');
        await juryPage.getByRole('button', { name: '发送回复并公告' }).click();
        await juryPage.getByText('已发送回复并发布公告。').waitFor();
        await juryPage.getByRole('button', { name: '已回复', exact: true }).click();
        await juryPage.locator('[data-question]').click();
        await juryPage.locator('#desk-existing-text strong').filter({ hasText: '仔细阅读' }).waitFor();
        check(where, await juryPage.locator('#desk-existing-text code').innerText() === 'long long', 'private Markdown reply did not render');
        await juryPage.close();
        await deskPage.bringToFront();
        await deskPage.locator('#desk-unsent summary').click({ timeout: 10000 });
        check(where, await deskPage.locator('#desk-question-meta').innerText().then(text => text.includes('林澈')) &&
            !await deskPage.locator('#desk-reply').isVisible() &&
            (await deskPage.locator('#desk-unsent-text').innerText()).includes('本机私有草稿'), 'a concurrent reply replaced the selected team or discarded the draft');
        await deskPage.locator('[data-question]').first().click();
        check(where, await deskPage.locator('#desk-reply-text').inputValue() === '' && !await deskPage.locator('#desk-unsent').isVisible(),
            'private draft crossed team boundaries');
        await deskPage.getByRole('button', { name: '公告', exact: true }).click();
        await deskPage.locator('#desk-announcement-history strong').filter({ hasText: '题面描述' }).waitFor();
        const screenData = await context.request.get(`${base}${screenLinks.clarifications}/data`).then((response) => response.json());
        check(where, screenData.data?.some((row) => row.text === 'A 题的输入以**题面描述**为准。')
            && !screenData.data?.some((row) => row.text.includes('long long')), 'screen did not honor public and private text');
        const announcementText = deskPage.getByLabel('公告内容（Markdown）', { exact: true });
        await announcementText.fill('**现场通知**\n\n- 请保持安静。');
        await deskPage.locator('#desk-announcement-preview li').filter({ hasText: '请保持安静' }).waitFor();
        await checkLayout(deskPage, where + ' announcement preview');
        await announcementText.fill('现场通知：请保持安静。');
        await deskPage.locator('#desk-announcement-form').getByLabel('同时推送至直播滚动条（5 分钟）').check();
        await deskPage.getByRole('button', { name: '向全体发布' }).click();
        const history = deskPage.locator('#desk-announcement-history');
        await history.getByText('现场通知：请保持安静。', { exact: true }).waitFor();
        const notice = history.locator('tr').filter({ hasText: '现场通知：请保持安静。' });
        await notice.getByText('已确认 0 / 3 队 · 待确认 3 队').click();
        await notice.getByText(/A-01 林澈/).waitFor();
        await notice.getByRole('button', { name: '提醒未确认队伍' }).click();
        await deskPage.getByText('预览模式，已模拟提醒未确认队伍。', { exact: true }).waitFor();
        check(where, !await deskPage.locator('#desk-announcement-preview').isVisible(), 'published draft still visible');
        // Hold a successful response while the organizer starts a second announcement.
        const dataRoute = '**/clarification-desk/data';
        let releaseNotice;
        const delayed = new Promise(resolve => { releaseNotice = resolve; });
        const holdNotice = async route => {
            if (route.request().method() !== 'POST') return route.continue();
            await delayed;
            await route.fulfill({ json: { ok: true } });
        };
        await deskPage.route(dataRoute, holdNotice);
        await announcementText.fill('第一条');
        const publishNotice = deskPage.getByRole('button', { name: '向全体发布' });
        await publishNotice.click();
        try {
            check(where, await publishNotice.isDisabled(), 'a second publish was available while saving');
            await announcementText.fill('下一条未提交');
        } finally { releaseNotice(); }
        await deskPage.getByText(/后续修改已保留/).waitFor();
        check(where, await announcementText.inputValue() === '下一条未提交', 'a delayed response cleared a newer announcement');
        await deskPage.unroute(dataRoute, holdNotice);
        // A routine refresh must not replace a failed submission with a success-looking timestamp.
        const rejectNotice = route => route.request().method() === 'POST'
            ? route.fulfill({ json: { ok: false, error: '发布失败，请核对公告内容' } }) : route.continue();
        await deskPage.route(dataRoute, rejectNotice);
        await deskPage.setViewportSize({ width: 390, height: 640 });
        await publishNotice.click();
        const error = deskPage.locator('#desk-announcement-form [role=alert]');
        await error.filter({ hasText: '发布失败' }).waitFor();
        await deskPage.locator('#desk-status').filter({ hasText: '列表已更新' }).waitFor({ timeout: 10000 });
        check(where, await error.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight && node.getBoundingClientRect().top >= 0)
            && await announcementText.inputValue() === '下一条未提交' && await publishNotice.isEnabled(),
        'failed announcement is out of view or cannot be corrected');
        await deskPage.unroute(dataRoute, rejectNotice);
        await deskPage.setViewportSize({ width: 1366, height: 800 });
        await announcementText.fill('');
        const tickerData = await context.request.get(`${base}${contest}/live/api/admin/tickerMessage`).then((response) => response.json());
        check(where, tickerData.some((row) => row.settings?.text === '现场通知：请保持安静。'), 'announcement was not sent to the ticker');
        await deskPage.getByRole('button', { name: '设置', exact: true }).click();
        await deskPage.getByRole('button', { name: '更换链接' }).click();
        await deskPage.getByText('已更换链接。').waitFor();
        const revoked = await context.request.get(`${base}${scopedPath}/data`);
        check(where, revoked.status() === 404, 'old clarification link still works after rotation');
        await checkLayout(deskPage, where);
        // The announce screen turns pages from the first frame on.
        where = 'announce';
        for (let i = 0; i < 4; i++) {
            const page = await open(context, base, screenLinks.announce, where);
            await page.waitForTimeout(2000);
            await page.close();
        }
        where = 'control';
        await configuration(context, base);
    } catch (error) { fail(where, error.stack || error.message); } finally { await context.close(); }
}

async function concurrentSettings(browser, base) {
    const context = await browser.newContext();
    const url = base + contest + '/xcpcio-settings';
    const submit = page => page.getByRole('button', { name: '保存设置', exact: true }).click();
    try {
        const first = await context.newPage(), stale = await context.newPage();
        await Promise.all([first.goto(url), stale.goto(url)]);
        await first.locator('#xp-tie-break').selectOption('icpc');
        await stale.locator('#xp-tie-break').selectOption('ccpc');
        await submit(first);
        await first.locator('#xp-saved').waitFor();
        const [response] = await Promise.all([
            stale.waitForResponse(r => r.url() === url && r.request().method() === 'POST'), submit(stale),
        ]);
        check('settings conflict', response.status() === 409, 'stale form was accepted');
        await stale.getByRole('button', { name: '重试保存' }).waitFor();
        check('settings conflict', await stale.locator('#xp-tie-break').inputValue() === 'ccpc', 'stale input was discarded');
        stale.once('dialog', dialog => dialog.accept());
        await stale.goto(url);
        await stale.locator('#xp-restored').waitFor();
        check('settings conflict', await stale.locator('#xp-tie-break').inputValue() === 'icpc', 'stale draft replaced the saved rule');
        const link = stale.getByRole('link', { name: '下载旧草稿' });
        const draft = await link.evaluate(async a => (await fetch(a.href)).json());
        check('settings conflict', draft.tieBreak === 'ccpc', 'the earlier edit cannot be recovered');
        await stale.locator('#xp-discard').click();
        await stale.locator('#xp-restored').waitFor({ state: 'hidden' });
        await stale.setViewportSize({ width: 375, height: 812 });
        await checkLayout(stale, 'settings after conflict');
        console.log('Concurrent settings: stale save rejected, latest rule preserved, prior draft recovered');
    } finally { await context.close(); }
}

const statePath = path.join(await mkdtemp(path.join(tmpdir(), 'xcpcio-ui-')), 'preview-state.json');
const port = await freePort();
const mode = process.argv.includes('--clients') ? 'clients' : process.argv.includes('--desktop') ? 'desktop' : process.env.UI_SMOKE;
const base = `http://127.0.0.1:${port}`;
const relayTest = process.env.HCB_RELAY_TEST_BIN ? await testRelay(process.env.HCB_RELAY_TEST_BIN, base, path.dirname(statePath), freePort) : null;
const preview = await startPreview(port, statePath).catch(async error => { await relayTest?.stop(); throw error; });
let browser;
async function runDesktop() {
    const { stdout } = await promisify(execFile)('go', ['test', '-race', '-count=1', '-v', './...'], {
        cwd: path.join(root, 'desktop'),
        env: { ...process.env, HCB_UI_SMOKE: '1', HCB_TEST_PREVIEW: base },
    }).catch(error => { console.error(error.stdout); throw error; });
    console.log(stdout);
}

async function runClientPages() {
    browser = await chromium.launch({
        ...process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
        headless: true,
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'],
    });
    if (!mode || mode === 'rc2') await (await import('./rc2-check.mjs')).rc2Workflows(browser, base, { open, checkLayout });
    if (!mode || mode === 'relay-panel') await (await import('./check-relay-panel.mjs')).checkRelayPanel(browser);
    if (!mode || mode === 'cc') {
        await (await import('./check-cc.mjs')).verifyCC(browser, base);
        await (await import('./check-cc-capture.mjs')).verifyCCCapture(browser, base);
    }
    // UI_SMOKE=interactions skips the page sweep while working on an interaction.
    if (relayTest && (!mode || mode === 'relay-obs')) await verifyRelayPage(browser, relayTest, base);
    if (mode === 'relay-load') await verifyScale(base + contest);
    if (mode === 'relay-grid') await verifyMonitorGrid(browser, base + contest, relayTest);
    if (mode === 'relay-obs') await verifyObs(browser, base + contest, relayTest);
    if (mode === 'uplink') await verifyUplink(browser, base + contest, relayTest);
    if (!mode) await sweep(browser, base);
    if (!mode || mode === 'onsite') await onsiteContestPicker(browser, base);
    if (!mode || mode === 'users') await usersSelectAll(browser, base);
    if (!mode || mode === 'workspace') await workspaceNavigation(browser, base);
    if (!mode || mode === 'board' || mode === 'clients') {
        await checkBoardDialogs(browser, base);
        await boardFilterCheck(browser, base);
    }
    if (!mode || mode === 'overview') {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        try {
            await page.goto(base + contest + '/overview?theme=dark');
            await page.locator('#rank tbody tr').first().waitFor();
            check('overview', await page.locator('html').evaluate(el => el.classList.contains('theme--dark')), 'Hydro theme missing');
            const statistics = page.getByRole('link', { name: '提交统计', exact: true });
            await statistics.click();
            await page.getByRole('heading', { name: '评测结果' }).waitFor();
            check('overview', !await page.locator('#rank').isVisible(), 'inactive rankings still visible');
            await page.getByRole('button', { name: '全屏', exact: true }).click();
            await page.getByRole('button', { name: '退出全屏' }).waitFor();
            check('overview', await page.locator('#rank').isVisible() && await page.locator('#judges').isVisible(), 'fullscreen missing overview panels');
            await page.keyboard.press('f');
            await page.getByRole('button', { name: '全屏', exact: true }).waitFor();
            check('overview', await statistics.getAttribute('aria-current') === 'page' && !await page.locator('#rank').isVisible(), 'fullscreen lost the selected category');
            await page.setViewportSize({ width: 375, height: 812 });
            await page.goBack();
            await page.locator('#rank tbody tr').first().waitFor();
            await page.waitForFunction(() => document.querySelector('#lock-at').getBoundingClientRect().right <= innerWidth);
            await checkLayout(page, 'mobile overview');
        } finally { await page.close(); }
    }
    if (mode === 'control') {
        const context = await browser.newContext();
        try { await configuration(context, base); } finally { await context.close(); }
    }
    if (!mode || mode === 'venue-ops') await venueOps(browser, base, contest);
    if (mode === 'venue') await venueWorkflow(browser, base, contest);
    if (!mode || mode === 'resolver-ccpcoj' || mode === 'clients') await resolverCcpcoj(browser, base);
    if (!mode || mode === 'resolver-opening') await resolverOpeningPng(browser, base);
    if (mode === 'sync' || mode === 'idle') await screenSwitch(browser, base);
    if (mode === 'report') {
        const page = await browser.newPage();
        try {
            await page.goto(base + contest + '/live/capture#recordings');
            const [download] = await Promise.all([
                page.waitForEvent('download', { timeout: 8000 }),
                page.getByRole('button', { name: '导出全场报告' }).click({ timeout: 6000 }),
            ]);
            const csv = await readFile(await download.path(), 'utf8');
            const rows = csv.trim().split(/\r?\n/);
            check('integrity report', rows.length === 3 && rows.every(row => row.split(',').length === 10),
                'expected a header and one entry per source');
            check('integrity report', csv.includes(',1,57000,0,') && csv.includes(',0,0,0,') && !/fixture|https?:|\/media/.test(csv),
                'expected one 57s gap, a complete second source and no media links');
        } finally { await page.close(); }
    }
    if (!mode || mode === 'resolver' || mode === 'sync') console.log('Resolver audience', JSON.stringify(await resolverAudience(browser, base)));
    if (!mode || mode === 'live' || mode === 'director' || mode === 'clients') await directorNavigation(browser, base);
    if (!mode || mode === 'live' || mode === 'live-clock') await liveClockFit(browser, base);
    if (!mode || mode === 'live' || mode === 'live-overview' || mode === 'clients') await liveOverview(browser, base, contest);
    if (!mode || mode === 'live' || mode === 'live-sync') await liveResync(browser, base, contest);
    if (!mode || mode === 'live') { await broadcastStyles(browser, base); await liveOverlays(browser, base, contest); }
    if (!mode || mode === 'interactions' || mode === 'recording') await interactions(browser, base);
    if (!mode || mode === 'ceremony') await closingCeremony(browser, base);
    if (!mode || mode === 'settings') await concurrentSettings(browser, base);
    if (!mode || mode === 'services') {
        const isolated = mode ? port : await freePort();
        const child = mode ? null : await startPreview(isolated, path.join(path.dirname(statePath), 'services.json'));
        try { await (await import('./service-access-check.mjs')).serviceAccess(browser, 'http://127.0.0.1:' + isolated + contest); }
        finally { child?.kill(); }
    }
    if (!mode || mode === 'v21') {
        const isolated = mode ? port : await freePort();
        const child = mode ? null : await startPreview(isolated, path.join(path.dirname(statePath), 'v21.json'));
        try { await contestFeatures(browser, 'http://127.0.0.1:' + isolated + contest); }
        finally { child?.kill(); }
    }
    if (!mode || mode === 'edits') {
        // Use a fresh contest for destructive test fixtures and keep the rest of the suite independent.
        const isolated = mode ? port : await freePort();
        const child = mode ? null : await startPreview(isolated, path.join(path.dirname(statePath), 'edits.json'));
        try { await workspaceEdits(browser, 'http://127.0.0.1:' + isolated + contest); }
        finally { child?.kill(); }
    }
    if (!mode || mode === 'screen-wall' || mode === 'clients') await checkScreenWall(browser, base, contest);
    if (process.env.BASELINE_PREVIEW) console.log('Resolver v1.18.0', JSON.stringify(await resolverAudience(browser, process.env.BASELINE_PREVIEW, true)));
}

try {
    if (mode === 'desktop') await runDesktop();
    else await runClientPages();
} finally {
    await browser?.close();
    preview.kill();
    await relayTest?.stop();
    await rm(path.dirname(statePath), { recursive: true, force: true });
}
if (failures.length) {
    console.error([...new Set(failures)].map((line) => `✗ ${line}`).join('\n'));
    console.error(`\n${failures.length} UI check(s) failed`);
    process.exit(1);
}
console.log(mode ? `UI checks passed (${mode})` : `UI smoke test passed: ${themed.length * 4 + plain.length * 2 + screens.length} page views and the main interactions`);
