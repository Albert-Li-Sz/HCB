const assert = require('node:assert/strict');
const test = require('node:test');
const hydro = require('hydrooj');
const plugin = require('../lib/registration');
const { handlerBase, locale, makeCtx, render } = require('./helpers');
const { createProfiles, studentKey } = require('../lib/registration/profile-store');
const { parseRows, preview, confirm, listProfiles } = require('../lib/registration/profile-manage');

const ADMIN = 'manage_registration_profiles';
const zh = locale('zh');
const translate = (key) => zh[key] || key;

function setup(mode = 'school') {
    const ctx = makeCtx();
    plugin.apply(ctx, { studentIdUniqueness: mode });
    const store = createProfiles(ctx, mode);
    const Admin = ctx.routes.get(ADMIN);
    const admin = Object.assign(new Admin(), handlerBase(ctx, { user: { _id: 3 }, translate }));
    return { ctx, store, admin };
}
test.beforeEach(() => {
    hydro.__users.clear();
    hydro.__users.set(2, { _id: 2, uname: 'mary', gender: 1, school: '大学', studentId: '002' });
    hydro.__users.set(4, { _id: 4, uname: 'tom', gender: 0, studentId: '001', displayName: 'Tom' });
});

test('profile listing is site-admin only and the self page uses the signed-in UID', async () => {
    const { ctx, admin } = setup();
    admin.checkPriv = (p) => { assert.equal(p, hydro.PRIV.PRIV_EDIT_SYSTEM); throw new Error('no'); };
    await assert.rejects(admin.prepare(), /no/);
    const Mine = ctx.routes.get('registration_profile_mine');
    const page = Object.assign(new Mine(), handlerBase(ctx, { user: { _id: 4 }, args: { domainId: 'system', uid: 2 } }));
    await page.get();
    assert.equal(page.response.body.profile.percent, 50);
    assert.equal(page.response.body.profile.uid, 4);
    assert.deepEqual(page.response.body.profile.missing, ['school', 'major', 'enrollmentYear']);
    assert.equal(page.response.headers['Cache-Control'], 'no-store');
    const html = render(page.response.template, page.response.body, { translate });
    assert.ok(html.includes('href="/hcb-registration-profile/manage.css?v=test"'));
    assert.match(html, /Tom/);
    assert.doesNotMatch(html, /\bmary\b/);
});

test('same-school duplicate counts include normalized legacy numbers, missing filters retain zero gender', async () => {
    const { admin, store } = setup('off');
    hydro.__users.set(5, { _id: 5, uname: 'other', studentId: '００２', school: '大学' });
    admin.request.query.filter = 'duplicates';
    await admin.prepare();
    await admin.get();
    assert.equal(admin.response.body.total, 2);
    assert.equal(admin.response.body.summary.duplicates, 2);
    assert.match(render(admin.response.template, admin.response.body, { translate }), /学号重复/);
    admin.request.query = { filter: 'gender' };
    assert.deepEqual((await listProfiles(store, admin)).rows.map((r) => r.uid), [5]);
    admin.request.query = { filter: 'school', q: 'ＴＯＭ' };
    assert.deepEqual((await listProfiles(store, admin)).rows.map((r) => r.uid), [4]);
});

test('update parser supports TSV with headers, optional cells and malformed or duplicate UID reports', () => {
    const { records, errors } = parseRows('UID\t姓名\t性别\t学校\t学号\n4\t\t男\t大学\t００５\n4,重复\n-2,错误\n8,甲,女,大学,0 3', translate);
    assert.deepEqual(records, [{ uid: 4, line: 2, values: { gender: 0, school: '大学', studentId: '005' } }]);
    assert.equal(errors.length, 3);
    assert.match(errors[0], /第 3 行/);
    assert.throws(() => parseRows('2,甲\n'.repeat(201), translate), /200/);
    assert.deepEqual(parseRows('\r\n \r\nUID\t姓名\r4\t甲', translate), {
        records: [{ uid: 4, line: 4, values: { displayName: '甲' } }], errors: [],
    });
});

test('preview only fills blank fields, is scoped to operator and domain, and is consumed once', async () => {
    const { admin, store } = setup();
    admin.request.body = { input: '2,小明,男,别校,003\n4,姓名,女,学院,033' };
    const result = await preview(store, admin);
    assert.deepEqual(result.rows.map((r) => r.diff.map((c) => c.field)), [['displayName'], ['school']]);
    assert.match(render('hcb_registration/manage_registration_profiles.html', result, { translate }), /确认写入以上变更/);
    assert.equal(hydro.__users.get(4).school, undefined);
    admin.request.body = { token: result.token, input: '2,被替换', mode: 'replace' };
    admin.user._id = 8;
    await assert.rejects(confirm(store, admin), /expired/);
    admin.user._id = 3;
    admin.args.domainId = 'elsewhere';
    await assert.rejects(confirm(store, admin), /expired/);
    admin.args.domainId = 'system';
    assert.deepEqual(await confirm(store, admin), { saved: [2, 4], failed: [] });
    assert.equal(hydro.__users.get(2).displayName, '小明');
    assert.equal(hydro.__users.get(2).gender, 1);
    assert.equal(hydro.__users.get(4).school, '学院');
    assert.equal((await store.audit.find({}).toArray()).length, 2);
    await assert.rejects(confirm(store, admin), /expired/);
});

test('replace mode makes stale and newly locked rows invalidate the whole plan', async () => {
    const { store, admin } = setup();
    admin.request.body = { input: '2,新名,男,学院,014\n4,改名', mode: 'replace' };
    const plan = await preview(store, admin);
    assert.equal(plan.rows[0].diff.length, 4);
    hydro.__users.get(4).displayName = 'changed';
    admin.request.body.token = plan.token;
    await assert.rejects(confirm(store, admin), /profile changed/);
    assert.equal(hydro.__users.get(2).studentId, '002');
    admin.request.body.token = (await preview(store, admin)).token;
    await store.setLock(admin, 4, true);
    await assert.rejects(confirm(store, admin), /profile changed/);
    assert.equal((await preview(store, admin)).token, undefined);
    await store.setLock(admin, 4, false);
    assert.ok((await preview(store, admin)).token);
});

test('a UID preview remains available after temporary write contention', async () => {
    const { admin, store } = setup();
    admin.request.body = { input: '2,小明' };
    const { token } = await preview(store, admin);
    admin.request.body = { token };
    await store.exclusive([2], async () => {
        await assert.rejects(confirm(store, admin), /being updated/);
        assert.equal(hydro.__users.get(2).displayName, undefined);
    });
    assert.deepEqual(await confirm(store, admin), { saved: [2], failed: [] });
    assert.equal(hydro.__users.get(2).displayName, '小明');
    await assert.rejects(confirm(store, admin), /expired/);
});

test('locked fields reject edits, allow unrelated settings, and record only changed profile values', async () => {
    const { store, admin } = setup();
    const h = handlerBase(admin.ctx, { user: hydro.__users.get(2) });
    h.args.category = 'account';
    await store.setLock(admin, 2, true);
    Object.assign(h.args, { school: '大学', studentId: '002', gender: 1, bio: 'other' });
    assert.equal(await store.saveSettings(h, () => 'saved'), 'saved');
    h.args.school = '新学校';
    await assert.rejects(store.saveSettings(h, () => 'unexpected'), /locked/);
    await store.setLock(admin, 2, false);
    await store.saveSettings(h, () => hydro.UserModel.setById(2, { school: h.args.school }));
    const audit = (await store.audit.find({ uid: 2 }).toArray()).at(-1);
    assert.deepEqual(audit.diff, [{ field: 'school', before: '大学', after: '新学校' }]);
    assert.equal(audit.actor, 2);
    assert.ok(!JSON.stringify(audit).includes('bio'));
});

test('global, school and off modes check existing users, current user and same-batch collisions', async () => {
    const candidate = { studentId: '００２', school: '外校' };
    for (const mode of ['off', 'school', 'global']) {
        const { store } = setup(mode);
        assert.equal((await store.conflicts([candidate])).length, mode === 'global' ? 1 : 0);
        assert.equal((await store.conflicts([{ ...candidate, school: '大学' }])).length, mode === 'off' ? 0 : 1);
        assert.equal((await store.conflicts([{ ...candidate, uid: 2, school: '大学' }])).length, 0);
        assert.equal((await store.conflicts([{ ...candidate }, { ...candidate }])).length, mode === 'off' ? 0 : 2);
        assert.equal(studentKey(mode, {}), null);
    }
});

test('number reservation prevents simultaneous writes and releases on failure', async () => {
    const { store } = setup();
    const values = [{ studentId: '004', school: '大学' }];
    await assert.rejects(store.withNumbers(values, async () => {
        await assert.rejects(store.withNumbers(values, () => 'bad'), /being updated/);
        throw new Error('rollback');
    }), /rollback/);
    assert.equal(await store.withNumbers(values, () => 'ok'), 'ok');
});

test('an expired reservation can be reclaimed before MongoDB sweeps it', async () => {
    const { ctx, store } = setup();
    const leases = ctx.db.collection('registration.profile.lease');
    await leases.insertOne({ _id: 2, owner: 'old-worker', expireAt: new Date(Date.now() - 1000) });
    await leases.insertOne({ _id: 4, owner: 'live-worker', expireAt: new Date(Date.now() + 60_000) });
    await assert.rejects(store.exclusive([2, 4], () => 'unexpected'), /being updated/);
    assert.equal((await leases.findOne({ _id: 4 })).owner, 'live-worker');
    assert.equal(await store.exclusive([2], () => 'saved'), 'saved');
    assert.equal(await leases.findOne({ _id: 2 }), null);
});

test('reservation cleanup failures leave the result and primary errors intact', async (t) => {
    const { ctx, store } = setup();
    const leases = ctx.db.collection('registration.profile.lease');
    const deleteMany = leases.deleteMany;
    t.mock.method(console, 'warn', () => {});
    t.mock.method(leases, 'deleteMany', async (query) => {
        if (query.owner) throw new Error('cleanup unavailable');
        return deleteMany(query);
    });
    assert.equal(await store.exclusive([2], () => 'saved'), 'saved');
    await assert.rejects(store.exclusive([4], async () => { throw new Error('primary error'); }), /primary error/);
    assert.equal(console.warn.mock.callCount(), 2);
});

test('a new conflict after preview blocks the write', async () => {
    const { store, admin } = setup();
    admin.request.body = { mode: 'replace', input: '4,,,大学,005' };
    admin.request.body.token = (await preview(store, admin)).token;
    hydro.__users.set(7, { _id: 7, studentId: '005', school: '大学' });
    await assert.rejects(confirm(store, admin), /already in use/);
    assert.equal(hydro.__users.get(4).studentId, '001');
});

test('an optional sixth column fills only major and preserves five-column updates', async () => {
    const { admin, store } = setup();
    assert.match(parseRows('2,,,,,无效代码', translate).errors[0], /专业/);
    assert.match(parseRows('2,,,,,其他,2025,extra', translate).errors[0], /列/);
    admin.request.body = { input: '2,,,,,080901\n4,,,,,未分专业' };
    const plan = await preview(store, admin);
    assert.deepEqual(plan.rows[0].diff, [{ field: 'major', before: null, after: '计算机科学与技术' }]);
    assert.match(render('hcb_registration/manage_registration_profiles.html', plan, { translate }), /计算机科学与技术/);
    admin.request.body = { token: plan.token };
    assert.deepEqual(await confirm(store, admin), { saved: [2, 4], failed: [] });
    admin.request.query = { q: '计算机' };
    assert.deepEqual((await listProfiles(store, admin)).rows.map((r) => r.uid), [2]);
    admin.request.query = { q: '０８０９０１' };
    assert.deepEqual((await listProfiles(store, admin)).rows.map((r) => r.uid), [2]);
    admin.request.query = { filter: 'major' };
    assert.equal((await listProfiles(store, admin)).total, 0);
    admin.request.body = { input: '2,姓名,女,大学,002', mode: 'replace' };
    const second = await preview(store, admin);
    assert.equal(second.rows[0].after.major, '计算机科学与技术');
    admin.request.body = { token: second.token };
    await confirm(store, admin);
    assert.equal((await store.load('system', [2])).get(2).percent, 83);
});

test('major changes are locked, audited, and invalidate pending previews', async () => {
    const { store, admin } = setup();
    const h = handlerBase(admin.ctx, { user: hydro.__users.get(2) });
    Object.assign(h.args, { category: 'account', major: '软件工程' });
    hydro.__users.get(2).major = '其他';
    await store.setLock(admin, 2, true);
    await assert.rejects(store.saveSettings(h, () => 'wrong'), /locked/);
    await store.setLock(admin, 2, false);
    admin.request.body = { input: '2,,,,,计科', mode: 'replace' };
    const { token } = await preview(store, admin);
    await store.saveSettings(h, () => hydro.UserModel.setById(2, { major: h.args.major }));
    admin.request.body = { token };
    await assert.rejects(confirm(store, admin), /profile changed/);
    const audit = (await store.audit.find({ uid: 2 }).toArray()).at(-1);
    assert.deepEqual(audit.diff, [{ field: 'major', before: '其他', after: '软件工程' }]);
});
