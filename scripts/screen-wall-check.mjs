import assert from 'node:assert/strict';

// Observe actual calls on each iframe's own copy of the bundled ICPC Tools Web port.
// A second, visually similar drawing implementation must not pass this test.
async function presentations(page, types) {
    await page.waitForFunction(expected => {
        const frames = [...document.querySelectorAll('.wall-viewport')];
        return frames.length === expected.length && frames.every((f, i) =>
            f.contentWindow.screenPane && f.contentDocument.body?.dataset.program === expected[i]);
    }, types);
    const frames = page.frames().filter(frame => frame.parentFrame() === page.mainFrame());
    assert.equal(frames.length, types.length);
    await Promise.all(frames.map(async frame => {
        await frame.evaluate(async () => {
            const src = document.querySelector('script[type="module"]').src;
            const { PresentationView } = await import(new URL('./render/presentation-view.js', src));
            const { JavaPresentation } = await import(new URL('./render/presentation-java.js', src));
            const watch = (proto, key, field) => {
                const original = proto[key];
                proto[key] = function (...args) {
                    const result = original.apply(this, args);
                    if (result !== false) {
                        window[field] = this.constructor.name;
                        proto[key] = original;
                    }
                    return result;
                };
            };
            watch(PresentationView.prototype, 'render', 'drawnView');
            watch(JavaPresentation.prototype, 'frame', 'drawnPort');
            dispatchEvent(new Event('resize'));
        });
        await frame.waitForFunction(() => window.drawnView || window.drawnPort);
    }));
    return page.locator('.wall-viewport').evaluateAll(frames => frames.map(f =>
        f.contentWindow.drawnPort || f.contentWindow.drawnView));
}

export async function checkScreenWall(browser, base, contest) {
    const venue = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    venue.setDefaultTimeout(13000);
    const errors = [];
    const post = async (path, data) => {
        const response = await venue.request.post(base + path, { data });
        const result = await response.json();
        assert.ok(response.ok(), result.error || response.statusText());
        return result;
    };
    const send = args => post(contest + '/screens/devices', { payload: JSON.stringify(args) });
    const page = await venue.newPage();
    page.on('pageerror', e => errors.push(e.message));
    const panes = (...types) => types.map(type => ({ type, scale: type === 'scoreboard' ? 2 : 1 }));
    const viewports = page.locator('.wall-viewport');
    try {
        const { code } = await (await venue.request.post(base + '/xcpcio-screen/pair')).json();
        await send({ action: 'claim', code, name: '分区验收', type: 'scoreboard' });
        const { devices } = await (await venue.request.get(base + contest + '/screens/devices')).json();
        const { id } = devices.find(d => d.name === '分区验收');
        let revision = 0;
        let previous = { type: 'scoreboard', boardId: null };
        async function apply(items) {
            const result = await send({ action: 'layout', id, previous, revision, panes: items });
            revision = result.revision;
            previous = { type: items[0].type, boardId: null };
        }
        await apply(panes('scoreboard', 'scoreboard'));
        await page.goto(base + '/xcpcio-screen');
        assert.deepEqual(await presentations(page, ['scoreboard', 'scoreboard']), ['Scoreboard', 'Scoreboard']);
        await send({ action: 'key', id, revision, key: 'pause', pane: 1 });
        await page.waitForFunction(() => document.querySelectorAll('.wall-viewport')[1].contentWindow.screenPane.state().paused);
        await send({ action: 'key', id, revision, key: 'next', pane: 1 });
        await page.waitForFunction(() => document.querySelectorAll('.wall-viewport')[1].contentWindow.screenPane.state().page === 2);
        assert.equal(await viewports.first().evaluate(f => f.contentWindow.screenPane.state().page), 1);
        await apply([{ type: 'message', blank: true }, ...panes('scoreboard')]);
        await page.waitForFunction(() => document.querySelectorAll('.wall-viewport').length === 1);
        assert.deepEqual(await viewports.first().evaluate(f => {
            const state = f.contentWindow.screenPane.state();
            return [state.page, state.paused];
        }), [2, true]);

        const four = ['clock', 'countdown', 'queue', 'message'];
        await apply(panes(...four));
        assert.deepEqual(await presentations(page, four), four.map(() => 'PresentationView'));
        const three = ['scoreboard', 'countdown', 'queue'];
        await apply(three.map(type => ({ type })));
        assert.deepEqual(await presentations(page, three), ['Scoreboard', 'PresentationView', 'PresentationView']);
        for (const [width, height, arrangement] of [[1920, 1080, 'left'], [1080, 1920, 'top'], [3840, 720, 'columns']]) {
            await page.setViewportSize({ width, height });
            await page.locator('.screen-wall[data-arrangement="' + arrangement + '"]').waitFor();
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await apply(panes('problem-stats', 'problem-list'));
        assert.deepEqual(await presentations(page, ['problem-stats', 'problem-list']), ['ProblemSummaryChart', 'HydroScreenExtras']);

        const config = { boardId: 'all', freezeMode: 'custom', freezeAtSeconds: 3600, startScreen: 'scoreboard', rehearsal: true };
        const session = await post(contest + '/resolver/sessions?fixture=wide', { config: JSON.stringify(config) });
        await post(contest + '/screens', { operation: 'bind_resolver', sessionId: session.id });
        await apply([{ type: 'resolver', options: { variant: 'ccpcoj2' } }, { type: 'resolver' }]);
        await page.waitForFunction(id => {
            const canvases = [...document.querySelectorAll('.wall-viewport')].map(f => f.contentDocument.querySelector('#screen'));
            return canvases.length === 2 && canvases.every(c => c?.dataset.session === id && c.dataset.renderer === '2d');
        }, session.id);
        await apply(panes('clock'));
        assert.deepEqual(await presentations(page, ['clock']), ['PresentationView']);
        // A static presentation must be pixel-identical to the standalone link at the same size.
        const standalone = await venue.newPage();
        await standalone.goto(base + contest + '/screens');
        const runtime = await standalone.locator('#screens-runtime').evaluate(node => JSON.parse(node.textContent));
        await post(contest + '/screens', { operation: 'save', config: JSON.stringify({ items: { message: { text: 'ICPC 2026' } } }) });
        await standalone.setViewportSize({ width: 960, height: 540 });
        await standalone.goto(base + runtime.links.message);
        await standalone.waitForFunction(() => {
            const canvas = document.querySelector('#screen');
            return canvas.width === 960 && canvas.height === 540
                && canvas.getContext('2d').getImageData(0, 0, 960, 540).data.some((v, i) => i % 4 !== 3 && v > 200);
        });
        const reference = await standalone.locator('#screen').evaluate(canvas => canvas.toDataURL());
        await page.setViewportSize({ width: 1920, height: 1080 });
        await apply(panes('message', 'message', 'message', 'message'));
        await page.waitForFunction(reference => {
            const slots = [...document.querySelectorAll('.wall-viewport')];
            return slots.length === 4 && slots.every(f => f.contentDocument?.querySelector('#screen')?.toDataURL() === reference);
        }, reference);
        await post(contest + '/screens', { operation: 'save', config: JSON.stringify({ items: { message: runtime.config.items.message } }) });
        await standalone.close();
        console.log('OK all four ICPC Tools message canvases match standalone 960x540 pixels');
        await send({ action: 'delete', id, previous, revision });
        assert.deepEqual(errors, []);
        console.log('OK ICPC Tools per region, native scroll, pause, blackout, resize, two 2D resolvers and single-screen restore');
    } finally {
        await venue.close();
    }
}
