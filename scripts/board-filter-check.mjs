import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

// Use the package's original CSS in a separate document, before Hydro scopes or extends it.
async function upstreamCells(page, states) {
    const pkg = createRequire(import.meta.url).resolve('@xcpcio/board-app/package.json');
    const dir = path.join(path.dirname(pkg), 'dist/assets');
    const files = await readdir(dir);
    const reference = await page.context().newPage();
    await reference.route('**/*', route => route.abort());
    for (const prefix of ['index-', 'Board-']) {
        const css = files.filter(file => file.startsWith(prefix) && file.endsWith('.css'));
        assert.equal(css.length, 1, 'expected a single upstream ' + prefix + '*.css');
        await reference.addStyleTag({ path: path.join(dir, css[0]) });
    }
    // Keep only Vue's component identifiers. Do not copy inline styling or Hydro classes.
    const cells = await page.evaluate(states => states.map(state => {
        const cell = document.querySelector('table.standings td.' + state);
        return { state, ids: cell.getAttributeNames().filter(name => name.startsWith('data-v-')) };
    }), states);
    await reference.evaluate(cells => {
        const table = document.createElement('table');
        document.body.append(table);
        const row = table.insertRow();
        for (const { state, ids } of cells) {
            const cell = row.insertCell();
            cell.className = state;
            for (const id of ids) cell.setAttribute(id, '');
        }
    }, cells);
    return reference;
}

async function boardResultColors(page, base) {
    await page.goto(base + '/contest/demo/scoreboard/xcpcio-plus?fixture=venue&running=1&frozen=1');
    await page.locator('table.standings td.correct').first().waitFor();
    const legendKeys = { correct: 'correct', incorrect: 'incorrect', pending: 'pending', frost: 'frozen' };
    const reference = await upstreamCells(page, Object.keys(legendKeys));
    const background = (locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
    const check = async (theme) => {
        await reference.setViewportSize(page.viewportSize());
        await reference.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
        for (const [status, key] of Object.entries(legendKeys)) {
            const cell = page.locator(`table.standings td.${status}`).first();
            assert.equal(await cell.count(), 1, `${status} must render as its own state`);
            const expected = await background(reference.locator('td.' + status));
            assert.notEqual(expected, 'rgba(0, 0, 0, 0)', `missing upstream ${theme} ${status} style`);
            assert.equal(await background(cell), expected, `${theme} ${status} cell`);
            assert.equal(await background(page.locator(`#xp-legend .xp-dot.xp-${key}`)), expected, `${theme} ${status} legend`);
        }
    };
    await check('light');
    await page.setViewportSize({ width: 390, height: 844 });
    await check('light');
    await page.getByRole('button', { name: '切换深色模式' }).click();
    await check('dark');
    await page.setViewportSize({ width: 1440, height: 900 });
    await check('dark');
}

async function memberPickerCheck(page, base) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '/contest/demo/xcpcio-settings#manual-boards');
    await page.locator('#xp-add').click();
    await page.locator('#xp-boards .xp-board-title').last().fill('新生榜');
    const picker = page.locator('#xp-boards .xp-member-picker').last();
    const visible = picker.locator('.xp-member:visible');
    const total = await visible.count();
    assert.ok(total > 1);
    const search = picker.getByLabel('搜索参赛选手');
    await search.fill('no-such-preview-participant');
    await picker.getByText('没有匹配的选手', { exact: false }).waitFor();
    assert.equal(await visible.count(), 0, 'Hydro checkbox styles must not override hidden rows');
    await search.press('Enter');
    assert.equal(await page.locator('#xp-payload').inputValue(), '', 'a member search must never submit the settings');
    await search.clear();
    await picker.getByRole('button', { name: /添加筛选条件/ }).click();
    await picker.getByLabel('筛选字段').selectOption('profile:grade');
    await picker.getByLabel('搜索筛选取值').fill('2026');
    assert.equal(await picker.locator('.xp-value-options label:visible').count(), 1);
    await picker.getByRole('checkbox', { name: '2026级' }).check();
    const matched = await visible.count();
    assert.ok(matched > 1 && matched < total);
    await picker.getByRole('button', { name: /^勾选筛选结果/ }).click();
    await picker.getByLabel('只看已选成员').check();
    await visible.first().getByRole('checkbox').uncheck();
    assert.equal(await visible.count(), matched - 1);
    await picker.getByRole('button', { name: /^取消勾选筛选结果/ }).click();
    assert.equal(await visible.count(), 0);
    await picker.getByRole('button', { name: '撤销批量操作' }).click();
    assert.equal(await visible.count(), matched - 1);
    await picker.getByRole('button', { name: '重置筛选' }).click();
    assert.equal(await visible.count(), total);
    assert.equal(await visible.locator('input:checked').count(), matched - 1, 'reset must retain selection');
    await page.close();
}

// The virtual table may recycle a team row as a blank spacer on resize. Test
// both directions after scrolling, while the original rows are off screen.
async function resizedVenueRows(page, base) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + '/contest/demo/xcpcio-public?fixture=venue&running=1');
    const rows = page.locator('tbody .xp-team-row');
    await rows.nth(10).locator('.xp-col-team').waitFor();
    const last = await rows.last().locator('.xp-col-team').innerText();
    await page.locator('.xp-table-scroll').first().evaluate(el => {
        el.scrollTop = el.scrollHeight;
        window.scrollTo(0, document.documentElement.scrollHeight);
    });
    await page.waitForFunction(initial => {
        const current = Array.from(document.querySelectorAll('tbody .xp-team-row .xp-col-team')).at(-1);
        return current && current.innerText !== initial;
    }, last);
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(narrow => {
            const cells = document.querySelectorAll('tbody .xp-team-row .xp-mobile-result');
            return cells.length > 10 && !!cells[0].getClientRects().length === narrow;
        }, width < 600);
        // Allow the upstream layout and the following decoration frame to settle.
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
        const mismatch = await rows.evaluateAll(items => items.filter(row => {
            const solved = row.querySelector('.xp-col-solved');
            const penalty = row.querySelector('.xp-col-penalty');
            return !solved || !penalty
                || row.querySelector('.xp-mobile-result strong')?.textContent !== solved.textContent.trim() + ' 题'
                || row.querySelector('.xp-mobile-result span')?.textContent !== penalty.textContent.trim() + ' 罚时';
        }).length);
        assert.equal(mismatch, 0, 'every decorated team must have its own score at ' + width + 'px');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
}

/** Drive the enhanced board's real XCPCIO table so projection, ranks and medals are checked together. */
export async function boardFilterCheck(browser, base) {
    const context = await browser.newContext();
    try {
        const page = await context.newPage();
        for (const [route, width] of [['xcpcio-public', 1440], ['scoreboard/xcpcio-plus', 360]]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(base + '/contest/demo/' + route + '?fixture=dq');
            const ranks = page.locator('tbody .xp-team-row .xp-col-rank');
            await ranks.first().waitFor();
            const order = (await ranks.allTextContents()).map(s => s.trim());
            assert.deepEqual(order.slice(-2), ['DQ', 'DQ'], 'ordinary and starred teams must both show DQ');
            assert.equal(order[0], '1');
            assert.equal(order.length, 8);
        }
        await page.setViewportSize({ width: 1280, height: 720 });
        for (const route of ['xcpcio-audience', 'xcpcio-public', 'scoreboard/xcpcio-plus?view=audience']) {
            await page.goto(base + '/contest/demo/' + route + (route.includes('?') ? '&' : '?') + 'before=1');
            const roster = page.locator('tbody .xp-team-row');
            await roster.first().waitFor({ timeout: 10000 });
            assert.equal(await roster.count(), 8);
            const { dataSource } = JSON.parse(await page.locator('#xcpcio-runtime').textContent());
            const data = await (await context.request.get(new URL(dataSource, base).href)).json();
            assert.equal(data.teams.length, 8);
            assert.deepEqual(data.submissions, []);
            assert.equal(await page.locator('.xp-no-submissions').count(), 1);
            assert.ok(data.contest.start_time > Date.now() / 1000);
        }
        await page.goto(base + '/contest/demo/scoreboard/xcpcio-plus?fixture=team');
        const rows = page.getByRole('table').locator('tbody .xp-team-row');
        const matches = rows.filter({ hasText: '破晓队' });
        await matches.waitFor();
        const all = await rows.count();
        const originalRank = await matches.getByRole('cell').first().getAttribute('aria-label');
        assert.match(originalRank, /第 3 名/);
        const panel = page.locator('#xp-board-filter');
        await panel.locator('summary').click();
        const field = panel.getByRole('combobox', { name: '匹配字段' });
        const pattern = panel.getByRole('textbox', { name: '正则表达式' });
        const apply = panel.getByRole('button', { name: '应用筛选' });
        await field.selectOption('members');
        await pattern.fill('^许青$');
        await panel.getByRole('button', { name: '添加规则' }).click();
        await field.nth(1).selectOption('seat');
        await pattern.nth(1).fill('^A-02$');
        await panel.getByLabel('规则组合').selectOption('all');
        await apply.click();
        await page.waitForFunction(() => document.querySelector('tbody .xp-team-row')?.innerText.includes('破晓队'));
        assert.equal(await rows.count(), all);
        assert.equal(await matches.getByRole('cell').first().getAttribute('aria-label'), originalRank);
        await panel.getByLabel('匹配队伍').selectOption('only');
        await apply.click();
        await rows.filter({ hasText: '星火队' }).waitFor({ state: 'hidden' });
        assert.equal(await rows.count(), 1);
        assert.match(await rows.first().innerText(), /破晓队/);
        await panel.getByLabel('规则组合').selectOption('any');
        await apply.click();
        await rows.filter({ hasText: '长风队' }).waitFor();
        assert.equal(await rows.count(), 2);
        await page.reload();
        await matches.waitFor();
        assert.equal(await rows.count(), 2);
        await panel.locator('summary').click();
        await panel.getByText('导出文本', { exact: true }).click();
        const transfer = panel.getByRole('textbox', { name: '筛选规则文本' });
        const saved = JSON.parse(await transfer.inputValue());
        assert.deepEqual(saved.rules.map(rule => rule.field), ['members', 'seat']);
        await transfer.fill(JSON.stringify({ ...saved, rules: [{ field: 'school', pattern: '[' }] }));
        await panel.getByText('导入文本', { exact: true }).click();
        await panel.getByText('第 1 条正则表达式无效').waitFor();
        assert.equal(await rows.count(), 2);
        await transfer.fill(JSON.stringify({ match: 'all', action: 'only', rules: [
            { field: 'coaches', pattern: '吴' }, { field: 'school', pattern: '晓庄' }, { field: 'name', pattern: '^破晓队$' },
        ] }));
        await panel.getByText('导入文本', { exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('tbody .xp-team-row').length === 1);
        assert.equal(await matches.getByRole('cell').first().getAttribute('aria-label'), originalRank);
        await panel.getByText('清除筛选', { exact: true }).click();
        await rows.filter({ hasText: '星火队' }).waitFor();
        assert.equal(await rows.count(), all);
        await pattern.fill('[');
        await pattern.press('Enter');
        assert.equal(await pattern.getAttribute('aria-invalid'), 'true');
        assert.equal(await rows.count(), all);
        await pattern.fill('晓庄');
        await pattern.press('Enter');
        await panel.getByText('筛选已应用').waitFor();
        await pattern.press('Escape');
        assert.equal(await panel.locator('summary').evaluate(el => el === document.activeElement), true);
        const profile = matches.locator('[aria-haspopup="dialog"]');
        await profile.press('Enter');
        const dialog = page.getByRole('dialog', { name: '破晓队' });
        await dialog.waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-haspopup') === 'dialog');
        await memberPickerCheck(await context.newPage(), base);
        await resizedVenueRows(await context.newPage(), base);
        const control = await context.newPage();
        await control.goto(base + '/contest/demo/control?phase=sealed#rules');
        const minutes = control.getByLabel('结束后自动解封（分钟）');
        await minutes.waitFor();
        for (const value of ['30', '0', '']) {
            const readback = control.waitForResponse(response => new URL(response.url()).pathname.endsWith('/control/data'));
            await minutes.fill(value);
            await minutes.press('Tab');
            assert.equal((await (await readback).json()).board.autoUnfreezeMinutes, value === '' ? null : Number(value));
            await control.reload();
            await minutes.waitFor();
            assert.equal(await minutes.inputValue(), value);
            assert.equal(await control.getByText(/定时解封 /).count(), value === '' ? 0 : 1);
        }
        await boardResultColors(await context.newPage(), base);
    } finally {
        await context.close();
    }
}
