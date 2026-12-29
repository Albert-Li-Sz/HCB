// Run from the repository root with node --test scripts/manual-figures/figures.test.mjs.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { optimizePng, readFigures, renderAll, validate } from '../manual-figures.mjs';
import { annotate } from './arrows.mjs';
import { drawFigure, inspectFigure } from './render.mjs';

const guide = await readFile(new URL('./data/README.md', import.meta.url), 'utf8');
const [diagonal, setup] = [...guide.matchAll(/```json\n([\s\S]*?)\n```/g)].flatMap((m) => JSON.parse(m[1]));
const pairing = {
    ...diagonal, id: 'pairing',
    steps: diagonal.steps.map((step, i) => ({ ...step, from: i ? 'right' : 'left' })),
};

async function scratch(t) {
    const dir = 'test-output/deploy-next/figures';
    await mkdir(dir, { recursive: true });
    const tmp = await mkdtemp(join(dir, 'test-'));
    t.after(() => rm(tmp, { recursive: true, force: true }));
    return tmp;
}

test('screen and flow use distinct fields, correct point units and safe file names', () => {
    validate(pairing);
    validate(setup);
    for (const overrides of [
        { title: '  ' }, { id: '../outside' }, { id: 'guide-duplicate' }, { steps: [] },
        { src: 'image.svg' }, { crop: [1.1, 2, 3, 4] }, { layout: 'path' }, { typo: true },
        { steps: [{ label: '按钮' }] }, { steps: [{ label: '按钮', at: [1, 2], box: [0, 0, 1, 1] }] },
    ]) assert.throws(() => validate({ ...pairing, ...overrides }));
    assert.throws(() => validate({ ...setup, steps: pairing.steps }));
    assert.throws(() => validate({ ...setup, steps: [...setup.steps, ...setup.steps, ...setup.steps] }));
});

test('topic and id filters fail loudly for misspellings and duplicate outputs', async (t) => {
    const dataDir = await scratch(t);
    await writeFile(join(dataDir, 'one.json'), JSON.stringify([pairing]));
    const taggedSetup = { ...setup, tags: ['install'] };
    await writeFile(join(dataDir, 'two.json'), JSON.stringify([taggedSetup]));
    assert.deepEqual(await readFigures({ dataDir, topics: ['one'] }), [pairing]);
    assert.deepEqual(await readFigures({ dataDir, ids: [setup.id] }), [taggedSetup]);
    assert.deepEqual(await readFigures({ dataDir, tags: ['install'] }), [taggedSetup]);
    assert.deepEqual(await readFigures({ dataDir, tags: ['screen'] }), [pairing]);
    await assert.rejects(readFigures({ dataDir, tags: ['other'] }), /unknown or empty tag/);
    await assert.rejects(readFigures({ dataDir, topics: ['one'], ids: [setup.id] }), /unknown id/);
    await assert.rejects(readFigures({ dataDir, topics: ['three'] }), /unknown topic/);
    await writeFile(join(dataDir, 'three.json'), JSON.stringify([setup]));
    await assert.rejects(readFigures({ dataDir }), /duplicate id/);
});

test('real Chromium honors crops and preserves screenshots, repeat renders are byte-identical', async (t) => {
    const outDir = await scratch(t);
    const right = {
        id: 'registration', src: 'docs/images/manual/rc8-sites.png', title: '设置报名截止时间',
        crop: [890, 42, 462, 618],
        steps: [
            { at: [1055, 276], box: [1010, 259, 240, 36], label: '设置时间' },
            { at: [1055, 410], box: [1010, 370, 240, 80], label: '邀请队伍' },
        ],
    };
    const list = {
        id: 'large-list', title: '逐一检查', layout: 'list',
        steps: [
            { label: 'Institute of Computing and Applied Mathematics 海外校友队', detail: '`A_REALLY_LONG_CODE_IDENTIFIER_`' },
            { label: '验证', detail: '检查字段与数据格式。' },
        ],
    };
    const mobile = {
        id: 'mobile', src: 'scoreboard-mobile.jpg', title: '查看分榜',
        steps: [{ at: [160, 202], box: [79, 186, 198, 44], label: '选择队伍范围' }],
    };
    const batch = [
        pairing, setup, right, list, { ...setup, id: 'fold', steps: [...setup.steps, ...setup.steps] },
        mobile, { ...pairing, id: 'pairing-again' }, { ...right, id: 'registration-again' },
    ];
    const result = await renderAll(batch, { outDir });
    assert.deepEqual(result.map((r) => r.layout), ['bottom', 'path', 'right', 'list', 'path', 'right', 'bottom', 'right']);
    // Reusing a scaled crop in the same browser must not introduce interpolation drift.
    for (const [a, b] of [[0, 6], [2, 7]]) assert((await readFile(result[a].path)).equals(await readFile(result[b].path)));
    const [first, second] = result[0].arrows;
    assert.equal(first.from, 'left');
    assert.equal(second.from, 'right');
    assert(Math.abs(first.tip.x - ((405 - 215) * 1200 / 940 - 6)) < 0.01);
    assert(Math.abs(second.tip.x - ((829 + 127 - 215) * 1200 / 940 + 6)) < 0.01);
    assert.equal(first.tip.y, second.tip.y);
    assert(first.marker.x + first.marker.r < first.tip.x);
    assert(second.marker.x - second.marker.r > second.tip.x);
    for (const r of result) {
        assert.equal(r.width, 1280);
        assert(r.height > 200 && r.height < 2000);
        const png = await readFile(r.path);
        assert.deepEqual(optimizePng(png), png);
        assert.equal(png.length, r.bytes);
        assert.equal(png.readUInt32BE(16), r.width);
        assert.equal(png.readUInt32BE(20), r.height);
    }
    await renderAll(batch, { outDir, verify: true });
    assert.equal((await readdir(outDir)).length, batch.length);
});

test('wide boxes support forced and automatic diagonal routes without changing point annotations', async () => {
    const [example] = await readFigures({ topics: ['figures-help'] });
    assert.deepEqual(example, diagonal);
    const auto = {
        ...example, id: 'only-diagonal',
        // Only diagonal badges can fit into the narrow upper and lower margins.
        steps: [
            { at: [450, 462], box: [225, 290, 450, 345], label: '第一处' },
            { at: [918, 462], box: [690, 290, 455, 345], label: '第二处' },
        ],
    };
    const points = {
        ...example, id: 'points',
        steps: example.steps.map(({ at, label, from }) => ({ at, label, from })),
    };
    const [forced, automatic, original] = await renderAll([example, auto, points], { check: true });
    const [, sy, sw, sh] = example.crop;
    const scale = Math.round(1200 * sh / sw) / sh;
    for (const [i, { box, from, at }] of example.steps.entries()) {
        assert.equal(forced.arrows[i].from, from);
        const bottom = (box[1] + box[3] - sy) * scale;
        assert(Math.abs(forced.arrows[i].tip.y - bottom - 8 / Math.SQRT2) < 0.01);
        const pointBottom = (at[1] - sy) * scale + 9;
        assert(Math.abs(original.arrows[i].tip.y - pointBottom - 6 / Math.SQRT2) < 0.01);
        assert.match(automatic.arrows[i].from, /^(top|bottom)-(left|right)$/);
    }
});

test('invalid coordinates, blocked arrows, unknown icons and low contrast are detected', async (t) => {
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
    t.after(() => browser.close());
    const page = await browser.newPage({ offline: true });
    const css = await readFile(new URL('./guide.css', import.meta.url), 'utf8');
    await page.setContent(`<!doctype html><style>${css}</style><main></main>`);
    const data = 'data:image/png;base64,' + await readFile('docs/images/manual/rc8-seat.png', 'base64');
    const draw = (overrides) => page.evaluate(drawFigure, { item: { ...pairing, ...overrides }, data });
    await assert.rejects(draw({ crop: [0, 0, 5000, 80] }), /crop outside/);
    await draw({});
    const route = (steps) => page.evaluate(annotate, { ...pairing, steps });
    await assert.rejects(route([{ at: [0, 0] }]), /outside crop/);
    await assert.rejects(route([{ at: [400, 500], box: [0, 0, 500, 600] }]), /box outside crop/);
    await assert.rejects(route([{ at: [222, 520], from: 'left' }]), /no clear arrow route/);
    await assert.rejects(route([diagonal.steps[0], { at: [550, 610], box: [460, 583, 200, 100] }]), /step 1 has no clear arrow route/);
    await assert.rejects(route([{ at: [450, 520], from: 'left' }, { at: [450, 525], from: 'left' }]), /arrows would overlap/);
    await assert.rejects(page.evaluate(drawFigure, {
        item: { ...setup, steps: [{ label: '测试', icon: 'unknown' }, setup.steps[1]] },
    }), /unknown flow icon/);
    await page.evaluate(drawFigure, { item: setup });
    await page.locator('h1').evaluate((el) => el.style.transform = 'translateY(190px)');
    await assert.rejects(page.evaluate(inspectFigure), /overlapping text/);
    await page.evaluate(drawFigure, { item: setup });
    await page.addStyleTag({ content: 'h1 { color: white }' });
    await assert.rejects(page.evaluate(inspectFigure), /low contrast/);
});

test('check mode writes nothing and a failed batch leaves no partial output', async (t) => {
    const outDir = await scratch(t);
    await renderAll([pairing], { outDir, check: true });
    assert.deepEqual(await readdir(outDir), []);
    await assert.rejects(renderAll([setup, { ...pairing, crop: [0, 0, 1, 1] }], { outDir }), /outside crop/);
    assert.deepEqual(await readdir(outDir), []);
});
