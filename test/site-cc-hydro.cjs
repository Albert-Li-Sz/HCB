// Isolated loopback server supplied by desktop-hydro.cjs. Exercise native
// Hydro handlers and judge callbacks, including a real virtual team.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');

module.exports = async function ccSiteTrial({ ctx, request, host }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, DomainModel, ObjectId, PERM, PRIV, ProblemModel, RecordModel, Service, TokenModel, UserModel } = require('hydrooj');
    const { JudgeResultCallbackContext } = require('hydrooj/src/handler/judge');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features');
    const { Perspectives, perspectiveCookie } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/perspective');
    // Hydro CLI does not register worker routes or renderers by default.
    await new Promise((resolve, reject) => {
        ctx.inject(['worker'], c => require('hydrooj/src/handler/contest').apply(c).then(resolve, reject));
    });
    const { ProblemSubmitHandler, ProblemDetailHandler } = require('hydrooj/src/handler/problem');
    ctx.Route('problem_detail', '/p/:pid', ProblemDetailHandler);
    ctx.Route('problem_submit', '/p/:pid/submit', ProblemSubmitHandler, PERM.PERM_SUBMIT_PROBLEM);
    if (!ctx.server.renderers['ui-default']) {
        const ui = require('node:path').dirname(require.resolve('@hydrooj/ui-default/package.json'));
        global.addons['@hydrooj/ui-default'] = ui;
        await require('hydrooj/src/entry/common').locale({ '@hydrooj/ui-default': ui }, []);
        const { presetRenderers } = require('@hydrooj/ui-default/backendlib/contentRenderer');
        for (const [ext, renderer] of Object.entries(presetRenderers)) ctx.provideModule('contentRenderer', ext, renderer);
        const { TemplateService } = require('@hydrooj/ui-default/backendlib/template');
        await new TemplateService(ctx)[Service.init]();
    }
    const domain = 'trial', pid = 7302;
    await ProblemModel.addWithId(domain, pid, 'P7302', 'Subtasks', 'Input', 82);
    await ProblemModel.addTestdata(domain, pid, '1.in', Buffer.from('2 3\n'), 82);
    await ProblemModel.addTestdata(domain, pid, '1.out', Buffer.from('5\n'), 82);
    await ProblemModel.edit(domain, pid, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n', hidden: true });
    async function user(id) {
        const name = 'points' + id;
        await UserModel.create(name + '@example.invalid', name, randomUUID(), id, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole(domain, id, 'default', true);
        const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid: id, scope: PERM.PERM_ALL.toString() });
        return { cookie: 'sid=' + sid };
    }
    const [captain, member, remote, waiting] = await Promise.all([921, 922, 923, 924].map(user));
    await user(925);
    const team = await UserModel.createVuser('PointTeam', { members: [921, 922], displayName: 'Campus A' });
    const plan = ctx.db.collection('hcb.sites');
    const now = Date.now();
    for (const rule of ['ioi', 'strictioi']) {
        const strict = rule === 'strictioi';
        const tid = await ContestModel.add(domain, 'IOI CC', '', 82, rule,
            new Date(now - 60000), new Date(now + 3600000), [pid], false, { allowTeam: true, score: { [pid]: 125 } });
        await ContestModel.edit(domain, tid, {
            xcpcioProfile: { ...builtIn('xcpc-onsite', rule), revision: 1 }, allowPrint: true,
            hcbEntry: { mode: 'web', editor: 'both', revision: 9 },
        });
        const path = '/contest/' + tid;
        const key = domain + '/' + tid;
        await ContestModel.attend(domain, tid, team, { members: [921, 922], displayName: 'Campus A' });
        for (const uid of [923, 924, 925]) await ContestModel.attend(domain, tid, uid);
        // Retain a legacy mixed-policy site on stored strict IOI contests.
        // Ordinary IOI uses distinct sites even on the same campus.
        const webRoom = { code: 'B', name: 'B 机房', kind: 'onsite', policy: 'web', capacity: 10 };
        const webSite = strict ? 'east' : 'annex';
        await plan.insertOne({
            _id: key, domain, tid: String(tid), revision: 7, onlineGroups: [], admins: [],
            sites: [
                { id: 'east', name: '东校区', groups: [], admins: [], sections: [
                    { code: 'A', name: 'A 机房', kind: 'onsite', policy: 'cc', capacity: 10 },
                    ...(strict ? [webRoom] : [{ ...webRoom, policy: 'cc' }]),
                ] },
                ...(strict ? [] : [{ id: webSite, name: '东校区附楼', groups: [], admins: [], sections: [webRoom] }]),
                { id: 'network', name: '网络考点', groups: [], admins: [], sections: [
                    { code: 'A', name: '线上', kind: 'online', policy: 'cc', capacity: 10, rear: true },
                ] },
            ],
            assignments: [
                { uid: team, members: [921, 922], siteId: 'east', section: 'A', kind: 'onsite', version: 3 },
                { uid: 923, siteId: 'network', section: 'A', kind: 'online', version: 4 },
                { uid: 924, siteId: 'east', section: '', kind: 'onsite', version: 5 },
                { uid: 925, siteId: webSite, section: 'B', kind: 'onsite', version: 6 },
            ],
        });
        // Manual CC approval must work even with IP login on the venue.
        // In stored mixed sites this is also the Web room's login policy.
        await ctx.db.collection('hcb.venues').insertOne({
            _id: key + '/site/east', domain, tid: String(tid), revision: 2, policy: 'ip', staff: [],
            seats: [{ uid: 921, team, siteVersion: 3, room: 'A', zone: 'A', seat: 'A-01', ip: '', host: '', login: 'manual' }],
        });
        await request(path + '/problems', waiting, undefined, 403);
        await request(path + '/cc', waiting, undefined, 403);
        // A manager can preview the Web entrance without binding a contestant
        // computer, starting the team's clock, or locking its assignment.
        const [manager] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid: 82, scope: PERM.PERM_ALL.toString() });
        const view = await new Perspectives(ctx.db).start(82, domain, String(tid), 925, 'Web');
        const preview = await request(path + '/problems', { cookie: 'sid=' + manager + '; ' + perspectiveCookie + '=' + view });
        assert.ok(preview.tsdoc.attend);
        assert.ok(preview.udict[925]);
        assert.ok(!(await ContestModel.getStatus(domain, tid, 925)).startAt);
        assert.ok(!(await plan.findOne({ _id: key })).assignments.find(a => a.uid === 925).entered);
        assert.equal(await ctx.db.collection('hcb.machines').countDocuments({ team: 925 }), 0);
        await request(path + '/problems', captain, undefined, 403);
        await request('/p/' + pid + '/submit?tid=' + tid, member, { lang: 'cc', code: 'int main(){}' }, 403);
        const pair = async who => {
            const { code, proof } = await request(path + '/cc/connect', {}, {
                client: '0.9.0', protocol: 2, build: '5.000000000abc', siteId: webSite, section: 'B',
            });
            const { nonce } = await request(path + '/cc', who);
            await request(path + '/cc', who, { code, nonce, siteId: webSite, section: 'B' });
            const action = (op, data = {}, expected = 200) =>
                request(path + '/cc/' + op, { 'X-HCB-CC': proof }, data, expected);
            const before = await action('status');
            return { action, before, enter: () => action('enter', { revision: before.revision }) };
        };
        const offsite = await pair(remote);
        assert.match(offsite.before.seat, /网络考点/);
        assert.equal(offsite.before.testPrintEnabled, false);
        await offsite.action('trialPrint', {}, 403);
        assert.equal((await offsite.enter()).can.print, false);
        await offsite.action('page', { view: 'print' }, 403);
        await offsite.action('print', {}, 403);
        const onsite = await pair(member);
        const action = onsite.action;
        assert.match(onsite.before.seat, /东校区/);
        assert.match(onsite.before.seat, /A-01/);
        const state = await onsite.enter();
        assert.equal(state.can.print, true);
        assert.equal(state.can.board, !strict);
        const machine = await ctx.db.collection('hcb.machines').findOne({ key: key + '/site/east', team });
        assert.equal(machine.siteVersion, 3);
        assert.equal(machine.uid, 922);
        const teammate = ObjectId.createFromTime(Math.floor(now / 1000) - (strict ? 11 : 10));
        await RecordModel.coll.insertOne({
            _id: teammate, domainId: domain, uid: 921, contest: tid, pid, lang: 'cc',
            status: 2, score: 10, code: 'private-teammate-source',
        });
        await ContestModel.updateStatus(domain, tid, team, teammate, pid, {
            status: 2, score: 10, subtasks: { 1: { score: 10, status: 2 } },
        });
        const teammatePage = await action('page', { view: 'problems' });
        assert.match(teammatePage.html, /队伍得分 <strong>12\.5<\/strong>/);
        assert.ok(!JSON.stringify(teammatePage).includes(String(teammate)));
        assert.deepEqual((await action('history')).records, []);
        if (!strict) {
            const rejudge = async (weight, score) => {
                await ContestModel.edit(domain, tid, { score: { [pid]: weight } });
                await RecordModel.coll.updateOne({ _id: teammate }, { $set: { score } });
                await ContestModel.updateStatus(domain, tid, team, teammate, pid, {
                    status: 2, score, subtasks: { 1: { score, status: 2 } },
                });
            };
            await rejudge(110, 33);
            const weighted = await action('page', { view: 'problems' });
            assert.match(weighted.html, /队伍得分 <strong>36\.3<\/strong>/);
            assert.ok(!JSON.stringify(weighted).includes(String(teammate)));
            await rejudge(125, 10);
        }
        for (const score of [30, 70]) {
            const submission = await action('submit', {
                origin: 'internal', nonce: randomBytes(16).toString('hex'), problem: 'A', lang: 'cc', code: 'int main(){}',
            });
            assert.equal(submission.state, 'received');
            const subtasks = { 1: { score: score === 30 ? 30 : 0, status: score === 30 ? 1 : 2 },
                2: { score: score === 70 ? 70 : 0, status: score === 70 ? 1 : 2 } };
            await JudgeResultCallbackContext.end(domain, new ObjectId(submission.rid), { status: 2, score, subtasks });
        }
        const expected = strict ? 125 : 87.5;
        assert.equal((await ContestModel.getStatus(domain, tid, team)).score, expected);
        assert.deepEqual((await action('history')).records.map(r => r.score), [70, 30]);
        assert.match((await action('page', { view: 'problems' })).html, new RegExp('>' + expected + '(?:\\s|<)'));
        if (strict) {
            await action('board', {}, 403);
            await ContestModel.edit(domain, tid, { endAt: new Date(Date.now() - 1000), keepScoreboardHidden: true });
            assert.equal((await action('status')).summary.withheld, true);
            await action('history', {}, 403);
            await action('board', {}, 403);
            await ContestModel.edit(domain, tid, { keepScoreboardHidden: false });
        }
        const { ticket } = await action('board');
        const board = path + '/cc-board';
        const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid: 0, scope: PERM.PERM_ALL.toString() });
        const guest = { cookie: 'sid=' + sid };
        await request(board, guest, { ticket });
        const standings = await request(board + '?json=true', guest);
        const mine = standings.standings.find(row => row.own);
        assert.equal(mine.total, String(expected));
        assert.deepEqual(mine.scores, [String(expected)]);
        assert.doesNotMatch(JSON.stringify(standings), /example\.invalid|\b(?:uid|raw|rid|mail|teamMembers)\b/);
        const html = await fetch(host + '/d/' + domain + board, { headers: { ...guest, Accept: 'text/html' } });
        assert.equal(html.status, 200);
        const page = await html.text();
        assert.match(page, /IOI 得分榜/);
        assert.doesNotMatch(page, /<a\s|example\.invalid/i);
        let main;
        if (!strict) {
            // A live change of capture policy must follow the actual section.
            await ctx.db.collection('xcpcio.live.capture.config').updateOne({ _id: key },
                { $set: { 'settings.enabled': true, 'settings.monitorOnly': true } }, { upsert: true });
            const localPolicy = (await action('status')).sharing;
            const netPolicy = (await offsite.action('status')).sharing;
            assert.equal(localPolicy.rear, false);
            assert.equal(netPolicy.rear, true);
            assert.equal(netPolicy.recording, false);
            await action('capture', { slot: 'rear', policyId: localPolicy.policyId }, 403);
            const open = async (send, slot, policyId) => {
                const capture = await send('capture', { slot, policyId });
                return request(path + '/cc-camera', {}, { token: capture.ticket, redeem: true });
            };
            main = await open(action, 'main', localPolicy.policyId);
            const rear = await open(offsite.action, 'rear', netPolicy.policyId);
            assert.equal(rear.rules.rearOnly, true);
            assert.equal(rear.rules.recording, false);
            const beat = await request(path + '/cc-camera', {}, { token: main.channel, streams: ['screen'] });
            assert.equal(beat.active, true);
            // A newly assigned site manager may no longer act as a contestant.
            await plan.updateOne({ _id: key }, { $set: { 'sites.0.admins': [922] } });
            await action('status', {}, 403);
            await request(path + '/cc-camera', {}, { token: main.channel, streams: ['screen'] }, 403);
            await plan.updateOne({ _id: key }, { $set: { 'sites.0.admins': [] } });
        }
        // Even if the destination is CC again, the previous approval, ticket,
        // machine and embedded scoreboard must all expire with the old epoch.
        const stale = await action('board');
        await plan.updateOne({ _id: key, 'assignments.uid': team }, { $inc: { 'assignments.$.version': 1 } });
        await action('status', {}, 403);
        await request(board, guest, stale, 403);
        await request(board + '?json=true', guest, undefined, 403);
        if (main) await request(path + '/cc-camera', {}, { token: main.channel, streams: ['screen'] }, 403);
        assert.equal((await offsite.action('status')).can.print, false);
    }
};
