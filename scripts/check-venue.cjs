// The Hydro CLI trial loads the real plugin and database without ui-default.
// Render its content block with the repository's Hydro theme and keep every API request live.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright-core');
module.exports = async function checkVenue(host, base, sid, out) {
    const theme = await fs.readFile(path.join(__dirname, '../preview/hydro/theme.css'), 'utf8');
    const browser = await chromium.launch(
        process.env.CHROME_PATH
            ? { executablePath: process.env.CHROME_PATH }
            : { channel: 'chrome' },
    );
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
        await page.context().addCookies([{ url: host, name: 'sid', value: sid, httpOnly: true }]);
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        const source = await fs.readFile(path.join(__dirname, '../templates/hcb_venue.html'), 'utf8');
        const body = source
            .split('{% block content %}')[1]
            .split('{% endblock %}')[0]
            .replaceAll('{{ base }}', base)
            .replaceAll('{{ codeBase }}', '/assets');
        await page.route(host + base + '/workstations', (r) =>
            r.fulfill({
                contentType: 'text/html',
                body:
                    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + theme + '</style><body><div class="main">' +
                    body +
                    '</div></body></html>',
            }),
        );
        for (const file of ['hcb-venue.css', 'js/hcb-venue.js'])
            await page.route(host + '/assets/' + file, (r) => r.fulfill({ path: path.join(__dirname, '../resolver/public', file) }));
        await page.goto(host + base + '/workstations');
        await page.locator('#hv-members button').first().click({ timeout: 5000 });
        assert.equal(await page.locator('#hv-jobs input:checked').count(), 3);
        assert.equal(await page.locator('#hv-selected').textContent(), '已选 3 项');
        await page.locator('#hv-search').fill('unmatched-query-no-such-user');
        assert.ok(await page.locator('#hv-empty').isVisible());
        await page.locator('#hv-search').clear();
        assert.equal(await page.locator('#hv-members [aria-pressed=true]').count(), 1);
        const capture = async (name, w, h, dark) => {
            await page.setViewportSize({ width: w, height: h });
            await page.evaluate((d) => document.documentElement.classList.toggle('theme--dark', d), dark);
            await page.evaluate(async () => {
                window.scrollTo(0, 0);
                await document.fonts.ready;
                await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            assert.equal(await page.locator('#hcb-venue').count(), 1);
            const metrics = await page.evaluate(() => ({
                width: innerWidth,
                actual: document.documentElement.scrollWidth,
                clipped: [...document.querySelectorAll('button,label,h1,h2')]
                    .filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1)
                    .map((e) => e.textContent),
            }));
            assert.ok(metrics.actual <= w + 1, JSON.stringify(metrics));
            assert.deepEqual(metrics.clipped, []);
            await page.screenshot({ path: path.join(out, name + '.png'), fullPage: true });
            console.log('OK Web ' + name, metrics);
        };
        await capture('roles-1440', 1440, 960, false);
        await capture('roles-375', 375, 812, true);
        await page.locator('[data-panel=seats]').click();
        assert.equal(await page.locator('[data-panel=seats]').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('[data-panel=seats]').evaluate(e => getComputedStyle(e).borderBottomWidth), '2px');
        await page.locator('input[value=mixed]').check();
        await page.locator('#hv-rows').fill('\uFEFFUID,room,zone,seat,IP,host\n1000,R,A,A001,192.0.2.1,PC1');
        assert.equal(await page.locator('#hv-total').textContent(), '1 个机位');
        const rows = Array.from({ length: 500 }, (_, i) =>
            [
                i + 1000,
                '计算机楼 ' + (201 + Math.floor(i / 100)),
                String.fromCharCode(65 + Math.floor(i / 100)),
                String.fromCharCode(65 + Math.floor(i / 100)) + ((i % 100) + 1).toString().padStart(3, '0'),
                '10.0.' + Math.floor(i / 100) + '.' + ((i % 100) + 1),
                'PC-' + (i + 1),
            ].join(','),
        ).join('\n');
        await page.locator('#hv-rows').fill(rows);
        const begin = performance.now();
        await page.locator('#hv-import .hv-primary').click();
        await page.locator('#hv-status').filter({ hasText: '已保存' }).waitFor({ timeout: 8000 });
        console.log('OK 500 seats submitted / reloaded via Hydro HTTP', Math.round(performance.now() - begin), 'ms');
        await page.reload();
        await page.locator('[data-panel=seats]').click();
        await page.getByText('500 个机位', { exact: true }).waitFor({ timeout: 5000 });
        assert.equal(await page.locator('#hv-rows').inputValue(), rows);
        await capture('seats-390', 390, 844, false);
        await capture('seats-1280', 1280, 900, true);
        await page.locator('#hv-codeuid').fill('1000');
        await page.locator('#hv-issue').click();
        await page.waitForFunction(() => /^\d{8}$/.test(document.querySelector('#hv-code').textContent), null, { timeout: 4000 });
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
};
