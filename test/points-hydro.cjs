// Run from the loopback-only, per-test Hydro instance created by desktop-hydro.cjs.
const assert = require('node:assert/strict');

module.exports = async function pointsTrial({ ctx, request, browser, app, host, uid, first }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, ObjectId, ProblemModel, Service, STATUS, UserModel } = require('hydrooj');
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features');
    await new Promise((resolve, reject) => {
        ctx.inject(['worker'], c => require('hydrooj/src/handler/contest').apply(c).then(resolve, reject));
    });
    if (!ctx.server.renderers['ui-default']) {
        const ui = require('node:path').dirname(require.resolve('@hydrooj/ui-default/package.json'));
        global.addons['@hydrooj/ui-default'] = ui;
        await require('hydrooj/src/entry/common').locale({ '@hydrooj/ui-default': ui }, []);
        const { presetRenderers } = require('@hydrooj/ui-default/backendlib/contentRenderer');
        for (const [ext, renderer] of Object.entries(presetRenderers)) ctx.provideModule('contentRenderer', ext, renderer);
        const { TemplateService } = require('@hydrooj/ui-default/backendlib/template');
        await new TemplateService(ctx)[Service.init]();
    }
    const domain = 'trial', pid = 7373;
    await ProblemModel.addWithId(domain, pid, 'P7373', 'Subtasks', 'Practice', 82);
    const team = await UserModel.createVuser('PointsTeam', { members: [83], displayName: 'Coffee Club' });
    for (const rule of ['ioi', 'strictioi']) {
        const strict = rule === 'strictioi';
        const now = Date.now();
        const tid = await ContestModel.add(domain, 'Campus report', 'Report', 82, rule,
            new Date(now - 3600000), new Date(now + 3600000), [pid], false,
            { allowTeam: true, score: { [pid]: 125 } });
        const profile = { ...builtIn('onsite', rule), revision: 1 };
        await ContestModel.edit(domain, tid, { xcpcioProfile: profile });
        await ContestModel.attend(domain, tid, team, { members: [83], displayName: 'Coffee Club' });
        await ContestModel.attend(domain, tid, uid, { unrank: true });
        const update = (rid, left, right) => ContestModel.updateStatus(domain, tid, team, rid, pid, {
            status: STATUS.STATUS_WRONG_ANSWER, score: left + right, subtasks: {
                1: { score: left, status: left ? STATUS.STATUS_ACCEPTED : STATUS.STATUS_WRONG_ANSWER },
                2: { score: right, status: right ? STATUS.STATUS_ACCEPTED : STATUS.STATUS_WRONG_ANSWER },
            },
        });
        const last = new ObjectId();
        await update(ObjectId.createFromTime(Math.floor(now / 1000) - 120), 30, 0);
        await update(last, 0, 70);
        const path = '/contest/' + tid;
        const standings = path + '/results/export/standings?board=all&source=current&mode=all';
        const getStaff = () => request(path + '/results?desktop=1', app);
        const expectScore = async expected => {
            const state = await getStaff();
            assert.equal(state.rule, rule);
            assert.equal(state.title, 'Campus report');
            assert.equal(state.publicVisible, !strict);
            assert.deepEqual(state.points.labels, ['A']);
            assert.equal(state.points.rows.length, 2);
            assert.equal(state.points.rows[1].rank, '*');
            const row = state.points.rows[0];
            assert.equal(row.rank, '1');
            assert.equal(row.name, 'Coffee Club');
            assert.equal(row.score, String(expected));
            assert.deepEqual(row.points, [String(expected)]);
            assert.deepEqual((await request(path + '/desktop-board?board=all', app)).points, state.points);
            assert.deepEqual((await request(path + '/results', browser)).points, state.points);
            const overview = await request(path + '/overview/data', app);
            assert.equal(overview.scoreVisible, true);
            assert.deepEqual(overview.topTeams, [{ rank: row.rank, name: row.name, score: row.score }]);
            assert.doesNotMatch(JSON.stringify(state), /example\.invalid|"uid"|"raw"|"rid"|"penalty"|teamMembers/);
            const csv = await request(standings, app);
            assert.equal(csv.toString('hex', 0, 3), 'efbbbf');
            assert.ok(csv.toString().includes('1,"' + row.name + '",' + expected + ',' + expected + '\r\n'));
            assert.doesNotMatch(csv.toString(), /罚时|一血|example\.invalid/);
        };
        await expectScore(strict ? 125 : 87.5);
        await update(last, 0, 20);
        await expectScore(strict ? 62.5 : 37.5);
        await request(path + '/qualification', browser, { action: 'disqualify', revision: 0, uid: team, reason: 'private-reason' });
        const excluded = (await getStaff()).points.rows.at(-1);
        assert.equal(excluded.rank, 'DQ');
        assert.equal(excluded.score, '—');
        assert.deepEqual(excluded.points, ['—']);
        const dqCsv = (await request(standings, app)).toString();
        assert.match(dqCsv, /"DQ"/);
        assert.doesNotMatch(dqCsv, /private-reason|62\.5|37\.5/);
        await request(path + '/qualification', browser, { action: 'restore', revision: 1, uid: team });
        if (!strict) {
            await ContestModel.edit(domain, tid, { lockAt: new Date(now - 20000) });
            await ContestModel.recalcStatus(domain, tid);
            const frozen = await getStaff();
            assert.equal(frozen.locked, true);
            assert.deepEqual(frozen.points.rows[0].points, ['37.5 +1']);
            const csv = (await request(standings, app)).toString();
            assert.match(csv, /"37\.5 \+1"/);
            assert.doesNotMatch(csv, /span|orange/);
            await ContestModel.unlockScoreboard(domain, tid);
            await expectScore(37.5);
        }
        await ContestModel.attend(domain, tid, 82);
        await ContestModel.updateStatus(domain, tid, 82, new ObjectId(), pid, {
            status: STATUS.STATUS_WRONG_ANSWER, score: strict ? 50 : 30,
            subtasks: { 1: { score: strict ? 50 : 30, status: STATUS.STATUS_WRONG_ANSWER } },
        });
        const tied = (await getStaff()).points.rows.filter(row => row.rank !== '*');
        assert.deepEqual(tied.map(row => row.rank), ['1', '1']);
        assert.deepEqual(tied.map(row => row.score), strict ? ['62.5', '62.5'] : ['37.5', '37.5']);
        const html = await fetch(host + '/d/' + domain + path + '/results', { headers: { ...browser, Accept: 'text/html' } });
        const page = await html.text();
        assert.equal(html.status, 200, page.slice(0, 500));
        assert.match(page, /IOI 成绩与导出/);
        assert.match(page, /Campus report/);
        assert.match(page, /导出全部成绩 CSV/);
        assert.match(page, /查看 Hydro 得分榜/);
        assert.equal(page.includes('尚未向选手开放'), strict);
        await request(path + '/results', browser, { snapshotName: 'unavailable' }, 404);
        for (const suffix of ['bundle', 'reconcile', 'export/awards', 'export/code', 'export/cdp'])
            await request(path + '/results/' + suffix, browser, undefined, 404);
        await request(path + '/results/export/standings?source=old', browser, undefined, 403);
        await request(path + '/desktop-board?board=sub', app, undefined, 403);
        const jobs = ctx.db.collection('hcb.venues');
        const key = domain + '/' + tid;
        await jobs.insertOne({ _id: key, domain, tid: String(tid), staff: [{ uid, jobs: ['board'] }], seats: [] });
        await request(path + '/results?desktop=1', first, undefined, 403);
        await request(standings, first, undefined, 403);
        if (strict) {
            await request(path + '/desktop-board', first, undefined, 403);
            await ContestModel.edit(domain, tid, { endAt: new Date(Date.now() - 1000), keepScoreboardHidden: true });
            await request(path + '/desktop-board', first, undefined, 403);
            await ContestModel.edit(domain, tid, { keepScoreboardHidden: false });
        }
        const visible = await request(path + '/desktop-board', first);
        assert.equal(visible.publicVisible, true);
        assert.equal(visible.links.standings, undefined);
        await jobs.updateOne({ _id: key }, { $set: { staff: [{ uid, jobs: ['overview'] }] } });
        const limited = await request(path + '/overview/data', first);
        assert.equal(limited.scoreVisible, false);
        assert.deepEqual(limited.topTeams, []);
        assert.doesNotMatch(JSON.stringify(limited), /Coffee Club|PointsTeam/);
        await jobs.updateOne({ _id: key }, { $set: { staff: [{ uid, jobs: ['exports'] }] } });
        await request(standings, first);
        await jobs.updateOne({ _id: key }, { $set: { staff: [] } });
        await request(standings, first, undefined, 403);
        await ContestModel.edit(domain, tid, { xcpcioProfile: { ...profile, features: { ...profile.features, results: false } } });
        await request(standings, app, undefined, 404);
        await request(path + '/desktop-board', app);
    }
};
