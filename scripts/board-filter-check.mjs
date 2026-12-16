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
