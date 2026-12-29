// Run with node --require tsx/cjs test/deploy-lab-benchmark.cjs. Set
// HCB_LAB_BASELINE_DIR to an extracted checkout (git archive 7c178fe -- lib)
// and CCS_TEST_MONGO_URI to an isolated loopback MongoDB instance.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { MongoClient } = createRequire(require.resolve('hydrooj/package.json'))('mongodb');

// roomRequest uses real Mongo collections. Only the HTTP host is omitted.
require.cache[require.resolve('hydrooj')] = { exports: {} };
const { builtIn } = require('../lib/contest-features.ts');
const { newLab } = require('../lib/lab-state.ts');
const room = require('../lib/lab-room.ts');
const baseline = require(resolve(process.env.HCB_LAB_BASELINE_DIR, 'lib/lab-room.ts'));
const count = 800;
const concurrency = 32;
const samples = 5;

async function fixture(db) {
    const now = Date.now();
    const t = {
        title: '大场馆配机', domainId: 'trial', docId: randomBytes(12).toString('hex'), rule: 'acm',
        beginAt: new Date(now + 3600000), endAt: new Date(now + 7200000), xcpcioProfile: builtIn('xcpc-onsite'),
    };
    const key = t.domainId + '/' + t.docId;
    const siteId = 'main';
    const areas = Array.from('ABCDEFGH', code => ({ code, name: code + ' 机房', start: 1, count: 100, reserved: [], disabled: [] }));
    const teams = Array.from({ length: count }, (_, i) => {
        const area = areas[Math.floor(i / 100)].code;
        const seat = area + '-' + String(i % 100 + 1).padStart(2, '0');
        return { area, seat, id: 'T' + i, uid: 1000 + i, team: 1000 + i, username: 'team' + i, name: '队伍 ' + i,
            english: 'Team ' + i, school: 'School ' + i, emblem: '123456789abc', siteVersion: 1, fixed: false };
    });
    const keys = teams.map(() => randomBytes(32).toString('hex'));
    const devices = teams.map(({ uid, seat, area }, i) => ({
        id: room.roomDeviceId(t, keys[i], siteId), host: seat, os: 'linux', status: 'approved',
        pairArea: area, seat, uid, team: uid, siteVersion: 1, binding: randomBytes(32).toString('hex'),
        opened: false, manual: false, override: '',
    }));
    const lab = { ...newLab(t.title), draft: { areas, teams }, published: { areas, teams },
        publishedVersion: 1, devices, pairingUntil: +t.beginAt };
    const scope = { _id: key, domain: t.domainId, tid: t.docId, revision: 1 };
    await db.collection('hcb.venues').insertOne({ ...scope, siteId, lab, staff: [], labPublished: true,
        seats: teams.map(({ uid, seat, area }) => ({ uid, seat, zone: area, team: uid, siteVersion: 1, login: 'manual' })) });
    await db.collection('hcb.sites').insertOne({ ...scope, admins: [], onlineGroups: [],
        sites: [{ id: siteId, name: '主场馆', admins: [], groups: [], sections: areas.map(({ code, name, count }) =>
            ({ code, name, capacity: count, kind: 'onsite', policy: 'agent' })) }],
        assignments: teams.map(({ uid, area }) => ({ uid, kind: 'onsite', siteId, section: area, version: 1 })),
    });
    const ctx = { db };
    const request = { action: 'status', tid: t.docId, siteId, guard: 'ubuntu' };
    return async function poll(api) {
        let next = 0;
        const rows = new Array(count);
        const since = new Date();
        const started = performance.now();
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (next < count) {
                const i = next++;
                rows[i] = await api.roomRequest(ctx, t, {}, request, keys[i], '10.0.' + (i >> 8) + '.' + (i & 255));
            }
        }));
        const elapsed = performance.now() - started;
        const live = await db.collection('hcb.lab.presence').find({ lastSeen: { $gte: since } }).toArray();
        assert.equal(live.length, count);
        const byID = new Map(live.map(record => [record.id, record]));
        for (const [i, row] of rows.entries()) {
            assert.equal(row.seat, teams[i].seat);
            assert.equal(row.state, 'waiting');
            assert.equal(byID.get(row.id)?.guard, 'ubuntu');
            assert.equal(byID.get(row.id)?.ip, '10.0.' + (i >> 8) + '.' + (i & 255));
            delete row.now;
        }
        return { rows, elapsed };
    };
}

async function main() {
    const uri = process.env.CCS_TEST_MONGO_URI;
    assert.match(uri, /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?$/);
    const client = await MongoClient.connect(uri);
    const db = client.db('hcb_review_' + randomUUID().replaceAll('-', ''));
    try {
        const poll = await fixture(db);
        const before = [], after = [];
        const expected = (await poll(baseline)).rows;
        assert.deepEqual((await poll(room)).rows, expected);
        for (let i = 0; i < samples; i++) {
            const order = [[baseline, before], [room, after]];
            if (i % 2) order.reverse();
            for (const [api, measures] of order) {
                const result = await poll(api);
                assert.deepEqual(result.rows, expected);
                measures.push(Math.round(result.elapsed));
            }
        }
        const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
        console.log(JSON.stringify({ count, concurrency, samples, before, after, medianBeforeMs: median(before),
            medianAfterMs: median(after), reductionPercent: +(100 * (1 - median(after) / median(before))).toFixed(1) }));
    } finally {
        await db.dropDatabase();
        await client.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
