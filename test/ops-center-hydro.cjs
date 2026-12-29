// Run under Hydro's real router, in the dedicated loopback trial database.
// The signed files are read locally. No installer or external site is contacted.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = async function centerTrial({ ctx, host, browser, app, first, uid, request }) {
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, DocumentModel, TokenModel, PERM } = require('hydrooj');
    const now = Date.now();
    const create = (domain, title, start, end) => ContestModel.add(domain, title, 'trial', 82,
        'acm', new Date(now + start), new Date(now + end), []);
    const [running, ended, upcoming] = await Promise.all([
        create('trial', 'Center [A].live', -3600000, 3600000),
        create('trial', 'Center [A].final', -7200000, -3600000),
        create('trial', 'Center [A].next', 3600000, 7200000),
        create('elsewhere', 'Center [A].other', -10000, 600000),
    ]);
    // Exercise the real bulk reads, including no-shows and records in a
    // different domain sharing the same numeric users and contest id.
    const contestants = Array.from({ length: 400 }, (_, n) => ({
        domainId: 'trial', docType: DocumentModel.TYPE_CONTEST, docId: running, attend: 1,
        uid: 80000 + n, displayName: '测试队 ' + n, journal: [],
    }));
    await ctx.db.collection('document.status').insertMany([
        ...contestants, { ...contestants[0], uid: 80400, attend: 0 },
        { ...contestants[0], domainId: 'elsewhere', uid: 80401 },
    ]);
    const start = Date.now();
    const large = await request('/contest/' + running + '/control/center', browser);
    const elapsed = Date.now() - start;
    assert.equal(large.summary.total, 400);
    assert.equal(large.summary.blocked + large.summary.unknown + large.summary.attention + large.summary.ok, 400);
    assert.deepEqual(large.teams.map(t => t.uid).sort((a, b) => a - b), contestants.map(t => t.uid));
    assert.ok(large.teams.every(t => t.mode === 'web' && t.checks.length === 7 && t.received === null
        && t.checks.find(check => check.topic === 'device').state === 'off'));
    assert.equal(large.labs.length, 0);
    assert.doesNotMatch(JSON.stringify(large.teams), /"(?:ip|secret|host|machineId|deviceId|digest|journal|link)":/);
    console.log('OK 400 simulated Hydro entries, 7 checks each, response in', elapsed, 'ms,', Buffer.byteLength(JSON.stringify(large)), 'bytes');
    const beginAt = now + 3600000;
    await ContestModel.edit('trial', upcoming, { maintainer: [uid], hcbEntry: { mode: 'cc', revision: 1, editor: 'internal' } });
    const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid, scope: PERM.PERM_ALL.toString() });
    const local = { cookie: 'sid=' + sid };
    const url = '/hcb/center';
    const listing = url + '/data?q=' + encodeURIComponent('Center [A].');
    const page = await request(url, browser);
    assert.equal(page.base, '/d/trial/hcb/center');
    assert.equal(page.createUrl, '/d/trial/contest/create');
    assert.equal(page.systemAdmin, true);
    const response = await request(listing, browser);
    assert.deepEqual(response.counts, { all: 3, running: 1, upcoming: 1, ended: 1 });
    assert.deepEqual(response.rows.map(r => r.id), [running, upcoming, ended].map(String));
    assert.equal(response.rows[0].links.center, '/d/trial/contest/' + running + '/control/center?view=page');
    assert.equal((await request(listing + '&page=2', browser)).rows.length, 0);
    assert.equal((await request(listing + '&phase=running', browser)).rows[0].phase, 'running');
    assert.equal((await request(url + '/host', browser)).host.platform, process.platform);
    const snapshot = await fetch(host + '/d/trial' + url + '/host', { headers: { ...browser, Accept: 'application/json' } });
    assert.match(snapshot.headers.get('cache-control'), /no-store/);
    await snapshot.arrayBuffer();
    await request(url + '/host', local, undefined, 403);
    await request(url + '/data?phase=bad', browser, undefined, 403);
    await request(url + '/data?page=-1', browser, undefined, 403);
    const limited = await request(listing, local);
    assert.equal(limited.counts.all, 1);
    assert.equal(limited.rows[0].id, String(upcoming));
    assert.doesNotMatch(JSON.stringify(limited), /"(_code|owner|maintainer|assign|pids|content|solution)":/);

    const path = '/contest/' + upcoming + '/control/';
    const target = path + 'center';
    const freeze = { action: 'freeze', channel: 'preview', beginAt };
    const actual = global.fetch;
    const mirror = join(__dirname, '../.github/cc-updates/preview');
    let downloads = 0;
    try {
        global.fetch = async (resource, options) => {
            const url = new URL(resource);
            if (url.origin === host) return actual(resource, options);
            if (url.hostname !== 'raw.githubusercontent.com'
                || !/^\/Albert-Li-Sz\/HCB\/main\/\.github\/cc-updates\/preview\/latest\.json(?:\.sig)?$/.test(url.pathname))
                throw Error('Unexpected network request');
            downloads++;
            return new Response(readFileSync(join(mirror, url.pathname.split('/').at(-1))));
        };
        await request(target, app, { ...freeze, version: '0.1.0' }, 403);
        assert.equal(downloads, 0);
        const { cc } = await request(target, app, freeze);
        const frozen = cc.channels.find(item => item.channel === 'preview');
        assert.equal(downloads, 2);
        assert.equal(frozen.state, 'frozen');
        assert.equal(frozen.by, 82);
        assert.equal(frozen.version, JSON.parse(readFileSync(join(mirror, 'latest.json'))).version);
        assert.ok(frozen.checkedAt <= frozen.frozenAt && frozen.frozenAt < beginAt);
        const release = { ...freeze, action: 'release', frozenAt: frozen.frozenAt };
        await request(target, browser, { ...release, frozenAt: frozen.frozenAt - 1 }, 409);
        const released = await request(target, browser, release);
        assert.equal(released.cc.channels.find(item => item.channel === 'preview').canRelease, false);
        const body = await request(target, local);
        assert.equal(body.host, null);
        assert.equal(body.summary.total, 0);
        assert.equal(downloads, 2);
        const history = (await request(path + 'history', browser)).entries;
        assert.ok(history.some(row => row.uid === 82 && !row.failed && row.action === '赛前冻结 CC 版本'));
        assert.ok(history.some(row => row.uid === 82 && !row.failed && row.action === '撤销 CC 版本冻结'));
        assert.ok(history.some(row => row.failed && row.action === '撤销 CC 版本冻结'));
        await ContestModel.edit('trial', upcoming, { maintainer: [] });
        await request(target, first, undefined, 403);
        await request(target, local, undefined, 403);
        await request(listing, local, undefined, 403);
    } finally {
        global.fetch = actual;
    }
    console.log('OK contest center scoped listings, host metrics, signed offline version snapshot, revocation and audit');
};
