import assert from 'node:assert/strict';
import { checkLiveDocument } from './client-ui-check.mjs';

/** Miss a change while disconnected. Both the initiating control and another director must catch up. */
export async function liveResync(browser, base, contest) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const api = base + contest + '/live/api/admin/overview';
    const controls = base + contest + '/live/admin/controls';
    context.setDefaultTimeout(10000);
    try {
        const director = await context.newPage();
        const peer = await context.newPage();
        const output = await context.newPage();
        const sockets = new Set();
        await peer.routeWebSocket(/\/adminActions$/, socket => {
            socket.connectToServer();
            sockets.add(socket);
        });
        const heading = (page, verb) => page.getByRole('heading', { name: verb + ' 赛况总览', exact: true });
        const toggle = verb => heading(director, verb).getByRole('button', { name: verb, exact: true }).click();
        const preview = output.getByRole('heading', { name: '最近通过' });
        await context.request.post(api + '/hide');
        await Promise.all([director.goto(controls), output.goto(base + contest + '/live/preview?noStatus&onlyWidgets=overview')]);
        await toggle('显示');
        await preview.waitFor();
        await heading(director, '隐藏').waitFor();
        await peer.goto(controls);
        await heading(peer, '隐藏').waitFor();
        const original = [...sockets];
        assert.ok(original.length);
        for (const socket of original) await socket.close({ code: 1001 });
        await toggle('隐藏');
        await preview.waitFor({ state: 'hidden' });
        await heading(peer, '显示').waitFor();
        assert.ok(sockets.size > original.length);
        await toggle('显示');
        await Promise.all([heading(peer, '隐藏').waitFor(), preview.waitFor(), heading(director, '隐藏').waitFor()]);
        // Collapsing the accordion during the title debounce must not lose or undo the edit.
        const panel = heading(director, '隐藏').getByText('赛况总览', { exact: true });
        await panel.click();
        const title = director.getByPlaceholder('比赛名称');
        await title.fill('封榜 · 赛况直击');
        await panel.click();
        await output.getByText('封榜 · 赛况直击', { exact: true }).waitFor();
        await heading(peer, '隐藏').getByText('赛况总览', { exact: true }).click();
        await peer.locator('input[value="封榜 · 赛况直击"]').waitFor();

        const togglePreview = director.getByRole('button', { name: '显示或隐藏画面预览' });
        await togglePreview.click();
        const frame = director.locator('iframe[src$="/live/preview"]');
        await frame.waitFor();
        const floatingFits = async () => {
            await director.waitForFunction(() => {
                const frame = document.querySelector('iframe[src$="/live/preview"]')?.getBoundingClientRect();
                return frame && frame.width > 0 && frame.right <= innerWidth && frame.bottom <= innerHeight
                    && document.documentElement.scrollWidth <= innerWidth;
            }, null, { timeout: 3000 });
            const box = await frame.boundingBox();
            assert.ok(Math.abs(box.width / box.height - 16 / 9) < 0.01);
        };
        const initial = await frame.boundingBox();
        await director.mouse.move(initial.x + 40, initial.y + 40);
        await director.mouse.down();
        await director.mouse.move(850, 490, { steps: 4 });
        await director.mouse.up();
        const moved = await frame.boundingBox();
        assert.ok(moved.x > initial.x + 500 && moved.y > initial.y);
        await director.setViewportSize({ width: 390, height: 844 });
        await floatingFits();
        await director.reload();
        await floatingFits();
        await togglePreview.click();
        await frame.waitFor({ state: 'detached' });
        await peer.bringToFront();
        for (const language of ['zh', 'en']) {
            if (language === 'en') {
                await peer.getByRole('button', { name: '切换语言' }).click();
                await peer.getByRole('button', { name: 'Switch language' }).waitFor();
            }
            for (const width of [320, 390, 900, 1024, 1200, 1279, 1280, 1440, 320, 1440]) {
                await peer.setViewportSize({ width, height: 844 });
                // Check the visible tab. Poll synchronously: an async predicate returns a
                // truthy Promise even on frames where Chromium still uses desktop styles.
                const before = await peer.evaluate(() => document.documentElement.scrollWidth);
                const fit = await peer.waitForFunction(target => innerWidth === target
                    && document.documentElement.scrollWidth <= target + 1, width, {
                    polling: 'raf', timeout: 2000,
                }).catch(error => {
                    if (error.name !== 'TimeoutError') throw error;
                    return null;
                });
                await peer.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
                const scrollWidth = await peer.evaluate(() => document.documentElement.scrollWidth);
                if (before > width + 1) console.log('Live controls after resize', { language, width, before, scrollWidth });
                assert.ok(fit, language + ' controls did not settle at ' + width + 'px, measured ' + scrollWidth);
                await fit.dispose();
                const menu = peer.locator('.MuiToolbar-root [aria-controls="menu-appbar"]');
                assert.equal(await menu.isVisible(), width < 1280, language + ' menu at ' + width + 'px');
                if (width < 1280) {
                    const title = peer.locator('.MuiToolbar-root').getByText('ICPC Live 3', { exact: true }).filter({ visible: true });
                    assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
                        language + ' compact title cropped at ' + width + 'px');
                }
                const switcher = await peer.getByRole('button', { name: language === 'zh' ? '切换语言' : 'Switch language' }).boundingBox();
                assert.ok(switcher && switcher.x >= 0 && switcher.x + switcher.width <= width + 1,
                    language + ' language switch outside ' + width + 'px');
                assert.ok(scrollWidth <= width + 1, language + ' controls: ' + scrollWidth + ' > ' + width);
            }
        }
    } finally {
        await context.request.post(api + '/hide');
        await context.request.post(api + '/', { data: {} });
        await context.close();
    }
}

async function checkOverviewFit(output) {
    const panels = await output.locator('section:has(h2)').evaluateAll(sections => sections.map(panel => {
        const rows = [...panel.lastElementChild.children];
        const box = panel.getBoundingClientRect();
        const overflow = [panel, ...rows, ...panel.querySelectorAll('[data-problem] > :first-child')].some(row => {
            const rect = row.getBoundingClientRect();
            return row.scrollHeight > row.clientHeight + 1 || row.scrollWidth > row.clientWidth + 1
                || rect.bottom > box.bottom + 1 || rect.right > box.right + 1;
        });
        return { title: panel.querySelector('h2').innerText, count: rows.length, overflow };
    }));
    assert.equal(panels.length, 7);
    assert.deepEqual(panels.filter(p => p.overflow), []);
    for (const title of ['学校', '最近通过']) assert.equal(panels.find(p => p.title === title)?.count, 5);
}

/** Stress the real preview and OBS entry with a full, frozen field. Only the overview snapshot is synthetic. */
export async function liveOverview(browser, base, contest) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    context.setDefaultTimeout(6500);
    const live = base + contest + '/live';
    const api = live + '/api/admin/overview';
    try {
        const output = await context.newPage();
        const settings = await context.newPage();
        await settings.goto(live + '#obs');
        const obsUrl = new URL(await settings.locator('#overlay-link').inputValue());
        obsUrl.search = '?noStatus&onlyWidgets=overview';
        const data = await (await context.request.get(live + '/api/overlay/overview')).json();
        Object.assign(data, {
            title: '程序设计竞赛 · 赛况总览', firstSolveEnabled: true, frozenRuns: 49,
            teams: 128, schools: 32, unofficialTeams: 12, solvedTeams: 101, solvedTeamsRate: 78.9,
            accepted: 101, submissions: 323, acceptRate: 31.3,
        });
        data.schoolStats = ['大连海事大学', '南京航空航天大学', '四川农业大学', '大连理工大学', '职业技术学院'].map((name, i) => ({
            ...data.schoolStats[0], name, bestRank: i + 1,
        }));
        data.verdicts = ['AC', 'WA', 'TLE', 'RE', 'CE', '封榜'].map((code, i) => ({
            key: ['ok', 'wa', 'tle', 're', 'ce', 'frozen'][i], code, count: [101, 119, 25, 16, 13, 49][i],
        }));

        data.recentAccepts[4].team = 'NanahiraMakeMyLifeOneUp'.repeat(3);
        data.topTeams = ['逐风', '不定积分', '蓝鲸', '水滴', '山海', '南风', '二叉树', '晚星', '月光', '风筝'].map((name, i) => ({
            name, rank: i + 1, solved: 11 - Math.floor(i / 2), penaltyMinutes: 335 - 3 * i + 24 * (i % 2),
            school: data.schoolStats[i % data.schoolStats.length].name,
        }));
        const problem = data.problemStats[0];
        const sockets = new Set();
        await context.routeWebSocket(/\/overview$/, socket => {
            sockets.add(socket);
            socket.onClose(() => sockets.delete(socket));
            socket.send(JSON.stringify(data));
        });
        // A multiple of all the tested cycle lengths. Move the contest epoch to visit each page.
        function publish(count, elapsed) {
            data.beginAt = Date.now() - (5280 + elapsed) * 1000;
            data.endAt = data.beginAt + 10800000;
            data.lockAt = data.beginAt + 4800000;
            data.problems = data.solvedProblems = count;
            data.problemStats = Array.from({ length: count }, (_, i) => ({
                ...problem, color: ['#f47f54', '#5196ff', '#b55bea', '#ffd775', '#6ada89', '#ebeef2'][i % 6],
                firstSolve: { minute: 4 + i, team: data.topTeams[i % 10].name },
                label: (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + i % 26),
                solvedTeams: 101 - i, attemptedTeams: 128 - i, accepted: 101 - i, submissions: 250 - i,
            }));
            data.recentAccepts[0].problem = count > 26 ? 'AA' : 'D';
            data.histogram = Array.from({ length: count + 1 }, (_, solved) => ({
                solved, teams: [27, 17, 13, 8, 12, 10, 10, 9, 7, 7, 5, 3][solved] ?? 0,
            }));
            for (const socket of sockets) socket.send(JSON.stringify(data));
        }
        const grid = (page, n, pages) => page.locator('[data-page="' + n + '"][data-pages="' + pages + '"]');
        publish(12, 2);
        assert.ok((await context.request.post(api + '/show_with_settings', { data: {} })).ok());
        await output.goto(live + '/preview' + obsUrl.search);
        await output.getByRole('heading', { name: '最近通过' }).waitFor();
        await output.evaluate(() => document.fonts.ready);
        for (const count of [12, 13, 14, 15, 26, 100]) {
            const pages = Math.ceil(count / 14);
            const labels = [];
            for (let n = 1; n <= pages; n++) {
                publish(count, 10 * (n - 1) + 2);
                const current = grid(output, n, pages);
                const size = Math.floor(count / pages) + Number(n <= count % pages);
                await current.locator('[data-problem]').nth(size - 1).waitFor();
                assert.equal(await current.locator('[data-problem]').count(), size);
                await checkOverviewFit(output);
                labels.push(...await current.locator('[data-problem]').evaluateAll(tiles => tiles.map(t => t.dataset.problem)));
            }
            assert.deepEqual(labels, data.problemStats.map(p => p.label));
            const histogram = output.locator('section').filter({ has: output.getByRole('heading', { name: '过题数分布' }) });
            const buckets = await histogram.locator(':scope > div:last-child > div > span:first-child').allTextContents();
            assert.equal(Number(buckets[0]), data.histogram[0].teams);
            assert.equal(buckets.reduce((sum, value) => sum + Number(value), 0), data.teams);
        }
        const obs = await context.newPage();
        await obs.goto(obsUrl.href);
        await obs.getByRole('heading', { name: '最近通过' }).waitFor();
        await checkLiveDocument(obs, 'overlay');
        await checkLiveDocument(output, 'overlay');
        const waitForBoth = n => Promise.all([output, obs].map(page => grid(page, n, 2).waitFor()));
        publish(26, 7);
        await waitForBoth(1);
        await waitForBoth(2); // Automatic transition without any data change.
        await obs.reload();
        await waitForBoth(2); // A late observer joins the same page.
        await checkOverviewFit(obs);
        await obs.setViewportSize({ width: 1280, height: 720 });
        await output.setViewportSize({ width: 390, height: 844 });
        for (const page of [output, obs]) {
            await page.waitForFunction(() => {
                const panels = [...document.querySelectorAll('section:has(h2)')];
                return panels.length === 7 && panels.every(panel => {
                    const box = panel.getBoundingClientRect();
                    return box.right <= innerWidth && box.bottom <= innerHeight;
                }) && document.documentElement.scrollWidth <= innerWidth;
            }, null, { timeout: 3000 });
        }
        data.verdicts = Array.from({ length: 19 }, (_, i) => ({ key: String(i), code: 'V' + i, count: 1000 + i }));
        data.teams = data.solvedTeams = 1250;
        data.solvedTeamsRate = 100;
        publish(26, 22);
        await waitForBoth(1);
        await checkOverviewFit(output);
        assert.ok((await context.request.post(api + '/show_with_settings', {
            data: { language: 'en', showCharts: false, showRanking: false, showSchools: false },
        })).ok());
        await obs.getByRole('heading', { name: 'Recent accepts' }).waitFor();
        await obs.locator('[data-pages="1"]').waitFor();
        assert.equal(await obs.locator('[data-problem]').count(), 26);
    } finally {
        await context.request.post(api + '/hide');
        await context.request.post(api + '/', { data: {} });
        await context.close();
    }
}

/** Exercise the public browser source and staff controls in separate tabs of the preview. */
export async function liveOverlays(browser, base, contest) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    const control = base + contest + '/control';
    const setFirstSolve = value => context.request.post(control, {
        data: { operation: 'board', payload: JSON.stringify({ firstSolve: value }) },
    });
    const previous = (await (await context.request.get(control + '/data')).json()).board.firstSolve;
    try {
        const settings = await context.newPage();
        const director = await context.newPage();
        const output = await context.newPage();
        for (const page of [settings, director, output]) page.on('pageerror', error => errors.push(error.message));
        const runsSockets = new Set();
        output.on('websocket', socket => {
            if (!socket.url().endsWith('/runs')) return;
            runsSockets.add(socket);
            socket.on('close', () => runsSockets.delete(socket));
        });
        await settings.goto(base + contest + '/live#obs');
        const link = await settings.locator('#overlay-link').inputValue();
        const url = new URL(link);
        url.searchParams.set('onlyWidgets', 'scoreboard');
        await output.goto(url.href);
        await settings.bringToFront();
        await settings.getByRole('link', { name: '直播画面客户端' }).click();
        const row = settings.locator('#overlay-clients tr').filter({ hasText: '组件 scoreboard' });
        await row.locator('[data-info]').filter({ hasText: '1920 × 1080' }).waitFor();
        const id = await row.getAttribute('data-id');
        const name = await row.locator('[data-name]').innerText();
        assert.equal(await row.getByRole('button').count(),0);
        const send = async action => {
            const result=await settings.request.post(base+contest+'/live/overlays',{data:{id,action}});
            assert.ok(result.ok(),await result.text());
        };
        await send('identify');
        const badge = output.locator('[data-hydro-identify]');
        await badge.waitFor();
        assert.equal(name, '画面 #' + await badge.innerText());
        await row.locator('[data-receipt]').filter({ hasText: '识别已确认' }).waitFor();
        const reloaded = output.waitForEvent('load');
        await send('reload');
        await reloaded;
        await row.locator('[data-receipt]').filter({ hasText: '刷新已确认' }).waitFor();
        assert.equal(await row.getAttribute('data-id'), id);
        assert.equal(await row.locator('[data-name]').innerText(), name);
        await output.setViewportSize({ width: 1600, height: 900 });
        await row.locator('[data-info]').filter({ hasText: '1600 × 900' }).waitFor();

        assert.ok((await setFirstSolve(true)).ok());
        await director.goto(base + contest + '/live/admin/scoreboard');
        const panel = director.locator('.ScoreboardSettings');
        const timeline = panel.getByRole('checkbox', { name: '每行提交时间轴' });
        assert.equal(await timeline.isChecked(), false);
        await panel.getByRole('button', { name: '显示', exact: true }).click();
        await timeline.check();
        await output.locator('.ScoreboardTimeline [data-result=first]').first().waitFor({ state: 'attached' });
        await output.locator('.ScoreboardTimeline [data-result=wrong]').first().waitFor({ state: 'attached' });
        await output.locator('.ScoreboardTimeline [data-result=accepted]').first().waitFor({ state: 'attached' });
        assert.ok(await output.locator('.ScoreboardTimeline [data-freeze]').count() > 1);
        assert.equal(runsSockets.size, 1, 'all visible rows share one runs subscription');
        await timeline.uncheck();
        await output.locator('.ScoreboardTimeline').first().waitFor({ state: 'detached' });
        await panel.getByRole('button', { name: '隐藏', exact: true }).click();

        await settings.bringToFront();
        await settings.getByRole('link', { name: 'OBS 直播画面' }).click();
        await settings.getByRole('button', { name: '作废并重新生成链接' }).click();
        await settings.getByRole('dialog').getByRole('button', { name: '作废并重新生成' }).click();
        await settings.getByText('已生成新链接，旧链接已失效', { exact: true }).waitFor();
        await settings.getByRole('link', { name: '直播画面客户端' }).click();
        await settings.getByText('暂无直播画面连接', { exact: true }).waitFor();
        assert.equal((await context.request.get(link)).status(), 404);
        assert.deepEqual(errors, []);
    } finally {
        try { await setFirstSolve(previous); } finally { await context.close(); }
    }
}
