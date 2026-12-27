// Called solely by desktop-hydro.cjs on a freshly isolated MongoDB.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');

module.exports = async function profile({ ctx, tid, request, app, browser, watch, path, watchOnly = false }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel } = require('hydrooj');
    let originalEnd;
    const key = 'trial/' + tid;
    const statuses = ctx.db.collection('document.status');
    const devices = ctx.db.collection('xcpcio.live.capture');
    const venues = ctx.db.collection('hcb.venues');
    const venue = await venues.findOne({ _id: key });
    const original = await statuses.findOne({ docId: tid, uid: 83 });
    const seats = Array.from({ length: 500 }, (_, n) => ({
        uid: 1000 + n, seat: 'A-' + (n + 1), room: '东楼 301', zone: 'A', host: 'pc-' + n,
        ip: '10.0.' + Math.floor(n / 100) + '.' + ((n % 100) + 1),
    }));
    const samples = seats.map((_, i) => seats[(i * 237) % 500]);
    const start = new Date();
    const endpoint = path + 'live/capture/data';
    const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
    const feeds = ({ devices }) => devices.filter(x => x.online).map(x => [x.id, x.seat, x.team?.name || x.name, x.streams]);
    const segments = ctx.db.collection('xcpcio.recording.segments');
    const agents = ctx.db.collection('hcb.agents');
    const machines = ctx.db.collection('hcb.machines');
    const grants = seats.map(({ uid, host }) => {
        const proof = randomBytes(32).toString('hex');
        const _id = createHash('sha256').update(proof).digest('hex');
        return { proof, row: { _id, domain: 'trial', uid, team: uid, host, ip: '127.0.0.1', device: _id,
            tid: String(tid), revision: 1, expires: new Date(Date.now() + 120000) } };
    });
    try {
        await venues.updateOne({ _id: key }, { $set: { seats } });
        await statuses.insertMany(samples.map(({ uid }) => ({
            uid, domainId: 'trial', docType: original.docType, docId: tid, attend: 1, journal: [], displayName: '队伍 ' + uid,
        })));
        await devices.insertMany(samples.map(({ uid, seat }) => ({
            _id: uid.toString(16).padStart(24, '0'), contestKey: key, name: 'Camera ' + uid, seat,
            teamUid: uid % 3 ? uid : null, streams: ['screen', 'webcam'], connection: 'trial', lastSeen: start,
            secret: 'never-emit-this', createdAt: start, client: 'Chromium 140', recordingStatus: { screen: 'active' },
        })));
        // Only the Hydro administrator view includes the full roster and node list.
        // Use it as the independent baseline for both restricted Desktop views.
        const full = await request(endpoint, browser);
        assert.equal(feeds(full).length, 500);
        const expected = digest(feeds(full));
        const { selected, ended, nodes, ...relay } = full.relay;
        assert.equal(typeof ended, 'boolean');
        const node = nodes.find(n => n.id === selected);
        if (node) relay.nodeName = node.name;
        await request(endpoint + '?view=relay', watch, undefined, 403);
        const cases = [
            ['watch', watch, '?view=watch'],
            ['relay', app, '?view=relay'],
            ['manage', browser, ''],
        ];
        const timings = cases.map(() => []);
        const sizes = [];
        for (let i = 0; i < 35; i++) {
            for (let n = 0; n < cases.length; n++) {
                const index = (i + n) % cases.length;
                const [name, auth, query] = cases[index];
                const then = performance.now();
                const result = await request(endpoint + query, auth);
                const elapsed = performance.now() - then;
                if (i >= 5) timings[index].push(elapsed);
                sizes[index] = Buffer.byteLength(JSON.stringify(result));
                if (name === 'relay') {
                    assert.deepEqual(Object.keys(result), ['relay']);
                    assert.deepEqual(result.relay, relay);
                } else {
                    assert.equal(digest(feeds(result)), expected);
                    if (name === 'watch') {
                        assert.deepEqual(Object.keys(result).sort(), ['coverage', 'devices']);
                        assert.deepEqual(result.coverage, full.coverage);
                    }
                }
            }
        }
        for (const [i,[view]] of cases.entries()) {
            const t = timings[i].sort((a, b) => a - b);
            console.log('Profile HTTP capture', JSON.stringify({ view, n: t.length, devices: 500, bytes: sizes[i],
                p50Ms: +t[14].toFixed(3), p95Ms: +t[28].toFixed(3), feedDigest: expected }));
        }
        if (watchOnly) {
            const conditional = endpoint + '?view=watch&since=';
            const initial = await request(conditional + '0', watch);
            assert.equal(digest(feeds(initial)), expected);
            if (initial.revision) {
                const latency = [];
                let bytes = 0;
                for (let i = 0; i < 35; i++) {
                    const then = performance.now();
                    const reply = await request(conditional + initial.revision, watch);
                    if (i >= 5) latency.push(performance.now() - then);
                    assert.deepEqual(reply, { revision: initial.revision, unchanged: true });
                    bytes = Buffer.byteLength(JSON.stringify(reply));
                }
                latency.sort((a, b) => a - b);
                console.log('Profile HTTP capture', JSON.stringify({ view: 'unchanged', n: latency.length, devices: 500,
                    bytes, p50Ms: +latency[14].toFixed(3), p95Ms: +latency[28].toFixed(3) }));
            }
            // Half the absent clients explicitly disconnected. Others missed
            // their last heartbeat. The full admin list remains the reference.
            const ids = seats.map(({ uid }) => uid.toString(16).padStart(24, '0'));
            await devices.updateMany({ contestKey: key, _id: { $in: ids.slice(20, 260) } }, { $set: { connection: null } });
            await devices.updateMany({ contestKey: key, _id: { $in: ids.slice(260) } }, { $set: { lastSeen: new Date(0) } });
            const active = feeds(await request(endpoint, browser));
            assert.equal(active.length, 20);
            const next = await request(conditional + (initial.revision || '0'), watch);
            assert.deepEqual(feeds(next), active);
            if (initial.revision) assert.notEqual(next.revision, initial.revision);
            const times = [];
            for (let i = 0; i < 35; i++) {
                const then = performance.now();
                const result = await request(endpoint + '?view=watch', watch);
                if (i >= 5) times.push(performance.now() - then);
                assert.deepEqual(feeds(result), active);
                assert.equal(result.devices.length, 20);
                assert.ok(!JSON.stringify(result).includes('never-emit-this'));
            }
            times.sort((a, b) => a - b);
            console.log('Profile HTTP capture', JSON.stringify({ view: 'sparse', n: times.length, devices: 20,
                p50Ms: +times[14].toFixed(3), p95Ms: +times[28].toFixed(3), feedDigest: digest(active) }));
            return;
        }
        // Profile the compatibility endpoint and the slimmer replay path on
        // the same pages of real indexed receipts. Never create media files.
        const startAt = start.getTime() - 1800000;
        const receipts = seats.flatMap(({ uid }) => Array.from({ length: 12 }, (_, n) => {
            const from = startAt + Math.floor(n / 2) * 60000;
            return { _id: 'sample-' + uid + '-' + n, contestKey: key, kind: 'archive', teamUid: uid,
                stream: n % 2 ? 'webcam' : 'screen', startAt: from, endAt: from + 60000, bytes: 8192, createdAt: from + 62000 };
        }));
        await segments.insertMany(receipts);
        const replay = { full: [], replay: [] }, sizesByView = {};
        for (let i = 0; i < 35; i++) {
            const url = path + 'live/capture/recordings/data?teamPage=' + (1 + i % 30);
            let baseline;
            for (const view of i % 2 ? ['full', 'replay'] : ['replay', 'full']) {
                const began = performance.now();
                const page = await request(url + (view === 'full' ? '' : '&view=replay'), app);
                if (i >= 5) replay[view].push(performance.now() - began);
                sizesByView[view] = Buffer.byteLength(JSON.stringify(page));
                assert.equal(page.segments.length, 12 * 12);
                const result = digest([page.teamUids, page.segments, page.integrity, page.gaps]);
                baseline ??= result;
                assert.equal(result, baseline);
            }
        }
        for (const [view, series] of Object.entries(replay)) {
            series.sort((a, b) => a - b);
            console.log('Profile HTTP recordings', JSON.stringify({ view, n: series.length, bytes: sizesByView[view],
                receipts: receipts.length, p50Ms: +series[14].toFixed(3), p95Ms: +series[28].toFixed(3) }));
        }
        await machines.insertMany(grants.map(({ row }) => ({
            _id: key + '/' + row.team, key, revision: 1, team: row.team, uid: row.uid, device: row.device, ip: row.ip,
        })));
        await agents.insertMany(grants.map(x => x.row));
        // Replay uses an ended contest. A heartbeat is only valid during a
        // live contest, even when the machine's own grant has not expired.
        originalEnd = (await ContestModel.get('trial', tid)).endAt;
        if (+originalEnd <= Date.now()) {
            await request('/hcb-agent', { 'X-HCB-Agent': grants[0].proof }, { action: 'heartbeat', tid: String(tid) }, 403);
            await ContestModel.edit('trial', tid, { endAt: new Date(Date.now() + 120000) });
        } else originalEnd = undefined;
        const heartbeats = [];
        const beat = async ({ proof, row }) => {
            const start = performance.now();
            const result = await request('/hcb-agent', { 'X-HCB-Agent': proof }, { action: 'heartbeat', tid: String(tid) });
            assert.equal(result.account, row.uid);
            assert.equal(result.active, true);
            heartbeats.push(performance.now() - start);
        };
        await Promise.all(grants.slice(0, 20).map(beat));
        heartbeats.length = 0;
        const then = performance.now();
        for (let i = 0; i < grants.length; i += 20) await Promise.all(grants.slice(i, i + 20).map(beat));
        const durationMs = performance.now() - then;
        assert.equal(await machines.countDocuments({ key, agentSeen: { $gte: start } }), seats.length);
        heartbeats.sort((a, b) => a - b);
        console.log('Profile HTTP agents', JSON.stringify({ n: heartbeats.length, concurrency: 20,
            durationMs: +durationMs.toFixed(3), p50Ms: +heartbeats[249].toFixed(3), p95Ms: +heartbeats[474].toFixed(3) }));
        // Hydro counts in fixed minute windows. Even a burst straddling a
        // boundary must be stopped by the second window at the latest.
        let limited = false;
        for (let i = 0; i < 25; i++) {
            const status = await request('/hcb-agent', { 'X-HCB-Agent': grants[0].proof }, { action: 'heartbeat' }, [200, 403]);
            if (status === 403) {
                limited = true;
                break;
            }
        }
        assert.ok(limited);
        await beat(grants[1]);
        console.log('OK heartbeat limit enforced independently per verified Agent');
    } finally {
        if (originalEnd) await ContestModel.edit('trial', tid, { endAt: originalEnd });
        await segments.deleteMany({ contestKey: key, _id: /^sample-/ });
        await agents.deleteMany({ _id: { $in: grants.map(x => x.row._id) } });
        await machines.deleteMany({ _id: { $in: grants.map(x => key + '/' + x.row.team) } });
        const ids = seats.map(x => x.uid);
        await devices.deleteMany({ contestKey: key, _id: { $in: ids.map(id => id.toString(16).padStart(24, '0')) } });
        await statuses.deleteMany({ docId: tid, uid: { $in: ids } });
        await venues.updateOne({ _id: key }, { $set: { seats: venue.seats } });
    }
};
