import { describe, expect, it } from 'vitest';
import { previewDatabase } from '../preview/resolver-memory-db';
import { ScreenDevices, remoteAcks } from '../lib/screen-devices';
import { defaultScreenConfig, screenTypes, ScreenError } from '../lib/screens-data';
import { activePanes, mediaPane, readWall, screenPanes } from '../lib/screen-wall';
import { paneCanvasSize, screenLayout } from '../resolver/public/js/screen-layout.js';

const boards = ['all', 'junior'];
const trio = [{ type: 'scoreboard' }, { type: 'countdown' }, { type: 'queue' }];
const previous = { type: 'scoreboard', boardId: 'junior' };
async function paired() {
    const store = new ScreenDevices(previewDatabase().db);
    const pair = await store.pair(undefined, '127.0.0.1');
    if (!('cookie' in pair) || !pair.cookie || !pair.code) throw Error('No pairing');
    await store.action('a', { action: 'claim', name: '礼堂', code: pair.code, ...previous }, boards);
    const [display] = await store.list('a');
    const change = { action: 'layout', id: display.id, previous, revision: 0, panes: trio };
    return { store, pair, display, change };
}
describe('per-output wall layout', () => {
    it('uses the display dimensions and the weakest fit, with stable ties', () => {
        expect(screenLayout(1920, 1080, trio).name).toBe('left');
        expect(screenLayout(1080, 1920, trio).name).toBe('top');
        expect(screenLayout(3840, 720, trio).name).toBe('columns');
        expect(screenLayout(1080, 1920, trio, 'rows').name).toBe('rows');
        expect(screenLayout(3840, 720, trio, 'left', true).name).toBe('left');
    });
    it('fits the ICPC Tools problem grid into narrow and short panes at native zoom', () => {
        for (const type of ['scoreboard', 'leaders', 'first-solves', 'queue']) {
            for (const scale of [0.6, 1, 1.5, 2]) for (const problems of [3, 12, 15, 26]) {
                for (const [w, h] of [[504, 600], [320, 900], [382, 240], [1920, 1080]]) {
                    const { width, height } = paneCanvasSize(w, h, 1, type, problems, scale);
                    const rows = type === 'queue' ? 12 : Math.round(12 / scale);
                    expect(width - 3 * height / rows - 70).toBeGreaterThanOrEqual(35 * problems);
                    expect(width).toBeLessThanOrEqual(3840);
                }
            }
        }
    });
    it('retains positions when a region goes black, including on reload', () => {
        const panes = trio.map(p => ({ ...p, blank: true }));
        expect(screenLayout(1080, 1920, panes).positions).toEqual(screenLayout(1080, 1920, trio).positions);
    });
    it('keeps the host and single-screen renderer independent of ICPC Tools split output', async () => {
        const config = defaultScreenConfig();
        config.items.resolver.variant = 'ccpcoj2';
        const item = { type: 'resolver', options: { variant: 'ccpcoj' } };
        const read = async (items: unknown[]) => (await readWall(screenPanes(items, boards), 1, config,
            async (_, opts) => ({ renderer: opts.variant }))).wall.programs;
        expect(await read([item])).toMatchObject([{ renderer: 'ccpcoj' }]);
        expect(await read([item, { type: 'resolver' }])).toMatchObject([{ renderer: '2d' }, { renderer: '2d' }]);
        expect(config.items.resolver.variant).toBe('ccpcoj2');
    });
    it('covers arbitrary viewports exactly once for every supported count and page', () => {
        for (const type of screenTypes) for (let n = 1; n <= 4; n++) {
            const panes = screenPanes(Array.from({ length: n }, () => ({ type })), boards);
            for (const [width, height] of [[1024, 768], [601, 1333], [900, 900], [3441, 731], [6016, 3384]]) {
                const { sizes, positions } = screenLayout(width, height, panes);
                expect(positions).toHaveLength(n);
                expect(sizes.reduce((sum, s) => sum + s.w * s.h, 0)).toBeCloseTo(width * height);
                sizes.forEach(({ x, y, w, h }, i) => {
                    expect(x >= 0 && y >= 0 && x + w <= width + 1e-6 && y + h <= height + 1e-6).toBe(true);
                    for (const other of sizes.slice(i + 1)) {
                        expect(x + w <= other.x + 1e-6 || other.x + other.w <= x + 1e-6 ||
                            y + h <= other.y + 1e-6 || other.y + other.h <= y + 1e-6).toBe(true);
                    }
                });
            }
        }
    });
    it('limits each slot to supported controls and authorized types', () => {
        for (const input of [[], [...trio, ...trio], [null], [{ type: 'wall' }],
            [{ type: 'message', options: { text: 'a'.repeat(2001) } }], [{ type: 'clock', scale: 3 }],
            [{ type: 'queue', options: { boardId: 'missing' } }], [{ type: 'clock', options: { boardId: 'junior' } }],
            [{ type: 'countdown', options: { target: 'custom' } }], [{ type: 'queue', options: { variant: 'missing' } }],
            [{ type: 'poster', options: { images: [] } }], [{ type: 'resolver', options: { sessionId: 'private' } }],
        ]) expect(() => screenPanes(input, boards)).toThrow();
        expect(() => screenPanes(trio, boards, type => type !== 'queue')).toThrow();
    });
    it('preserves the prior single-screen assignment and blocks concurrent or legacy overwrites', async () => {
        const { store, display, change } = await paired();
        const writes = await Promise.allSettled([store.action('a', change, boards), store.action('a', change, boards)]);
        expect(writes.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        await expect(store.action('a', { action: 'edit', id: display.id, type: 'message' }, boards)).rejects.toThrow();
        await expect(store.action('a', { ...change, action: 'delete' }, boards)).rejects.toThrow();
        const [d] = await store.list('a');
        expect(d.wall?.layouts[1][0].options.boardId).toBe('junior');
        expect(d.wall?.revision).toBe(1);
        await store.action('a', { ...change, previous: { type: 'scoreboard', boardId: null }, revision: 1, panes: d.wall!.layouts[1] }, boards);
        const [back] = await store.list('a');
        expect(back.boardId).toBe('junior');
        expect(back.wall?.layouts[3]).toEqual(d.wall?.layouts[3]);
    });
    it('binds commands and receipts to their slot and discards them on a scene change', async () => {
        const { store, pair, display, change } = await paired();
        await store.action('a', change, boards);
        const next = { id: display.id, action: 'key', pane: 2, revision: 1, key: 'next' };
        for (const invalid of [{ pane: 3 }, { revision: 0 }, { revision: 2 }, { pane: -1 }])
            await expect(store.action('a', { ...next, ...invalid }, boards)).rejects.toThrow();
        await store.action('a', next, boards);
        const device = (await store.authenticate(pair.cookie))!;
        const [command] = device.commands!;
        expect(command).toMatchObject({ pane: 2, revision: 1 });
        expect(remoteAcks([{ id: command.id, pane: 0, ok: true }], [command], 1)[0].pane).toBe(2);
        await store.action('a', { ...change, previous: { type: 'scoreboard', boardId: null }, revision: 1 }, boards);
        await store.acknowledge(device, [{ id: command.id, ok: true }]);
        const current = await store.authenticate(pair.cookie);
        expect(current?.commands).toEqual([]);
        expect(current?.ack).toBeNull();
    });
    it('projects independent overrides without changing defaults, leaking a blank pane or failing siblings', async () => {
        const config = defaultScreenConfig();
        const panes = screenPanes([{ type: 'scoreboard', options: { boardId: 'junior' } }, { type: 'scoreboard' },
            { type: 'queue', blank: true }, { type: 'message', options: { text: 'only here' } }], boards);
        let reads = 0;
        const { wall } = await readWall(panes, 7, config, async (_, item) => {
            reads++;
            if (item.boardId === 'junior') throw new ScreenError('分榜已删除');
            return { value: item.text };
        });
        expect(reads).toBe(3);
        expect(wall.programs[0]).toMatchObject({ notice: '分榜已删除' });
        expect(wall.programs[1]).toMatchObject({ boardId: 'all' });
        expect(wall.programs[2]).not.toHaveProperty('value');
        expect(wall.programs[3]).toMatchObject({ value: 'only here' });
        expect(config).toEqual(defaultScreenConfig());
        expect(new Set(wall.programs.map(p => p.serverTime)).size).toBe(1);
    });
    it('restricts projection and media access by contest, link, version and active slot', async () => {
        const store = new ScreenDevices(previewDatabase().db);
        const result = await store.action('a', { action: 'project', name: 'local', panes: [
            { type: 'poster' }, { type: 'reactions', blank: true },
        ] }, boards, Date.now(), undefined, 'current');
        if (!('token' in result) || !result.token) throw Error('No projection token');
        const d = await store.projected('a', result.token, 'current');
        expect(await store.projected('b', result.token, 'current')).toBeNull();
        expect(await store.projected('a', result.token, 'changed')).toBeNull();
        expect(mediaPane(d!.wall!, '0', '1')).toEqual(activePanes(d!.wall!)[0]);
        for (const [slot, rev] of [['0', '0'], ['1', '1'], ['3', '1']]) expect(() => mediaPane(d!.wall!, slot, rev)).toThrow();
        await store.revoke('a');
        expect(await store.projected('a', result.token, 'current')).toBeNull();
    });
});
