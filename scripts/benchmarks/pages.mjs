// Build the previous and current copies with "node scripts/build-pages.mjs".
// node scripts/benchmarks/pages.mjs <path/to/previous/dist/pages> [dist/pages]
// Both copies receive the previous search.json, including spellings and links.
// This measures the input handler through first-page layout, excluding I/O,
// compositor work and time spent reading or scrolling to later results.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const [, , previous, candidate = 'dist/pages'] = process.argv;
assert(previous, 'Usage: node scripts/benchmarks/pages.mjs <previous/dist/pages> [dist/pages]');
const baseline = readFileSync(resolve(previous, 'search.json'));
const queries = [
    'h', 'hc', 'hcb', 'Agent', '机房', '安装', '比赛', '录制', 'IP', 'IP 地址', '打印', '打印 机房',
    '报名', '提交', '登录', '排障', '切换', '监考', '检查', '无匹配字符串', '',
];
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const median = samples => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const origin = 'http://127.0.0.1:8080/';

async function setup(folder) {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await tab.route('**/*', route => {
        const path = route.request().url().slice(origin.length);
        if (!route.request().url().startsWith(origin) || !['', 'site.js', 'site.css', 'favicon.png', 'images/hcb.png', 'search.json'].includes(path)) {
            return route.abort();
        }
        return route.fulfill(path === 'search.json' ? { body: baseline, contentType: 'application/json' } :
            { path: resolve(folder, path || 'index.html') });
    });
    await tab.goto(origin);
    await tab.locator('.search-button').click();
    await tab.waitForSelector('#results a');
    await tab.evaluate(() => document.fonts.ready);
    return tab;
}

async function verify(tab) {
    return tab.evaluate(queries => {
        const query = document.getElementById('query');
        return queries.map(value => {
            query.value = value;
            query.dispatchEvent(new Event('input'));
            // Wrapping round to the last item must also make offscreen results reachable.
            query.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
            const links = Array.from(document.querySelectorAll('#results a'));
            if (links.length && !links.at(-1).classList.contains('selected')) throw new Error('Cannot select last hit for ' + value);
            return links.map(a => [a.href, a.textContent, a.querySelector('mark')?.textContent]);
        });
    }, queries);
}

async function measure(tab) {
    return tab.evaluate(queries => {
        const field = document.getElementById('query');
        const pane = document.getElementById('results');
        const start = performance.now();
        for (const q of queries) {
            field.value = q;
            field.dispatchEvent(new Event('input'));
            // Flush layout after every keystroke, as a screen update would.
            if (!pane.getBoundingClientRect().width) throw new Error('Search hidden');
            if (pane.firstElementChild && !pane.firstElementChild.getBoundingClientRect().height) throw new Error('Hit hidden');
        }
        return performance.now() - start;
    }, queries);
}

try {
    const tabs = [await setup(previous), await setup(candidate)];
    const before = await verify(tabs[0]);
    assert.deepEqual(await verify(tabs[1]), before, 'Result order, paths, snippets or highlights changed');
    const samples = [[], []];
    for (let i = 0; i < 18; i++) {
        for (const j of i % 2 === 0 ? [0, 1] : [1, 0]) {
            await tabs[j].bringToFront();
            const cost = await measure(tabs[j]);
            if (i >= 3) samples[j].push(+cost.toFixed(2));
        }
    }
    const [oldMs, newMs] = samples.map(median);
    console.log(JSON.stringify({
        browser: browser.version(), viewport: '1440x900', platform: process.platform + '-' + process.arch,
        baselineEntries: JSON.parse(baseline).length, queryCount: queries.length, results: before.map(r => r.length),
        oldMs, newMs, reductionPercent: +((1 - newMs / oldMs) * 100).toFixed(1), samplesMs: samples,
    }, null, 2));
} finally {
    await browser.close();
}
