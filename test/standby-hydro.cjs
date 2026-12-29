// Two loopback status servers, two independent Hydro schedulers and an isolated Mongo database.
// Advance only this contest's due time so the test exercises leases without waiting or touching host clocks.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');

async function node(name) {
    const key = randomBytes(32).toString('hex');
    const device = { online: true, probes: 0 };
    const server = createServer(async (req, res) => {
        req.resume();
        const valid =
            ['/v1/status', '/v1/probe'].includes(req.url) &&
            req.method === 'POST' &&
            req.headers.authorization === 'Bearer ' + key;
        if (valid && req.url === '/v1/status') device.probes++;
        if (device.barrier) await device.barrier;
        res.writeHead(!valid ? 403 : device.online ? 200 : 503, { 'Content-Type': 'application/json' });
        res.end(
            JSON.stringify(
                req.url === '/v1/probe'
                    ? { bytes: 50 << 20, writeMBps: 120, readMBps: 240, at: Date.now() }
                    : { publishers: 1, viewers: 2, ...device.storage },
            ),
        );
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port;
    return Object.assign(device, {
        entry: { key, url, backend: url, name },
        close: () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            }),
    });
}

module.exports = async function failover({ ctx, request, app, first }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel } = require('hydrooj');
    const base = global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/live/';
    const { relayId, configuredRegistry, setRelayConnection, relayTransport, contestRelay } = require(base + 'video-relay.ts');
    const { superviseRelays } = require(base + 'relay-supervisor.ts');
    const prior = configuredRegistry();
    assert.ok(!prior);
    const primary = await node('主线路'),
        backup = await node('备用线路'),
        standby = relayId(backup.entry.url);
    const config = { ...primary.entry, nodes: { [standby]: backup.entry } };
    const disposers = [],
        switched = [],
        warnings = [];
    const makeWorker = () =>
        superviseRelays(
            {
                db: ctx.db,
                on: () => {},
                effect: (fn) => disposers.push(fn()),
                logger: () => ({ warn: (message) => warnings.push(message) }),
            },
            (key, old) => switched.push({ key, old }),
        );
    const worker1 = makeWorker(),
        worker2 = makeWorker();
    const collection = ctx.db.collection('xcpcio.live.capture.config');
    let key;
    try {
        setRelayConnection(config);
        const tid = await ContestModel.add(
            'trial',
            '备用线路演练',
            '',
            82,
            'acm',
            new Date(Date.now() - 60000),
            new Date(Date.now() + 7200000),
            [1],
        );
        const { builtIn } = require(base + '../contest-features.ts');
        const profile = builtIn('online');
        profile.features.recording = true;
        await ContestModel.edit('trial', tid, { xcpcioProfile: { ...profile, revision: 1 } });
        key = 'trial/' + tid;
        const path = '/contest/' + tid + '/live/capture';
        const settings = () => request(path + '/data?view=settings', app);
        const read = () => collection.findOne({ _id: key });
        const due = () => collection.updateOne({ _id: key }, { $set: { relayCheckAt: new Date(0) } });
        async function round() {
            await due();
            await Promise.all([worker1(), worker2()]);
            assert.deepEqual(warnings, []);
            return read();
        }
        const save = (input, status = 200, actor = app) =>
            request(path, actor, { operation: 'relay', payload: JSON.stringify(input) }, status);
        const manual = {
            previous: 'default',
            id: 'default',
            revision: 0,
            plan: { primary: 'default', standby, automatic: false },
        };
        const auto = { ...manual, revision: 1, plan: { ...manual.plan, automatic: true } };
        await save(manual, 403, first);
        assert.equal((await settings()).relay.plan.automatic, false);
        await save(manual);
        await save(manual, 409);
        assert.equal((await read()).relayRequired, true);
        // Activate the isolated capture policy without connecting a camera.
        await collection.updateOne(
            { _id: key },
            { $set: { 'settings.enabled': true, 'settings.recording.archive.enabled': true } },
        );
        const probeDisk = (relayId, status = 200, actor = app) =>
            request(path + '/tests', actor, { operation: 'storage', payload: JSON.stringify({ relayId }) }, status);
        const checks = () => request('/contest/' + tid + '/control/checks?view=full', app);
        const forecast = () => request(path + '/recordings/data?view=settings', app);
        const storageTests = ctx.db.collection('xcpcio.recording.tests');
        await probeDisk('default', 403, first);
        await probeDisk(standby, 409);
        const measured = await probeDisk('default');
        assert.equal(measured.storage.bytes, 50 << 20);
        assert.equal(measured.relayId, 'default');
        assert.equal((await checks()).storage, 'passed');
        assert.equal((await checks()).trial, 'untested', 'Checking the disk does not prove a successful recording');
        const tested = Date.now();
        await storageTests.insertOne({
            _id: 'venue-' + key,
            contestKey: key,
            kind: 'venue',
            relayId: 'default',
            startedAt: tested,
            endedAt: tested,
            summary: { passed: true, peakFactor: 1.5 },
            targets: [],
            storage: measured.storage,
            devices: { sample: { bitrates: { archiveScreen: 1234 } } },
            settings: (await settings()).settings.recording,
        });
        assert.equal((await checks()).trial, 'passed');
        assert.equal((await forecast()).measured.archiveScreen, 1234);
        primary.online = false;
        const initial = primary.probes;
        for (let i = 1; i <= 3; i++) {
            const c = await round();
            assert.equal(c.relayProbe.failures, i);
            assert.equal(c.relayId, 'default');
        }
        assert.equal(primary.probes, initial + 3);
        const health = await request('/contest/' + tid + '/control/checks?view=full', app);
        assert.equal(health.policy.standbyOnline, true);
        assert.equal(health.policy.online, false);
        assert.match(health.policy.warning, /手动/);
        assert.equal(health.report.items.find((x) => x.title === '当前中转').state, 'blocked');
        assert.ok(!JSON.stringify(health.policy).includes(backup.entry.url));
        assert.equal(switched.length, 0);
        backup.online = false;
        await save({ id: standby, previous: 'default', revision: 1 }, 503);
        await save(auto, 503);
        backup.online = true;
        await save(auto);
        await round();
        await round();
        backup.online = false;
        assert.equal((await round()).relayId, 'default');
        primary.online = true;
        assert.equal((await round()).relayProbe.failures, 0);
        primary.online = false;
        backup.online = true;
        await round();
        await round();
        const result = await round();
        assert.equal(result.relayId, standby);
        assert.equal(result.relayPlan.revision, 3);
        assert.equal(result.relayAutomatic, true);
        assert.equal(await contestRelay(ctx, key), standby);
        assert.deepEqual(switched, [{ key, old: 'default' }]);
        const moved = await checks();
        assert.equal(moved.storage, 'untested', 'A primary probe does not certify the standby disk');
        assert.equal(moved.trial, 'untested');
        assert.deepEqual((await forecast()).measured, {}, 'Standby forecasts must not reuse the old route');
        assert.equal((await request(path + '/tests', app)).tests[0].currentRoute, false);
        assert.equal((await probeDisk(standby)).relayId, standby);
        assert.equal((await checks()).storage, 'passed');
        primary.online = true;
        await round();
        assert.equal((await read()).relayId, standby);
        assert.match((await settings()).relay.plan.warning, /手动切回/);
        await save({ ...manual, revision: 2 }, 409);
        await save({ id: 'default', previous: standby, revision: 3 });
        assert.equal((await read()).relayPlan.automatic, true);
        assert.equal((await read()).relayId, 'default');
        assert.equal((await checks()).storage, 'untested', 'Recovery requires a new check on the original node');
        assert.deepEqual((await forecast()).measured, {}, 'Returning to the same node requires a fresh measurement');
        // A manual change while probes are in flight must win against the stale observation.
        primary.online = false;
        await round();
        await round();
        let unlock;
        backup.barrier = new Promise((resolve) => {
            unlock = resolve;
        });
        const oldProbes = backup.probes;
        await due();
        const running = worker1();
        try {
            for (let i = 0; i < 100 && backup.probes === oldProbes; i++) await new Promise((resolve) => setTimeout(resolve, 5));
            assert.equal(backup.probes, oldProbes + 1);
            await save({ ...manual, revision: 4 });
        } finally {
            unlock();
            await running;
        }
        assert.equal((await read()).relayId, 'default');
        assert.equal((await read()).relayPlan.automatic, false);
        assert.equal(switched.length, 1);
        const log = await request('/contest/' + tid + '/control/audit?scope=video', app);
        for (const kind of ['主备手动接管', '主备自动接管'])
            assert.ok(log.entries.some((row) => row.uid === 82 && row.action.includes(kind) && row.target.includes(standby)));
        assert.ok(!JSON.stringify(log).includes(primary.entry.url));
        assert.equal(log.entries.filter((e) => e.uid === 0 && e.device === 'Hydro').length, 1);
        // Live WebRTC still works on a full or read-only disk. A recording
        // contest must never move to a standby that cannot save the stream.
        primary.online = true;
        backup.storage = { recordable: false, recordingIssue: 'space' };
        await save({ ...auto, revision: 5 }, 503);
        await save({ id: standby, previous: 'default', revision: 5 }, 503);
        backup.storage = { recordable: true };
        await save({ ...auto, revision: 5 });
        primary.storage = { recordable: false, recordingIssue: 'write' };
        await collection.updateOne({ _id: key }, { $set: { 'settings.monitorOnly': true } });
        for (let i = 0; i < 3; i++) assert.equal((await round()).relayProbe.failures, 0);
        await collection.updateOne({ _id: key }, { $set: { 'settings.monitorOnly': false } });
        backup.storage = { free: 100, reserve: 100 }; // legacy node with known low space
        const unavailable = (await settings()).relay.plan;
        assert.equal(unavailable.primaryOnline, true);
        assert.equal(unavailable.standbyOnline, true);
        assert.equal(unavailable.primaryRecordable, false);
        assert.equal(unavailable.standbyRecordable, false);
        assert.match(unavailable.warning, /不可写.*空间不足.*无可用录像节点/);
        for (let i = 1; i <= 3; i++) {
            const check = await round();
            assert.equal(check.relayProbe.failures, i);
            assert.equal(check.relayId, 'default');
        }
        backup.storage = { recordable: true };
        assert.equal((await round()).relayId, standby);
        assert.equal(switched.length, 2);
        await save({ id: 'default', previous: standby, revision: 7 }, 503);
        primary.storage = { recordable: true };
        assert.equal((await round()).relayId, standby);
        await save({ id: 'default', previous: standby, revision: 7 });
        setRelayConnection();
        await save({ ...manual, revision: 8 });
        assert.equal((await read()).relayPlan.automatic, false);
        await save({ ...auto, revision: 9 }, 409);
        assert.equal(relayTransport((await read()).relayRequired), 'missing');
        assert.equal((await settings()).relay.online, false);
    } finally {
        for (const dispose of disposers) dispose();
        if (key) await collection.updateOne({ _id: key }, { $set: { 'settings.enabled': false } });
        setRelayConnection(prior);
        await Promise.all([primary.close(), backup.close()]);
    }
};
