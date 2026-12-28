import assert from 'node:assert/strict';

const hostControls = '.button, .menu__link, .textbox, .checkbox, .select, .section__body';

// Inspect the actual React document including portals (the drawer lives outside #root).
export async function checkLiveDocument(page, app) {
    const styles = await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => new URL(link.href).pathname));
    assert.ok(styles.length && styles.every(path => path.startsWith('/hydro-live/' + app + '/assets/')),
        app + ' loaded a foreign stylesheet: ' + styles);
    assert.equal(await page.locator('#root').count(), 1);
    assert.equal(await page.locator(hostControls + ', .xcpcio-workspace').count(), 0, app + ' contains Hydro controls');
}

export async function checkBoardDialogs(browser, base) {
    for (const [width, theme] of [[390, 'dark'], [1440, 'light'], [390, 'light'], [1440, 'dark']]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(10000);
        try {
            // Real profile values can be identical to the upstream legend strings.
            await page.route(url => url.pathname.endsWith('/xcpcio-public') && url.searchParams.has('json'), async route => {
                const response = await route.fetch();
                const json = await response.json();
                Object.assign(json.teams.find(t => t.name === '破晓队'), {
                    name: 'Gold', coaches: ['Silver'], members: ['Bronze'], location: 'Honorable',
                });
                await route.fulfill({ response, json });
            });
            await page.goto(base + '/contest/demo/xcpcio-public?fixture=team&theme=' + theme);
            const app = page.locator('#app');
            const button = (root, name) => root.getByRole('button', { name, exact: true });
            const share = button(app, '分享榜单');
            await share.click();
            await app.locator('.xp-mobile-group select').waitFor({ state: 'attached' });
            assert.equal(await app.locator('.xp-mobile-group select.select').count(), 0);
            await page.getByText('复制链接', { exact: true }).waitFor();
            await page.getByText('复制嵌入代码', { exact: true }).waitFor();
            await page.locator('.xp-page-header h1').click();
            await page.getByText('复制链接', { exact: true }).waitFor({ state: 'hidden' });
            await button(app, '比赛信息').click();
            const legend = page.getByRole('dialog', { name: '图例解释' });
            await legend.getByText('未通过', { exact: true }).first().waitFor();
            assert.equal(await legend.locator(hostControls).count(), 0, 'Hydro controls in XCPCIO legend');
            await button(legend, '关闭弹窗').click();
            await legend.waitFor({ state: 'hidden' });

            await app.getByTitle(/^Gold\s+队员/).click();
            const team = page.getByRole('dialog', { name: 'Gold' });
            await team.getByText('南京晓庄学院', { exact: true }).first().waitFor();
            const tabs = team.getByRole('group').first();
            const metrics = await button(tabs, '简介').evaluate(el => {
                const style = getComputedStyle(el);
                return [style.fontSize, style.fontWeight, style.borderLeft, style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius];
            });
            assert.deepEqual(metrics.slice(0, 2), ['14px', '500']);
            assert.match(metrics[2], /^1px solid /);
            assert.deepEqual(metrics.slice(3), width < 640 ? ['8px', '8px', '0px'] : ['8px', '0px', '8px'],
                `XCPCIO 0.107.1 tab size mismatch at ${width} ${theme}`);
            await button(tabs, '提交').click();
            await team.getByRole('columnheader', { name: 'Status', exact: true }).waitFor();
            assert.equal(await team.locator(hostControls + ', .xp-data-table, .xp-table-scroll').count(), 0,
                'HCB styles on XCPCIO submission details');
            await button(tabs, '简介').click();
            await team.getByText('南京晓庄学院', { exact: true }).first().waitFor();
            await team.getByRole('cell', { name: '队伍', exact: true }).waitFor();
            const profile = await team.locator('table:not(.standings) tr').evaluateAll(rows =>
                Object.fromEntries(rows.map(row => [...row.cells].map(cell => cell.innerText.trim()))));
            assert.deepEqual([profile.队伍, profile.教练, profile.队员, profile.位置], ['Gold', 'Silver', 'Bronze', 'Honorable']);
            if (width <= 640) {
                const wrapped = await team.locator('table:not(.standings) td:first-child:nth-last-child(2)').evaluateAll(cells =>
                    cells.filter(cell => {
                        const text = document.createRange();
                        text.selectNodeContents(cell);
                        return text.getClientRects().length > 1;
                    }).map(cell => cell.innerText));
                assert.deepEqual(wrapped, [], 'narrow team profile labels should fit on one line');
            }
            const layout = table => table.evaluate(el => getComputedStyle(el).tableLayout);
            assert.equal(await layout(team.locator('table.standings')), 'auto', 'main board layout leaked into team dialog');
            assert.equal(await layout(app.locator('.xp-table-scroll > table.standings').first()), 'fixed');
            assert.equal(await team.locator(hostControls).count(), 0, 'Hydro classes in XCPCIO team dialog');
            const close = button(team, '关闭弹窗');
            const box = await close.boundingBox();
            assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, 'dialog close button clipped at ' + width);
            await close.click();
            await team.waitFor({ state: 'hidden' });

            // XCPCIO replaces the current URL on tab changes. Traverse real document entries.
            const menu = app.getByRole('group', { name: '榜单功能' });
            await button(menu, '提交').click();
            await page.waitForURL(url => url.searchParams.get('type') === 'submissions');
            const deepLink = page.url();
            await page.reload();
            await menu.getByRole('button', { name: '提交', pressed: true }).waitFor();
            await page.goto(base + '/contest/demo/xcpcio-audience?fixture=team&running=1');
            await menu.getByRole('button', { name: '排名', pressed: true }).waitFor();
            assert.equal(await button(menu, '提交').count(), 0, 'hidden submissions exposed to the audience');
            await page.goBack();
            await menu.getByRole('button', { name: '提交', pressed: true }).waitFor();
            assert.equal(page.url(), deepLink);
            await page.goForward();
            await menu.getByRole('button', { name: '排名', pressed: true }).waitFor();
            assert.equal(await button(menu, '提交').count(), 0);
            assert.deepEqual(errors, []);
        } finally {
            await page.close();
        }
    }
}
