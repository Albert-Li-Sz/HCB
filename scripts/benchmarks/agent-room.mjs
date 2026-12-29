// Run with node scripts/benchmarks/agent-room.mjs [baseline-commit].
// Both revisions run in one browser. Only the status transport and scheduler
// are stubbed. This measures local polling work, excluding network and paint.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = new URL('../../', import.meta.url);
const revision = process.argv[2] ?? '7c178fe';
assert.match(revision, /^[0-9a-f]{7,40}$/i, 'Expected a baseline Git commit hash');
const room = 'submit-client/room.html';
const previous = execFileSync('git', ['show', revision + ':' + room], { cwd: fileURLToPath(root), encoding: 'utf8' });
const current = await readFile(new URL(room, root), 'utf8');
const { names } = JSON.parse(await readFile(new URL('logos/index.json', root), 'utf8'));
const image = await readFile(new URL(`logos/png/${names['nanjing university']}.png`, root));
const sample = {
    state: 'waiting', online: true, id: 'a5d08fc6a1bf000000000011', siteId: 'east', siteName: '东校区主馆',
    title: '大学生程序设计竞赛', english: 'Collegiate Programming Contest', seat: 'A-01',
    beginAt: Date.UTC(2026, 9, 1, 9), unlockAt: Date.UTC(2026, 9, 1, 8, 45),
    teamName: '星河队', teamEnglish: 'Team Galaxy', school: '南京大学', logo: '/logo', logoVersion: 'nj-u',
    canCorrect: true, canBind: false, now: Date.UTC(2026, 9, 1, 8),
};

async function prepare(browser, source) {
    const page = await browser.newPage({
        viewport: { width: 1366, height: 768 }, timezoneId: 'UTC', reducedMotion: 'reduce', serviceWorkers: 'block',
    });
    await page.route('**/*', route => {
        const { origin, pathname } = new URL(route.request().url());
        if (origin !== 'http://127.0.0.1') return route.abort();
        if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: source });
        if (pathname === '/status') return route.fulfill({ json: sample });
        if (pathname === '/logo') return route.fulfill({ contentType: 'image/png', body: image });
        return route.abort();
    });
    await page.goto('http://127.0.0.1/');
    await page.locator('#emblem img').waitFor({ timeout: 5000 });
    await page.evaluate(async data => {
        clearTimeout(timer);
        schedulePoll = () => {};
        let tick = 0;
        const input = JSON.stringify(data);
        request = async path => {
            if (path !== '/status') throw new Error('Unexpected request during an idle wait');
            return { ok: true, status: 200, json: async () => ({ ...JSON.parse(input), now: data.now + (++tick % 1000) * 2500 }) };
        };
        for (let i = 0; i < 200; i++) await poll();
        window.completedPolls = () => tick;
    }, sample);
    return page;
}

async function measure(page) {
    return page.evaluate(async () => {
        const n = 10000;
        const startTick = window.completedPolls();
        const start = performance.now();
        for (let i = 0; i < n; i++) await poll();
        const elapsed = performance.now() - start;
        let mutations = 0;
        const observer = new MutationObserver(records => { mutations += records.length; });
        observer.observe(document.querySelector('main'), { attributes: true, subtree: true, childList: true, characterData: true });
        for (let i = 0; i < 100; i++) await poll();
        await Promise.resolve();
        observer.disconnect();
        if (window.completedPolls() - startTick !== n + 100 || document.querySelector('#team-zh').textContent !== '座位 A1 · 星河队') {
            throw new Error('A status refresh was skipped or lost the team identity');
        }
        return { usPerRefresh: elapsed * 1000 / n, mutationsPer100: mutations };
    });
}

const browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
});
try {
    const pages = [await prepare(browser, previous), await prepare(browser, current)];
    const samples = [[], []];
    for (let run = 0; run < 7; run++) {
        for (const i of (run % 2 === 0 ? [0, 1] : [1, 0])) {
            samples[i].push(await measure(pages[i]));
        }
    }
    const median = key => samples.map(rows => rows.map(row => row[key]).sort((a, b) => a - b)[3]);
    const [before, after] = median('usPerRefresh');
    console.log(JSON.stringify({
        browser: browser.version(), revision, samples, medianMicroseconds: [before, after],
        percentLessTime: (1 - after / before) * 100, medianMutationsPer100: median('mutationsPer100'),
    }, null, 2));
} finally {
    await browser.close();
}
