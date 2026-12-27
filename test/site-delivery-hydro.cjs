// Real Hydro queue, paired Desktop operators and loopback print HTTP clients.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

module.exports = async function deliveryTrial({ ctx, request, uid, app, first, browser }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, DomainModel, ObjectId, PERM, PRIV, ProblemModel, TokenModel, UserModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features');
    const domain = 'trial', pid = 9602;
    const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid, scope: PERM.PERM_ALL.toString() });
    const manager = { cookie: 'sid=' + sid };
    await ProblemModel.addWithId(domain, pid, 'P9602', 'Balloon', 'Example', 82);
    for (const id of [980, 981, 982, 983]) {
        const name = 'print' + id;
        await UserModel.create(name + '@example.invalid', name, randomUUID(), id, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole(domain, id, 'default', true);
    }
    const team = await UserModel.createVuser('EastTeam', { members: [980, 981], displayName: 'East' });
    const now = Date.now();
    const tid = await ContestModel.add(domain, 'Delivery', '', 82, 'acm', new Date(now - 60000), new Date(now + 600000),
        [pid], false, { allowTeam: true });
    await ContestModel.edit(domain, tid, { xcpcioProfile: { ...builtIn('onsite'), revision: 1 }, allowPrint: true });
    await ContestModel.attend(domain, tid, team, { members: [980, 981], displayName: 'East' });
    for (const id of [982, 983]) await ContestModel.attend(domain, tid, id);
    const key = domain + '/' + tid;
    const path = '/contest/' + tid;
    const station = path + '/station';
    const balloons = path + '/balloons';
    const dispatch = balloons + '/dispatch';
    const plans = ctx.db.collection('hcb.sites');
    const section = (policy, kind = 'onsite') => ({ code: 'A', name: '机房 A', kind, policy, capacity: 12 });
    await plans.insertOne({
        _id: key, domain, tid: String(tid), revision: 4, onlineGroups: [], admins: [],
        sites: [
            { id: 'main', name: '东校区', groups: [], admins: [uid], sections: [section('agent')] },
            { id: 'west', name: '西校区', groups: [], admins: [], sections: [section('cc')] },
            { id: 'remote', name: '远程', groups: [], admins: [], sections: [section('cc', 'online')] },
        ],
        assignments: [
            { uid: team, members: [980, 981], siteId: 'main', section: 'A', kind: 'onsite', version: 1 },
            { uid: 982, siteId: 'west', section: 'A', kind: 'onsite', version: 2 },
            { uid: 983, siteId: 'remote', section: 'A', kind: 'online', version: 3 },
        ],
    });
    for (const [site, owner, id] of [['', 980, team], ['/site/west', 982, 982]]) {
        await ctx.db.collection('hcb.venues').insertOne({ _id: key + site, domain, tid: String(tid), revision: 1, staff: [],
            labPublished: true, seats: [{ uid: owner, team: id, room: '机房 A', zone: 'A', seat: 'A-01', siteVersion: site ? 2 : 1 }] });
    }
    const create = async (siteId, name, desk) => {
        const { code } = await request(station, desk, { action: 'connect', name, prefixes: 'A', siteId });
        const pair = JSON.parse(Buffer.from(code.split(':')[1], 'base64url'));
        const api = '/xcpcio-print/' + pair.id + '/';
        const { token } = await request(api + 'pair', { Authorization: 'Bearer ' + pair.token }, {});
        const auth = { Authorization: 'Bearer ' + token };
        const beat = status => request(api + 'heartbeat', auth, {
            capabilities: ['guard-v1', 'receipt'], printers: [{ name: 'A4', status: 'idle' }, { name: 'Thermal', status: 'idle' }],
        }, status);
        await beat(200);
        for (const [printer, kind] of [['A4', 'document'], ['Thermal', 'receipt']]) {
            await request(station, desk, { action: 'printer', siteId, printer, preference: { kind, enabled: true } });
        }
        return { id: pair.id, beat, api, auth,
            state: () => request(station + '?siteId=' + siteId, desk),
            jobs: async () => (await request(api + 'next', auth, { slots: 5, receipts: true })).jobs,
            tickets: () => request(dispatch + '?siteId=' + siteId, desk),
            setTickets: (body, status) => request(dispatch, desk, { ...body, siteId }, status),
        };
    };
    const east = await create('main', 'East', first);
    const west = await create('west', 'West', app);
    assert.deepEqual((await east.state()).hosts.map(h => h.id), [east.id]);
    assert.deepEqual((await west.state()).hosts.map(h => h.id), [west.id]);
    await request(station + '?siteId=west', first, undefined, 403);
    await request(station, first, { action: 'remove', id: west.id, revision: 2, siteId: 'main' }, 403);
    await request(station, app, { action: 'connect', siteId: 'remote', name: 'bad', prefixes: '*' }, 403);
    // Native queue entries include a deliberately misplaced online task.
    for (const owner of [983, 981, 982]) await ContestModel.addPrintTask(domain, tid, owner, owner + '.cpp', 'int main() {}');
    const left = await east.state(), right = await west.state();
    assert.deepEqual(left.waiting.map(x => [x.uid, x.seat]), [[981, '东校区 · A-01']]);
    assert.deepEqual(right.waiting.map(x => [x.uid, x.seat]), [[982, '西校区 · A-01']]);
    await request(station, first, { action: 'take', kind: 'documents', id: right.waiting[0].id, siteId: 'main' }, 409);
    for (const [machine, school] of [[east, '东校区'], [west, '西校区']]) {
        const jobs = await machine.jobs();
        assert.deepEqual(jobs.map(j => j.header.seat), [school + ' · A-01']);
        await request(machine.api + 'start', machine.auth, { id: jobs[0].id, printer: 'A4' });
        await request(machine.api + 'report', machine.auth, { id: jobs[0].id, printer: 'A4', status: 'printed' });
        const config = await machine.tickets();
        assert.deepEqual(config.printers.map(p => p.server), [machine.id]);
        const rules = server => [{ id: 'desk', name: '小票', zones: ['A'], problems: [pid], printers: [{ server, printer: 'Thermal' }] }];
        await machine.setTickets({ versions: config.versions, tickets: { enabled: true, rules: rules(machine === east ? west.id : east.id) } }, 400);
        await machine.setTickets({ versions: config.versions, tickets: { enabled: true, rules: rules(machine.id) } }, 200);
    }
    assert.equal((await east.tickets()).tickets.rules[0].printers[0].server, east.id);
    assert.equal((await west.tickets()).tickets.rules[0].printers[0].server, west.id);
    for (const [index, id] of [983, team, 982].entries()) {
        const rid = ObjectId.createFromTime(Math.floor(now / 1000) - 20 + index);
        await ContestModel.setStatus(domain, tid, id, { journal: [{ pid, rid, status: 1 }] });
    }
    const enable = { operation: 'enable', payload: JSON.stringify({ enabled: true }) };
    await request(balloons, manager, enable, 403);
    await request(balloons, browser, enable);
    const eastView = await request(balloons + '/data?siteId=main', manager);
    const westView = await request(balloons + '/data?siteId=west', app);
    const whole = await request(balloons + '/data', browser);
    assert.deepEqual(eastView.teams.map(t => t.uid), [team]);
    assert.deepEqual(westView.teams.map(t => t.uid), [982]);
    assert.equal(whole.balloons.length, 2);
    assert.equal(whole.balloons.some(row => row.first), false, 'the first solve belonged to the remote team');
    assert.ok(eastView.deskUrl && !eastView.settings && eastView.deskUrl !== whole.deskUrl);
    await request(balloons + '/data?siteId=west', manager, undefined, 403);
    const desk = eastView.deskUrl.replace('/d/trial', '');
    assert.deepEqual((await request(desk + '/data', {})).teams.map(t => t.uid), [team]);
    for (const [machine, school] of [[east, '东校区'], [west, '西校区']]) {
        const jobs = await machine.jobs();
        assert.equal(jobs.length, 1);
        assert.ok(jobs[0].title.includes(school + ' · A-01'));
        await request(machine.api + 'start', machine.auth, { id: jobs[0].id, printer: 'Thermal' });
        assert.equal((await machine.jobs()).length, 0);
    }
    const bad = { operation: 'deliver', payload: JSON.stringify({ ids: whole.balloons.map(b => b.id) }) };
    await request(desk, {}, bad, 403);
    await request(balloons + '?siteId=main', manager, bad, 403);
    assert.ok((await request(balloons + '/data', browser)).balloons.every(b => !b.delivered));
    await request(desk, {}, { operation: 'deliver', payload: JSON.stringify({ ids: [eastView.balloons[0].id], by: 'East' }) });
    assert.equal((await request(balloons + '/data', browser)).balloons.filter(b => b.delivered).length, 1);
    const westDesk = (await request(balloons + '/data?siteId=west', browser)).deskUrl.replace('/d/trial', '');
    await request(balloons + '?siteId=main', manager, { operation: 'resetToken', payload: '{}' });
    await request(desk + '/data', {}, undefined, 404);
    assert.deepEqual((await request(westDesk + '/data', {})).teams.map(t => t.uid), [982]);
    // A claim is not permission to send a job to the spooler after reassignment.
    await ContestModel.addPrintTask(domain, tid, 981, 'move.cpp', 'int main() {}');
    const [reserved] = await east.jobs();
    assert.equal(reserved.header.seat, '东校区 · A-01');
    await plans.updateOne({ _id: key }, {
        $set: { 'assignments.0.siteId': 'remote', 'assignments.0.kind': 'online', 'assignments.0.version': 5 },
        $inc: { revision: 1 },
    });
    await request(east.api + 'start', east.auth, { id: reserved.id, printer: 'A4' }, 409);
    assert.deepEqual((await request(balloons + '/data?siteId=main', manager)).teams, []);
    await plans.updateOne({ _id: key }, { $set: { 'sites.0.admins': [] }, $inc: { revision: 1 } });
    await east.beat(403);
    await west.beat(200);
    console.log('OK physical services isolated across matching seats, local CC, virtual team, online-first solve and volunteer link revocation');
};
