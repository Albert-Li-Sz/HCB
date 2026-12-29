// Run after pnpm build and pnpm preview. Compare a checkout with an earlier
// version by mounting both sets of board scripts into the same preview DOM.
// node test/board-performance.mjs --base <git-rev> [--port 18900]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';

const { values } = parseArgs({ options: { port: { type: 'string', default: '18900' }, base: { type: 'string' } } });
assert.match(values.port, /^\d+$/);
if (values.base) assert.match(values.base, /^[\w][\w./~-]*$/);
const origin = 'http://127.0.0.1:' + values.port;
const median = samples => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
const source = (revision, file) => revision
    ? execFileSync('git', ['show', revision + ':client/' + file], { encoding: 'utf8' })
    : readFileSync(new URL('../client/' + file, import.meta.url), 'utf8');

// Use the real settings page and profile schema, with synthetic, distinguishable
// participants. Every manual board is saved and initially collapsed.
async function rosterFixture() {
    const response = await fetch(origin + '/contest/demo/xcpcio-settings');
    assert.ok(response.ok, 'run pnpm preview in a second terminal');
    const html = await response.text();
    const pattern = /(<script [^>]*id="xp-data"[^>]*>)([\s\S]+?)(<\/script>)/;
    const data = JSON.parse(html.match(pattern)[2]);
    data.teams = Array.from({ length: 800 }, (_, i) => ({
        ...data.teams[i % data.teams.length], team_id: String(i + 1), name: '参赛选手 ' + (i + 1), username: 'user' + (i + 1),
    }));
    data.settings.manualBoards = Array.from({ length: 8 }, (_, i) => ({
        id: 'g-' + i, name: '考场 ' + (i + 1), teamIds: data.teams.filter((_, j) => j % 8 === i).map(t => t.team_id),
    }));
    return html.replace(pattern, (_, prefix, payload, suffix) => prefix + JSON.stringify(data).replaceAll('<', '\\u003c') + suffix);
}

async function liveProjection(page) {
    await page.goto(origin + '/contest/demo/xcpcio-public?fixture=venue', { waitUntil: 'networkidle' });
    await page.locator('.xp-team-row .xp-mobile-result').first().waitFor({ state: 'attached' });
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const scriptTime = async () => (await session.send('Performance.getMetrics')).metrics.find(m => m.name === 'ScriptDuration').value;
    const start = await scriptTime();
    const result = await page.evaluate(async () => {
        const table = document.querySelector('table.standings');
        const mounted = [...table.querySelectorAll('tr.xp-team-row')];
        const seen = new MutationObserver(records => { writes += records.length; });
        let writes = 0;
        seen.observe(table, { subtree: true, attributes: true, characterData: true, childList: true });
        for (let i = 0; i < 24; i++) {
            const row = mounted[i % mounted.length];
            const solved = row.querySelector('.xp-col-solved');
            const count = Number(solved.textContent) + 1;
            solved.textContent = String(count);
            await Promise.resolve(); // let mutation observers request their animation frame first
            await new Promise(requestAnimationFrame);
            if (row.querySelector('.xp-mobile-result strong').textContent !== count + ' 题') throw Error('stale score');
        }
        seen.disconnect();
        return { mounted: mounted.length, writes };
    });
    assert.ok(result.mounted >= 24, 'expected at least 24 active standings rows');
    return { ...result, script: 1000 * (await scriptTime() - start) };
}

async function sample(browser, fixture, revision) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const assets = new Map(['settings.js', 'member-filter.mjs', 'enhanced.css', 'board-ui.js', 'board-filter.mjs'].map(name => [name, source(revision, name)]));
    try {
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
            if (url.pathname === '/contest/demo/xcpcio-settings') return route.fulfill({ body: fixture, contentType: 'text/html' });
            const name = url.pathname.split('/').at(-1);
            if (!assets.has(name)) return route.continue();
            let body = assets.get(name);
            if (name === 'settings.js') {
                body = 'performance.mark("render-start");\n' + body
                    + '\ndocument.body.getBoundingClientRect();performance.measure("render", "render-start");';
            }
            // The previous stylesheet forced hidden checkbox labels to stay
            // visible. Require correct visibility for both timed versions.
            if (name === 'enhanced.css') body += '\n#xp-boards .xp-member-picker [hidden]{display:none!important}';
            return route.fulfill({ body, contentType: name.endsWith('css') ? 'text/css' : 'text/javascript' });
        });
        await page.goto(origin + '/contest/demo/xcpcio-settings#manual-boards');
        assert.deepEqual(errors, []);
        const initial = await page.evaluate(() => performance.getEntriesByName('render')[0].duration);
        const picker = page.locator('.xp-member-picker').first();
        await picker.locator('summary').click();
        await picker.locator('.xp-member').last().waitFor({ state: 'attached' });
        const result = await picker.evaluate(element => {
            const search = element.querySelector('.xp-search');
            const list = element.querySelector('.xp-members');
            const timings = [], counts = [];
            // One complete search-and-backspace sequence per sample. Force
            // layout at every keystroke, without including Playwright IPC.
            for (let i = 0; i < 8; i++) {
                let ms = 0;
                for (const query of ['u', 'us', 'use', 'user', 'user3', 'user37', 'user3', 'user', '']) {
                    search.value = query;
                    const t0 = performance.now();
                    search.dispatchEvent(new Event('input', { bubbles: true }));
                    void list.scrollHeight;
                    ms += performance.now() - t0;
                    if (!i) counts.push([...list.querySelectorAll('.xp-member')].filter(e => e.getClientRects().length).length);
                }
                if (i) timings.push(ms);
            }
            return { timings, counts };
        });
        assert.deepEqual(result.counts, [800, 800, 800, 800, 111, 11, 111, 800, 800]);
        const live = await liveProjection(page);
        assert.deepEqual(errors, []);
        return { initial, search: median(result.timings), ...live };
    } finally {
        await page.close();
    }
}

const fixture = await rosterFixture();
const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
try {
    console.log('Chromium', browser.version(), '800 participants, 8 boards, milliseconds');
    const results = new Map((values.base ? [values.base, undefined] : [undefined]).map(rev => [rev, []]));
    for (let i = 0; i < 6; i++) {
        const order = [...results.keys()];
        if (i % 2 === 1) order.reverse();
        for (const rev of order) {
            const times = await sample(browser, fixture, rev);
            if (i) results.get(rev).push(times);
        }
    }
    for (const [rev, data] of results) {
        console.log(rev ?? 'working tree', JSON.stringify({
            samples: data, medianInitial: median(data.map(d => d.initial)), medianSearch: median(data.map(d => d.search)),
            medianLiveScript: median(data.map(d => d.script)), medianTableWrites: median(data.map(d => d.writes)),
        }));
    }
} finally {
    await browser.close();
}
