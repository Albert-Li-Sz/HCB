// Exercise the actual embedded files under the same-host prefix. Go tests cover
// the HTTPS session exchange and the Hydro tests enforce cleanup permissions.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const base = 'https://relay.test/relay/admin/';
const contest = { key: 'demo/' + 'c'.repeat(24), title: '校赛', count: 51, bytes: 2097152, ended: true };
const streams = Array.from({ length: 31 }, (_, index) => ({
    contest: contest.key, label: '机位 ' + (index + 1), device: String(index), stream: 'screen', viewers: 1, rx: 2048, tx: 1024,
}));

export async function checkRelayPanel(browser) {
    for (const width of [1340, 375]) {
        const page = await browser.newPage({ viewport: { width, height: 810 }, colorScheme: width > 400 ? 'light' : 'dark' });
        const errors = [];
        const actions = [];
        let expired = false;
        page.setDefaultTimeout(6000);
        page.on('pageerror', e => errors.push(e.message));
        try {
            await page.route(base + '**', route => {
                const name = new URL(route.request().url()).pathname.slice('/relay/admin/'.length);
                if (['', 'admin.js', 'admin.css'].includes(name)) {
                    return route.fulfill({ path: fileURLToPath(new URL('../video-relay/' + (name || 'admin.html'), import.meta.url)) });
                }
                if (name !== 'api') return route.abort();
                const { action, cursor } = route.request().postDataJSON();
                actions.push(action);
                if (expired) return route.fulfill({ status: 403, json: { error: '登录已过期' } });
                const body = {
                    metrics: { at: Date.now(), streams, storage: {}, network: true, tx: 1000, rx: 2000, used: 1024, ram: 2048,
                        free: 100000, reserve: 1000, cpu: 8, cores: 4, diskOK: true, uptime: '10s', node: base, hydro: 'https://hydro.test' },
                    recordings: { contests: [contest, { ...contest, key: 'demo/active', title: '进行中', ended: false }] },
                    files: { files: [{ teamUid: cursor ? 2 : 1, kind: 'archive', startAt: 1000, stream: 'screen', bytes: 2000 }], cursor: cursor ? '' : 'next' },
                    preview: { ...contest, confirmation: 'test' },
                    token: { token: 'hcb1.example' },
                    diagnose: { udp: true, disk: true },
                }[action];
                if (!body) errors.push('Unexpected API request ' + action);
                return route.fulfill({ json: body || {} });
            });
            await page.goto(base);
            const el = id => page.locator('#' + id);
            const has = async (id, hasText) => el(id).filter({ hasText }).waitFor();
            const layout = async () => {
                assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow ' + page.url());
            };
            async function open(id) {
                await page.locator('nav a[href="#' + id + '"]').click();
                await page.locator('section[data-panel="' + id + '"]').waitFor();
                await layout();
            }
            await has('usage', '校赛');
            await layout();
            await open('live');
            await has('pages', '31 路');
            await el('next').click();
            await has('streams', '机位 31');
            await el('search').fill('机位 2');
            await has('pages', '11 路');
            await open('files');
            const preview = page.getByRole('button', { name: '预览清理' });
            assert.equal(await preview.count(), 1);
            await el('contests').getByRole('button', { name: '查看' }).first().click();
            await has('segments', 'UID 1');
            await layout();
            await el('more').click();
            await has('segments', 'UID 2');
            await el('back').click();
            await has('segments', 'UID 1');
            await preview.click();
            await has('range', '2.0 MiB');
            await el('cancel').click();
            assert.ok(!actions.includes('cleanup'));
            await open('storage');
            const kind = page.locator('select[name=kind]');
            await kind.selectOption('ftp');
            await el('ftpWarning').waitFor();
            await kind.selectOption('smb');
            assert.equal(await page.locator('input[name=port]').inputValue(), '445');
            await open('pair');
            await el('issue').click();
            await el('token').waitFor();
            await open('network');
            assert.equal(await el('token').inputValue(), '');
            await el('diagnose').click();
            await has('diagnosis', '已监听');
            expired = true;
            await el('refresh').click();
            await has('alert', '重新登录');
            assert.equal(await page.locator('section:visible').count(), 0);
            assert.deepEqual(errors, []);
        } finally { await page.close(); }
    }
    console.log('Relay panel: 6 views, light and narrow dark, search, file navigation, cleanup preview, storage, pairing and expiry');
}
