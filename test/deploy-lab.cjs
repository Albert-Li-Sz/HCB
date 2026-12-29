// Run only in the disposable Hydro/Mongo environment set up by contest-mongo.test.ts.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

module.exports = async function deployTrial({ ctx, tid, path, request, app, first, uid }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, DomainModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    await DomainModel.setUserRole('trial', 83, 'default', true);
    await ContestModel.edit('trial', tid, {
        beginAt: new Date(Date.now() + 3600000), endAt: new Date(Date.now() + 10800000),
        xcpcioProfile: { ...builtIn('onsite'), revision: 1 },
    });
    const siteId = 'main';
    const configured = await request(path + 'sites', app, {
        action: 'save', revision: 0, admins: [], onlineGroups: [],
        sites: [siteId, 'other'].map(id => ({
            id, name: id, admins: [], groups: [], sections: ['A', 'AA'].map(code => ({
                code, name: code + ' 机房', kind: 'onsite', policy: 'agent', capacity: 3,
            })),
        })),
    });
    await request(path + 'sites', app, {
        action: 'assign', siteId, revision: configured.revision, uids: [83], section: 'A',
    });
    const read = (credentials = app) => request(path + 'workstations/lab?siteId=main', credentials);
    const change = async (action, input = {}, status = 200, credentials = app) => {
        const { revision, siteRevision } = await read();
        return request(path + 'workstations/lab', credentials, { revision, siteId, siteRevision, action, ...input }, status);
    };
    const staff = async jobs => request(path + 'workstations/staff', app, { revision: (await read()).revision, action: 'grant', uid, jobs });
    const group = (deviceAction, ids, status, credentials) => change('devices', { deviceAction, ids }, status, credentials);
    const device = () => ({ 'X-HCB-Room': randomBytes(32).toString('hex') });
    const send = (headers, action, seat, status = 200) => request('/hcb-agent/room', headers,
        { tid: String(tid), siteId, host: 'installed', os: 'linux', action, ...(seat ? { seat } : {}) }, status);
    await change('sync');
    await change('manual', { teamId: (await read()).draft.teams[0].id, seat: 'A-01' });
    await change('publish');
    await staff(['labPair']);
    const machineIds = ['PC-001ABF000001', 'PC-001ABF000002', 'PC-001ABF000003'];
    const issue = (ids, status = 200) => change('deploy-issue', { pairArea: 'A', minutes: 60, machineIds: ids }, status, first);
    const register = (key, { machineId, token }, expected = 200, extra = {}) =>
        request('/hcb-agent/room', { ...key, 'X-HCB-Enrollment': token },
            { tid: String(tid), siteId, host: 'installed', os: 'linux', action: 'register', machineId, ...extra }, expected);
    const inspect = (key, status = 200, guard = 'ubuntu') => request('/hcb-agent/room', key,
        { tid: String(tid), siteId, action: 'status', observe: false, guard }, status);
    await issue(machineIds, 409);
    await change('pairing', { minutes: 10 }, 200, first);
    await change('deploy-issue', { pairArea: 'B', minutes: 60, machineIds }, 400, first);
    await change('deploy-issue', { pairArea: 'A', minutes: 60, machineIds, siteId: 'other' }, 403, first);
    await change('deploy-issue', { pairArea: 'A', minutes: 60, machineIds, siteRevision: 1 }, 409, first);
    const issued = await issue(machineIds);
    const [one, two, three] = issued.tokens;
    const { batchId } = issued;
    const view = await read(first);
    assert.equal(issued.expiresAt, view.pairingUntil);
    assert.deepEqual(view.deployBatches, [{ batchId, pairArea: 'A', expiresAt: issued.expiresAt,
        issued: 3, remaining: 3, operator: view.operator }]);
    assert.equal(issued.revision, view.revision);
    const stored = await ctx.db.collection('hcb.venues').findOne({ _id: 'trial/' + tid });
    for (const { machineId, token } of issued.tokens) {
        assert.match(token, /^[a-f0-9]{64}$/);
        assert.ok(!JSON.stringify(stored).includes(token));
        assert.ok(!JSON.stringify(view).includes(stored.lab.deploy[machineId].digest));
    }
    await issue(machineIds, 409);
    await staff(['labRelease']);
    await issue(machineIds, 403);
    await change('deploy-revoke', { batchId }, 403, first);
    assert.equal((await read(first)).deployBatches, undefined);
    await staff(['labPair']);

    // All trial clients share loopback. Keep the two races intact if a fast
    // runner packed the setup and role checks into Hydro's global rate bucket.
    const bucket = await ctx.db.collection('opcount').findOne({
        op: 'global', expireAt: { $gt: new Date() }, opcount: { $gte: 45 },
    });
    if (bucket) await require('node:timers/promises').setTimeout(Math.max(0, +bucket.expireAt - Date.now()) + 10);
    const left = device(), right = device(), pending = device();
    await register(left, { ...one, token: two.token }, 403);
    await register(left, one, 403, { action: 'status' });
    await register(left, one, 403, { siteId: 'other' });
    await register(left, one, 403, { siteId: undefined });
    await request('/hcb-agent/room', left, { tid: String(tid), siteId, action: 'register', machineId: one.machineId }, 403);
    const statuses = await Promise.all([left, right].map(key => register(key, one, [200, 403, 409])));
    assert.equal(statuses.filter(s => s === 200).length, 1);
    const [active, loser] = statuses[0] === 200 ? [left, right] : [right, left];
    const receipt = await register(active, one);
    assert.equal(receipt.enrolled, true);
    assert.equal(receipt.machineId, one.machineId);
    assert.equal(receipt.state, 'unbound');
    assert.equal(receipt.pairArea, 'A');
    assert.ok(!receipt.ticket && !receipt.proof && !receipt.seat && !receipt.uid);
    assert.equal((await send(active, 'status')).machineId, one.machineId);
    await register(active, two, 403);
    await register(loser, one, 403);
    await send(active, 'bind', 'AA-01', 403);
    const bound = await send(active, 'bind', 'A1');
    assert.equal(bound.state, 'waiting');
    const presence = () => ctx.db.collection('hcb.lab.presence').findOne({ id: receipt.id });
    const before = await presence();
    assert.deepEqual(await inspect(active), { id: receipt.id, machineId: one.machineId, siteId,
        state: 'waiting', seat: 'A-01', bindingRevision: bound.bindingRevision });
    assert.deepEqual(await presence(), before);
    await send(active, 'enter', '', 403);
    await group('unbind', [receipt.id], 200, first);
    const unbound = await inspect(active);
    assert.ok(unbound.machineId === one.machineId && !unbound.seat && !unbound.bindingRevision);
    await issue([one.machineId], 409);
    // An offline installation starts pending. Only its own subsequent proof upgrades it.
    const ordinary = await send(pending, 'register');
    assert.ok(!ordinary.machineId && ordinary.state === 'pending');
    await inspect(pending, 403);
    await change('settings', { settings: { ...view.settings, kiosk: true } });
    const blocked = await register(pending, two);
    assert.equal(blocked.enrolled, true);
    assert.ok(blocked.needsKiosk && blocked.state === 'pending' && !blocked.canBind);
    assert.deepEqual(await inspect(pending, 200, ''), { id: ordinary.id, siteId, machineId: two.machineId,
        state: 'pending', needsKiosk: true });
    const approved = await register(pending, two, 200, { guard: 'ubuntu' });
    assert.equal(approved.id, ordinary.id);
    assert.equal(approved.state, 'unbound');
    await change('settings', { settings: { ...view.settings, kiosk: false } });
    const inventory = await read(first);
    assert.equal(inventory.deployBatches[0].remaining, 1);
    assert.equal(inventory.devices.find(d => d.id === receipt.id).machineId, one.machineId);
    await change('deploy-revoke', { batchId }, 200, first);
    await register(loser, three, 403);
    assert.equal((await register(active, one)).id, receipt.id);
    await group('revoke', [approved.id, receipt.id], 200, first);
    await register(active, one, 403);
    assert.equal((await send(active, 'status')).state, 'revoked');
    const fresh = await issue([one.machineId]);
    await register(active, fresh.tokens[0], 403);
    const [replacement, retry] = await Promise.all([register(loser, fresh.tokens[0]), register(loser, fresh.tokens[0])]);
    assert.equal(replacement.id, retry.id);
    assert.notEqual(replacement.id, receipt.id);
    await group('revoke', [replacement.id], 200, first);
    const old = await issue([three.machineId]);
    await change('publish');
    await register(device(), old.tokens[0], 403);
    const discarded = await issue([three.machineId]);
    await change('pairing', { minutes: 0 }, 200, first);
    await change('pairing', { minutes: 10 }, 200, first);
    await register(device(), discarded.tokens[0], 403);
    assert.deepEqual((await read()).deployBatches, []);
    await change('pairing', { minutes: 0 }, 200, first);
    const audit = await ctx.db.collection('hcb.audit').find({ tid: String(tid), scope: 'seats' }).toArray();
    assert.equal(audit.filter(row => row.action === '使用装机凭据批准设备' && row.target.startsWith(batchId)).length, 2);
    for (const { token } of issued.tokens) assert.ok(!JSON.stringify(audit).includes(token));
};
