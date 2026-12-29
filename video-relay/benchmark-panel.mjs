// node video-relay/benchmark-panel.mjs [path to a historical video-relay]
// No external traffic. The regular browser, panel scripts, CSS, input handler,
// search + table layout run against a 1,600-stream fixture for both revisions.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const current = fileURLToPath(new URL('.', import.meta.url));
const previous = process.argv[2] && resolve(process.argv[2]);
const origin = 'https://relay.test';
const base = origin + '/relay/admin/';
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
async function measure(directory, round) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const streams = Array.from({ length: 1600 }, (_, i) => ({
        contest: 'system/' + String(1 + Math.floor(i / 800)).padStart(24, '0'),
        title: '校际程序设计竞赛', label: '机位 ' + String.fromCharCode(65 + Math.floor(i / 200)) + '-' + String(1 + Math.floor(i / 2) % 100).padStart(3, '0'),
        device: String(Math.floor(i / 2)).padStart(32, '0'), stream: i % 2 ? 'webcam' : 'screen', viewers: i % 3,
        rx: 2 ** 32 + i, tx: 2 ** 31 + i,
    }));
    await page.route('**/*', route => {
        const url = route.request().url();
        if (!url.startsWith(base)) return route.abort();
        const name = url.slice(base.length);
        if (['', 'admin.js', 'admin.css'].includes(name)) {
            return route.fulfill({ path: resolve(directory, name || 'admin.html') });
        }
        if (name !== 'api') return route.abort();
        const { action } = route.request().postDataJSON();
        if (action === 'metrics') return route.fulfill({ json: { at: Date.now(), streams, storage: {}, node: origin, hydro: origin } });
        if (action === 'recordings') return route.fulfill({ json: { contests: [] } });
        throw Error(action);
    });
    await page.goto(base + '#live');
    await page.locator('#pages').filter({ hasText: '1600 路' }).waitFor();
    const result = await page.evaluate(() => {
        const search = document.getElementById('search');
        const list = document.getElementById('streams');
        const pages = document.getElementById('pages');
        const labels = ['A-023', 'B-068', 'C-019', 'D-072', 'E-039', 'F-100', 'G-001', 'H-094'];
        function type(label) {
            const start = performance.now();
            for (const q of [label[0], label.slice(0, 2), label.slice(0, 3), label.slice(0, 4), label, '']) {
                search.value = q;
                search.dispatchEvent(new InputEvent('input', { bubbles: true }));
                // Include the cost of layout for the displayed results.
                if (!list.offsetHeight) throw Error('Missing stream table');
                if (q === label && (!list.textContent.includes(label) || !pages.textContent.startsWith('2 路'))) {
                    throw Error('Unexpected matches for ' + q);
                }
            }
            if (!pages.textContent.startsWith('1600 路')) throw Error('Reset did not restore the list');
            return performance.now() - start;
        }
        // Warm up the JS engine, then time complete manual-search sequences.
        labels.forEach(type);
        const ms = [];
        for (let i = 0; i < 7; i++) {
            ms.push(Number((labels.reduce((sum, label) => sum + type(label), 0) / labels.length).toFixed(3)));
        }
        return { samplesMs: ms, medianMs: [...ms].sort((a, b) => a - b)[3] };
    });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(JSON.stringify({
        version: directory === current ? 'current' : 'baseline', round,
        browser: browser.version(), streams: streams.length, inputsPerSearch: 6, ...result,
    }));
    return result.medianMs;
}

try {
    if (previous) {
        const samples = new Map([[previous, []], [current, []]]);
        for (let round = 1; round <= 5; round++) {
            for (const dir of round % 2 ? [previous, current] : [current, previous]) {
                samples.get(dir).push(await measure(dir, round));
            }
        }
        const median = dir => samples.get(dir).sort((a, b) => a - b)[2];
        const baselineMs = median(previous), currentMs = median(current);
        console.log(JSON.stringify({ baselineMs, currentMs, reductionPercent: Number((100 - currentMs * 100 / baselineMs).toFixed(2)) }));
    } else await measure(current, 1);
} finally {
    await browser.close();
}
