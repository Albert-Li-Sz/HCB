// Run by Hydro CLI against an isolated, randomly named test database.
const { once } = require('node:events');
const { randomUUID, randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

module.exports = async function desktopTrial(ctx) {
    if (!/^hcb_review_[a-f0-9]{32}$/.test(ctx.db.db.databaseName) || ctx.db.db.databaseName !== process.env.TRIAL_DB)
        throw Error('Wrong test database');
    // The CLI has a WebService, but deliberately skips the worker's domain,
    // session and user layers. Register those same layers on its existing server.
    const cli = process.env.HYDRO_CLI;
    delete process.env.HYDRO_CLI;
    try {
        await require('hydrooj/src/service/server').apply({
            plugin() {},
            i18n: ctx.i18n,
            inject: (_, init) =>
                init(
                    new Proxy(ctx, {
                        get(target, key) {
                            if (key === 'on') return (name, hook) => ctx.on(name, hook, true);
                            if (key === 'oauth') return { providers: {} };
                            return target[key];
                        },
                    }),
                ),
        });
    } finally {
        process.env.HYDRO_CLI = cli;
    }
    const { ensureDesktopIndexes } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/desktop-routes.ts');
    await ensureDesktopIndexes(ctx);
    for (const name of ['grants', 'lenses']) {
        const indexes = await ctx.db.collection('xcpcio.desktop.' + name).indexes();
        assert.ok(indexes.some((i) => i.key.expires && i.expireAfterSeconds === 0));
        if (name === 'grants') assert.ok(indexes.some((i) => i.key.code && i.unique && i.sparse));
    }
    const { PRIV, PERM, TokenModel, DomainModel, ContestModel, UserModel } = require('hydrooj');
    if (!(await UserModel.getById('system', 0))) await UserModel.create('guest@example.invalid', 'guest', randomUUID(), 0, '127.0.0.1', 0);
    await UserModel.create('desk@example.invalid', 'operator', randomUUID(), 82, '127.0.0.1', PRIV.PRIV_ALL);
    await UserModel.create('team@example.invalid', 'Alpha', randomUUID(), 83, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
    await DomainModel.add('trial', 82, 'HCB Desktop', '');
    await DomainModel.add('elsewhere', 82, 'Other domain', '');
    const tid = await ContestModel.add(
        'trial',
        '桌面工作台集成演练',
        '',
        82,
        'acm',
        new Date(Date.now() - 3700000),
        new Date(Date.now() - 100000),
        [1, 2],
    );
    await ContestModel.attend('trial', tid, 83);
    const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid: 82, scope: PERM.PERM_ALL.toString() });
    const hydroRequire = require('node:module').createRequire(require.resolve('hydrooj/package.json'));
    const WS = hydroRequire('ws');
    const server = hydroRequire('@hydrooj/framework').httpServer.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const host = 'http://127.0.0.1:' + server.address().port;
        const device = '/hcb-desktop/device',
            confirm = '/hcb-desktop',
            list = '/hcb-desktop/contests',
            picture = '/hcb-desktop/picture';
        const path = '/contest/' + tid + '/';
        const key = randomBytes(32).toString('hex');
        const app = { 'X-HCB-Desktop': key },
            browser = { cookie: 'sid=' + sid };
        let mediaCookie;
        const request = async (endpoint, headers = app, body, status = 200, domain = 'trial') => {
            const response = await fetch(host + '/d/' + domain + endpoint, {
                method: body ? 'POST' : 'GET',
                redirect: 'manual',
                headers: {
                    Accept: 'application/json',
                    Referer: host + confirm,
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XMLHttpRequest',
                    ...headers,
                },
                body: body ? JSON.stringify(body) : undefined,
            });
            assert.equal(response.status, status, endpoint + ' expected ' + status + ' received ' + response.status);
            if (status !== 200) return null;
            if (endpoint === picture) {
                const value = response.headers.get('set-cookie');
                assert.match(value, /HttpOnly/i);
                mediaCookie = value.split(';')[0];
            }
            if (endpoint.includes('results/export/')) {
                assert.match(response.headers.get('content-type'), /^(text\/csv|application\/zip)/);
                assert.ok((await response.arrayBuffer()).byteLength);
                return null;
            }
            return response.json();
        };
        const start = await request(device, app, { action: 'start' });
        assert.match(start.code, /^\d{8}$/);
        assert.ok((await request(confirm, {})).login);
        assert.equal((await request(device, app, { action: 'poll' })).active, false);
        await request(list, app, undefined, 403);
        const page = await request(confirm, browser);
        await request(confirm, browser, { code: start.code, nonce: 'bad' }, 403);
        await request(confirm, browser, { code: start.code, nonce: page.nonce });
        assert.equal((await request(device, app, { action: 'poll' })).active, true);
        await request(list, app, undefined, 403, 'elsewhere');
        assert.equal((await request(list)).contests[0].id, String(tid));
        await request(path + 'jury', app, { operation: 'verdict' }, 403);
        await request(path + 'screens', app, { operation: 'reset_token' }, 403);
        const cfg = await request(path + 'control/data');
        assert.equal(cfg.services.current.kind, 'training');
        await request(path + 'live', app, undefined, 404);
        const features = Object.fromEntries(Object.keys(cfg.services.names).map((k) => [k, true]));
        await request(path + 'control', app, {
            operation: 'features',
            payload: JSON.stringify({
                kind: 'onsite',
                features,
                revision: cfg.services.current.revision,
                _versions: cfg.versions,
                _reason: '本地演练',
            }),
        });
        for (const route of [
            'control/data',
            'control/checks',
            'overview/data',
            'control/history',
            'screens',
            'screens/devices',
            'resolver',
            'resolver/sessions',
            'desktop-board',
            'results/export/standings',
            'results/export/cdp',
            'balloons/data',
            'presence/data',
            'monitor/data',
            'jury/data',
            'clarification-desk/data',
            'live/capture/data',
            'live/capture/recordings/data',
            'live/api/admin/capture',
            'live',
            'live/overlays',
            'reactions/manage/data?page=1',
            ...['ticker', 'fullScreenClock', 'queue', 'scoreboard', 'statistics', 'firstSolve'].map((k) => 'live/api/admin/' + k),
        ])
            await request(path + route);
        assert.equal((await request(path + 'results?desktop=1')).rows[0].name, 'Alpha');
        const config = JSON.stringify({
            mode: 'board',
            boardId: 'all',
            rehearsal: true,
            renderer: 'ccpcoj2',
            source: '',
            freezeMode: 'custom',
            freezeAtSeconds: 3000,
        });
        const { version } = await request(path + 'resolver/preview', app, { config });
        const { id } = await request(path + 'resolver/sessions', app, { config, version });
        const session = path + 'resolver/sessions/' + id;
        const actor = { ...app, 'X-Resolver-Control': JSON.parse((await request(session)).runtimeJson).controlToken };
        await request(session + '/playback', app, undefined, 403);
        const { actions, playback } = await request(session + '/playback?desktop=1', actor);
        const next = await request(session + '/playback', actor, { index: actions[1], revision: playback.revision });
        assert.equal(next.playback.currentAction, 2);
        await request(session + '/script', actor);
        for (const op of ['show', 'hide']) await request(path + 'live/api/admin/queue/' + op, app, {});
        await request(path + 'clarification-desk/data', app, {
            payload: JSON.stringify({ action: 'announce', subject: 0, text: '测试通知' }),
        });
        const { ticket } = await request(device, app, { action: 'lens', contest: String(tid) });
        assert.equal((await request(picture, {}, { ticket })).contest, String(tid));
        await request(picture, {}, { ticket }, 403);
        const socket = new WS(host.replace('http:', 'ws:') + '/d/trial' + path + 'live/ws/capture', { headers: { cookie: mediaCookie } });
        try {
            const [message] = await once(socket, 'message', { signal: AbortSignal.timeout(3000) });
            assert.equal(JSON.parse(message.toString()).type, 'config');
            const active = await request(confirm, browser);
            await request(confirm, browser, { nonce: active.nonce, revoke: active.active[0].id });
            const [reason] = await once(socket, 'close', { signal: AbortSignal.timeout(18000) });
            assert.equal(reason, 4003);
        } finally {
            socket.terminate();
        }
        await request(list, app, undefined, 403);
        await request(device, app, { action: 'poll' }, 403);
        await request(device, app, { action: 'end' });
    } finally {
        server.close();
    }
};
