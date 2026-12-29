// Offline renderer for annotated screenshots and process diagrams in the HCB manuals.
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { annotate } from './manual-figures/arrows.mjs';
import { drawFigure, inspectFigure } from './manual-figures/render.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const images = join(root, 'docs/images');
const defaults = { dataDir: join(root, 'scripts/manual-figures/data'), outDir: join(images, 'manual') };
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const usage = `node scripts/manual-figures.mjs [--topic <topic>] [--tag <tag>] [--id <id>] [--check | --verify]
  --topic name   Render data/name.json. Repeat to select multiple topics.
  --tag name     Select figures matching any tag, including the built-in screen and flow tags.
  --id name      Render guide-name.png. Repeat to select multiple figures.
  --check        Validate and lay out every selected figure in Chrome without writing files.
  --verify       Also compare the rendered PNG with the existing file on this host.
  --data-dir dir Read JSON arrays from dir instead of scripts/manual-figures/data.
  --out-dir dir  Write guide-*.png to dir instead of docs/images/manual.
  Set CHROME_PATH to an installed Chromium executable if Google Chrome is unavailable.`;

function ensure(condition, message) {
    if (!condition) throw new Error(message);
}

function fields(object, allowed, name) {
    ensure(object && typeof object === 'object' && !Array.isArray(object), `${name} must be an object`);
    for (const key of Object.keys(object)) ensure(allowed.includes(key), `unknown field ${name}.${key}`);
}

const hasText = (s) => typeof s === 'string' && s.trim().length > 0;
const coordinate = (a) => Array.isArray(a) && a.length === 2 && a.every((x) => Number.isFinite(x) && x >= 0);
const rect = (a) => Array.isArray(a) && a.length === 4 && coordinate(a.slice(0, 2)) && a.slice(2).every((x) => Number.isFinite(x) && x > 0);
const contains = ([x, y, w, h], [u, v]) => x <= u && y <= v && u < x + w && v < y + h;

export function validate(figure) {
    const screen = figure?.src !== undefined;
    fields(figure, ['id', 'title', 'caption', 'layout', 'steps', 'tags', ...screen ? ['src', 'crop'] : []], 'figure');
    ensure(typeof figure.id === 'string' && slug.test(figure.id) && !figure.id.startsWith('guide-'), 'expected lowercase id without guide- prefix');
    ensure(hasText(figure.title), 'missing title');
    ensure(figure.caption === undefined || hasText(figure.caption), 'caption must be nonempty');
    if (figure.tags !== undefined) {
        ensure(Array.isArray(figure.tags) && figure.tags.every((tag) => typeof tag === 'string' && slug.test(tag) && !['screen', 'flow'].includes(tag)), 'invalid tags (screen and flow are automatic)');
    }
    if (screen) {
        ensure(hasText(figure.src) && /\.(?:png|jpe?g)$/i.test(figure.src), 'src must be a PNG or JPEG path');
        ensure(figure.crop === undefined || rect(figure.crop) && figure.crop.every(Number.isSafeInteger), 'invalid crop [x, y, width, height]');
    }
    const layouts = screen ? ['right', 'bottom'] : ['path', 'list'];
    ensure(figure.layout === undefined || layouts.includes(figure.layout), `expected layout ${layouts.join(' or ')}`);
    const [min, max] = screen ? [1, 5] : [2, 6];
    ensure(Array.isArray(figure.steps) && figure.steps.length >= min && figure.steps.length <= max, `expected ${min}–${max} steps`);
    figure.steps.forEach((step, i) => {
        const name = `steps[${i}]`;
        fields(step, ['label', 'detail', ...screen ? ['at', 'box', 'from'] : ['icon']], name);
        ensure(hasText(step.label), `${name} needs a label`);
        ensure(step.detail === undefined || hasText(step.detail), `${name}.detail must be nonempty`);
        if (screen) {
            ensure(coordinate(step.at), `${name}.at must be an [x, y] point on the original screenshot`);
            if (step.box !== undefined) ensure(rect(step.box) && contains(step.box, step.at), `${name}.box must contain its target`);
            if (step.from !== undefined) ensure(['left', 'right', 'top', 'bottom', 'top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(step.from), `${name}.from is not a direction`);
        } else if (step.icon !== undefined) ensure(hasText(step.icon), `${name}.icon must name an icon`);
    });
}

async function source(src) {
    const file = await realpath(src.startsWith('docs/images/') ? resolve(root, src) : resolve(defaults.outDir, src));
    ensure(file.startsWith(await realpath(images) + sep) && !basename(file).startsWith('guide-'), 'use a source image in docs/images, excluding guide-*.png');
    const data = await readFile(file);
    return `data:image/${/\.png$/i.test(src) ? 'png' : 'jpeg'};base64,${data.toString('base64')}`;
}

export async function readFigures({ dataDir = defaults.dataDir, topics = [], tags = [], ids = [] } = {}) {
    const files = (await readdir(dataDir)).filter((file) => file.endsWith('.json')).sort();
    for (const topic of topics) ensure(files.includes(topic + '.json'), `unknown topic ${topic}`);
    const figures = new Map();
    for (const file of files) {
        if (topics.length && !topics.includes(file.slice(0, -5))) continue;
        try {
            const items = JSON.parse(await readFile(join(dataDir, file), 'utf8'));
            ensure(Array.isArray(items) && items.length, 'expected a nonempty JSON array');
            for (const item of items) {
                if (ids.length && !ids.includes(item?.id)) continue;
                try {
                    validate(item);
                    ensure(!figures.has(item.id), 'duplicate id');
                    figures.set(item.id, item);
                } catch (error) {
                    throw new Error(`${item?.id ?? '?'} • ${error.message}`);
                }
            }
        } catch (error) {
            throw new Error(`${file} • ${error.message}`);
        }
    }
    for (const id of ids) ensure(figures.has(id), `unknown id ${id}`);
    ensure(figures.size, `no figures found in ${dataDir}`);
    const matches = (item, tag) => (item.src ? 'screen' : 'flow') === tag || item.tags?.includes(tag);
    const selected = [...figures.values()];
    for (const tag of tags) ensure(selected.some((item) => matches(item, tag)), `unknown or empty tag ${tag}`);
    return tags.length ? selected.filter((item) => tags.some((tag) => matches(item, tag))) : selected;
}

// Chrome favors speed when encoding screenshots. Recompress only IDAT, preserving
// all scanlines, color information and other chunks byte-for-byte.
export function optimizePng(png) {
    const chunks = [];
    let start;
    let end;
    for (let pos = 8; pos < png.length;) {
        const length = png.readUInt32BE(pos);
        if (png.toString('ascii', pos + 4, pos + 8) === 'IDAT') {
            start ??= pos;
            end = pos + length + 12;
            chunks.push(png.subarray(pos + 8, end - 4));
        }
        pos += length + 12;
    }
    ensure(chunks.length, 'Chrome returned no PNG data');
    const data = deflateSync(inflateSync(Buffer.concat(chunks)), { level: 9 });
    if (data.length + 12 >= end - start) return png;
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write('IDAT', 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return Buffer.concat([png.subarray(0, start), chunk, png.subarray(end)]);
}

export async function renderAll(figures, { outDir = defaults.outDir, check = false, verify = false } = {}) {
    const css = await readFile(new URL('./manual-figures/guide.css', import.meta.url), 'utf8');
    const browser = await chromium.launch({
        ...process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
        // Force a single raster path. GPU tile resampling can differ by 1–2
        // channel levels between identical crops in the same browser session.
        args: ['--disable-gpu', '--disable-accelerated-2d-canvas', '--force-color-profile=srgb'],
    });
    const results = [];
    try {
        const page = await browser.newPage({
            viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, offline: true, locale: 'zh-CN', reducedMotion: 'reduce',
        });
        await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
            <style>${css}</style><body><main></main></body></html>`);
        for (const item of figures) {
            try {
                validate(item);
                const data = item.src ? await source(item.src) : null;
                const layout = await page.evaluate(drawFigure, { item, data });
                const arrows = item.src ? await page.evaluate(annotate, item) : [];
                const size = await page.evaluate(inspectFigure);
                const path = join(outDir, `guide-${item.id}.png`);
                const result = { id: item.id, path, layout, ...size, arrows };
                if (!check) {
                    const raw = await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, ...size }, animations: 'disabled' });
                    const png = optimizePng(raw);
                    ensure(png.readUInt32BE(16) === size.width && png.readUInt32BE(20) === size.height, 'PNG size does not match layout');
                    results.push({ result: { ...result, bytes: png.length }, png });
                } else results.push({ result });
            } catch (error) {
                throw new Error(`${item.id} • ${error.message}`);
            }
        }
    } finally {
        await browser.close();
    }
    // Render the entire batch successfully before changing any output.
    if (!check && !verify) await mkdir(outDir, { recursive: true });
    for (const { result, png } of results) {
        if (check) continue;
        const existing = await readFile(result.path).catch((error) => {
            if (error.code !== 'ENOENT') throw error;
        });
        if (existing?.equals(png)) continue;
        ensure(!verify, `${result.path} is missing or out of date`);
        const temp = result.path + '.' + process.pid + '.tmp';
        try {
            await writeFile(temp, png, { flag: 'wx' });
            await rename(temp, result.path);
        } finally {
            await rm(temp, { force: true });
        }
    }
    return results.map(({ result }) => result);
}

async function main() {
    const { values } = parseArgs({ options: {
        topic: { type: 'string', multiple: true }, id: { type: 'string', multiple: true }, tag: { type: 'string', multiple: true }, 'out-dir': { type: 'string' },
        'data-dir': { type: 'string' }, check: { type: 'boolean' }, verify: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) return console.log(usage);
    ensure(!values.check || !values.verify, 'select --check or --verify');
    const figures = await readFigures({ dataDir: values['data-dir'], topics: values.topic, tags: values.tag, ids: values.id });
    const results = await renderAll(figures, { outDir: values['out-dir'], check: values.check, verify: values.verify });
    for (const { path, width, height, layout, bytes } of results) {
        console.log(`${basename(path)}  ${layout}  ${width}×${height}` + (bytes ? `  ${Math.ceil(bytes / 1024)} KiB` : ''));
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch((error) => {
        console.error('manual-figures •', error.message);
        process.exitCode = 1;
    });
}
