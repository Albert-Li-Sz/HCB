// Hydro's real HTTP creator, entry changes and profile writes on disposable data.
const assert = require('node:assert/strict');

module.exports = async function scenarioTrial({ ctx, browser, app, request }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, ProblemModel } = require('hydrooj');
    await new Promise((resolve, reject) => {
        ctx.inject(['worker'], context => require('hydrooj/src/handler/contest').apply(context).then(resolve, reject));
    });
    await ProblemModel.addWithId('trial', 1, 'P1', 'A', 'Example', 82);
    const cases = [['xcpc-onsite', 'web'], ['xcpc-online', 'cc'], ['daily-onsite', 'web'], ['casual', 'web']];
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
    const created = await Promise.all(cases.map(async ([id, mode]) => {
        const result = await request('/contest/create', browser, { ...creation, title: 'Trial ' + id, hcbScenario: id });
        const t = await ContestModel.get('trial', new (require('hydrooj').ObjectId)(result.tid));
        assert.equal(t.xcpcioProfile.kind, id);
        assert.equal(t.hcbEntry.mode, mode);
        assert.equal(t.allowPrint, false);
        assert.equal(t.xcpcioProfile.features.recording, false);
        assert.equal(t.xcpcioProfile.features.submit, id === 'xcpc-onsite');
        return t;
    }));
    const contest = created[3];
    const path = '/contest/' + contest.docId + '/control';
    const read = () => request(path + '/data', browser);
    const apply = (id, version, status = 200) => request(path, id === 'xcpc-online' ? app : browser, { operation: 'contest_scenario',
        payload: JSON.stringify({ id, version, _reason: '测试场景切换' }) }, status);
    let state = await read();
    for (const [id, mode] of cases) {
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
    console.log('OK native contest creation and four guarded scenario switches');
};
