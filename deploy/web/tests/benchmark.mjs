// Measure the actual queue module in Chrome, alternating the order of the two
// paths. Baseline renders the same 50 visible rows from scratch, not 800 DOM
// rows. Both paths parse all 800 records and perform the same filtering, status
// aggregation, pagination and synchronous layout. No network or transfer speed
// claim is made by this client-side measurement.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { launch, activeState, fixture, output } from './fixture.mjs';

const browser = await launch();
const results = {
    browser: browser.version(), platform: process.platform + '-' + process.arch,
    workload: '800 valid deployment records. All reports advance each tick. 50 visible rows. Cold visible-row rebuild vs retained keyed rows. Milliseconds, lower is better.',
    runs: [],
};
const percentile = (samples, p) => {
    const list = [...samples].sort((a, b) => a - b);
    return Number(list[Math.floor((list.length - 1) * p)].toFixed(3));
};
const stats = samples => ({ median: percentile(samples, .5), p95: percentile(samples, .95) });
const gain = (a, b) => Number(((a.median - b.median) * 100 / a.median).toFixed(1));

try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
        const data = activeState();
        const { page, errors } = await fixture(browser, data, { viewport: { width, height }, reducedMotion: 'reduce' });
        const raw = await page.evaluate(async data => {
            const { Queue } = await import('/queue.js');
            document.querySelector('#gate').hidden = true;
            document.querySelector('#workspace').hidden = false;
            const content = document.querySelector('#content');
            const queue = new Queue(content, () => {}, 'batch-1');
            const now = Date.now();
            const makeSnapshot = step => {
                for (const m of data.machines) {
                    m.report.bytes = Math.floor(m.report.total * (10 + step + m.order % 10) / 100);
                    m.seenAt = now + step * 3000;
                }
                data.batches[0].streamBytes = data.machines[0].report.bytes;
                return JSON.stringify(data);
            };
            const raw = {
                rebuild: { total: [], render: [] }, keyed: { total: [], render: [] },
                warmup: 8, samples: 48, sourceBytes: 0,
            };
            const render = (mode, snapshot, stamp, sample) => {
                const a = performance.now();
                const parsed = JSON.parse(snapshot);
                const b = performance.now();
                if (mode === 'rebuild') {
                    queue.tbody.replaceChildren();
                    queue.rows.clear();
                }
                queue.render(parsed, stamp);
                const h = queue.tbody.getBoundingClientRect().height;
                const c = performance.now();
                if (!h || queue.tbody.childElementCount !== 50) throw Error('Queue not rendered');
                if (sample) {
                    raw[mode].render.push(c - b);
                    raw[mode].total.push(c - a);
                }
            };
            for (let i = 1; i <= raw.warmup + raw.samples; i++) {
                const snapshot = makeSnapshot(i);
                const stamp = now + i * 3000;
                const before = makeSnapshot(i - 1);
                raw.sourceBytes = snapshot.length;
                const modes = i % 2 ? ['rebuild', 'keyed'] : ['keyed', 'rebuild'];
                let html;
                for (const mode of modes) {
                    // Restore the preceding tick and drain its layout work before timing.
                    render('keyed', before, stamp - 3000, false);
                    render(mode, snapshot, stamp, i > raw.warmup);
                    if (html && html !== content.innerHTML) throw Error('Divergent queue DOM');
                    html = content.innerHTML;
                }
            }
            return raw;
        }, data);
        assert.deepEqual(errors, []);
        const summary = { width, height, samples: raw.samples, warmup: raw.warmup, sourceBytes: raw.sourceBytes };
        for (const metric of ['render', 'total']) {
            const before = stats(raw.rebuild[metric]);
            const after = stats(raw.keyed[metric]);
            summary[metric] = { before, after, medianReductionPercent: gain(before, after) };
        }
        results.runs.push(summary);
        console.log(summary);
        await page.close();
    }
    await writeFile(output + 'performance.json', JSON.stringify(results, null, 2) + '\n');
    for (const run of results.runs) {
        assert.ok(run.render.medianReductionPercent >= 50, 'Less than 50% median render-time reduction');
    }
} finally {
    await browser.close();
}
