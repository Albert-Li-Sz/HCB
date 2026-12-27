// Hydro's real HTTP creator, entry changes and profile writes on disposable data.
const assert = require('node:assert/strict');

module.exports = async function scenarioTrial({ ctx, browser, app, request }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, ProblemModel } = require('hydrooj');
    await new Promise((resolve, reject) => {
        ctx.inject(['worker'], context => require('hydrooj/src/handler/contest').apply(context).then(resolve, reject));
    });
    await ProblemModel.addWithId('trial', 1, 'P1', 'A', 'Example', 82);
    const cases = [['xcpc-onsite', 'web'], ['xcpc-online', 'cc'], ['mixed', 'web'], ['daily-onsite', 'web'], ['casual', 'web']];
    const ids = cases.map(row => row[0]);
    const list = await request('/hcb-desktop/contests', app);
    assert.equal(list.canCreate, true);
    assert.deepEqual(list.scenarios.map(s => s.id), ids);
    const form = await request('/contest/create?scenario=xcpc-online', browser);
    assert.equal(form.hcbScenario, 'xcpc-online');
    assert.deepEqual(form.hcbScenarios.map(s => s.id), ids);
    const creation = { operation: 'update', title: 'HCB scenario trial', rule: 'acm',
        content: 'Testing', beginAtDate: '2090-07-03', beginAtTime: '13:00', duration: '4', pids: '1',
        allowPrint: true, autoHide: false, rated: false };
    await request('/contest/create', browser, { ...creation, hcbScenario: 'constructor' }, 403);
    await request('/contest/create', browser, { ...creation, rule: 'oi', hcbScenario: 'mixed' }, 403);
    await request('/contest/create', browser, { ...creation, rule: 'strictioi', hcbScenario: 'mixed' }, 403);
    const native = await request('/contest/create', browser, { ...creation, rule: 'strictioi' });
    const strictTarget = await ContestModel.get('trial', new (require('hydrooj').ObjectId)(native.tid));
    assert.equal(strictTarget.rule, 'strictioi');
    assert.equal(strictTarget.xcpcioProfile, undefined);
    const planOf = t => ctx.db.collection('hcb.sites').findOne({ _id: t.domainId + '/' + t.docId });
    const create = async ([id, mode], rule = 'acm') => {
        const result = await request('/contest/create', browser, {
            ...creation, rule, title: 'Trial ' + id, hcbScenario: id, allowTeam: id === 'mixed',
        });
        assert.ok(result.url.endsWith('/contest/' + result.tid + (id === 'mixed' ? '/sites' : '')));
        const t = await ContestModel.get('trial', new (require('hydrooj').ObjectId)(result.tid));
        assert.equal(t.rule, rule);
        assert.equal(t.allowTeam, id === 'mixed');
        assert.equal(t.xcpcioProfile.kind, id);
        assert.equal(t.hcbEntry.mode, mode);
        assert.equal(t.allowPrint, false);
        assert.equal(t.xcpcioProfile.features.recording, false);
        assert.equal(t.xcpcioProfile.features.submit, id === 'xcpc-onsite' || id === 'mixed');
        if (rule !== 'acm') {
            for (const feature of ['balloons', 'resolver', 'screens', 'live', 'jury', 'archive', 'reactions'])
                assert.equal(t.xcpcioProfile.features[feature], false);
            assert.equal(t.xcpcioProfile.features.results, true);
        }
        const plan = await planOf(t);
        if (id === 'mixed') {
            assert.equal(t.hcbSitesRequired, true);
            assert.deepEqual(plan.sites.flatMap(site => site.sections.map(s => [s.kind, s.policy])), [['onsite', 'agent'], ['online', 'cc']]);
            assert.deepEqual(plan.assignments, []);
        } else assert.equal(plan, null);
        return t;
    };
    const created = await Promise.all(cases.map(item => create(item)));
    // Seed an empty historical strict contest with an existing mixed plan.
    const [strict, ioi] = await Promise.all([create(['mixed', 'web'], 'ioi'), create(['xcpc-online', 'cc'], 'ioi')]);
    await ContestModel.edit('trial', strict.docId, { rule: 'strictioi' });
    const pointsPath = '/contest/' + ioi.docId + '/control';
    const points = await request(pointsPath + '/data', browser);
    assert.match(points.services.names.board, /得分榜/);
    assert.match(points.links.board, /\/scoreboard$/);
    await request(pointsPath, browser, { operation: 'contest_scenario',
        payload: JSON.stringify({ id: 'xcpc-onsite', version: points.services.scenarios.version, _reason: '改在现场进行' }) });
    const onsite = await ContestModel.get('trial', ioi.docId);
    assert.equal(onsite.rule, 'ioi');
    assert.equal(onsite.hcbEntry.mode, 'web');
    assert.equal(onsite.xcpcioProfile.features.presence, true);
    assert.equal(onsite.xcpcioProfile.features.balloons, false);
    assert.equal(onsite.xcpcioProfile.features.jury, false);
    const strictState = await request('/contest/' + strict.docId + '/control/data', browser);
    assert.equal(strictState.services.current.kind, 'mixed');
    assert.ok(strictState.services.scenarios.presets.every(p => p.blockers.length));
    const contest = created.find(t => t.xcpcioProfile.kind === 'casual');
    const path = '/contest/' + contest.docId + '/control';
    const read = () => request(path + '/data', browser);
    const apply = (id, version, status = 200) => request(path, id === 'xcpc-online' ? app : browser, { operation: 'contest_scenario',
        payload: JSON.stringify({ id, version, _reason: '测试场景切换' }) }, status);
    let state = await read();
    for (const [id, mode] of cases.filter(([id]) => id !== 'mixed')) {
        const preview = state.services.scenarios;
        assert.equal(preview.canApply, true);
        assert.deepEqual(preview.presets.find(s => s.id === id).blockers, []);
        await apply(id, preview.version);
        state = await read();
        assert.equal(state.participation.mode, mode);
        assert.equal(state.services.current.kind, id);
        assert.equal(state.services.scenarios.current, id);
        assert.equal(state.contest.allowPrint, false);
        await apply(id, preview.version, 409);
    }
    await ContestModel.edit('trial', contest.docId, { 'hcbEntry.locked': true });
    await apply('xcpc-online', (await read()).services.scenarios.version, 409);
    // Once enabled, site-specific rules cannot be replaced by another shortcut.
    const converted = created.find(t => t.xcpcioProfile.kind === 'daily-onsite');
    const mixedPath = '/contest/' + converted.docId + '/control';
    const preview = async () => (await request(mixedPath + '/data', browser)).services.scenarios;
    const switchTo = async (id, code = 200) => request(mixedPath, browser, { operation: 'contest_scenario',
        payload: JSON.stringify({ id, version: (await preview()).version, _reason: '测试分区保护' }) }, code);
    await switchTo('mixed');
    assert.equal((await planOf(converted)).sites.length, 2);
    const mixed = await preview();
    assert.equal(mixed.current, 'mixed');
    assert.ok(mixed.presets.every(p => p.blockers.length));
    await switchTo('casual', 409);
    const copyOptions = { mode: 'create', title: 'IOI copy', beginAt: '2090-07-05T10:00:00Z', endAt: '2090-07-05T14:00:00Z' };
    for (const source of [converted, strict]) {
        const endpoint = '/contest/' + source.docId + '/control/copy';
        const blocked = await request(endpoint, browser);
        assert.match(blocked.blocked, /考点模板/);
        assert.deepEqual(blocked.targets, []);
        await request(endpoint, browser, { ...copyOptions, action: 'preview' }, 409);
        await request(endpoint, browser, { ...copyOptions, action: 'apply' }, 409);
    }
    const strictCopy = '/contest/' + strictTarget.docId + '/control/copy';
    assert.equal((await request(strictCopy, browser)).canCreate, false);
    for (const action of ['preview', 'apply']) await request(strictCopy, browser, { ...copyOptions, action }, 409);
    assert.equal((await ContestModel.get('trial', strictTarget.docId)).rule, 'strictioi');
    const [target, reserved] = await Promise.all([
        create(['casual', 'web'], 'ioi'), create(['mixed', 'web'], 'ioi'),
    ]);
    const api = pointsPath + '/copy';
    const targets = await request(api, browser);
    assert.equal(targets.source.rule, 'ioi');
    assert.ok(targets.targets.some(row => row.id === String(target.docId)));
    assert.ok(targets.targets.every(row => row.rule === 'ioi' && row.id !== String(reserved.docId)));
    const existing = t => ({ mode: 'existing', target: String(t.docId) });
    const checkCopy = (options, status = 200) => request(api, browser, { ...options, action: 'preview' }, status);
    const runCopy = (options, { version }, status = 200) => request(api, browser, { ...options, action: 'apply', version }, status);
    for (const rejected of [created[0], strictTarget, reserved]) await checkCopy(existing(rejected), 409);
    const fresh = await checkCopy({ ...copyOptions, problems: true });
    assert.equal(fresh.preview.rule, 'ioi');
    assert.equal(fresh.preview.problems, 1);
    const copied = await runCopy({ ...copyOptions, problems: true }, fresh);
    const newIoi = await ContestModel.get('trial', new (require('hydrooj').ObjectId)(copied.id));
    assert.equal(newIoi.rule, 'ioi');
    assert.deepEqual(newIoi.pids, [1]);
    assert.equal(newIoi.xcpcioProfile.kind, 'xcpc-onsite');
    assert.equal(newIoi.xcpcioProfile.features.balloons, false);
    assert.equal(fresh.preview.allowTeam, false);
    await ContestModel.edit('trial', target.docId, { allowTeam: true });
    const reuse = existing(target);
    const preserveTeam = await checkCopy(reuse);
    assert.equal(preserveTeam.preview.allowTeam, true);
    await runCopy(reuse, preserveTeam);
    const reused = await ContestModel.get('trial', target.docId);
    assert.equal(reused.rule, 'ioi');
    assert.equal(reused.allowTeam, true);
    assert.equal(reused.xcpcioProfile.kind, 'xcpc-onsite');
    for (const t of [reused, newIoi])
        for (const name of ['hcb.sites', 'hcb.venues', 'xcpcio.enhanced.settings', 'xcpcio.balloon.settings'])
            assert.equal(await ctx.db.collection(name).findOne({ _id: 'trial/' + t.docId }), null);
    // A new plan, even if its Hydro marker has not been committed, blocks both directions.
    const version = await checkCopy(reuse);
    await ctx.db.collection('hcb.sites').insertOne({ ...await planOf(reserved), _id: 'trial/' + target.docId, tid: String(target.docId) });
    await runCopy(reuse, version, 409);
    assert.ok((await request(api, browser)).targets.every(row => row.id !== String(target.docId)));
    assert.match((await request('/contest/' + target.docId + '/control/copy', browser)).blocked, /考点模板/);
    // Enabling sites between validation and the final update may not be overwritten either.
    const race = existing(newIoi);
    const baseline = await checkCopy(race);
    const stop = ctx.on('contest/before-edit', async doc => {
        if (String(doc.docId) === copied.id)
            await ctx.db.collection('document').updateOne({ _id: doc._id }, { $set: { hcbSitesRequired: true } });
    });
    try {
        await runCopy(race, baseline, 409);
    } finally {
        stop();
    }
    const preserved = await ContestModel.get('trial', newIoi.docId);
    assert.equal(preserved.hcbSitesRequired, true);
    assert.equal(preserved.xcpcioProfile.revision, newIoi.xcpcioProfile.revision);
    console.log('OK native creation, IOI rules, five scenario shortcuts and mixed site protection');
};
