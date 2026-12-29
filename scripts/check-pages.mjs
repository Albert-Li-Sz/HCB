// Build both variants first: node scripts/build-pages.mjs && node scripts/build-pages.mjs --offline
// node scripts/check-pages.mjs [dist] [--all]     HCB_PAGES_SCREENSHOTS=<optional local path>
import assert from 'node:assert/strict';
import { resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const root = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'dist');
const site = join(root, 'pages'), offline = join(root, 'pages-offline');
const origin = 'http://127.0.0.1:8080/HCB/';
const corpus = JSON.parse(readFileSync(join(site, 'search.json')));
const pages = corpus.filter(hit => !hit.section);
const errors = [];
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const desktop = { width: 1440, height: 900 }, mobile = { width: 320, height: 740 };
async function screenshot(tab, name) {
    if (process.env.HCB_PAGES_SCREENSHOTS) {
        await tab.screenshot({ path: join(process.env.HCB_PAGES_SCREENSHOTS, name + '.png'), animations: 'disabled' });
    }
}
async function checkWidth(tab) {
    const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 1, tab.url() + ' overflows by ' + overflow + ' px at ' + tab.viewportSize().width);
}

async function check(isFile, touch) {
    const context = await browser.newContext({
        viewport: touch ? mobile : desktop, hasTouch: touch, colorScheme: touch ? 'dark' : 'light',
        reducedMotion: touch ? 'reduce' : 'no-preference', offline: isFile,
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(6000);
    tab.on('pageerror', err => errors.push(err.message));
    const requests = [];
    tab.on('request', req => requests.push(req.url()));
    // Intercept all HTTP traffic. The offline handbook must also work with
    // networking disabled. Use a mock clipboard, never the user's clipboard.
    let retry = !touch && !isFile;
    await tab.route(/^https?:/, route => {
        const url = route.request().url();
        if (isFile || !url.startsWith(origin)) {
            errors.push('Unexpected request ' + url);
            return route.abort();
        }
        const file = resolve(site, url.slice(origin.length) + (url.endsWith('/') ? 'index.html' : ''));
        if (!file.startsWith(site + sep)) throw new Error('Invalid path');
        if (retry && url.endsWith('/search.json')) {
            retry = false;
            return route.fulfill({ status: 503, body: 'offline' });
        }
        return route.fulfill({ path: file });
    });
    await tab.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.copied = text; } } });
    });
    const address = slug => isFile ? pathToFileURL(resolve(offline, slug, 'index.html')).href : origin + slug;
    await tab.goto(address('') + '#submit-client');
    await tab.waitForURL(address('agent/'));
    await tab.goto(address('deploy/'));
    const key = (isFile ? 'offline-' : 'site-') + tab.viewportSize().width;
    const source = tab.locator('[data-zoom]').first();
    const notes = tab.locator('.guide-notes').first();
    assert.equal(await notes.evaluate(e => e.open), touch);
    assert.equal(await tab.evaluate(() => getComputedStyle(document.documentElement).colorScheme), touch ? 'dark' : 'light');
    assert.equal(requests.some(url => /\/search\.(json|js)$/.test(url)), false);
    assert(await tab.locator('.switcher a[href*="rc8/"]').count());
    assert(await tab.locator('.switcher a[href*="deploy/"]').count());
    await checkWidth(tab);
    await screenshot(tab, key + '-deploy');
    if (touch) {
        await tab.locator('.mobile [data-menu]').tap();
        assert(await tab.locator('main').evaluate(el => el.inert));
        await tab.locator('[data-theme="light"]:is(button)').tap();
        assert.equal(await tab.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'light');
        await tab.locator('[data-theme="auto"]:is(button)').tap();
        await screenshot(tab, key + '-drawer');
        await tab.keyboard.press('Escape');
        assert.equal(await tab.locator('main').evaluate(el => el.inert), false);
        assert(await tab.locator('.mobile [data-menu]').evaluate(e => document.activeElement === e));
    } else {
        await tab.locator('#sidebar [data-panel]').click();
        assert(await tab.locator('.expand').isVisible());
        await tab.locator('.expand').click();
        await notes.locator('summary').click();
    }
    await notes.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await screenshot(tab, key + '-steps');
    await source.focus();
    await tab.keyboard.press('Enter');
    const modal = tab.locator('#zoom'), stage = modal.locator('.zoom-stage');
    await modal.waitFor();
    await modal.locator('img').evaluate(img => img.decode());
    if (touch) assert.equal(await modal.evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await modal.evaluate(el => el.clientWidth < el.scrollWidth), false);
    await tab.keyboard.press('1');
    assert.equal(await modal.locator('output').innerText(), '100%');
    assert(await modal.locator('img').evaluate(el => el.width === el.naturalWidth && el.height === el.naturalHeight));
    await screenshot(tab, key + '-actual');
    await tab.keyboard.press('0');
    assert(await stage.evaluate(el => el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight));
    await screenshot(tab, key + '-fit');
    await modal.locator('[data-scale="plus"]').click();
    await modal.locator('[data-scale="native"]').click();
    if (touch) {
        await tab.keyboard.press('ArrowRight');
        assert(await stage.evaluate(el => el.scrollLeft > 0));
        const client = await context.newCDPSession(tab);
        const x = 150, y = 350;
        const start = await stage.evaluate(el => el.scrollLeft);
        const dest = start > 500 ? x + 110 : x - 110;
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: dest, y }] });
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await tab.waitForFunction(start => Math.abs(document.querySelector('.zoom-stage').scrollLeft - start) > 10, start);
    } else {
        await tab.keyboard.press('+');
        const start = await stage.evaluate(el => el.scrollLeft);
        await tab.mouse.move(760, 340);
        await tab.mouse.down();
        await tab.mouse.move(660, 340, { steps: 4 });
        await tab.mouse.up();
        assert(await stage.evaluate((el, x) => el.scrollLeft - x > 80, start));
    }
    await tab.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    assert(await source.evaluate(el => el === document.activeElement));
    if (touch) {
        await source.tap();
        assert.equal(await modal.locator('output').innerText(), '75%');
        await modal.locator('[data-close]').tap();
    }
    const copy = tab.locator('[data-copy]').first();
    const expected = await tab.locator('.snippet code').first().textContent();
    await copy.click();
    assert.equal(await tab.evaluate(() => window.copied), expected);

    const input = tab.locator('#query');
    if (retry) {
        await tab.keyboard.press('/');
        await tab.locator('#status').filter({ hasText: '加载失败' }).waitFor();
        await tab.keyboard.press('Escape');
    }
    await tab.keyboard.press('Control+k');
    await tab.locator('#results a').first().waitFor();
    assert(await input.evaluate(e => e === document.activeElement));
    await input.fill('比赛');
    const hits = tab.locator('#results a');
    const total = Number(await hits.first().getAttribute('aria-setsize'));
    assert(total > await hits.count(), 'Expected incremental result rendering');
    const start = await hits.count();
    await tab.locator('#results').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await tab.waitForFunction(n => document.getElementById('results').childElementCount > n, start);
    await tab.keyboard.press('ArrowUp');
    assert.equal(await hits.count(), total);
    assert.equal(await input.getAttribute('aria-activedescendant'), 'result-' + (total - 1));
    await tab.keyboard.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), 'result-0');
    await input.fill('无匹配字符串');
    assert.equal(await hits.count(), 0);
    assert.equal(await input.getAttribute('aria-activedescendant'), null);
    await tab.keyboard.press('Escape');
    await tab.locator('#search').waitFor({ state: 'hidden' });
    await tab.keyboard.press('/');
    await input.fill('PXE');
    await screenshot(tab, key + '-search');
    const target = await hits.first().evaluate(el => el.href);
    await tab.keyboard.press('Enter');
    await tab.waitForURL(target);
    await tab.locator('#search').waitFor({ state: 'hidden' });
    assert.equal(requests.filter(url => /\/search\.(json|js)$/.test(url)).length, !touch && !isFile ? 2 : 1);
    await checkWidth(tab);

    if (!isFile && process.argv.includes('--all')) {
        // This illustrated chapter is several screens long. Do not request
        // the entire chapter's screenshots when the reader reaches the first.
        await tab.goto(address('deploy-batch/'));
        const images = tab.locator('article img');
        await images.first().scrollIntoViewIfNeeded();
        await images.first().evaluate(img => img.decode());
        const pending = await images.evaluateAll(items => items.filter(img => !img.complete).length);
        assert(pending > 0, 'All images loaded at the top of a long chapter');
        await images.last().scrollIntoViewIfNeeded();
        await images.last().evaluate(img => img.decode());
        console.log(key + ' · deferred ' + pending + ' of ' + await images.count() + ' images');
        for (const { href } of pages) {
            await tab.goto(address(href));
            await checkWidth(tab);
            const goodImages = await tab.locator('article img').evaluateAll(items =>
                items.every(el => el.alt && el.loading === 'lazy' && el.getAttribute('width') && el.getAttribute('height') &&
                    el.closest('a[data-zoom]') && (!el.src.includes('/guide-') || el.closest('figure').querySelector('.guide-notes ol li'))));
            assert(goodImages, href + ': check dimensions, alt text and lazy loading');
        }
    }
    await context.close();
    console.log('Pages interactions passed · ' + key);
}

// Both standalone HTML references are also used directly from a checkout.
// They keep the older bookmarks and must work without an HTTP server.
async function checkReferences(touch) {
    const ctx = await browser.newContext({
        viewport: touch ? mobile : desktop, hasTouch: touch, offline: true,
        reducedMotion: touch ? 'reduce' : 'no-preference', colorScheme: touch ? 'dark' : 'light',
    });
    const tab = await ctx.newPage();
    tab.setDefaultTimeout(6000);
    tab.on('pageerror', error => errors.push(error.message));
    await tab.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    });
    for (const file of ['index', 'media-worker']) {
        await tab.goto(new URL('../docs/' + file + '.html', import.meta.url).href);
        await checkWidth(tab);
        const theme = tab.locator('.theme-toggle');
        const before = await theme.getAttribute('aria-label');
        await theme.click();
        assert.notEqual(await theme.getAttribute('aria-label'), before);
        if (touch) {
            const menu = tab.locator('.menu-toggle');
            await menu.click();
            await tab.keyboard.press('Escape');
            assert.equal(await menu.getAttribute('aria-expanded'), 'false');
            await menu.click();
        }
        const link = tab.locator('.sidebar a[href^="#"]').first();
        const hash = await link.getAttribute('href');
        await link.click();
        await tab.waitForURL(url => url.hash === hash);
        assert(!await tab.locator('body.nav-open').count());
        const figures = tab.locator('.guide-shot');
        assert(await figures.count() > 0);
        assert(await figures.evaluateAll(items => items.every(el => {
            const img = el.querySelector('a > img');
            return img?.alt && img.src === img.parentNode.href && img.loading === 'lazy' &&
                img.getAttribute('width') && img.getAttribute('height') && el.querySelector('details ol li');
        })));
        const first = figures.first();
        await first.scrollIntoViewIfNeeded();
        await first.locator('img').evaluate(img => img.decode());
        await first.locator('summary').click();
        await first.locator('details[open] li').first().waitFor();
        await checkWidth(tab);
        await screenshot(tab, file + '-reference-' + tab.viewportSize().width);
        if (await tab.locator('pre').count()) {
            const block = tab.locator('pre').first();
            await block.locator('.copy').click();
            assert.equal(await tab.evaluate(() => window.copied), (await block.locator('code').innerText()).trimEnd());
        }
    }
    await ctx.close();
    console.log('Standalone manuals passed · ' + (touch ? mobile : desktop).width);
}
try {
    for (const offline of [false, true]) {
        for (const touch of [false, true]) await check(offline, touch);
    }
    if (process.argv.includes('--all')) {
        for (const touch of [false, true]) await checkReferences(touch);
    }
    assert.deepEqual(errors, []);
} finally {
    await browser.close();
}
