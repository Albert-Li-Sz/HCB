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
    for (const width of [390, 1440]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(10000);
        try {
            await page.goto(base + '/contest/demo/xcpcio-public?fixture=team' + (width === 390 ? '&theme=dark' : ''));
            const app = page.locator('#app');
            const button = (root, name) => root.getByRole('button', { name, exact: true });
            const share = button(app, '分享榜单');
            await share.click();
            await page.getByText('复制链接', { exact: true }).waitFor();
            await page.getByText('复制嵌入代码', { exact: true }).waitFor();
            await page.locator('.xp-page-header h1').click();
            await page.getByText('复制链接', { exact: true }).waitFor({ state: 'hidden' });
            await button(app, '比赛信息').click();
            const legend = page.getByRole('dialog', { name: '图例解释' });
            await legend.getByText('未通过', { exact: true }).first().waitFor();
            await button(legend, '关闭弹窗').click();
            await legend.waitFor({ state: 'hidden' });

            await app.getByTitle(/^破晓队\s+队员/).click();
            const team = page.getByRole('dialog', { name: '破晓队' });
            await team.getByText('南京晓庄学院', { exact: true }).first().waitFor();
            const tabs = team.getByRole('group').first();
            await button(tabs, '提交').click();
            await team.getByRole('columnheader', { name: 'Status', exact: true }).waitFor();
            await button(tabs, '简介').click();
            await team.getByText('南京晓庄学院', { exact: true }).first().waitFor();
            assert.equal(await tabs.locator(hostControls).count(), 0, 'Hydro classes on XCPCIO tab controls');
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
