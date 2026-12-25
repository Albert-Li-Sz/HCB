// Paired local measurements. Only the CC HTML and Monaco are real here. Hydro
// and NSH use the same isolated fixtures as the UI checks. No physical inputs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { verifyCC } from './check-cc.mjs';

const themeDir = resolve(import.meta.dirname, '../node_modules/@hydrooj/ui-default/public');
const theme = readFileSync(resolve(themeDir, readdirSync(themeDir).find(s => /^theme-.*\.css$/.test(s))), 'utf8');
const roots = process.argv.slice(2);
if (!roots.length) roots.push('.');
const rounds = Number(process.env.HCB_PROFILE_ROUNDS || 10);
assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 100);
const switches = Number(process.env.HCB_PROFILE_SWITCHES || 4);
assert.ok(Number.isInteger(switches) && switches > 0 && switches <= 200 && switches % 2 === 0);
const versions = [];
for (const root of roots) {
    const { version } = JSON.parse(readFileSync(resolve(root, 'cc/nsh.json'), 'utf8'));
    const { buildShell } = await import(pathToFileURL(resolve(root, 'cc/bundle.mjs')).href);
    versions.push({ version, html: await buildShell() });
}

function stats(array) {
    assert.ok(array.length);
    const a = [...array].sort((x, y) => x - y);
    const ms = quantile => +a[Math.ceil(a.length * quantile) - 1].toFixed(2);
    return { n: a.length, p50Ms: ms(.5), p95Ms: ms(.95) };
}

async function record(page) {
    await page.evaluate(() => {
        // The canvases never see a real desktop or a camera.
        window.testRecorders = [[1280, 720], [640, 360]].map(([w, h]) => {
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            const stream = canvas.captureStream(12);
            const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
            let frame = 0;
            const timer = setInterval(() => {
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, w, h);
                ctx.fillStyle = '#000';
                for (let i = 0; i < h / 18; i++) ctx.fillText('sample ' + (frame + i), 8 + (frame % 500), i * 18);
                frame++;
            }, 1000 / 12);
            const meter = { recorder, timer, bytes: 0 };
            recorder.ondataavailable = e => { meter.bytes += e.data.size; };
            recorder.start(400);
            return meter;
        });
    });
    await page.waitForFunction(() => window.testRecorders.every(x => x.bytes > 0));
}

async function measure(browser, { page, url, enter, frame, open, sidebar, editor, click, value }, video, result) {
    const processStats = await browser.newBrowserCDPSession();
    const sample = async () => {
        const { processInfo } = await processStats.send('SystemInfo.getProcessInfo');
        const cpu = processInfo.reduce((total, p) => total + p.cpuTime, 0);
        const pids = processInfo.map(p => p.id).join(',');
        const rss = process.platform === 'win32' ? undefined :
            execFileSync('ps', ['-o', 'rss=', '-p', pids], { encoding: 'utf8' }).trim().split(/\s+/)
                .reduce((sum, n) => sum + Number(n), 0) / 1024;
        return { cpu, rss };
    };
    const timed = async (name, run) => {
        const begin = performance.now();
        await run();
        result[name].push(performance.now() - begin);
    };
    await timed('startup', async () => {
        await page.goto(url);
        await page.locator('#address').waitFor();
    });
    await page.evaluate(css => { window.hydroTheme = css; }, theme);
    await timed('enter', async () => {
        await enter();
        await frame.getByRole('link', { name: '成绩表' }).waitFor();
    });
    await timed('boardRequest', async () => {
        await frame.getByRole('link', { name: '成绩表' }).click();
        await page.waitForFunction(() => window.operations.some(o => o.action === 'board'));
    });
    await timed('problem', async () => {
        await open();
        await frame.locator('[data-fragment-id="problem-description"]').waitFor();
        await value('');
    });
    if (video) await record(page);
    // Separate Playwright's click/locator polling from elapsed time in the
    // actual workspace. Both panels must finish for each selected problem.
    await page.evaluate(() => {
        document.addEventListener('click', event => {
            if (event.target.closest('[data-do="question"]'))
                window.panelTiming = { start: performance.now() };
        }, true);
        window.addEventListener('message', event => {
            const time = window.panelTiming;
            if (!time || event.data?.type !== 'ready') return;
            for (const id of ['hydro', 'submission']) {
                if (event.source === document.getElementById(id)?.contentWindow)
                    time[id] = performance.now() - time.start;
            }
        });
    });
    for (let i = 0; i < switches; i++) {
        const target = i % 2 ? 'A' : 'B';
        await timed('switch', async () => {
            await click(target);
            await sidebar.locator(':is(textarea.inputarea, .native-edit-context)[aria-label*="' + target + ' 题在线编程"]').waitFor({ state: 'attached' });
            await value('');
        });
        await page.waitForFunction(() => window.panelTiming?.hydro && window.panelTiming.submission);
        const panels = await page.evaluate(() => window.panelTiming);
        result.statementReady.push(panels.hydro);
        result.editorReady.push(panels.submission);
        result.bothReady.push(Math.max(panels.hydro, panels.submission));
        assert.equal(await editor.evaluate(el => el.ownerDocument.defaultView.monaco.editor.getModels().length), 1);
    }
    await sidebar.locator('.view-lines').click({ position: { x: 4, y: 10 } });
    await editor.evaluate(el => {
        const win = el.ownerDocument.defaultView;
        win.samples = [];
        let down;
        win.addEventListener('keydown', e => {
            if (e.key.length === 1) down = win.performance.now();
        }, true);
        win.editor.onDidChangeModelContent(() => {
            const start = down;
            down = undefined;
            if (start != null) win.requestAnimationFrame(() => win.samples.push(win.performance.now() - start));
        });
    });
    const before = await sample();
    const start = performance.now();
    const source = 'int answer = 0; int leftIndex = 7; answer = leftIndex + 1234; ';
    await page.keyboard.type(source, { delay: 21 });
    const middle = await sample();
    await page.keyboard.type(source, { delay: 21 });
    await value(source + source);
    await editor.evaluate(el => new Promise(resolve => {
        const win = el.ownerDocument.defaultView;
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
    }));
    const end = performance.now();
    const after = await sample();
    const keys = await editor.evaluate(el => el.ownerDocument.defaultView.samples);
    assert.equal(keys.length, 2 * source.length);
    result.input.push(...keys);
    result.cpu.push((after.cpu - before.cpu) * 100000 / (end - start));
    for (const { rss } of [before, middle, after]) if (rss) result.rss.push(rss);
    if (video) {
        const bytes = await page.evaluate(() => Promise.all(window.testRecorders.map(({ recorder, timer }) =>
            new Promise(resolve => {
                recorder.onstop = () => {
                    for (const track of recorder.stream.getTracks()) track.stop();
                    resolve(window.testRecorders.find(x => x.recorder === recorder).bytes);
                };
                clearInterval(timer);
                recorder.stop();
            }))));
        assert.ok(bytes.every(n => n > 0));
    }
    await processStats.detach();
}

const groups = new Map();
for (let i = 0; i < rounds; i++) {
    for (const { version, html } of i % 2 ? [...versions].reverse() : versions) {
        for (const video of i % 2 ? [true, false] : [false, true]) {
            const key = version + '/' + video;
            if (!groups.has(key)) groups.set(key, { startup: [], enter: [], boardRequest: [], problem: [], switch: [],
                statementReady: [], editorReady: [], bothReady: [], input: [], cpu: [], rss: [] });
            const browser = await chromium.launch({
                ...process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
                headless: true,
            });
            try {
                await verifyCC(browser, 'http://cc.localhost', { html, run: data => measure(browser, data, video, groups.get(key)) });
                console.log('OK CC browser sample', key, i + 1);
            } finally { await browser.close(); }
        }
    }
}
for (const [key, { cpu, rss, ...times }] of groups) {
    const results = Object.fromEntries(Object.entries(times).map(([kind, values]) => [kind, stats(values)]));
    console.log('Profile CC', JSON.stringify({ key, ...results, cpuMeanPct: +(cpu.reduce((x, y) => x + y, 0) / cpu.length).toFixed(1),
        peakSampledRssMiB: rss.length ? Math.ceil(Math.max(...rss)) : null }));
}
