import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const timeout = { timeout: 20000 };
const contest = '/contest/demo';
const active = (page, kind) => page.locator('#screen[data-renderer="' + kind + '"]').waitFor(timeout);

export async function resolverCcpcoj(browser, base) {
    const context = await browser.newContext({ viewport: { width: 1190, height: 800 } });
    try {
        const host = await context.newPage();
        const errors = [];
        host.on('pageerror', e => errors.push(e.message));
        await host.goto(base + contest + '/resolver#display');
        await host.getByLabel('滚榜样式').selectOption('ccpcoj2');
        await host.getByRole('link', { name: '滚法与分榜' }).click();
        await host.locator('[name=freezeMode]').selectOption('custom');
        await host.locator('[name=freezeMinutes]').fill('250');
        await host.getByRole('link', { name: '前往滚榜预览' }).click();
        await host.locator('#preview-screen[data-renderer="ccpcoj2"][data-act="1"]').waitFor(timeout);
        await host.locator('#preview-next').click();
        await host.locator('#preview-screen[data-act="2"]').waitFor(timeout);
        await host.locator('#start-btn').click();
        await active(host, 'ccpcoj2');
        for (const width of [390, 1190]) {
            await host.setViewportSize({ width, height: 800 });
            // Wait for the resize observer and the renderer's next animation frame.
            await host.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
            const stage = host.locator('#stage');
            assert.equal(await stage.locator('.button, .menu__link, .textbox, .xcpcio-workspace').count(), 0);
            const canvas = await stage.locator('canvas#screen').boundingBox();
            assert.ok(canvas && canvas.width > 0 && canvas.x >= 0 && canvas.x + canvas.width <= width + 1
                && Math.abs(canvas.width * 9 / 16 - canvas.height) <= 1, 'distorted or clipped Resolver canvas at ' + width);
        }
        await checkThemeLayouts(host);
        const proof = await host.evaluate(async () => {
            const api = window.ICPCResolver;
            const url = new URL(document.querySelector('script[src$="/play.js"]').src);
            const { ResolverView } = await import(new URL('./render/resolver-view.js',url));
            const { ResolverViewCcpcoj } = await import(new URL('./ccpcoj/resolver-view-ccpcoj.js', url));
            const { rendererKind } = await import(new URL('./render/renderer.js', url));
            const movingIndex = api.steps.findIndex(step => step.type === 'resolve' && step.move && step.move.to < step.move.from);
            // Each generation runs the whole server sequence, including unpainted pauses and awards.
            function exercise(state) {
                const reference = new ResolverView(document.createElement('canvas'),api.game);
                state.seek(api.steps, -1);
                const acted = new Set(), pixels = {};
                for (const step of api.steps) {
                    state.applyStep(step); reference.applyStep(step);
                    if (!acted.has(state.act)) {
                        acted.add(state.act);
                        state.update(40); state.render();
                        const ctx = state.canvas.getContext('2d'), colors = new Set();
                        for (let x = .05; x < .96; x += .05) for (let y = .05; y < .96; y += .05) {
                            colors.add(Array.from(ctx.getImageData(Math.floor(state.canvas.width*x),Math.floor(state.canvas.height*y),1,1).data).join(','));
                        }
                        pixels[state.act] = colors.size;
                    }
                }
                const a = state.debugState(), b = reference.debugState();
                const equal = JSON.stringify([a.order,a.standings]) === JSON.stringify([b.order,b.standings]);
                reference.dispose();
                const phases = [];
                if (movingIndex >= 0) {
                    state.seek(api.steps, movingIndex - 1);
                    state.render();
                    phases.push(state.canvas.dataset.reveal);
                    state.applyStep(api.steps[movingIndex]);
                    state.render();
                    for (let frame = 0; frame < 400; frame++) {
                        const phase = state.canvas.dataset.reveal;
                        if (phases.at(-1) !== phase) phases.push(phase);
                        if (phase === 'result') break;
                        state.update(16);
                        state.render();
                    }
                    state.seek(api.steps, movingIndex - 1);
                    state.render();
                    phases.push(state.canvas.dataset.reveal);
                }
                // Steps faster than the animation must never pull a row or the scroll back: every
                // frame moves each of them by a fraction of a row at most.
                let jumps = 0;
                const last = new Map();
                let lastScroll = null;
                const sample = () => {
                    for (const id of state.board.stageState().order) {
                        const place = state.placeOf(id);
                        if (place == null) continue;
                        if (last.has(id) && Math.abs(place - last.get(id)) > .6) jumps++;
                        last.set(id, place);
                    }
                    const scroll = state.scrollOf();
                    if (scroll != null && lastScroll != null && Math.abs(scroll - lastScroll) > .6) jumps++;
                    if (scroll != null) lastScroll = scroll;
                };
                const from = Math.max(0, movingIndex - 6);
                state.seek(api.steps, from);
                state.render(); sample();
                for (let i = from + 1; i < Math.min(api.steps.length, movingIndex + 40); i++) {
                    state.applyStep(api.steps[i]); sample();
                    for (let frame = 0; frame < 6; frame++) { state.update(16); state.render(); sample(); }
                }
                return { acts: [...acted], pixels, equal, phases, jumps };
            }
            const modern = exercise(api.view);
            const widths = [];
            const state = api.view, originalWidth = state.canvas.dataset.logicalWidth;
            for (const width of [1080, 4320]) {
                state.canvas.dataset.logicalWidth = String(width);
                state.resize();
                state.render();
                widths.push(Math.round(state.canvas.width / state.canvas.height * 1080));
            }
            if (originalWidth) state.canvas.dataset.logicalWidth = originalWidth;
            else delete state.canvas.dataset.logicalWidth;
            state.resize();
            const classicView = new ResolverViewCcpcoj(document.createElement('canvas'), api.game, 1);
            const classic = { ...exercise(classicView), kind: classicView.debugState().renderer };
            classicView.dispose();
            const saved = structuredClone(api.game);
            saved.options.startScreen = 'scoreboard';
            const legacy = new ResolverViewCcpcoj(document.createElement('canvas'), saved, 2);
            const legacyStartsFrozen = legacy.act === 3;
            legacy.dispose();
            state.seek(api.steps,api.index);
            return { modern, classic, widths, legacyStartsFrozen, legacyName: rendererKind('3d'), steps: api.steps.length,
                finale: api.steps.findLastIndex(step => step.role === 'finale') };
        });
        for (const run of [proof.modern, proof.classic]) {
            assert.deepEqual(run.acts, [1,2,3,4]);
            assert.ok(run.equal); assert.ok(Object.values(run.pixels).every(n => n > 3), JSON.stringify(run));
            assert.deepEqual(run.phases, ['pending', 'turning', 'rising', 'result', 'pending']);
            assert.equal(run.jumps, 0, 'rows or scroll jumped during fast steps');
        }
        assert.equal(proof.classic.kind, 'ccpcoj');
        assert.deepEqual(proof.widths, [1080, 4320]);
        assert.equal(proof.legacyStartsFrozen, true);
        assert.equal(proof.legacyName, 'ccpcoj2');
        await host.getByRole('button', { name: '投到观众屏' }).click();
        const audience = context.newPage();
        const link = host.locator('#audience-link:not([hidden])'); await link.waitFor();
        const screen = await audience; screen.on('pageerror', e => errors.push(e.message));
        await screen.goto(new URL(await link.getAttribute('href'),base).href);
        await active(screen, 'ccpcoj2');
        await host.evaluate(i => window.ICPCResolver.jumpTo(i), proof.finale);
        await screen.locator('#screen[data-act="4"]').waitFor(timeout);
        const standings = await host.evaluate(() => window.ICPCResolver.view.debugState().standings);
        await host.locator('#btn-display').click();
        assert.equal(await host.getByLabel('机位').count(), 0);
        await host.getByLabel('音效').check();
        assert.ok(await host.evaluate(() => window.ICPCResolver.view.sound));
        await host.getByLabel('滚榜样式').selectOption('2d'); await active(host,'2d');
        assert.deepEqual(await host.evaluate(() => window.ICPCResolver.view.debugState().standings), standings);
        await host.getByLabel('滚榜样式').selectOption('ccpcoj'); await active(host,'ccpcoj');
        await host.locator('#screen[data-act="4"]').waitFor(timeout);
        assert.equal(await host.evaluate(() => window.ICPCResolver.index), proof.finale);
        await screen.mouse.move(25,25);
        await screen.getByLabel('滚榜样式').selectOption('2d'); await active(screen,'2d');
        assert.equal(Number(await screen.locator('#screen').getAttribute('data-index')),proof.finale);
        await screen.getByLabel('滚榜样式').selectOption('ccpcoj'); await active(screen,'ccpcoj');
        await screen.getByLabel('滚榜样式').selectOption(''); await active(screen,'ccpcoj2');
        // Both CCPCOJ styles draw with Canvas 2D only: a device without WebGL still shows them.
        const noWebGL = await context.newPage();
        await noWebGL.addInitScript(() => {
            const original = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function (type,...args) { return type.startsWith('webgl') ? null : original.call(this,type,...args); };
        });
        await noWebGL.goto(host.url()); await active(noWebGL,'ccpcoj2');
        assert.equal(await noWebGL.evaluate(() => window.ICPCResolver.index),proof.finale);
        // When the CCPCOJ module cannot load, the session falls back to the original 2D.
        const fallback = await context.newPage();
        await fallback.route('**/ccpcoj/resolver-view-ccpcoj.js', route => route.abort());
        await fallback.goto(host.url()); await active(fallback,'2d');
        assert.equal(await fallback.evaluate(() => window.ICPCResolver.index),proof.finale);
        assert.deepEqual(errors,[]);
        console.log('Resolver CCPCOJ styles: ' + proof.steps + ' steps, four acts in both generations, chip then climb and rewind, no jumps under fast steps, legacy style name, matching standings, audience sync, no WebGL needed and 2D fallback');
    } finally { await context.close(); }
}

// Paint deterministic cells on the actual shipped canvas code, including long names and square LED screens.
async function checkThemeLayouts(page) {
    const folder = process.env.RESOLVER_SCREENSHOTS;
    const checks = await page.evaluate(async capture => {
        const url = document.querySelector('script[src$="/play.js"]').src;
        const results = [], images = {};
        const problems = Array.from({ length: 12 }, (_, i) => ({ label: String.fromCharCode(65 + i) }));
        const teams = new Map(window.ICPCResolver.game.contest.teams.map(t => [t.id, { ...t }]));
        const fixture = [...teams.values()];
        fixture[0].name = '浮点引力';
        fixture[0].members = ['陈希', '李晓', '王悦'];
        fixture[1].name = '星辰编程队 · Beyond the Horizon';
        fixture.at(-1).name = '南京高校程序设计联合训练队（现场邀请赛）';
        const sample = { title: '高校程序设计竞赛 · 邀请赛', teams: teams.size, schools: 4, problems: 12,
            medals: { gold: 1, silver: 2, bronze: 3 }, showSchool: true, freezeMinutes: 60 };
        // + solved, ? frozen, - failed, . untouched. Keep the first five cells in this order for the palette check.
        const states = ['+?-.++++++++', '++?+.+-+++.+', '.+-++?++.+.+', '++..-+?+++..',
            '+?+.-+..?+.+', '-+?.+..+-+..', '+.+.?-+..-.?', '-..?.+...+..'];
        const firsts = new Map();
        let rank = 0;
        const rows = fixture.map((team, i) => {
            let solved = 0, penalty = 0;
            const cells = problems.map((_, p) => {
                const attempts = 1 + (p + i * 3) % 4, time = 12 + ((p * 191 + i * 97) % 215);
                const state = states[i % states.length][p];
                if (state === '?') return { status: 'pending', attempts, time: 243 + (i * 19 + p * 7) % 55 };
                if (state === '-') return { status: 'failed', attempts, time };
                if (state === '.') return null;
                solved++;
                penalty += time + 20 * (attempts - 1);
                const cell = { status: 'solved', attempts, time, firstToSolve: false };
                if (!team.unrank && time < (firsts.get(p)?.time ?? Infinity)) firsts.set(p, cell);
                return cell;
            });
            return { id: team.id, position: i, rank: team.unrank ? null : ++rank, judging: i === 4, cells,
                score: { solved, time: penalty },
                medal: team.unrank ? null : ['gold', 'silver', 'silver', 'bronze', 'bronze', 'bronze'][rank - 1] };
        });
        for (const cell of firsts.values()) cell.firstToSolve = true;
        const firstLabels = rows[0].cells.flatMap((cell, p) => cell?.firstToSolve ? [problems[p].label] : []).join(' ');
        for (const gen of [1, 2]) {
            const view = await import(new URL('./ccpcoj/gen' + gen + '.js', url));
            for (const width of [1080, 1920, 4320]) {
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = 1080;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                const L = view.stageLayout(width, rows.length, problems.length);
                const save = name => { if (capture && width <= 1920) images['gen' + gen + '-' + width + '-' + name] = canvas.toDataURL(); };
                view.board(ctx, L, { rows, problemIndex: 1, showSchool: true }, teams, problems, () => null, { pulse: .4, glow: 0 });
                // The most frequent colour in each chip excludes the painted text and antialiased edges.
                const colors = Array.from({ length: 5 }, (_, i) => {
                    const x = Math.floor(L.contentX + (i + .08) * L.column), y = Math.floor(L.tableTop + L.pitch * .69);
                    const pixels = ctx.getImageData(x, y, Math.floor(L.column * .84), Math.floor(L.pitch * .22)).data;
                    const counts = new Map();
                    for (const color of new Uint32Array(pixels.buffer)) counts.set(color, (counts.get(color) || 0) + 1);
                    return [...counts].sort((a, b) => b[1] - a[1])[0][0];
                });
                results.push({ gen, width, distinct: new Set(colors).size, right: L.contentX + L.column * problems.length, limit: L.solvedX });
                save('board');
                view.awardCard(ctx, L, { ...rows[0].score, team: fixture[0], cells: rows[0].cells, problems, medal: 'gold', rank: 1,
                    title: '金奖', others: ['冠军'], firsts: firstLabels }, 1, null, null, sample);
                save('award');
                view.board(ctx, L, { rows, problemIndex: 1, showSchool: true }, teams, problems, () => null, { pulse: .4, glow: 0 });
                view.openingCard(ctx, L, sample, 1, 0, null);
                save('opening');
            }
        }
        return { results, images };
    }, Boolean(folder));
    if (folder) {
        await mkdir(folder, { recursive: true });
        for (const [key, data] of Object.entries(checks.images)) {
            await writeFile(path.join(folder, key + '.png'), Buffer.from(data.split(',')[1], 'base64'));
        }
    }
    for (const r of checks.results) {
        assert.equal(r.distinct, 5, JSON.stringify(r));
        assert.ok(r.right <= r.limit + .01, JSON.stringify(r));
    }
}
