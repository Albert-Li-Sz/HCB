// Validate the current handbook, component manuals and repository guides.
// Historical release notes and archived manuals keep their original screenshots.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { readFigures } from '../manual-figures.mjs';

const markdown = new MarkdownIt({ html: true });
const sourceDir = normalize('docs/images/manual');
const guides = [
    'README.md', 'deploy/README.md', 'desktop/README.md', 'cc/README.md', 'media-worker/README.md',
    'docs/site/README.md', 'scripts/manual-figures/data/README.md', 'docs/index.html', 'docs/media-worker.html',
    ...['docs', 'docs/site/pages'].flatMap(dir => readdirSync(dir).filter(file => file.endsWith('.md')).map(file => join(dir, file))),
];
const anchors = new Map();

function targets(file) {
    if (anchors.has(file)) return anchors.get(file);
    const text = readFileSync(file, 'utf8');
    const ids = new Set([...text.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
    if (file.endsWith('.md')) {
        const tokens = markdown.parse(text, {});
        tokens.forEach((token, i) => {
            if (token.type !== 'heading_open') return;
            const title = tokens[i + 1].children.map(t => t.content).join('').toLowerCase();
            // Repository links and Pages differ in their handling of punctuation.
            ids.add(title.replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));
            ids.add(title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''));
        });
    }
    anchors.set(file, ids);
    return ids;
}

test('current manuals reference existing files, headings and annotated figures', async t => {
    const expected = new Set((await readFigures()).map(item => 'guide-' + item.id + '.png'));
    const rendered = new Set(readdirSync(sourceDir).filter(name => /^guide-.+\.png$/.test(name)));
    assert.deepEqual(rendered, expected, 'figure files and source IDs differ');
    const used = new Set();
    let count = 0;
    for (const file of guides) {
        const text = readFileSync(file, 'utf8');
        const html = file.endsWith('.html') ? text : markdown.render(text);
        let illustrated = false;
        for (const match of html.matchAll(/\b(src|href)="([^"]+)"/g)) {
            const url = match[2];
            if (/^(?:https?:|mailto:|data:|\/)/i.test(url)) continue;
            const [path, hash] = url.split('#');
            const local = decodeURIComponent(path.split('?')[0]);
            const target = normalize(local ? join(dirname(file), local) : file);
            const detail = file + ' → ' + url;
            assert(existsSync(target), detail);
            if (hash && /\.(md|html)$/.test(target)) assert(targets(target).has(decodeURIComponent(hash)), detail);
            if (match[1] === 'src' && dirname(target) === sourceDir && expected.has(basename(target))) {
                used.add(basename(target));
                illustrated = true;
            }
            count++;
        }
        assert(illustrated, file + ' has no annotated figure');
    }
    assert.deepEqual([...expected].filter(name => !used.has(name)), [], 'unused annotated figures');
    t.diagnostic(guides.length + ' manuals, ' + used.size + ' figures, ' + count + ' local references');
});
