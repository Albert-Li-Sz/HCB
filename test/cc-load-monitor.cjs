// Optional control-plane rehearsal with no camera access or media. The main
// channel announces screen and webcam. A second, monitor-only phone announces
// webcam. Pair, check consent, keep the two real WS connections and revoke both.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { histogram } = require('./cc-endurance.cjs');

module.exports = function monitorTrial({ ctx, domain, request, browser, host, WS }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.match(host, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(domain, 'trial');
    const sockets = new Set();
    const closeCodes = new Map();
    const active = new Map(), times = histogram();
    const devices = process.env.HCB_CC_CAMERA_RECOVERY === '1' ? require('./cc-camera-poll.cjs')() : null;
    if (devices) assert.equal(process.env.HCB_CC_CLIENT_WORKER, '1');
    let failed, busy = 0;
    let path, closed = false;
    async function prepare(contest, tid) {
        path = contest;
        await request(path + '/control', browser, {
            operation: 'participation', payload: JSON.stringify({ mode: 'cc', editor: 'both', revision: 0, rear: true }),
        });
        await ctx.db.collection('document').updateOne({ docId: tid, domainId: domain },
            { $set: { 'xcpcioProfile.features.capture': true } });
        await ctx.db.collection('xcpcio.live.capture.config').updateOne({ _id: domain + '/' + tid }, { $set: {
            'settings.enabled': true, 'settings.monitorOnly': true, 'settings.webcam': true, 'settings.webcamAudio': false,
        } }, { upsert: true });
    }
    async function issue(team, slot) {
        const { ticket } = await request(path + '/cc/capture', team.pc.auth, { slot, policyId: team.pc.state.sharing.policyId });
        const { channel, rules } = await request(path + '/cc-camera', {}, { token: ticket, redeem: true });
        assert.equal(rules.recording, false);
        if (slot === 'rear') {
            assert.equal(rules.rearOnly, true);
            assert.equal(rules.audio || rules.broadcast || rules.clips || rules.archive, false);
        }
        return { token: channel, streams: slot === 'rear' ? ['webcam'] : ['screen', 'webcam'] };
    }
    const beat = data => request(path + '/cc-camera', {}, data);
    // Match the contestant UI. A separate status request without the current
    // clock would clear the desk's acknowledgement after a reconnection.
    const status = team => request(path + '/cc/status', team.pc.auth, {
        knownBegin: team.clock.begin, knownEnd: team.clock.end,
    });
    async function preview(team) {
        team.main = await issue(team, 'main');
        assert.equal((await beat(team.main)).active, false);
    }
    async function share(data) {
        assert.equal(closed, false);
        const ws = new WS(host.replace('http:', 'ws:') + '/d/trial' + path + '/cc-camera/' + data.token + '/ws');
        sockets.add(ws);
        ws.on('error', () => ws.terminate());
        ws.on('close', code => {
            sockets.delete(ws);
            closeCodes.set(code, (closeCodes.get(code) || 0) + 1);
        });
        const [message] = await once(ws, 'message', { signal: AbortSignal.timeout(10000) });
        const config = JSON.parse(message.toString());
        assert.equal(config.type, 'config');
        assert.equal(config.monitorOnly, true);
        assert.equal(config.recording.archive.enabled || config.recording.clips.enabled, false);
        const status = JSON.stringify({ type: 'status', streams: data.streams });
        const send = () => ws.send(status);
        ws.on('message', raw => {
            if (raw.toString() === 'ping') ws.send('pong');
            else if (JSON.parse(raw.toString()).type === 'requestStatus') send();
        });
        send();
        return { disconnect: () => ws.terminate(), online: () => ws.readyState === WS.OPEN };
    }
    async function start(team) {
        assert.equal((await beat(team.main)).active, true);
        team.mainStatus = await share(team.main);
        team.rear = await issue(team, 'rear');
        assert.equal((await beat(team.rear)).active, true);
        team.rearStatus = await share(team.rear);
        // The capture page has its own 5 s timer. Keep it running during
        // scoring and schedule changes, independently of the 12 s CC poll.
        assert.ok(!active.has(team));
        if (devices) {
            const checks = ['main', 'rear'].map(slot => devices.watch('camera ' + team.uid + ' ' + slot,
                async () => assert.equal((await beat(team[slot])).active, true),
                () => team[slot + 'Status'].online()));
            active.set(team, { stop: () => Promise.all(checks.map(close => close())) });
            return;
        }
        const pair = { pending: null };
        pair.timer = setInterval(() => {
            if (failed) return;
            if (pair.pending) { busy++; return; }
            pair.pending = times.time(() => pulse(team))
                .catch(e => { failed ??= Error('camera pair uid=' + team.uid + ': ' + (e.code || e.message), { cause: e }); })
                .finally(() => { pair.pending = null; });
        }, 5000);
        active.set(team, pair);
    }
    async function pulse(team) {
        for (const data of [team.main, team.rear]) assert.equal((await beat(data)).active, true);
        // ws.send() can silently discard a message once a socket is closed.
        // Fail on the first bad round, including which synthetic device left.
        if (!team.mainStatus.online() || !team.rearStatus.online()) {
            assert.fail('monitor disconnected ' + JSON.stringify({ uid: team.uid, mainWS: team.mainStatus.online(),
                rearWS: team.rearStatus.online(), open: sockets.size, closeCodes: Object.fromEntries(closeCodes) }));
        }
    }
    function stats() {
        if (devices) return devices.stats();
        if (failed) throw failed;
        return { ...times.stats(), busy };
    }
    async function stopPolling(team) {
        const pair = active.get(team);
        active.delete(team);
        if (devices) {
            await pair.stop();
            stats();
            return;
        }
        clearInterval(pair.timer);
        await pair.pending;
        if (failed) throw failed;
    }
    async function finishPolling(count) {
        assert.equal(active.size, count);
        await Promise.all([...active.keys()].map(stopPolling));
        const result = stats();
        if (devices) assert.equal(result.recovered, result.interruptions);
        console.log('OK CC load ' + JSON.stringify({ step: devices ? 'cameraDevices' : 'cameraPairs', ...result }));
    }
    async function disconnect(team) {
        await stopPolling(team);
        team.mainStatus.disconnect();
        team.rearStatus.disconnect();
    }
    // 72 s of silence exceeds the local stop deadline. Simulate the operator
    // consenting again on each device. Never revive the former channels.
    async function reauthorize(team) {
        const { main, rear } = team;
        const { sharing } = await status(team);
        assert.equal(sharing.ready, false);
        assert.notEqual(sharing.rearState, 'online');
        team.pc.state.sharing = sharing;
        team.main = await issue(team, 'main');
        await start(team);
        for (const old of [main, rear]) await request(path + '/cc-camera', {}, old, 403);
        await check(team);
    }
    async function check(team) {
        // Allow the WS status to reach MongoDB before checking the actual dashboard.
        let state;
        for (let n = 0; n < 20; n++) {
            const { sharing } = await status(team);
            if (sharing.ready && sharing.screenOn && sharing.webcamOn && sharing.rearState === 'online') return;
            state = { screen: sharing.screenOn, webcam: sharing.webcamOn, rear: sharing.rearState };
            if (!team.mainStatus.online() || !team.rearStatus.online()) break;
            await delay(100);
        }
        assert.fail('monitor not ready ' + JSON.stringify({ ...state, mainWS: team.mainStatus.online(),
            rearWS: team.rearStatus.online(), open: sockets.size, closeCodes: Object.fromEntries(closeCodes) }));
    }
    async function roster(count) {
        const { devices } = await request(path + '/live/capture/data', browser);
        const online = devices.filter(d => d.online);
        assert.equal(sockets.size, count * 2);
        assert.equal(online.length, count * 2);
        assert.equal(online.filter(d => d.rear && !d.url).length, count);
        assert.equal(online.reduce((n, d) => n + d.streams.length, 0), count * 3);
    }
    async function verifyClosed() {
        for (let n = 0; n < 100 && sockets.size; n++) await delay(50);
        assert.equal(sockets.size, 0, 'active monitor connections after exit');
        await roster(0);
    }
    function dispose() {
        closed = true;
        for (const pair of active.values()) {
            if (devices) void pair.stop();
            else clearInterval(pair.timer);
        }
        active.clear();
        for (const socket of sockets) socket.terminate();
    }
    return { prepare, preview, start, pulse, stats, finishPolling, disconnect, reauthorize, check, roster, verifyClosed, dispose };
};
