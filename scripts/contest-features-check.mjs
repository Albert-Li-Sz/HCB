import assert from 'node:assert/strict';
import { printRooms } from './print-rooms-check.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ZipReader, Uint8ArrayReader, TextWriter } from '@zip.js/zip.js';

// Exercise the page registration on a minimal Hydro contest_create form.
// The real HTTP creator is covered separately in test/scenario-hydro.cjs.
async function checkScenarioCreator(context, presets) {
    const form = await context.newPage();
    try {
        await form.setContent(`<form method="post">
          <div class="section__body">
            <select name="rule"><option>oi</option><option>acm</option><option>ioi</option><option>strictioi</option></select>
          </div>
          <div class="form__item" id="team-home">
            <label>允许团队<div class="checkbox-container"><label class="checkbox">
              <input type="checkbox" name="allowTeam">允许团队参赛
            </label></div></label>
            <p class="help-text">一旦启用，该比赛将无法关闭团队参赛。</p>
          </div>
        </form>`);
        await form.evaluate(hcbScenarios => {
            window.UiContext = { hcbScenarios, hcbScenario: 'xcpc-online' };
            window.NamedPage = class { constructor(name, apply) { this.name = name; this.apply = apply; } };
            window.addPage = page => { if (page.name === 'contest_create') { page.apply(); page.apply(); } };
        }, presets);
        const source = await readFile(new URL('../frontend/contest-scenario.page.js', import.meta.url), 'utf8');
        await form.addScriptTag({ content: source.replace(/^import .+;/, '') });
        const submitted = () => form.evaluate(() => Object.fromEntries(new FormData(document.querySelector('form'))));
        assert.equal(await form.getByRole('radio').count(), 5);
        assert.equal(await form.locator('[name=allowTeam]').count(), 1);
        assert.ok(await form.locator('#hcb-create-scenario .help-text').isVisible());
        assert.deepEqual(await submitted(), { rule: 'acm', hcbScenario: 'xcpc-online' });
        await form.setViewportSize({ width: 360, height: 780 });
        await form.getByRole('radio', { name: 'XCPC 现场赛' }).check();
        assert.deepEqual(await submitted(), { rule: 'acm', hcbScenario: 'xcpc-onsite' });
        assert.ok(await form.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await form.locator('select').selectOption('ioi');
        await form.getByRole('radio', { name: '线上线下并行赛' }).check();
        assert.deepEqual(await submitted(), { rule: 'ioi', hcbScenario: 'mixed' });
        const hint = form.locator('#hcb-scenario-details');
        assert.match(await hint.innerText(), /单次最高分/);
        assert.match(await hint.innerText(), /按分区/);
        await form.locator('select').selectOption('strictioi');
        assert.deepEqual(await submitted(), { rule: 'strictioi' });
        assert.equal(await form.getByRole('radio').count(), 0);
        assert.ok(await hint.isHidden());
        await form.locator('#team-home [name=allowTeam]').check();
        assert.deepEqual(await submitted(), { rule: 'strictioi', allowTeam: 'on' });
        assert.ok(await form.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await form.locator('select').selectOption('oi');
        assert.deepEqual(await submitted(), { rule: 'oi', allowTeam: 'on' });
        assert.ok(await form.locator('#team-home [name=allowTeam]').isChecked());
        assert.ok(await form.locator('#team-home .help-text').isVisible());
        assert.equal(await form.getByRole('radio').count(), 0);
        await form.locator('select').selectOption('acm');
        assert.deepEqual(await submitted(), { rule: 'acm', hcbScenario: 'mixed', allowTeam: 'on' });
        assert.doesNotMatch(await hint.innerText(), /最高分/);
    } finally { await form.close(); }
}

// Always run on a fresh preview contest so no previous saves affect the feature defaults.
export async function contestFeatures(browser, base) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = async () => (await context.request.get(base + '/control/data?phase=before')).json();
    const picker = page.locator('select[aria-label="套用预设"]');
    const input = key => page.locator('[data-feature="' + key + '"]');
    const button = name => page.getByRole('button', { name, exact: true });
    async function confirm(label, action, verify) {
        await button(label).click();
        const dialog = page.locator('dialog[open]');
        if (verify) await verify(await dialog.innerText());
        const saved = page.waitForResponse(response => response.url().split('?')[0] === base + '/control' && response.request().method() === 'POST');
        await dialog.getByRole('button', { name: action }).click();
        const result = await saved;
        assert.ok(result.ok(), await result.text());
        await page.locator('dialog[open]').waitFor({ state: 'detached' });
        await picker.waitFor();
    }
    const apply = verify => confirm('应用到本场比赛', '确认应用', verify);
    try {
        await printRooms(context, base);
        const setup = base + '/control?phase=before#features';
        await page.goto(setup);
        const before = await state();
        await checkScenarioCreator(context, before.services.scenarios.presets);
        const entry = page.getByLabel('参赛方式', { exact: true });
        assert.equal(await entry.inputValue(), 'web');
        if (process.env.CC_REVIEW_DIR) await page.locator('.control-scenarios').screenshot({
            path: path.join(process.env.CC_REVIEW_DIR, 'scenarios.png'), animations: 'disabled',
        });
        for (const [id, mode] of [['xcpc-onsite', 'web'], ['xcpc-online', 'cc'], ['mixed', 'web'], ['daily-onsite', 'web'], ['casual', 'web']]) {
            const preset = before.services.scenarios.presets.find(preset => preset.id === id);
            assert.equal(preset.entry, mode);
            const card = page.locator(`[data-scenario="${id}"]`);
            await card.getByRole('heading', { name: preset.name, exact: true }).waitFor();
            const preview = card.getByRole('button', { name: '预览' + preset.name });
            await preview.click();
            const dialog = page.getByRole('dialog', { name: preset.name + ' · 变更预览' });
            await dialog.getByRole('columnheader', { name: '应用后' }).waitFor();
            if (id === 'xcpc-online') {
                assert.match(await dialog.innerText(), /Relay/);
                if (process.env.CC_REVIEW_DIR) await page.screenshot({ path: path.join(process.env.CC_REVIEW_DIR, 'scenario.png'), animations: 'disabled' });
                await page.setViewportSize({ width: 390, height: 844 });
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
                if (process.env.CC_REVIEW_DIR) await page.screenshot({ path: path.join(process.env.CC_REVIEW_DIR, 'scenario-narrow.png'), animations: 'disabled' });
                await page.setViewportSize({ width: 1280, height: 720 });
            }
            await dialog.getByRole('button', { name: '取消' }).click();
        }
        assert.deepEqual((await state()).participation, before.participation);
        assert.deepEqual((await state()).services.current, before.services.current);
        await entry.selectOption('cc');
        await page.locator('[data-entry=rear]').check();
        await button('恢复参赛方式').click();
        assert.equal(await entry.inputValue(), 'web');
        await entry.selectOption('cc');
        await page.locator('[data-entry=rear]').check();
        await page.locator('a[href="#work"]').first().click();
        await page.locator('#control-draft').waitFor();
        await page.locator('#control-draft').click();
        assert.equal(await page.locator('[data-entry=rear]').isChecked(), true);
        assert.equal(await page.getByLabel(/允许 CC 命令行/).count(), 0);
        assert.equal(await page.getByLabel('编写代码', { exact: true }).count(), 0);
        await confirm('保存参赛方式', '确认保存');
        const ccEntry = { mode: 'cc', editor: 'internal', revision: 1, rear: true };
        assert.deepEqual((await state()).participation, ccEntry);
        await picker.selectOption('online');
        assert.equal(await input('recording').isChecked(), false);
        await input('capture').uncheck();
        await input('recording').check();
        assert.ok(await input('capture').isChecked());
        await input('capture').uncheck();
        assert.equal(await input('recording').isChecked(), false);
        await picker.selectOption('onsite');
        await page.getByLabel('预设名称').fill('校赛');
        await confirm('保存为新预设', '保存预设');
        const [preset] = (await state()).services.presets;
        assert.deepEqual(Object.keys(preset).sort(), ['features', 'id', 'kind', 'name', 'revision']);
        assert.equal((await state()).services.current.revision, before.services.current.revision);
        await picker.selectOption(preset.id);
        await apply();
        const applied = await state();
        assert.deepEqual(applied.participation, ccEntry);
        await entry.selectOption('web');
        await confirm('保存参赛方式', '确认保存');
        assert.equal(applied.contest.allowPrint, before.contest.allowPrint);
        assert.equal(applied.balloons.enabled, before.balloons.enabled);
        assert.deepEqual(applied.balloons.first, before.balloons.first);
        assert.deepEqual(applied.capture, before.capture);
        assert.deepEqual(applied.board, before.board);
        await picker.selectOption(preset.id);
        await input('print').uncheck();
        await confirm('覆盖预设', '覆盖预设');
        assert.ok((await state()).contest.allowPrint);
        await picker.selectOption(preset.id);
        await confirm('删除预设', '删除预设');
        assert.equal((await state()).services.presets.length, 0);
        assert.equal((await state()).services.current.kind, 'onsite');
        await page.locator('#control-nav a[href="#venue"]').click();
        await page.getByRole('checkbox', {name: '允许选手打印'}).uncheck();
        await page.locator('#control-status').filter({ hasText: '已保存' }).waitFor();
        await page.locator('#control-nav a[href="#features"]').click();
        await input('overview').uncheck();
        await apply(text => {
            assert.match(text, /赛况总览 关闭/);
            assert.doesNotMatch(text, /文档打印 开启|气球配送 开启/);
        });
        const paused = await state();
        assert.equal(paused.services.current.features.overview, false);
        assert.equal(paused.services.current.features.print, true);
        assert.equal(paused.services.current.features.balloons, true);
        assert.equal(paused.contest.allowPrint, false);
        assert.equal(paused.balloons.enabled, false);
        await page.setViewportSize({ width: 390, height: 844 });
        await picker.selectOption('training');
        await apply();
        const training = await state();
        assert.equal(training.contest.allowPrint, false);
        assert.equal(training.balloons.enabled, false);
        assert.deepEqual(training.capture, before.capture);
        assert.equal((await context.request.get(base + '/balloons')).status(), 404);
        assert.equal((await context.request.get(base + '/live')).status(), 404);
        assert.equal(await page.locator('a[href$="/balloons"]').count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.goto(base + '/control#work');
        const judge = page.locator('.control-probe').filter({ has: page.getByText('评测机', { exact: true }) });
        await judge.getByText('1 / 2 在线', { exact: true }).waitFor();
        if (!training.services.current.features.monitor) assert.equal(await judge.locator('a[href$="/monitor"]').count(), 0);
        await page.route('**/control/checks*', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), judges: { online: 0, total: 0 } } });
        }, { times: 1 });
        await page.reload();
        await judge.getByText(/0 \/ 0 在线.*检查评测机连接/).waitFor();
        await page.setViewportSize({ width: 1300, height: 880 });
        await page.goto(base + '/xcpcio-settings#manual-boards');
        await page.locator('#xp-add').click();
        await page.getByLabel('分榜名称').fill('社团榜');
        await page.locator('#xp-boards .xp-member input').first().check();
        await page.locator('a[href="#board-awards"]').click();
        const added = page.locator('#xp-board-awards details').last();
        await added.locator('summary').click();
        for (const medal of ['金', '银', '铜']) assert.equal(await added.getByLabel(medal + '牌数量').inputValue(), '0');
        await added.getByLabel('金牌数量').fill('1');
        await added.getByLabel('金奖名称').fill('社团金奖');
        const post = page.waitForRequest(req => req.method() === 'POST' && req.url().includes('/xcpcio-settings'));
        await button('保存设置').click();
        const submitted = JSON.parse(new URLSearchParams((await post).postData()).get('config'));
        await page.locator('#xp-saved').waitFor();
        const saved = submitted.boardAwards['manual-' + submitted.manualBoards[0].id];
        assert.deepEqual(saved.medals, { gold: 1, silver: 0, bronze: 0 });
        assert.equal(saved.firstSolve, false);
        assert.equal(saved.podiumEnabled, false);
        assert.equal(saved.honors.enabled, false);
        await page.goto(base + '/results#standings');
        await page.locator('summary').filter({ hasText: '主榜与各分榜' }).click();
        await page.getByRole('cell', { name: '社团金奖' }).waitFor();
        const saveBoards = async manualBoards => {
            const result = await context.request.post(base + '/xcpcio-settings', { form: { config: JSON.stringify({
                manualBoards, showIdentity: true, boardAwards: { 'manual-x': { medals: { gold: 1, silver: 0, bronze: 0 }, goldCitation: '新秀奖' } },
            }) } });
            assert.ok(result.ok(), await result.text());
        };
        await saveBoards([{ id: 'x', name: '新生榜', teamIds: ['2', '3', '4'] }, { id: 'y', name: '体验榜', teamIds: ['1'] }]);
        await page.goto(base + '/xcpcio-settings#board-awards');
        await page.locator('#xp-board-awards tr').filter({ hasText: '体验榜' }).getByText(/未设置，本榜不发奖/).waitFor();
        await page.locator('#xp-board-awards tr').filter({ hasText: '新生榜' }).getByText(/配置奖项 · 已设置/).waitFor();
        await page.locator('a[href="#special-awards"]').click();
        await page.locator('#xp-add-special').click();
        const special = page.locator('.xp-special-card').last();
        await special.getByLabel('特别奖名称').fill('指定奖');
        await special.getByLabel('获奖方式').selectOption('manual');
        const specialBoard = special.getByLabel('榜单', { exact: true });
        await specialBoard.selectOption('manual-x');
        const recipient = special.getByLabel('添加获奖队伍');
        await recipient.fill('#1');
        await recipient.press('Tab');
        const error = () => recipient.evaluate(el => el.validationMessage);
        assert.equal(await error(), '获奖队伍须属于所选分榜');
        await specialBoard.selectOption('manual-y');
        assert.equal(await error(), '');
        await page.locator('a[href="#manual-boards"]').click();
        const members = page.locator('#xp-boards .xp-member-picker').last();
        await members.locator('summary').click();
        const member = members.locator('input[aria-label*=" ID 1 ·"]');
        await member.uncheck();
        assert.equal(await error(), '获奖队伍须属于所选分榜');
        await member.check();
        assert.equal(await error(), '');
        await page.locator('a[href="#special-awards"]').click();
        await special.getByRole('button', { name: '删除', exact: true }).click();
        await page.goto(base + '/results#standings');
        await page.getByText(/尚未设置奖项.*体验榜/).waitFor();
        await page.locator('summary').filter({ hasText: '主榜与各分榜' }).click();
        await page.getByRole('cell', { name: '新秀奖' }).waitFor();
        await page.goto(base + '/results?board=manual-x#standings');
        await page.getByText('按学校和队伍归档代码').click();
        const archiveUrl = await page.getByRole('link', { name: '全部提交 ZIP', exact: true }).getAttribute('href');
        const archive = await context.request.get(new URL(archiveUrl, base).href);
        assert.ok(archive.ok());
        const reader = new ZipReader(new Uint8ArrayReader(await archive.body()), { useWebWorkers: false });
        const entries = await reader.getEntries();
        assert.equal(entries.filter(entry => entry.filename.endsWith('队伍信息.json')).length, 3);
        assert.match(await entries.find(entry => entry.filename === '归档说明.txt').getData(new TextWriter()), /manual-x/);
        await reader.close();
        const roll = new URL(await page.getByRole('link', { name: '用最新成绩滚榜' }).getAttribute('href'), base);
        assert.equal(roll.searchParams.get('source'), 'current');
        // An explicitly supplied snapshot still contains the board after deletion.
        roll.searchParams.set('source', new URL(archiveUrl, base).searchParams.get('source'));
        await saveBoards([]);
        await page.goto(roll.href);
        await page.locator('#resolver-source').waitFor();
        assert.equal(await page.locator('#board-select').inputValue(), 'manual-x');
        const mode = page.locator('select[name="mode"]');
        await mode.selectOption('official');
        await page.locator('#board-select').selectOption('all');
        assert.equal(await mode.inputValue(), 'board');
        assert.ok(await mode.locator('option[value="official"]').isDisabled());
        await page.locator('#board-select').selectOption('manual-x');
        await mode.selectOption('official');
        assert.equal(await page.locator('#stat-official').textContent(), '2');
        assert.equal(await page.locator('#stat-teams').textContent(), '8');
        await page.locator('[name=freezeMinutes]').fill('240');
        await page.getByRole('link', { name: '前往滚榜预览' }).click();
        await page.locator('#preview-status[data-state="ready"]').waitFor().catch(async error => {
            throw Error((await page.locator('#preview-status').innerText()) + ' ' + errors.join(', '), { cause: error });
        });
        await page.locator('#start-btn').click();
        await page.waitForFunction(() => window.ICPCResolver?.game);
        const game = await page.evaluate(() => window.ICPCResolver.game);
        assert.deepEqual(game.contest.awards.map(a => [a.citation, a.teamIds]), [['新秀奖', ['3']]]);
        assert.equal(game.contest.teams.filter(t => !t.unrank).length, 2);
        await page.goto(setup);
        const scenario = (await state()).services.scenarios.presets.find(preset => preset.id === 'xcpc-online');
        await confirm('预览' + scenario.name, '确认应用场景');
        const online = await state();
        assert.equal(online.services.scenarios.current, scenario.id);
        assert.equal(online.participation.mode, 'cc');
        assert.equal(online.services.current.features.submit, false);
        await page.goto(base + '/control?drill=entry#features');
        const onsite = page.locator('[data-scenario="xcpc-onsite"] button');
        await onsite.click();
        assert.equal(await button('确认应用场景').count(), 0);
        await page.locator('dialog[open] .entry-warning').filter({ hasText: /应急交接/ }).waitFor();
        await button('前往应急交接').click();
        assert.equal(await page.locator('dialog[open]').count(), 0);
        assert.equal(await button('预览全场切换').evaluate(element => element === document.activeElement), true);
        assert.deepEqual(errors, []);
        console.log('Domain preset lifecycle, service gating, source ZIP and pinned single-board ceremony passed');
    } finally { await context.close(); }
}
