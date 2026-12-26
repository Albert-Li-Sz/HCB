// Real Hydro handlers and queue in the isolated contest-mongo server only.
const assert = require('node:assert/strict');

module.exports = async function juryTrial({ ctx, request, browser, first, domain, pid, warmup, onsite }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, ProblemModel, RecordModel, TaskModel, STATUS } = require('hydrooj');
    const { JudgeResultCallbackContext } = require('hydrooj/src/handler/judge');
    // The CLI omits Hydro's contest handler plugin and its native scoreboard views.
    await new Promise((resolve, reject) => {
        ctx.inject(['worker'], context => require('hydrooj/src/handler/contest').apply(context).then(resolve, reject));
    });
    const now = Date.now();
    const tid = await ContestModel.add(domain, '错题更正演练', '', 82, 'acm', new Date(now - 600000), new Date(now + 3600000), [pid, warmup]);
    await ContestModel.attend(domain, tid, 801);
    await ContestModel.attend(domain, tid, 802);
    const path = '/contest/' + tid;
    const future = await ContestModel.add(domain, '赛前顺延', '', 82, 'acm', new Date(now + 600000), new Date(now + 3600000), [pid]);
    await ContestModel.attend(domain, future, 801);
    const start = '/contest/' + future;
    const schedule = async p => (await request(p + '/control/data', browser)).schedule;
    const adjust = (p, version, data, status = 200) => request(p + '/control', browser,
        { operation: 'schedule', payload: JSON.stringify({ version, _reason: '内部原因不进入公共公告', ...data }) }, status);
    const original = await schedule(start);
    assert.equal(original.delay, true);
    await adjust(start, original.version, { delayMinutes: 10, freezeMinutes: 10 }, 400);
    await adjust(start, original.version, { delayMinutes: 10, announce: true }, 403);
    await adjust(start, original.version, { freezeMinutes: 10 });
    const planned = await schedule(start);
    await adjust(start, planned.version, { delayMinutes: 10 });
    const revised = await schedule(start);
    for (const key of ['beginAt', 'endAt', 'lockAt']) assert.equal(Date.parse(revised[key]) - Date.parse(planned[key]), 600000);
    await adjust(start, planned.version, { delayMinutes: 10 }, 409);
    await adjust(start, revised.version, { freezeMinutes: 0 });
    assert.equal((await schedule(start)).lockAt, null);
    const state = await request(path + '/control/data', browser);
    await request(path + '/control', browser, { operation: 'features', payload: JSON.stringify({
        kind: 'onsite', features: onsite.features, revision: state.services.current.revision,
        _versions: state.versions, _reason: '错题更正演练',
    }) });
    // Keep the native default view enabled so this trial reaches the native handler.
    const { defaultSettings } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/settings');
    await ctx.db.collection('xcpcio.enhanced.settings').updateOne({ _id: domain + '/' + tid }, {
        $set: { settings: { ...defaultSettings, replaceNative: false, publicAccess: false } },
    }, { upsert: true });
    await ContestModel.edit(domain, tid, { lockAt: new Date(now - 60000) });
    const jury = (operation, payload, status = 200, actor = browser) => request(path + '/jury', actor,
        { operation, payload: JSON.stringify(payload) }, status);
    const view = () => request(path + '/jury/data', browser);
    const add = async (team, problem, status, contest = tid) => {
        const rid = await RecordModel.add(domain, problem, team, 'cc', 'int main(){}', false, { type: 'judge', contest });
        if (status !== 0) await JudgeResultCallbackContext.end(domain, rid, { status, score: status === 1 ? 100 : 0, time: 5, memory: 1024 });
        return rid;
    };
    const a = await add(801, pid, 2);
    const ac = await add(801, warmup, 1);
    const wa = await add(802, warmup, 2);
    const pending = await add(802, warmup, 0);
    const other = await add(802, warmup, 2, null);
    assert.ok(Array.isArray((await request(path + '/scoreboard/default', first)).rows));
    await jury('hold', { pid: warmup, reason: '样例输出有误', since: 0 });
    for (const native of ['/scoreboard', '/scoreboard/default', '/scoreboard?view=default']) {
        const response = await request(path + native, first);
        assert.equal(response.url, '/d/' + domain + path + '/scoreboard/xcpcio-plus');
    }
    for (const view of ['csv', 'html', 'ghost']) {
        await request(path + '/scoreboard/' + view, first, undefined, 403);
        await request(path + '/scoreboard?view=' + view, first, undefined, 403);
    }
    assert.ok(Array.isArray((await request(path + '/scoreboard/default', browser)).rows));
    const before = await view();
    assert.equal(before.frozen, true);
    assert.equal(before.canReview, true);
    assert.equal(before.canPublish, true);
    const hold = before.holds[0], id = hold.id;
    assert.equal(hold.label, 'B');
    assert.equal(hold.waiting, 1);
    assert.equal(hold.statement, hold.current.version);
    assert.ok(hold.current.edit.endsWith('/p/' + warmup + '/edit'));
    await ProblemModel.setStatements(domain, warmup, [{ name: '题面', lang: 'zh', content: '更正后的样例输出为 5。' }]);
    const updated = (await view()).holds[0].current;
    assert.notEqual(updated.version, hold.statement);
    const message = { id, text: '第二个样例有误，请刷新题面。', version: updated.version, confirm: true };
    await jury('correction', message, 403, first);
    await jury('correction', { ...message, version: hold.statement }, 409);
    const notice = await jury('correction', message);
    assert.equal((await jury('correction', message)).id, notice.id);
    const preview = { id, preview: true, mode: 'failed' };
    await jury('review', preview, 403, first);
    await jury('review', { ...preview, id: 'unrelated' }, 409);
    const scope = await jury('review', preview);
    assert.equal(scope.count, 1);
    assert.equal(scope.accounts, 1);
    assert.equal(scope.accepted, 0);
    assert.equal(scope.waiting, 1);
    assert.equal((await jury('review', { ...preview, mode: 'all' })).count, 2);
    const later = await add(802, warmup, 2);
    const approve = { id, mode: scope.mode, through: scope.through, version: scope.version, confirm: true, reason: '更正样例后重测' };
    await jury('review', { ...approve, mode: 'all' }, 409);
    const judge = RecordModel.judge;
    try {
        RecordModel.judge = async () => { throw Error('isolated queue interruption'); };
        await jury('review', approve, 503);
    } finally {
        RecordModel.judge = judge;
    }
    assert.equal((await view()).holds[0].batch.done, false);
    const again = await jury('review', preview);
    assert.equal(again.resuming, true);
    assert.equal(again.count, 1);
    const recover = { ...approve, version: again.version, through: again.through };
    const result = await jury('review', recover);
    assert.equal(result.sent, 1);
    await jury('review', recover, 409);
    assert.equal(await TaskModel.count({ rid: wa, 'meta.rejudge': true, 'config.detail': false }), 1);
    assert.equal(await TaskModel.count({ rid: { $in: [a, ac, other, later, pending] } }), 0);
    assert.equal(await RecordModel.collHistory.countDocuments({ rid: wa }), 1);
    assert.equal((await RecordModel.get(domain, wa)).status, STATUS.STATUS_WAITING);
    await TaskModel.deleteMany({ rid: wa });
    await JudgeResultCallbackContext.end(domain, wa, { status: 1, score: 100, time: 4, memory: 1024 });
    const final = await view();
    assert.equal(final.holds[0].batch.sent, 1);
    assert.equal(final.holds[0].batch.done, true);
    assert.equal(final.log.filter(l => l.action === 'correction').length, 1);
    assert.equal(final.log.filter(l => l.action === 'review').length, 2);
    await jury('release', { id, reason: '核对结束' });
    assert.equal((await view()).holds.length, 0);
    assert.equal((await view()).frozen, true);
    assert.ok(Array.isArray((await request(path + '/scoreboard/default', first)).rows));
    await jury('review', preview, 409);
    const locked = await schedule(path);
    assert.equal(locked.frozen, true);
    await adjust(path, locked.version, { freezeMinutes: 20 }, 409);
    const changed = await adjust(path, locked.version, { freezeMinutes: 20, confirmExposure: true, announce: true });
    assert.equal(changed.notified, true);
    const adjusted = await schedule(path);
    assert.equal(adjusted.frozen, false);
    assert.equal(Date.parse(adjusted.endAt) - Date.parse(adjusted.lockAt), 1200000);
    const publicMessage = await ctx.db.collection('document').findOne({ domainId: domain, parentId: tid, content: /调整封榜/ });
    assert.ok(publicMessage);
    assert.ok(!publicMessage.content.includes('内部原因'));
    const boardStatus = async () => (await request(path + '/scoreboard/xcpcio-plus?json=true', first))
        .submissions.find(run => run.submission_id === String(ac))?.status;
    assert.equal(await boardStatus(), 'CORRECT');
    await jury('hold', { pid: warmup, reason: '核对增强榜缓存', since: 0 });
    assert.equal(await boardStatus(), 'PENDING');
    await jury('release', { id: (await view()).holds[0].id, reason: '核对结束' });
    assert.equal(await boardStatus(), 'CORRECT');
    console.log('OK delayed start, freeze impact confirmation and opt-in public schedule announcement');
    console.log('OK B problem revision, notice deduplication, review scope, snapshot, interrupted queue resume and frozen release');
};
