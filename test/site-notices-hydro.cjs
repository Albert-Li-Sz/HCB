// Exercise both channels in one contest. The Web team and remote CC section
// deliberately share code A, and the contest-wide fallback is the opposite mode.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

module.exports = async function noticeTrial({ ctx, request, app }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, DomainModel, PERM, PRIV, ProblemModel, TokenModel, UserModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features');
    const domain = 'trial', pid = 7533;
    await ProblemModel.addWithId(domain, pid, 'P7533', 'Test', 'Statement', 82);
    const [captain, member, remote, pending, local, manager] = await Promise.all([941, 942, 943, 944, 945, 946].map(async id => {
        const name = 'notice' + id;
        await UserModel.create(name + '@example.invalid', name, randomUUID(), id, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole(domain, id, 'default', true);
        const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid: id, scope: PERM.PERM_ALL.toString() });
        return { cookie: 'sid=' + sid };
    }));
    const members = [941, 942], displayName = '现场 Web 队';
    const team = await UserModel.createVuser('NoticeTeam', { members, displayName });
    for (const rule of ['ioi', 'strictioi']) {
        const tid = await ContestModel.add(domain, 'Mixed notices', '', 82, rule,
            new Date(Date.now() - 60000), new Date(Date.now() + 3600000), [pid], false, { allowTeam: true });
        await ContestModel.edit(domain, tid, {
            xcpcioProfile: { ...builtIn('xcpc-onsite', rule), revision: 1 }, maintainer: [946],
            hcbEntry: { mode: rule === 'ioi' ? 'cc' : 'web', editor: 'both', revision: 9 },
        });
        await ContestModel.attend(domain, tid, team, { members, displayName });
        for (const uid of [943, 944]) await ContestModel.attend(domain, tid, uid);
        const key = domain + '/' + tid, root = '/contest/' + tid + '/';
        await ctx.db.collection('hcb.sites').insertOne({
            _id: key, domain, tid: String(tid), revision: 4, admins: [], onlineGroups: [],
            sites: [
                { id: 'main', name: '主考点', admins: [945], groups: [], sections: [
                    { code: 'A', name: 'A 机房', kind: 'onsite', policy: rule === 'ioi' ? 'web' : 'agent', capacity: 10 },
                ] },
                { id: 'remote', name: '网络考点', admins: [], groups: [], sections: [
                    { code: 'A', name: '网络组', kind: 'online', policy: 'cc', capacity: 10 },
                ] },
            ],
            assignments: [
                { uid: team, members, siteId: 'main', section: 'A', kind: 'onsite', version: 1 },
                { uid: 943, siteId: 'remote', section: 'A', kind: 'online', version: 2 },
                { uid: 944, siteId: 'main', section: '', kind: 'onsite', version: 3 },
            ],
        });
        const desk = root + 'clarification-desk/data', notices = root + 'team-notices';
        const manage = (payload, status = 200) => request(desk, app, { payload: JSON.stringify(payload) }, status);
        const current = async () => (await request(desk)).announcements.find(item => item.delivery);
        for (const path of ['clarification-desk/data', 'qualification', 'control/audit', 'monitor/data', 'perspective']) {
            await request(root + path, local, undefined, 403);
            await request(root + path, manager);
        }
        const { code, proof } = await request(root + 'cc/connect', {}, {
            client: '0.9.0', protocol: 2, build: '5.000000000abc',
        });
        const { nonce } = await request(root + 'cc', remote);
        await request(root + 'cc', remote, { code, nonce });
        const cc = (op, data = {}, status = 200) => request(root + 'cc/' + op, { 'X-HCB-CC': proof }, data, status);
        await cc('enter', { revision: (await cc('status')).revision });
        await manage({ action: 'announce', subject: 0, live: true, text: '不应出现在直播字幕中' }, 400);
        await manage({ action: 'announce', subject: 0, text: '重要公告' });
        const initial = await current(), version = initial.delivery.version;
        assert.deepEqual(initial.delivery.channels, { web: 1, webConfirmed: 0, cc: 1, ccDelivered: 0, waiting: 1 });
        assert.deepEqual(Object.fromEntries(initial.delivery.missing.map(m => [m.uid, m.channel])),
            { [team]: 'web', 943: 'cc', 944: 'waiting' });
        await request(notices, remote, {}, 403);
        await request(notices, pending, {}, 403);
        const remind = { action: 'announcement-remind', id: initial.id, version };
        assert.equal((await manage(remind)).count, 1);
        assert.equal((await cc('messages')).items[0].id, version);
        await cc('read', { delivered: true, ids: [version] });
        assert.deepEqual((await current()).delivery.channels, { web: 1, webConfirmed: 0, cc: 1, ccDelivered: 1, waiting: 1 });
        assert.equal((await request(notices, captain, {})).items[0].id, version);
        await request(notices, member, { id: version });
        assert.deepEqual((await request(notices, captain, {})).items, []);
        const covered = await current();
        assert.deepEqual(covered.delivery.channels, { web: 1, webConfirmed: 1, cc: 1, ccDelivered: 1, waiting: 1 });
        assert.deepEqual(covered.delivery.missing.map(m => m.uid), [944]);
        assert.equal((await manage(remind)).count, 0);
        const edit = { action: 'announcement-edit', id: initial.id, previous: initial.text, text: '更正公告' };
        const webManage = (who, payload, status = 200) => request(desk, who, { payload: JSON.stringify(payload) }, status);
        await webManage(local, { ...edit, version }, 403);
        await webManage(manager, edit, 409);
        await webManage(manager, { ...edit, version });
        const changed = await current();
        assert.notEqual(changed.delivery.version, version);
        assert.deepEqual(changed.delivery.channels, initial.delivery.channels);
        await request(notices, captain, { id: version }, 409);
        await cc('read', { delivered: true, ids: [version] }, 409);
        assert.equal((await request(notices, captain, {})).items[0].id, changed.delivery.version);
        assert.equal((await cc('messages')).items[0].id, changed.delivery.version);
        const remove = { action: 'announcement-remove', id: changed.id, previous: changed.text };
        await webManage(manager, { ...remove, version }, 409);
        await webManage(manager, { ...remove, version: changed.version });
        assert.deepEqual((await request(notices, captain, {})).items, []);
        assert.deepEqual((await cc('messages')).items, []);
        await manage({ action: 'announce', subject: 0, text: '普通公告', important: false });
        const [ordinary] = (await request(desk)).announcements;
        assert.ok(ordinary.version && !ordinary.delivery);
        await webManage(manager, { ...edit, id: ordinary.id, previous: ordinary.text, version: ordinary.version });
        assert.equal((await current()).text, edit.text);
    }
};
