// Run by Hydro CLI against an isolated, randomly named test database.
const { once } = require('node:events');
const { randomUUID, randomBytes } = require('node:crypto');
const assert = require('node:assert/strict');

module.exports = async function desktopTrial(ctx, workspaceTrial) {
    await require('./hydro-http.cjs')(ctx);
    const { ensureDesktopIndexes } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/desktop-routes.ts');
    await ensureDesktopIndexes(ctx);
    for (const name of ['grants', 'lenses', 'confirmations']) {
        const indexes = await ctx.db.collection('xcpcio.desktop.' + name).indexes();
        assert.ok(indexes.some((i) => i.key.expires && i.expireAfterSeconds === 0));
        if (name === 'grants') assert.ok(indexes.some((i) => i.key.code && i.unique && i.sparse));
    }
    const { PRIV, PERM, TokenModel, DomainModel, ContestModel, UserModel } = require('hydrooj');
    if (!(await UserModel.getById('system', 0)))
        await UserModel.create('guest@example.invalid', 'guest', randomUUID(), 0, '127.0.0.1', 0);
    await UserModel.create('desk@example.invalid', 'operator', randomUUID(), 82, '127.0.0.1', PRIV.PRIV_ALL);
    await UserModel.create('team@example.invalid', 'Alpha', randomUUID(), 83, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
    // Guest kiosk URLs use Hydro's default domain even when the contest belongs to trial.
    if (!await DomainModel.get('system')) await DomainModel.add('system', 82, 'HCB Kiosk', '');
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
    const sessionId = async (uid, extra = {}) =>
        (await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid, scope: PERM.PERM_ALL.toString(), ...extra }))[0];
    const cookie = async (uid, extra) => ({ cookie: 'sid=' + await sessionId(uid, extra) });
    // Keep just the synthetic operator available for the end-of-event checks.
    // Contestant grants and workstation expiry still follow the real handlers.
    const duration = Number(process.env.HCB_CC_SOAK_SECONDS || 0);
    const sid = duration
        ? (await TokenModel.add(TokenModel.TYPE_SESSION, 600 + duration, { uid: 82, scope: PERM.PERM_ALL.toString() }))[0]
        : await sessionId(82);
    const hydroRequire = require('node:module').createRequire(require.resolve('hydrooj/package.json'));
    const WS = hydroRequire('ws');
    const server = hydroRequire('@hydrooj/framework').httpServer.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let loadClient, finishMeasurement;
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
        let mediaCookie, captureCookie;
        const request = async (endpoint, headers = app, body, status = 200, domain = 'trial') => {
            const send = loadClient && /^\/contest\/[a-f0-9]{24}\/cc(?:\/|-camera$|$)/.test(endpoint) ? loadClient.send : fetch;
            const response = await send(host + '/d/' + domain + endpoint, {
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
            if (Array.isArray(status)) {
                assert.ok(status.includes(response.status), endpoint + ' unexpected status ' + response.status);
                await response.arrayBuffer();
                return response.status;
            }
            if (endpoint.includes('/cc/') && status === 200 && response.status !== status) {
                const data = await response.json();
                throw Error('CC ' + (body?.view || '') + ' ' + response.status + ' ' + data.error);
            }
            if (workspaceTrial && status !== response.status) {
                const detail = await response.clone().json().catch(() => ({}));
                console.log('Unexpected', endpoint, body?.action || body?.operation, status, response.status, detail?.error);
            }
            assert.equal(response.status, status, endpoint + ' expected ' + status + ' received ' + response.status);
            if (status !== 200) return null;
            if (endpoint === '/hcb-agent/capture') {
                const value = response.headers.getSetCookie().find((x) => x.startsWith('hcb_agent_window='));
                assert.match(value, /HttpOnly/i);
                assert.match(value, /SameSite=Strict/i);
                assert.match(value, /Path=.*live-capture\/me/i);
                captureCookie = { cookie: value.split(';')[0] };
            }
            if (endpoint === picture) {
                const value = response.headers.get('set-cookie');
                assert.match(value, /HttpOnly/i);
                mediaCookie = value.split(';')[0];
            }
            if (endpoint.includes('results/export/reconcile')) {
                assert.match(response.headers.get('content-type'), /^application\/json/);
                assert.match(response.headers.get('content-disposition'), /-reconcile\.json/);
                return response.json();
            }
            if (endpoint.includes('results/export/')) {
                assert.match(response.headers.get('content-type'), /^(text\/csv|application\/zip)/);
                const bytes = Buffer.from(await response.arrayBuffer());
                assert.ok(bytes.length);
                return bytes;
            }
            return response.json();
        };
        const start = await request(device, app, { action: 'start' });
        assert.match(start.code, /^\d{8}$/);
        const guest = await request(confirm, {});
        assert.ok(guest.login);
        assert.ok(!guest.nonce);
        assert.equal((await request(device, app, { action: 'poll' })).active, false);
        await request(list, app, undefined, 403);
        const page = await request(confirm + '?done=approved', browser);
        assert.equal(page.done, '');
        assert.ok(page.codeBase);
        const approval = { code: start.code, nonce: page.nonce };
        // A second tab or a visit to another domain must not replace the first form.
        const other = await request(confirm, browser);
        assert.notEqual(page.nonce, other.nonce);
        await request(confirm, browser, undefined, 200, 'elsewhere');
        await request(confirm, browser, approval, 403, 'elsewhere');
        await request(confirm, await cookie(82), approval, 403);
        await request(confirm, await cookie(83), approval, 403);
        for (const [session, reason] of [[{ ipLoggedIn: '127.0.0.1' }, /IP 自动登录/], [{ sudoUid: 83 }, /代登录/]]) {
            const restricted = await cookie(82, session);
            const denied = await request(confirm, restricted);
            assert.match(denied.blocked, reason);
            assert.ok(!denied.nonce && !denied.active.length);
            await request(confirm, restricted, approval, 403);
        }
        await request(confirm, browser, { code: start.code, nonce: 'bad' }, 403);
        assert.equal((await request(device, app, { action: 'poll' })).active, false);
        const results = await Promise.all([1, 2].map(() => request(confirm, browser, approval, [200, 403])));
        assert.deepEqual(results.sort(), [200, 403]);
        await request(confirm, browser, approval, 403);
        await request(confirm, browser);
        assert.equal((await request(confirm + '?done=approved', await cookie(82))).done, '');
        assert.equal((await request(confirm + '?done=approved', browser)).done, 'approved');
        assert.equal((await request(confirm + '?done=approved', browser)).done, '');
        const polls = await Promise.all(Array.from({ length: 3 }, () => request(device, app, { action: 'poll' })));
        assert.ok(polls.every((p) => p.active && p.expires === polls[0].expires && p.expires > start.expires));
        assert.equal((await request(device, app, { action: 'poll' })).expires, polls[0].expires);
        await request(list, app, undefined, 403, 'elsewhere');
        assert.equal((await request(list)).contests[0].id, String(tid));
        await request(path + 'jury', app, { operation: 'verdict' }, 403);
        await request(path + 'screens', app, { operation: 'reset_token' }, 403);
        const cfg = await request(path + 'control/data');
        assert.equal(cfg.services.current.kind, 'training');
        const station = path + 'station';
        const standby = await request(station);
        assert.deepEqual(standby.roles, ['documents', 'receipts']);
        assert.deepEqual(standby.activeRoles, []);
        // The proxy terminates HTTPS. The HTTP server sees a public Desktop Referer.
        const publicBase = host.replace('http:', 'https:') + '/d/trial';
        const staffApp = { ...app, Referer: publicBase + '/hcb-desktop' };
        const staged = await request(station, staffApp, { action: 'connect', name: '预先配置', prefixes: 'A、*' });
        const stagedPair = JSON.parse(Buffer.from(staged.code.split(':')[1], 'base64url'));
        assert.equal(stagedPair.url, publicBase);
        const stagedApi = '/xcpcio-print/' + stagedPair.id + '/';
        const stagedToken = await request(stagedApi + 'pair', { Authorization: 'Bearer ' + stagedPair.token }, {});
        const stagedAuth = { Authorization: 'Bearer ' + stagedToken.token };
        const report = { capabilities: ['guard-v1', 'receipt'], printers: [{ name: '预备机', status: 'idle' }] };
        const stagedBeat = await request(stagedApi + 'heartbeat', stagedAuth, report);
        assert.equal(stagedBeat.enabled, false);
        assert.deepEqual(stagedBeat.seatPrefixes, ['*']);
        await request(station, app, { action: 'printer', printer: '预备机', preference: { kind: 'document', enabled: true } });
        assert.equal((await request(stagedApi + 'heartbeat', stagedAuth, report)).preferences['预备机'].enabled, false);
        assert.equal((await request(station)).station.printers[0].enabled, true);
        assert.deepEqual((await request(stagedApi + 'next', stagedAuth, { slots: 1, receipts: true })).jobs, []);
        await request(station, app, { action: 'take', kind: 'documents', id: 'a'.repeat(24) }, 403);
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
        const inventory = () => request('/manage/xcpcio-printers/data?view=inventory', browser);
        const inventoryBefore = await inventory();
        assert.equal(inventoryBefore.servers[0].printers[0].name, '预备机');
        assert.equal(inventoryBefore.servers[0].printers[0].enabled, true);
        assert.ok(!inventoryBefore.recent && !inventoryBefore.servers[0].client);
        await request(stagedApi + 'heartbeat', stagedAuth, { printers: [] });
        assert.equal((await inventory()).servers.length, 0);
        assert.equal((await request(station)).station.printers[0].status, 'missing');
        const activated = await request(stagedApi + 'heartbeat', stagedAuth, report);
        assert.equal(activated.enabled, true);
        assert.equal(activated.preferences['预备机'].enabled, true);
        await request(station, app, { action: 'release' });
        await request(stagedApi + 'heartbeat', stagedAuth, report, 401);
        assert.equal((await inventory()).servers.length, 0);
        console.log('OK training station setup, wildcard, queues gated until activation, revoked credentials denied');

        // Inventory is read-only even for the system administrator.
        await request('/manage/xcpcio-printers', browser, {
            operation: 'create', payload: JSON.stringify({ name: '旧版添加入口', origin: host }),
        }, 403);
        assert.equal((await inventory()).servers.length, 0);
        assert.ok(cfg.jobs.includes('render') && cfg.jobs.includes('watch'));
        const setup = await request(path + 'control/data?view=settings');
        assert.equal(setup.manager, true);
        assert.equal(setup.participation.mode, 'web');
        const capturePath = path + 'live/capture';
        const captureSettings = () => request(capturePath + '/data?view=settings');
        const raw = await captureSettings();
        assert.ok(raw.presets?.archiveScreen?.standard);
        assert.ok(!raw.settings.iceServers && !raw.devices && !raw.teams && !raw.coverage);
        const archive = await request(capturePath + '/recordings/data?view=archive', browser);
        assert.ok(Array.isArray(archive.usage) && Array.isArray(archive.integrity));
        assert.ok(!archive.estimate && !archive.presets);
        const integrityReport = await request(capturePath + '/recordings/data?view=integrity', browser);
        assert.equal(integrityReport.ended, true);
        assert.equal(integrityReport.next, null);
        assert.ok(!integrityReport.segments && !integrityReport.clips);
        const save = (operation, value) => ({ operation, payload: JSON.stringify(value) });
        const patch = save('settings', { settings: { screenFps: 10 }, versions: raw.versions });
        await request(capturePath, app, patch);
        assert.equal((await captureSettings()).settings.screenFps, 10);
        await request(capturePath, app, patch, 409);
        await request(capturePath, app, save('settings', {
            settings: { screenFps: 15, iceServers: [] }, versions: (await captureSettings()).versions,
        }), 409);
        const draft = { archive: { enabled: true, screen: { preset: 'high' } } };
        const plan = await request(capturePath + '/recordings', app, save('estimate', { recording: draft, profile: { webcam: false } }));
        assert.ok(plan.estimate.storageBytes > 0);
        assert.equal(plan.estimate.sources.archiveWebcam, 0);
        const budget = await request(capturePath, app, save('capacity', { recording: { planning: {
            venue: { stations: 40, screens: 10, fronts: 0, rears: 0, viewers: 2, screenKbps: 900 } } }, profile: { webcam: false } }));
        assert.equal(budget.venue.stations, 40);
        assert.equal(budget.venue.liveMbps, 18);
        assert.equal(budget.venue.rear, false);
        assert.equal(budget.venue.webcam, false);
        assert.equal((await captureSettings()).settings.recording.archive.enabled, false);
        assert.deepEqual((await request(capturePath + '/tests')).devices, []);
        await request(capturePath, app, save('settings', { settings: { recording: draft }, versions: raw.versions }), 503);
        const publication = await request(path + 'reactions/manage/data?view=settings');
        assert.ok(!publication.videos && publication.layouts.length);
        const policy = { action: 'public', settings: { download: !publication.config.download }, versions: publication.versions };
        await request(path + 'reactions/manage', app, policy);
        await request(path + 'reactions/manage', app, policy, 409);
        const restore = await request(path + 'reactions/manage/data?view=settings');
        await request(path + 'reactions/manage', app, { ...policy, settings: publication.config, versions: restore.versions });
        console.log('OK current inventory, manager capture edit, conflict, read-only estimate, missing Relay and Reaction policy');
        const renderApi = path + 'reactions/desktop/reactions/';
        const workerHeaders = { ...app, 'X-Hydro-Reaction-Template': 'icpc-v1' };
        await request(renderApi + 'layouts.json', workerHeaders);
        await request(renderApi + 'worker', workerHeaders, { name: 'HCB Desktop', partition: 0 });
        await request(renderApi + 'layouts.json', browser, undefined, 403);
        console.log('OK Desktop renderer layouts and heartbeat, Web access denied');
        const venues = path + 'workstations/data';
        const uid = 85;
        await UserModel.create('helper@example.invalid', 'helper', randomUUID(), uid, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole('trial', uid, 'default', true);
        const helper = await cookie(uid);
        const connect = async (user) => {
            const endpoint = { 'X-HCB-Desktop': randomBytes(32).toString('hex') };
            const { code } = await request(device, endpoint, { action: 'start' });
            const { nonce } = await request(confirm, user);
            await request(confirm, user, { code, nonce });
            assert.ok((await request(device, endpoint, { action: 'poll' })).active);
            return endpoint;
        };
        const first = await connect(helper),
            second = await connect(helper);
        if (workspaceTrial) return await workspaceTrial({ ctx, tid, path, host, request, app, browser, first, second, uid, connect });
        assert.equal((await request(list, first)).contests.length, 0);
        await request(venues, helper, undefined, 403);
        // An owner with no assigned monitoring, rendering or replay jobs can set
        // rules, but cannot use a configuration URL to retrieve private media.
        await ContestModel.edit('trial', tid, { owner: uid });
        try {
            const ownerSetup = await request(path + 'control/data?view=settings', first);
            assert.ok(ownerSetup.manager && !ownerSetup.services.canManage);
            assert.ok(!ownerSetup.jobs.includes('watch') && !ownerSetup.jobs.includes('replay'));
            const profile = await request(path + 'control/data?view=profile', first);
            assert.ok(profile.manager && !profile.board && !profile.participation);
            const ownerCapture = await request(capturePath + '/data?view=settings', first);
            await request(capturePath, first, save('settings', {
                settings: { prompt: !ownerCapture.settings.prompt }, versions: ownerCapture.versions,
            }));
            assert.equal((await captureSettings()).settings.prompt, !ownerCapture.settings.prompt);
            await request(capturePath, first, save('settings', {
                settings: { prompt: ownerCapture.settings.prompt }, versions: (await captureSettings()).versions,
            }));
            await request(capturePath + '/data', first, undefined, 403);
            await request(capturePath + '/recordings/data?view=settings', first, undefined, 403);
            await request(path + 'reactions/manage/data', first, undefined, 403);
            assert.ok((await request(path + 'reactions/manage/data?view=settings', first)).config);
        } finally {
            await ContestModel.edit('trial', tid, { owner: 82 });
        }
        await request(venues, browser, { action: 'grant', uid, jobs: ['documents', 'watch', 'board'], revision: 0 });
        if (process.env.HCB_UI_CAPTURE_DIR) {
            // The bulk import validates every UID. Seed real profiles in the isolated
            // trial DB without generating hundreds of unused login credentials.
            const seats = Array.from({ length: 500 }, (_, i) => 1000 + i);
            await ctx.db.collection('user').insertMany(seats.map((_id) => {
                const uname = 'seat' + _id, mail = uname + '@example.invalid';
                return { _id, uname, unameLower: uname, mail, mailLower: mail, priv: PRIV.PRIV_USER_PROFILE };
            }));
            await DomainModel.setUserRole('trial', seats, 'default', true);
            await require('../scripts/check-venue.cjs')(host, '/d/trial/contest/' + tid, sid, process.env.HCB_UI_CAPTURE_DIR, seats);
        }
        for (const session of [first, second]) {
            assert.deepEqual((await request(list, session)).contests[0].jobs.sort(), ['board', 'documents', 'watch']);
            await request(path + 'control/checks', session, undefined, 403);
            await request(path + 'desktop-board', session);
            await request(path + 'results/reconcile', session, undefined, 403);
            await request(path + 'results/export/reconcile', session, undefined, 403);
            const watch = await request(path + 'live/capture/data', session);
            assert.deepEqual(Object.keys(watch).sort(), ['coverage', 'devices']);
            assert.deepEqual(watch.coverage, { total: 0, online: 0, teams: [], missing: [] });
            await request(path + 'live/capture/data?view=settings', session, undefined, 403);
            await request(path + 'live/capture/tests', session, undefined, 403);
            await request(path + 'live/capture/tests', session, save('start', { kind: 'venue' }), 403);
            await request(capturePath, session, patch, 403);
            await request(capturePath, session, save('relay', { id: 'default' }), 403);
            await request(path + 'control/data?view=settings', session, undefined, 403);
            await request(path + 'control', session, save('preset', { id: 'icpc' }), 403);
            await request(path + 'reactions/manage', session, policy, 403);
            await request(path + 'jury/data', session, undefined, 403);
            await request(path + 'live/api/admin/workstation', session, undefined, 403);
            await request(path + 'reactions/manage/data', session, undefined, 403);
            await request(path + 'live/capture/recordings/data', session, undefined, 403);
            await request(path + 'control', session, { operation: 'unlock' }, 403);
        }
        const watchURL = path + 'live/capture/data?view=watch&since=';
        const watchList = await request(watchURL + '0', first);
        assert.match(watchList.revision, /^[a-f0-9]{64}$/);
        assert.deepEqual(watchList.coverage, { total: 0, online: 0, teams: [], missing: [] });
        const acknowledged = await request(watchURL + watchList.revision, first);
        assert.deepEqual(acknowledged, { revision: watchList.revision, unchanged: true });
        const otherList = await request(watchURL + watchList.revision, second);
        assert.notEqual(otherList.revision, watchList.revision);
        assert.deepEqual(otherList.devices, watchList.devices);
        assert.deepEqual(otherList.coverage, watchList.coverage);
        if (process.env.HCB_PROFILE_SAMPLE) {
            await require('./profile-workstations.cjs')({ ctx, tid, request, app, browser, watch: first, path });
            const stats = { station: [], full: [] };
            const size = {};
            for (let i = 0; i < 55; i++) {
                for (const type of i % 2 ? ['station', 'full'] : ['full', 'station']) {
                    const begin = performance.now();
                    const result = await request(path + 'control/data', type === 'full' ? app : first);
                    if (i >= 5) stats[type].push(performance.now() - begin);
                    size[type] = Buffer.byteLength(JSON.stringify(result));
                    if (type === 'station') {
                        assert.deepEqual(Object.keys(result).sort(), ['canGrant', 'contest', 'jobs', 'manager', 'services']);
                        assert.equal(result.canGrant, false);
                        assert.equal(result.manager, false);
                    }
                }
            }
            for (const type of Object.keys(stats)) {
                const samples = stats[type].sort((a, b) => a - b);
                console.log(
                    'Profile HTTP',
                    type,
                    JSON.stringify({
                        n: samples.length,
                        bytes: size[type],
                        p50Ms: +samples[24].toFixed(2),
                        p95Ms: +samples[47].toFixed(2),
                    }),
                );
            }
        }
        await request(path + 'live/admin', browser, undefined, 403);
        await request(path + 'live/api/admin/workstation', browser, undefined, 403);
        const panels = await request(path + 'live/api/admin/workstation');
        assert.ok(panels.widgets.queue && panels.positions.SINGLE);
        const liveApi = path+'live/api/admin/';
        const catalog = await request(liveApi+'workstation/catalog');
        assert.ok(Array.isArray(catalog.teams) && Array.isArray(catalog.media));
        const text = {type:'text',text:'正在直播',part:'short',periodMs:8000};
        const ticker = liveApi+'tickerMessage/';
        const savedText = await request(liveApi+'tickerMessage',app,text);
        const tick = ticker + savedText.response;
        await request(tick+'/show?enableTicker=1',app,{});
        const getTicker=async()=> (await request(liveApi+'workstation')).presets.tickerMessage.find(t=>t.id===savedText.response);
        const onAir = await getTicker();
        assert.ok(onAir.shown);
        await request(tick+'/edit',app,{revision:onAir.revision,settings:{...text,text:'赛况'}});
        await request(tick+'/delete',app,{revision:onAir.revision},400);
        await request(tick+'/delete',app,{revision:(await getTicker()).revision});
        assert.equal(await getTicker(),undefined);
        console.log('OK Hydro desktop live API left short text, on-air edit, stale denial, withdrawal and deletion');
        console.log('OK domain root, two functional Desktop sessions, contest limits, denied Web director');
        async function printer(session, name) {
            const { code } = await request(station, session, { action: 'connect', name, prefixes: 'A' });
            const pair = JSON.parse(Buffer.from(code.split(':')[1], 'base64url'));
            assert.equal(pair.url, host + '/d/trial');
            const root = '/xcpcio-print/' + pair.id + '/';
            const { token } = await request(root + 'pair', { Authorization: 'Bearer ' + pair.token }, {});
            const auth = { Authorization: 'Bearer ' + token };
            const beat = async (status = 200) =>
                request(
                    root + 'heartbeat',
                    auth,
                    { capabilities: ['guard-v1', 'receipt'], printers: [{ name: 'A4', status: 'idle' }] },
                    status,
                );
            await beat();
            await request(station, session, { action: 'printer', printer: 'A4', preference: { kind: 'document', enabled: true } });
            await request(
                station,
                session,
                { action: 'printer', printer: 'A4', preference: { kind: 'receipt', enabled: true } },
                403,
            );
            assert.ok((await beat()).preferences.A4.enabled);
            return { beat, root, auth };
        }
        const p1 = await printer(first, '一号机房'),
            p2 = await printer(second, '二号机房');
        assert.notEqual(p1.root, p2.root);
        const fleet = async () => (await request(station, app)).hosts;
        const hostOf = async (printer) => (await fleet()).find((h) => printer.root.includes(h.id));
        const command = ({id,revision}, action, args = {}) => ({action,id,revision,...args});
        const remote = await hostOf(p2);
        assert.equal((await request(station, first)).hosts.length,1);
        assert.ok((await request(station, first)).hosts[0].mine);
        assert.ok(!JSON.stringify(await fleet()).match(/tokenHash|desktopGrant|pairing/));
        await request(station, first, command(remote,'remove'),403);
        await request(p2.root+'heartbeat',p2.auth,{capabilities:['guard-v1'],printers:[{name:'A4',status:'printing',queue:0}]});
        await request(station,app,command(remote,'remove'),409);
        await p2.beat();
        await request(station, app, command(remote,'configure',{name:'西侧二号',paused:true,prefixes:'*'}));
        await request(station, app, command(remote,'remove'),409);
        assert.equal((await p2.beat()).preferences.A4.enabled,false);
        const paused = await hostOf(p2);
        assert.ok(paused.paused && paused.name==='西侧二号');
        await request(station, app, command(paused,'configure',{name:remote.name,paused:false,prefixes:'A'}));
        const disable = command(await hostOf(p2),'printer',{printer:'A4',preference:{kind:'document',enabled:false}});
        await request(station, first, disable,403);
        await request(station, app, disable);
        assert.equal((await p2.beat()).preferences.A4.enabled,false);
        await request(station, second, command(await hostOf(p2),'printer',{printer:'A4',preference:{kind:'document',enabled:true}}));
        assert.equal((await p2.beat()).preferences.A4.enabled,true);
        console.log('OK private host lists, manager pause, remote configuration, stale command refusal');
        const askTest = async () => request(station, app, command(await hostOf(p2), 'test', { printer: 'A4' }));
        const pollTests = async () => (await request(p2.root + 'next', p2.auth, { slots: 1, receipts: true })).jobs;
        await askTest();
        const [issued] = await pollTests();
        assert.match(issued.id, /^test-/);
        assert.equal((await pollTests()).length, 0, 'a print test must not be reissued');
        const printing = await hostOf(p2);
        await request(station, app, command(printing, 'remove'), 409);
        assert.equal(printing.tests[0].state, 'printing');
        await request(station, app, command(printing, 'cancelTest', { task: issued.id }), 409);
        await request(station, app, command(printing, 'settleTest', { task: issued.id }), 409);
        await request(p2.root+'report', p2.auth, { id: issued.id, printer: 'A4', status: 'printed' });
        assert.equal((await hostOf(p2)).tests.length, 0);
        await askTest();
        const pendingTest = await hostOf(p2);
        assert.equal(pendingTest.tests[0].state, 'queued');
        const cancelTest = command(pendingTest, 'cancelTest', { task: pendingTest.tests[0].id });
        await request(station, first, cancelTest, 403);
        await request(station, app, cancelTest);
        assert.deepEqual(await pollTests(), []);
        await askTest();
        const [lost] = await pollTests();
        await ctx.db.collection('xcpcio.print.servers').updateOne({ 'tests.id': lost.id },
            { $set: { 'tests.$.claimedAt': new Date(Date.now() - 180000) } });
        const uncertain = await hostOf(p2);
        assert.equal(uncertain.tests[0].state, 'review');
        await request(station, app, command(uncertain, 'settleTest', { task: lost.id }));
        assert.deepEqual((await hostOf(p2)).tests, []);
        console.log('OK queued tests cancellable, dispatched tests block deletion until result or manual review');
        const documents = ctx.db.collection('document');
        const printTask = {
            _id: new tid.constructor(),
            docId: new tid.constructor(),
            docType: 32,
            parentType: 30,
            domainId: 'trial',
            parentId: tid,
            owner: 83,
            status: 'pending',
            title: 'sample.cpp',
            content: 'int main(){}',
        };
        await documents.insertOne(printTask);
        const pending = (await request(station, first)).waiting.find((x) => x.id === String(printTask._id));
        assert.ok(pending);
        const take = { action: 'take', id: pending.id, kind: 'documents', target: '' };
        await request(station, first, take);
        await request(station, second, take, 409);
        const target = (await documents.findOne({ _id: printTask._id })).xcpcioManualServer;
        assert.ok(p1.root.includes(target));
        await request(station, app, command(await hostOf(p1),'remove'),409);
        await documents.updateOne({ _id: printTask._id }, { $set: { xcpcioGuard: { at: new Date() } } });
        await request(station, second, { ...take, target }, 409);
        await documents.deleteOne({ _id: printTask._id });
        console.log('OK manual claim wins only once and blocked after printing begins');
        const dispatch = path + 'balloons/dispatch';
        await request(dispatch, first, undefined, 403);
        await request(dispatch, browser, undefined, 403);
        const { code: thermalCode } = await request(station, app, { action: 'connect', name: '东区小票', prefixes: 'A' });
        const thermal = JSON.parse(Buffer.from(thermalCode.split(':')[1], 'base64url'));
        const receiptApi = '/xcpcio-print/' + thermal.id + '/';
        const { token: receiptToken } = await request(receiptApi + 'pair', { Authorization: 'Bearer ' + thermal.token }, {});
        const receiptAuth = { Authorization: 'Bearer ' + receiptToken };
        const notifyPrinters = { capabilities: ['guard-v1', 'receipt'], printers: [{ name: 'Thermal', status: 'idle' }] };
        await request(receiptApi + 'heartbeat', receiptAuth, notifyPrinters);
        await request(station, app, {
            action: 'printer',
            printer: 'Thermal',
            preference: { kind: 'receipt', enabled: true, receipt: { width: 58, mode: 'escpos', cut: false } },
        });
        // A root account can manage both kinds, but a ticket-only PC must leave A4 routes free.
        await request(station, first, { action: 'area', prefixes: '' });
        await request(station, second, { action: 'area', prefixes: '' });
        await request(station, app, { action: 'area', prefixes: '*' });
        await documents.insertOne(printTask);
        const nextDocs = async () => (await request(p1.root + 'next', p1.auth, { slots: 1 })).jobs;
        assert.equal((await nextDocs()).length, 1, 'ticket-only wildcard swallowed a document');
        await request(station, app, command(await hostOf(p1),'remove'),409);
        await documents.deleteOne({ _id: printTask._id });
        // The previous poll populated the routing cache. A seat change must
        // affect the very next poll even if the old cache's TTL has not expired.
        await DomainModel.setUserRole('trial', 83, 'default', true);
        const move = async (seat) => request(venues, browser, {
            action: 'assign', uid: 83, ...(seat === 'A02' ? { originalUid: 83 } : {}),
            room: '东楼', seat, revision: (await request(venues, browser)).revision,
        });
        await request(station, first, { action: 'area', prefixes: 'A' });
        await move('B01');
        await documents.insertOne(printTask);
        assert.equal((await nextDocs()).length, 0, 'wrong area took a document');
        await move('A02');
        assert.equal((await nextDocs()).length, 1, 'new seat is hidden behind the cached routing table');
        await documents.deleteOne({ _id: printTask._id });
        await request(station, first, { action: 'area', prefixes: '' });
        console.log('OK changing the seat takes effect on the very next poll');
        await request(station, second, { action: 'area', prefixes: '*' });
        await request(p2.root + 'heartbeat', p2.auth, { capabilities: ['guard-v1'], printers: [] });
        await documents.insertOne(printTask);
        assert.equal((await nextDocs()).length, 0, 'temporarily missing document printer lost its zone');
        await documents.deleteOne({ _id: printTask._id });
        await p2.beat();
        await request(station,app,command(await hostOf(p2),'forget',{printer:'A4'}),409);
        await request(p2.root + 'heartbeat', p2.auth, { capabilities: ['guard-v1'], printers: [] });
        assert.equal((await hostOf(p2)).printers[0].status,'missing');
        await request(station,app,command(await hostOf(p2),'forget',{printer:'A4'}));
        assert.deepEqual((await hostOf(p2)).printers,[]);
        assert.equal((await p2.beat()).preferences.A4.enabled,false);
        await request(station,app,command(await hostOf(p2),'printer',{printer:'A4',preference:{kind:'document',enabled:true}}));
        const ticketHost=async()=>(await fleet()).find(h=>h.id===thermal.id);
        await request(station,app,command(await ticketHost(),'configure',{paused:true}));
        assert.ok(!(await request(dispatch)).printers.some(p=>p.server===thermal.id&&p.usable));
        await request(station,app,command(await ticketHost(),'configure',{paused:false}));
        console.log('OK ticket-only wildcard does not reserve A4 work, missing A4 still reserves its zone');
        const settings = await request(dispatch);
        assert.ok(settings.printers.some((d) => d.server === thermal.id && d.usable));
        const rule = {
            id: 'lab',
            name: '东区 A 题',
            zones: ['A'],
            problems: [1],
            printers: [{ server: thermal.id, printer: 'Thermal' }],
        };
        const routeJob = { versions: settings.versions, tickets: { ...settings.tickets, rules: [rule] } };
        const otherDesk = await connect(browser);
        await request(dispatch, app, routeJob);
        await request(dispatch, otherDesk, { ...routeJob, tickets: settings.tickets }, 409);
        const saved = await request(dispatch, otherDesk);
        assert.deepEqual(saved.tickets.rules, [rule]);
        await request(
            dispatch,
            app,
            {
                versions: saved.versions,
                tickets: { rules: [{ ...rule, printers: [{ server: 'a'.repeat(24), printer: 'Foreign' }] }] },
            },
            400,
        );
        console.log('OK receipt-only routing, stale Desktop write rejected, foreign printer rejected');
        await request(device, first, { action: 'end' });
        await request(watchURL + watchList.revision, first, undefined, 403);
        await p1.beat(401);
        await p2.beat();
        const { desktopId } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/desktop-access.ts');
        await ctx.db
            .collection('xcpcio.desktop.grants')
            .updateOne({ _id: desktopId(second['X-HCB-Desktop']) }, { $set: { expires: new Date(0) } });
        await request(list, second, undefined, 403);
        await request(watchURL + otherList.revision, second, undefined, 403);
        await p2.beat();
        await request(venues, browser, { action: 'grant', uid, jobs: [], revision: (await request(venues, browser)).revision });
        await p2.beat(403);
        await request(station, app, command(await hostOf(p2),'remove'));
        assert.equal(await hostOf(p2),undefined);
        await p2.beat(401);
        console.log('OK assigned and printing jobs protected, idle remote host deleted, old client rejected');
        console.log(
            'OK station isolation, explicit logout stops only that PC, expiry preserves printing, role removal blocks dispatch',
        );
        const ongoing = await ContestModel.add(
            'trial',
            'HCB Agent 测试',
            '',
            82,
            'acm',
            new Date(Date.now() - 300000),
            new Date(Date.now() + 3600000),
            [1],
        );
        await ContestModel.attend('trial', ongoing, 83);
        const root = '/contest/' + ongoing + '/';
        const oldPC = await cookie(83),
            newPC = await cookie(83);
        assert.deepEqual((await request(list, otherDesk)).contests.map((t) => t.id).sort(), [String(ongoing), String(tid)].sort());
        const agentConfig = await request(root + 'control/data');
        await request(root + 'control', app, {
            operation: 'features',
            payload: JSON.stringify({
                kind: 'onsite',
                features,
                revision: agentConfig.services.current.revision,
                _versions: agentConfig.versions,
                _reason: '机位测试',
            }),
        });
        const noticeApi = root + 'team-notices';
        const desk = root + 'clarification-desk/data';
        const manageNotice = (payload, status = 200) => request(desk, app, { payload: JSON.stringify(payload) }, status);
        await manageNotice({ action: 'announce', subject: 0, important: false, text: '普通通知' });
        assert.deepEqual((await request(noticeApi, oldPC, {})).items, []);
        await manageNotice({ action: 'announce', subject: 0, text: '核对题目 B' });
        const currentNotice = async () => (await request(desk)).announcements.find(m => m.delivery);
        const initialNotice = await currentNotice();
        assert.equal(initialNotice.delivery.total, 1);
        assert.equal(initialNotice.delivery.confirmed, 0);
        assert.deepEqual(initialNotice.delivery.missing.map(m => m.uid), [83]);
        const remind = { action: 'announcement-remind', id: initialNotice.id, version: initialNotice.delivery.version };
        assert.equal((await manageNotice(remind)).count, 1);
        await manageNotice(remind, 409);
        await request(noticeApi, browser, {}, 403);
        const [notice] = (await request(noticeApi, oldPC, {})).items;
        assert.equal(notice.id, initialNotice.delivery.version);
        assert.equal((await currentNotice()).delivery.confirmed, 0);
        for (const pc of [oldPC, newPC]) assert.deepEqual((await request(noticeApi, pc, { id: notice.id })).items, []);
        assert.equal((await currentNotice()).delivery.confirmed, 1);
        assert.equal((await manageNotice(remind)).count, 0);
        await manageNotice({ action: 'announcement-edit', id: initialNotice.id, previous: initialNotice.text, text: initialNotice.text, version: notice.id });
        const correction = await currentNotice();
        assert.notEqual(correction.delivery.version, notice.id);
        assert.equal(correction.delivery.confirmed, 0);
        await request(noticeApi, oldPC, { id: notice.id }, 409);
        await manageNotice(remind, 409);
        await manageNotice({ action: 'announcement-remove', id: initialNotice.id, previous: initialNotice.text, version: notice.id }, 409);
        await manageNotice({ action: 'announcement-remove', id: initialNotice.id, previous: initialNotice.text });
        assert.deepEqual((await request(noticeApi, newPC, {})).items, []);
        console.log('OK announcement confirmation is team-scoped, explicit, idempotent and revision-bound');
        await request(root + 'station', app, { action: 'connect', name: '新比赛', prefixes: 'B' });
        await request(receiptApi + 'heartbeat', receiptAuth, notifyPrinters, 401);
        await request(root + 'workstations/data', browser, {
            action: 'venue',
            revision: 0,
            policy: 'manual',
            seats: '',
        });
        await request(root + 'machine', oldPC);
        const allocation = root+'workstations/seats';
        const readAllocation = () => request(allocation,app);
        const assign = async (changes) => {
            const {revision,seats:[seat]} = await readAllocation();
            return request(allocation, app, { ...seat,action:'assign',originalUid:seat.uid,revision,...changes });
        };
        assert.equal((await readAllocation()).staff,undefined);
        await request(allocation,helper,undefined,403);
        await request(allocation,app,{action:'grant',uid:83,jobs:['documents'],revision:1},403);
        const agent = { 'X-HCB-Agent': randomBytes(32).toString('hex') };
        const { code } = await request('/hcb-agent', agent, { action: 'start', tid: String(ongoing) });
        const { nonce } = await request(root + 'agent', oldPC);
        await request(root + 'agent', oldPC, { code, nonce });
        assert.equal((await request('/hcb-agent', agent, { action: 'heartbeat' })).account, 83);
        assert.equal((await request('/xcpcio-submit/info', agent)).contests[0].tid, String(ongoing));
        await ctx.db
            .collection('xcpcio.live.capture.config')
            .updateOne({ _id: 'trial/' + ongoing }, { $set: { 'settings.enabled': true } }, { upsert: true });
        await request(allocation, app, { action: 'assign', uid: 83, room: '西楼', zone: 'A', seat: 'A01',
            host: 'LAB-01', revision: (await readAllocation()).revision });
        assert.equal((await request(root + 'machine', oldPC)).seat.room, '西楼');
        assert.equal((await request('/hcb-agent', agent, { action: 'heartbeat' })).account, 83);
        assert.equal((await request('/xcpcio-submit/info', agent)).contests[0].tid, String(ongoing));
        console.log('OK adding a first seat label for an already connected team does not force logout');
        await assign({host:'PC-NEW',room:'东楼',seat:'A02',login:'manual'});
        const movedAgent = await request('/hcb-agent', agent, { action: 'heartbeat' });
        assert.equal(movedAgent.account, 83);
        assert.equal(movedAgent.seat, '东楼 · A · A02');
        assert.equal(movedAgent.submit, true);
        assert.equal((await request('/xcpcio-submit/info', agent)).contests[0].tid,String(ongoing));
        assert.equal((await request(root+'machine',oldPC)).seat.seat,'A02');
        console.log('OK edits to labels and equivalent policy keep Agent and Submit active');
        const { ticket: windowTicket } = await request('/hcb-agent', agent, { action: 'window', tid: String(ongoing) });
        assert.match(windowTicket, /^[a-f0-9]{64}$/);
        const consume = { ticket: windowTicket };
        const opened = await request('/hcb-agent/capture', {}, consume);
        assert.ok(opened.path.endsWith(root + 'live-capture/me'));
        await request('/hcb-agent/capture', {}, consume, 403);
        const capturePage = await request(root + 'live-capture/me', captureCookie);
        assert.ok(JSON.parse(capturePage.runtimeJson).agent);
        await request(list, captureCookie, undefined, 403);
        const replacement = await request(root + 'machine', newPC);
        assert.equal(replacement.old.revision, 1);
        await request(root + 'machine', newPC, { nonce: replacement.nonce, revision: replacement.old.revision });
        await request('/hcb-agent', agent, { action: 'heartbeat' }, 403);
        await request('/xcpcio-submit/info', agent, undefined, 403);
        await request(root + 'live-capture/me', captureCookie, undefined, 403);
        console.log('OK Agent capture-only cookie, single-use ticket, invalidated on replacement');
        assert.equal((await request(root + 'machine', oldPC)).old.revision, 2);
        const ipHeader = { 'X-HCB-Contest': String(ongoing) };
        const venuePath = root + 'workstations/data';
        const configureSeat = async (policy, ip) =>
            request(venuePath, browser, {
                action: 'venue',
                revision: (await request(venuePath, browser)).revision,
                policy,
                seats: '83,西楼,A,A01,' + ip + ',LAB-01',
            });
        await request('/xcpcio-submit/info', ipHeader, undefined, 403);
        await configureSeat('ip', '10.0.0.91');
        const spare = await cookie(83);
        const needs = await request(root + 'machine', spare);
        assert.ok(needs.needsCode);
        await request(root + 'machine', spare, { nonce: needs.nonce, revision: needs.old.revision }, 403);
        const { code: seatCode } = await request(venuePath, browser, {
            action: 'code',
            uid: 83,
            revision: (await request(venuePath, browser)).revision,
        });
        const spareClaim = await request(root + 'machine', spare);
        await request(root + 'machine', spare, { code: seatCode, nonce: spareClaim.nonce, revision: spareClaim.old.revision });
        assert.equal((await request(venuePath, browser)).seats[0].ip, '127.0.0.1');
        const replay = await request(root + 'machine', spare);
        await request(root + 'machine', spare, { code: seatCode, nonce: replay.nonce, revision: 0 }, 403);
        const auto = await request(root + 'machine', {});
        assert.equal(auto.team, 83);
        assert.equal((await request('/xcpcio-submit/info', ipHeader)).contests[0].tid, String(ongoing));
        await request('/xcpcio-submit/info', { ...ipHeader, ...spare }, undefined, 403);
        await assign({login:'manual'});
        assert.equal((await readAllocation()).policy,'ip');
        await request('/xcpcio-submit/info',ipHeader,undefined,403);
        const revoked = await request(root+'machine',spare);
        assert.ok(revoked.old.revoked);
        await request(root+'machine',spare,{nonce:revoked.nonce,revision:revoked.old.revision});
        const agent2 = { 'X-HCB-Agent': randomBytes(32).toString('hex') };
        const grant2 = await request('/hcb-agent',agent2,{action:'start',tid:String(ongoing)});
        const confirm2 = await request(root+'agent',spare);
        await request(root+'agent',spare,{nonce:confirm2.nonce,code:grant2.code});
        assert.equal((await request('/hcb-agent',agent2,{action:'heartbeat'})).account,83);
        await assign({login:''});
        await request('/hcb-agent',agent2,{action:'heartbeat'},403);
        await request('/xcpcio-submit/info',agent2,undefined,403);
        await request('/xcpcio-submit/info',ipHeader,undefined,403);
        const rebind = await request(root+'machine',spare);
        assert.ok(rebind.old.revoked);
        await request(root+'machine',spare,{nonce:rebind.nonce,revision:rebind.old.revision});
        assert.equal((await request('/xcpcio-submit/info',ipHeader)).contests[0].tid,String(ongoing));
        console.log('OK per-seat login change disconnects the old browser, Agent and Submit until confirmation');
        // A ruling must not invalidate the machine or block later submissions.
        const rulings = root + 'qualification';
        const reason = 'internal qualification note';
        await request(rulings, helper, undefined, 403);
        await request(rulings, helper, { action: 'disqualify', uid: 83, reason, revision: 0 }, 403);
        const ruling = await request(rulings, browser, { action: 'disqualify', uid: 83, reason, revision: 0 });
        assert.equal(ruling.dq, true);
        assert.equal((await request(rulings, browser)).decisions['83'].reason, reason);
        assert.equal((await request('/xcpcio-submit/info', ipHeader)).contests[0].tid, String(ongoing));
        const { ObjectId, STATUS } = require('hydrooj');
        await ContestModel.updateStatus('trial', ongoing, 83, new ObjectId(), 1, {
            status: STATUS.STATUS_ACCEPTED, score: 100, lang: 'cc',
        });
        const journal = await ContestModel.getStatus('trial', ongoing, 83);
        assert.ok(journal.attend);
        assert.equal(journal.accept, 1);
        const affected = await request(root + 'desktop-board');
        assert.equal(affected.rows.at(-1).id, '83');
        assert.equal(affected.rows.at(-1).dq, true);
        assert.ok(!JSON.stringify(affected).includes(reason));
        assert.deepEqual((await request(root + 'results?desktop=1', browser)).rows, affected.rows);
        const screenLinks = JSON.parse((await request(root + 'screens', browser)).runtimeJson).links;
        const publicScreen = async type => (await request(screenLinks[type].slice('/d/trial'.length) + '/data', {})).data;
        const dqBoard = await publicScreen('scoreboard');
        assert.equal(dqBoard.standings.at(-1).teamId, '83');
        assert.equal(dqBoard.standings.at(-1).rank, 'DQ');
        assert.equal(dqBoard.standings.at(-1).solved, 0);
        assert.ok(!JSON.stringify(dqBoard).includes(reason));
        assert.ok(!(await publicScreen('leaders')).standings.some(row => row.teamId === '83'));
        await request(rulings, browser, { action: 'restore', uid: 83, revision: ruling.revision });
        assert.deepEqual((await ContestModel.getStatus('trial', ongoing, 83)).journal, journal.journal);
        const recovered = (await request(root + 'desktop-board')).rows.find((row) => row.id === '83');
        assert.equal(recovered.solved, 1);
        assert.equal(recovered.rank, 1);
        console.log('OK DQ keeps Submit, excludes new scores, and restores the complete journal');
        await configureSeat('mixed', '127.0.0.1');
        assert.equal((await request(root + 'machine', {})).team, 83);
        console.log('OK IP-only, manual and mixed login, one-time seat code and scoped IP Submit');
        await ContestModel.attend('trial',ongoing,uid);
        await request(allocation,app,{action:'policy',policy:'manual',revision:(await readAllocation()).revision});
        await assign({uid,login:'ip'});
        const transferred = await request(root+'machine',helper);
        assert.equal(transferred.team,uid);
        assert.ok(transferred.old.revoked);
        await request('/xcpcio-submit/info',ipHeader,undefined,403);
        await request(root+'machine',helper,{nonce:transferred.nonce,revision:transferred.old.revision});
        assert.equal((await request('/xcpcio-submit/info',ipHeader)).contests[0].tid,String(ongoing));
        const assigned=await readAllocation();
        await request(allocation,app,{action:'unassign',originalUid:uid,revision:assigned.revision});
        await request('/xcpcio-submit/info',ipHeader,undefined,403);
        assert.ok((await request(root+'machine',spare)).old.revoked);
        console.log('OK assigning a different account waits for new confirmation and removal revokes both users');
        console.log('OK browser + HCB Agent, Submit authorization, seat ownership and explicit transfer revoking old credentials');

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
        await request(session + '/playback', { ...app, 'X-HCB-Watch': '1' }, undefined, 403);
        const notices = await fetch(host + '/d/trial' + session + '/playback', {
            headers: { ...actor, 'X-HCB-Watch': '1', Referer: host + confirm },
            signal: AbortSignal.timeout(6000),
        });
        assert.equal(notices.status, 200);
        assert.match(notices.headers.get('content-type'), /application\/octet-stream/);
        const updates = notices.body.getReader();
        const readPulse = async () => assert.equal(new TextDecoder().decode((await updates.read()).value), '!');
        await readPulse();
        const next = await request(session + '/playback', actor, { index: actions[1], revision: playback.revision });
        await readPulse();
        await updates.cancel();
        assert.equal(next.playback.currentAction, 2);
        await request(session + '/script', actor);
        await request(venues, browser, {
            action: 'grant',
            uid,
            jobs: ['resolver'],
            revision: (await request(venues, browser)).revision,
        });
        const helperDesk = await connect(helper);
        const helperActor = {
            ...helperDesk,
            'X-Resolver-Control': JSON.parse((await request(session, helperDesk)).runtimeJson).controlToken,
        };
        const observed = await request(session + '/playback?desktop=1', helperActor);
        assert.equal(observed.playback.revision, next.playback.revision);
        await request(session + '/playback', helperActor, { index: actions[0], revision: playback.revision }, 409);
        await request(session + '/playback', helperActor, { index: actions[0], revision: next.playback.revision });
        assert.equal((await request(session + '/playback?desktop=1', actor)).playback.currentAction, 1);
        console.log('OK two different authorized accounts can share a resolver session, conflicting revision rejected');
        await request(station, helperDesk, undefined, 403);
        const { ScreenDevices } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/screen-devices.ts');
        const displays = new ScreenDevices(ctx.db);
        const screenApi = path + 'screens/devices';
        const setScreen = (body, status = 200) => request(screenApi, app, { payload: JSON.stringify(body) }, status);
        const pairDisplay = await displays.pair(undefined, '127.0.0.1');
        await setScreen({ action: 'claim', code: pairDisplay.code, name: '礼堂', type: 'scoreboard' });
        const screen = (await request(screenApi)).devices.find((row) => row.name === '礼堂');
        const old = { type: screen.type, boardId: null };
        const initialSettings={...old,name:screen.name,scale:screen.scale};
        await setScreen({action:'edit',id:screen.id,previous:initialSettings,name:'礼堂主屏',scale:1.2});
        await setScreen({action:'delete',id:screen.id,previous:initialSettings},409);
        assert.equal((await request(screenApi)).devices.find(row=>row.id===screen.id).scale,1.2);
        await setScreen({ action: 'edit', id: screen.id, previous: old, type: 'resolver', boardId: null });
        await setScreen({ action: 'delete', id: screen.id, previous: old }, 409);
        // Run the additional device requests in a fresh 5 s window of Hydro's HTTP rate limit.
        await new Promise(resolve => setTimeout(resolve, 5100));
        const layout = [{ type: 'clock' }, { type: 'message', options: { text: '分屏联调' } }, { type: 'countdown' }];
        const preview = await setScreen({ action: 'preview', panes: layout });
        assert.equal(preview.wall.programs[1].item.text, '分屏联调');
        const display = await setScreen({ action: 'project', name: '本机显示器', panes: layout });
        const wallUrl = path + 'screen/' + display.token + '/wall/data';
        const read = () => request(wallUrl, {});
        assert.deepEqual((await read()).wall.programs.map(p => p.type), ['clock','message','countdown']);
        const change = { id: display.id, previous: { type: 'clock', boardId: null }, action: 'layout', revision: 1, panes: [
            { type: 'clock', blank: true }, { type: 'message', options: { text: '左' } }, { type: 'message', options: { text: '右' } },
        ] };
        await setScreen(change);
        await setScreen(change, 409);
        const updated = await read();
        assert.equal(updated.wall.revision, 2);
        assert.equal(updated.wall.programs[0].blank, true);
        assert.deepEqual(updated.wall.programs.slice(1).map(p => p.item.text), ['左','右']);
        await setScreen({ action: 'key', id: display.id, pane: 2, revision: 2, key: 'pause' });
        assert.equal((await read()).device.commands[0].pane, 2);
        await setScreen({ action: 'delete', id: display.id, previous: change.previous, revision: 2 });
        await request(wallUrl, {}, undefined, 404);
        await setScreen({action:'layout',id:screen.id,previous:{type:'resolver',boardId:null},revision:0,panes:layout});
        const paired = await fetch(host + '/xcpcio-screen/data', {headers:{cookie:'xcpcio_screen='+pairDisplay.cookie,Accept:'application/json'}});
        assert.equal(paired.status,200);
        assert.equal((await paired.json()).wall.programs.length,3);
        console.log('OK scoped wall preview, Desktop output, paired device, stale update and revocation');
        await request(path + 'screens', app, { operation: 'bind_resolver', sessionId: id });
        await request(session + '/delete', helperDesk, { revision: next.playback.revision }, 409);
        const bound = async () => JSON.parse((await request(path + 'screens')).runtimeJson).config.items.resolver.sessionId;
        assert.equal(await bound(), id);
        const beforeRename = (await request(session + '/playback?desktop=1', actor)).playback.revision;
        await request(session + '/rename',app,{revision:beforeRename,label:'晚场彩排'});
        assert.equal((await request(path+'resolver/sessions')).sessions.find(x=>x.id===id).label,'晚场彩排');
        await request(session + '/rename',app,{revision:beforeRename,label:'旧名称'},409);
        const currentRevision = (await request(session + '/playback?desktop=1', actor)).playback.revision;
        assert.equal((await request(session + '/delete', helperDesk, { revision: currentRevision })).deleted, true);
        await request(venues, browser, { action: 'grant', uid, jobs: ['exports'], revision: (await request(venues, browser)).revision });
        for (const url of ['results/reconcile', 'results/export/reconcile']) {
            const snapshot = await request(path + url, helperDesk);
            assert.equal(snapshot.print, null);
            assert.equal(snapshot.activity, null);
            assert.equal(snapshot.recording, null);
            assert.equal(snapshot.reports, null);
            assert.equal(snapshot.contest, String(tid));
        }
        await request(path + 'results/reconcile', helperDesk, { action: 'report' }, 403);
        assert.equal(await bound(), '');
        await request(path + 'screens', browser, { config: JSON.stringify({ items: { resolver: { sessionId: id } } }) }, 409);
        assert.equal(await bound(), '');
        assert.ok(!(await request(path + 'resolver/sessions')).sessions.some((row) => row.id === id));
        await setScreen({ action: 'delete', id: screen.id, revision: 1, previous: { type: 'clock', boardId: null } });
        assert.equal(await displays.authenticate(pairDisplay.cookie), null);
        assert.ok(!(await request(screenApi)).devices.some((row) => row.id === screen.id));
        console.log('OK stale edits and deletion blocked, playback unbound, deleted display loses access');
        for (const op of ['show', 'hide']) await request(path + 'live/api/admin/queue/' + op, app, {});
        await request(path + 'clarification-desk/data', app, {
            payload: JSON.stringify({ action: 'announce', subject: 0, text: '**测试通知**\n\n- 请核对题目' }),
        });
        const messages = await request(path + 'clarification-desk/data');
        assert.ok(messages.announcements.some((m) => m.text === '**测试通知**\n\n- 请核对题目'));
        const announcement=messages.announcements.find(m=>m.text.startsWith('**测试通知**'));
        const updateNotice = (action,previous,status=200)=>request(path+'clarification-desk/data',app,{
            payload:JSON.stringify({action,id:announcement.id,previous,text:'**更正**'}),
        },status);
        await updateNotice('announcement-edit',announcement.text);
        await updateNotice('announcement-remove',announcement.text,409);
        assert.equal((await request(path+'clarification-desk/data')).announcements.find(m=>m.id===announcement.id).text,'**更正**');
        await updateNotice('announcement-remove','**更正**');
        assert.ok(!(await request(path+'clarification-desk/data')).announcements.some(m=>m.id===announcement.id));
        console.log('OK contest announcement corrected and withdrawn, stale withdrawal rejected');
        const { ticket } = await request(device, app, { action: 'lens', contest: String(tid) });
        assert.equal((await request(picture, {}, { ticket })).contest, String(tid));
        await request(picture, {}, { ticket }, 403);
        const socket = new WS(host.replace('http:', 'ws:') + '/d/trial' + path + 'live/ws/capture', {
            headers: { cookie: mediaCookie },
        });
        try {
            const [message] = await once(socket, 'message', { signal: AbortSignal.timeout(3000) });
            assert.equal(JSON.parse(message.toString()).type, 'config');
            const active = await request(confirm, browser);
            const current = active.active.find((session) => session.id === desktopId(key));
            assert.ok(current);
            assert.match(current.createdLabel, /UTC/);
            assert.match(current.expiresLabel, /UTC/);
            assert.ok(Date.parse(current.expires) > Date.parse(current.created));
            await request(confirm, browser);
            await request(confirm, browser, { nonce: active.nonce, revoke: current.id });
            assert.equal((await request(confirm + '?done=revoked', browser)).done, 'revoked');
            assert.ok((await request(list, otherDesk)).contests.length);
            const [reason] = await once(socket, 'close', { signal: AbortSignal.timeout(18000) });
            assert.equal(reason, 4003);
        } finally {
            socket.terminate();
        }
        await request(list, app, undefined, 403);
        await request(device, app, { action: 'poll' }, 403);
        await request(device, app, { action: 'end' });
        if (process.env.HCB_CC_LOAD) {
            assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
            finishMeasurement = observeConnections(server);
            if (process.env.HCB_CC_CLIENT_WORKER === '1') loadClient = require('./cc-http-worker.cjs')(host);
        }
        await require('./cc-hydro.cjs')({ ctx, request, browser, host, WS, staff: await connect(browser) });
        await checkApprovalForms({ ctx, host, browser, cookie, request, sid });
    } finally {
        finishMeasurement?.();
        server.close();
        await loadClient?.close();
    }
};

// Only this disposable loopback server is configurable. Count accepted CC
// requests without retaining addresses, session headers, paths or payloads.
function observeConnections(server) {
    const previous = server.keepAliveTimeout;
    if (process.env.HCB_CC_KEEPALIVE_MS) {
        const idle = Number(process.env.HCB_CC_KEEPALIVE_MS);
        assert.ok(Number.isInteger(idle) && idle >= 1000 && idle <= 60000, 'HCB_CC_KEEPALIVE_MS must be 1000–60000');
        server.keepAliveTimeout = idle;
    }
    const seen = new WeakSet();
    const metrics = { step: 'transport', keepAliveMs: server.keepAliveTimeout, requests: 0, sockets: 0, status: 0, newStatus: 0 };
    const observe = ({ url, socket }) => {
        if (!/^\/d\/trial\/contest\/[a-f0-9]{24}\/cc\//.test(url)) return;
        const fresh = !seen.has(socket);
        if (fresh) {
            seen.add(socket);
            metrics.sockets++;
        }
        metrics.requests++;
        if (url.endsWith('/cc/status')) {
            metrics.status++;
            if (fresh) metrics.newStatus++;
        }
    };
    server.on('request', observe);
    return () => {
        server.off('request', observe);
        server.keepAliveTimeout = previous;
        console.log('OK CC load ' + JSON.stringify(metrics));
    };
}

async function checkApprovalForms({ ctx, host, browser, cookie, request, sid }) {
    // The CC trial has loaded Hydro's real HTML renderer. Exercise a normal
    // form submission without the JSON client's Referer or XHR headers.
    const url = host + '/d/trial/hcb-desktop';
    const form = async (session, values, status = 200) => {
        const response = await fetch(url, {
            redirect: 'manual',
            method: values ? 'POST' : 'GET',
            headers: { ...session, Accept: 'text/html' },
            body: values && new URLSearchParams(values),
        });
        assert.equal(response.status, status);
        assert.equal(response.headers.get('referrer-policy'), 'same-origin');
        const html = await response.text();
        if (status !== 302) assert.match(html, /<meta name="referrer" content="same-origin">/);
        return { html, nonce: html.match(/name="nonce" value="([a-f0-9]{64})"/)?.[1] };
    };
    const blocked = await form(await cookie(82, { sudoUid: 83 }));
    assert.match(blocked.html, /代登录/);
    assert.doesNotMatch(blocked.html, /name="nonce"|name="code"|name="revoke"/);
    const { TokenModel } = require('hydrooj');
    const client = { 'X-HCB-Desktop': randomBytes(32).toString('hex') };
    const { code } = await request('/hcb-desktop/device', client, { action: 'start' });
    const original = await form(browser);
    assert.ok(original.nonce);
    await ctx.db.collection('xcpcio.desktop.confirmations').updateMany({}, { $set: { expires: new Date(0) } });
    const retry = await form(browser, { nonce: original.nonce, code }, 403);
    assert.match(retry.html, /此页面已失效/);
    assert.ok(retry.nonce && retry.nonce !== original.nonce && !retry.html.includes(code));
    const corrected = await form(browser, { nonce: retry.nonce, code: '00000000' }, 403);
    assert.match(corrected.html, /授权码错误或已过期/);
    assert.ok(corrected.nonce && corrected.nonce !== retry.nonce);
    assert.equal((await request('/hcb-desktop/device', client, { action: 'poll' })).active, false);
    // A request started before this page loaded may finish afterwards and
    // write stale session fields back. Even the first click must still work.
    await TokenModel.update(sid, TokenModel.TYPE_SESSION, 600, { viewLang: 'zh', hcbConfirm: null });
    await form(browser, { nonce: corrected.nonce, code }, 302);
    assert.match((await form(browser)).html, /前完成连接/);
    assert.equal((await request('/hcb-desktop/device', client, { action: 'poll' })).active, true);
    assert.doesNotMatch((await form(browser)).html, /前完成连接/);
    await request('/hcb-desktop/device', client, { action: 'end' });

    // Node fetch doesn't compute Origin from the document's referrer policy.
    // Submit both forms through Chrome, including the redirect back to Hydro.
    const { chromium } = require('playwright-core');
    const chrome = await chromium.launch({
        headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    });
    try {
        const tab = await chrome.newPage();
        tab.setDefaultTimeout(5000);
        await tab.context().addCookies([{ name: 'sid', value: sid, url: host }]);
        const grant = await request('/hcb-desktop/device', client, { action: 'start' });
        await tab.goto(url);
        const nonce = await tab.locator('input[name="nonce"]').first().inputValue();
        await request('/hcb-desktop', { ...browser, Origin: 'null' }, { code: grant.code, nonce }, 403);
        assert.equal((await request('/hcb-desktop/device', client, { action: 'poll' })).active, false);
        await tab.locator('#hcb-code').fill(grant.code);
        const submit = async (button, done) => {
            const [post] = await Promise.all([
                tab.waitForRequest(r => r.url() === url && r.method() === 'POST'),
                tab.waitForURL(url + '?done=' + done),
                button.click(),
            ]);
            assert.equal(await post.headerValue('origin'), host);
        };
        await submit(tab.getByRole('button', { name: '确认授权这台电脑' }), 'approved');
        assert.equal((await request('/hcb-desktop/device', client, { action: 'poll' })).active, true);
        await tab.goto(url);
        tab.once('dialog', dialog => dialog.accept());
        await submit(tab.locator('form.auth-device button[type="submit"]').first(), 'revoked');
        await request('/hcb-desktop/device', client, { action: 'poll' }, 403);
    } finally {
        await chrome.close();
    }
}
