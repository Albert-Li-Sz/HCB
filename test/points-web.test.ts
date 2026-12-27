import { existsSync } from 'node:fs';
import nunjucks from 'nunjucks';
import { chromium } from 'playwright-core';
import { expect, it } from 'vitest';

const chrome = process.env.CHROME_PATH || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

it.skipIf(!chrome).each(['ioi', 'strictioi'])('keeps %s scores readable and searchable on mobile and desktop', async rule => {
    const env = new nunjucks.Environment(new nunjucks.FileSystemLoader(['templates', 'preview/templates']), { autoescape: true });
    const base = '/d/trial/contest/abcdef012345abcdef012345';
    const labels = Array.from('ABCDEFGHIJKL');
    const rows = ['星河队', 'Team <em>A&B</em>', 'A very long team name on a small display'].map((name, i) =>
        ({ rank: String(i + 1), name, score: '123.75', points: labels.map(() => '10.3125') }));
    const body = env.render('hcb_points_results.html', {
        title: '春季邀请赛', rule, locked: false, publicVisible: rule === 'ioi', points: { labels, rows },
        links: { contest: base, results: base + '/results', scoreboard: base + '/scoreboard', standings: base + '/results/export/standings' },
    });
    const browser = await chromium.launch({ executablePath: chrome });
    try {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(3000);
        await page.route('**/*', route => {
            const path = new URL(route.request().url()).pathname;
            return path.startsWith('/preview-hydro/') ? route.fulfill({ path: path.replace('/preview-hydro/', 'preview/hydro/') })
                : route.fulfill({ contentType: 'text/html', body });
        });
        await page.goto('http://127.0.0.1' + base + '/results');
        const text = await page.locator('body').innerText();
        expect(text).toContain(rule === 'ioi' ? '单次提交的最高分' : '各子任务的历次最高分');
        expect(text.includes('严格 IOI')).toBe(rule === 'strictioi');
        for (const width of [320, 390, 768, 1260]) {
            await page.setViewportSize({ width, height: 880 });
            for (const dark of [false, true]) {
                await page.evaluate(on => document.documentElement.classList.toggle('theme--dark', on), dark);
                expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
                // Hydro applies table-layout:fixed to .data-table. The report needs
                // its own horizontal scroll container instead of ellipsized scores.
                expect(await page.locator('tbody td').evaluateAll(cells => cells.every(c => c.scrollWidth <= c.clientWidth))).toBe(true);
                expect(await page.locator('tbody th').first().evaluate(c => c.clientWidth)).toBeGreaterThan(80);
            }
        }
        const search = page.getByRole('searchbox');
        await search.fill('TEAM <EM>');
        expect(await page.locator('tbody tr:visible').count()).toBe(1);
        expect(await page.locator('tbody em').count()).toBe(0);
        await search.fill('not-found');
        expect(await page.locator('#hcb-points-empty').isVisible()).toBe(true);
        await search.fill('');
        expect(await page.locator('tbody tr:visible').count()).toBe(rows.length);
        expect(await page.getByText('导出全部成绩 CSV').getAttribute('href')).toBe(base + '/results/export/standings');
        expect(errors).toEqual([]);
    } finally {
        await browser.close();
    }
}, 20000);
