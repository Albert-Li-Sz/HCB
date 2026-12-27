const test = require('node:test');
const assert = require('node:assert/strict');
const Zip = require('adm-zip');
const { text } = require('node:stream/consumers');
const hydro = require('hydrooj');
const { apply } = require('../lib/registration');
const { aliases, normalizeMajor } = require('../lib/registration/majors');
const { normalizeYear } = require('../lib/registration/enrollment');
const { normalizeFields, checkSettings } = require('../lib/registration/profile');
const { createProfiles } = require('../lib/registration/profile-store');
const { listProfiles, parseRows, preview, confirm } = require('../lib/registration/profile-manage');
const { submitProfile, decideRequest } = require('../lib/registration/profile-requests');
const { handlerBase, locale, makeCtx, render } = require('./helpers');

const ADMIN = 'manage_registration_profiles', MINE = 'registration_profile_mine';
const zh = locale('zh');
const translate = (s) => zh[s] || s;
const users = hydro.__users;

function setup(profileCompletion) {
    users.clear();
    const user = { _id: 2, uname: 'alex', school: '东南大学', studentId: '002', displayName: '甲', gender: 0 };
    users.set(2, user);
    const ctx = makeCtx();
    apply(ctx, { studentIdUniqueness: 'school', profileCompletion });
    const store = createProfiles(ctx, 'school');
    const actor = (route, who) => Object.assign(new (ctx.routes.get(route))(), handlerBase(ctx, { user: who, translate }));
    const self = actor(MINE, user);
    const admin = actor(ADMIN, { _id: 8 });
    return { ctx, user, store, self, admin };
}

async function pending() {
    const state = setup();
    const { self, user, store, admin } = state;
    user.major = '软件工程';
    await store.setLock(admin, 2, true);
    self.request.body = { uid: 9, reason: '转专业 <说明>', major: '计科', studentId: '009', priv: -1 };
    await self.postRequest();
    const item = await store.requests.findOne({ uid: 2 });
    admin.request.body = { requestId: item._id, decision: 'approved', major: '其他' };
    return { ...state, item };
}

test('short names never replace official names, codes or distinct disciplines', () => {
    const records = require('../lib/registration/data/majors.json');
    const official = new Set(records.map(([, name]) => name));
    for (const [name, short] of Object.entries(aliases)) {
        assert.ok(official.has(name));
        for (const alias of short) {
            assert.ok(!official.has(alias));
            assert.equal(normalizeMajor(alias.toLowerCase()), name);
        }
    }
    assert.equal(normalizeMajor('数据科学'), '数据科学');
    assert.equal(normalizeMajor('汉语言'), '汉语言');
    assert.equal(normalizeMajor('大数据'), '数据科学与大数据技术');
});

test('enrollment year is private, canonical, and shared by import, UID fill and settings', () => {
    setup();
    const s = hydro.SettingModel.ACCOUNT_SETTINGS.find((field) => field.key === 'enrollmentYear');
    assert.equal(s.flag, hydro.SettingModel.FLAG_PRIVATE);
    const limit = new Date().getFullYear() + 1;
    assert.equal(s.range[1][0], String(limit));
    for (const year of [2024, '２０２４级', ' 2024 ']) {
        assert.equal(normalizeYear(year), '2024');
        assert.equal(normalizeFields({ enrollmentYear: year }).enrollmentYear, '2024');
    }
    for (const bad of ['20240', ['2023'], '202u', '24', 1949, limit + 1]) {
        assert.equal(normalizeYear(bad), '');
        assert.throws(() => normalizeFields({ enrollmentYear: bad }), /enrollment/);
    }
    const result = parseRows('2,,,,,AI,2025级', translate);
    assert.deepEqual(result.records[0].values, { major: '人工智能', enrollmentYear: '2025' });
    assert.throws(() => checkSettings({ category: 'preference', enrollmentYear: '' }, { enrollmentYear: '2024' }), /year/);
    const args = { category: 'account', booleanKeys: { enrollmentYear: true }, enrollmentYear: '2024级' };
    checkSettings(args, {});
    assert.deepEqual(Object.keys(args.booleanKeys), []);
    assert.equal(args.enrollmentYear, '2024');
});

test('profile only is the default, missing fields can be supplied once even under the old lock', async () => {
    const { self, user, store, admin, ctx } = setup();
    assert.equal(ctx.listeners.has('auth/login'), false);
    assert.equal(ctx.listeners.has('handler/before'), false);
    await store.setLock(admin, 2, true);
    await self.get();
    assert.deepEqual(self.response.body.fields, ['major', 'enrollmentYear']);
    assert.equal(self.response.body.profile.percent, 67);
    const page = render(self.response.template, self.response.body, { translate });
    assert.match(page, /保存补填资料/);
    self.request.body = { school: '新学校', major: '计科' };
    await assert.rejects(self.postComplete(), /locked/);
    assert.equal(user.major, undefined);
    self.request.body = { major: '软工', enrollmentYear: '2025级', uid: 100 };
    await self.postComplete();
    assert.equal(user.major, '软件工程');
    assert.equal(user.enrollmentYear, '2025');
    assert.equal(users.has(100), false);
    await self.get();
    assert.equal(self.response.body.profile.percent, 100);
    assert.equal(self.response.body.profile.locked, true);
    self.request.body = { major: '其他' };
    await assert.rejects(self.postComplete(), /locked/);
    assert.equal((await store.audit.findOne({ action: 'Completed profile' })).diff.length, 2);
});

test('native settings cannot mix first fill with changes to locked fields or overwrite a previous fill', async () => {
    const { user, store, self, admin } = setup();
    await store.setLock(admin, 2, true);
    self.args = { domainId: 'system', category: 'account', major: '计算机科学与技术', enrollmentYear: '2024', studentId: 'new' };
    const submit = () => hydro.UserModel.setById(2, { major: self.args.major, enrollmentYear: self.args.enrollmentYear });
    await assert.rejects(store.saveSettings(self, submit), /locked/);
    delete self.args.studentId;
    await store.saveSettings(self, submit);
    assert.equal(user.major, '计算机科学与技术');
    self.args.enrollmentYear = '2026';
    await assert.rejects(store.saveSettings(self, submit), /locked/);
    const p = (await store.load('system', [2])).get(2);
    assert.equal(p.enrollmentYear, '2024');
    assert.equal(p.locked, true);
});

test('prior six-column batch previews cannot overwrite the new year', async () => {
    const { admin, user, store } = setup();
    admin.request.body = { input: '2,,,,,计科' };
    const plan = await preview(store, admin);
    user.enrollmentYear = '2023';
    admin.request.body = { token: plan.token };
    await assert.rejects(confirm(store, admin), /profile changed/);
});

test('review queue escapes reasons, applies only stored changes, preserves the lock and blocks replay', async () => {
    const { admin, self, item, store, user } = await pending();
    await assert.rejects(self.postRequest(), /pending/);
    assert.equal(user.major, '软件工程');
    admin.request.query = { requests: 'pending' };
    await admin.prepare();
    await admin.get();
    const html = render(admin.response.template, admin.response.body, { translate });
    assert.match(html, /转专业 &lt;说明&gt;/);
    assert.match(html, /专业 · <del>软件工程/);
    assert.match(html, /学号 · <del>002/);
    assert.equal(admin.response.body.requests.length, 1);
    await admin.postReview();
    assert.equal(user.major, '计算机科学与技术');
    assert.equal(user.studentId, '009');
    assert.equal(user.priv, undefined);
    assert.equal((await store.load('system', [2])).get(2).locked, true);
    assert.equal((await store.requests.findOne({ _id: item._id })).decidedBy, 8);
    const audit = await store.audit.findOne({ action: 'Approved profile change' });
    assert.equal(audit.actor, 8);
    assert.equal(audit.diff.length, 2);
    await assert.rejects(admin.postReview(), /no longer pending/);
});

test('review cannot be performed by the applicant, another domain, or a non-admin', async () => {
    const { admin, self, item, store } = await pending();
    admin.args.domainId = 'different';
    await assert.rejects(admin.postReview(), /no longer pending/);
    admin.args.domainId = 'system';
    admin.user._id = 2;
    await assert.rejects(admin.postReview(), /Another administrator/);
    admin.checkPriv = () => { throw Error('denied'); };
    await assert.rejects(admin.postReview(), /denied/);
    self.request.body = { requestId: item._id };
    self.user = { _id: 9 };
    await assert.rejects(decideRequest(store, self, true), /no longer pending/);
    self.user = { _id: 2 };
    await self.postWithdraw();
    await assert.rejects(self.postWithdraw(), /no longer pending/);
    assert.equal((await store.requests.findOne({ _id: item._id })).status, 'withdrawn');
});

test('approval rechecks identity, old values and student uniqueness, rejection needs a reason', async () => {
    const { admin, self, user, store } = await pending();
    users.set(22, { _id: 22, school: user.school, studentId: '００９' });
    await assert.rejects(admin.postReview(), /already in use/);
    users.delete(22);
    user.studentId = '008';
    await assert.rejects(admin.postReview(), /Values changed/);
    assert.equal(user.major, '软件工程');
    admin.request.body.decision = 'rejected';
    await assert.rejects(admin.postReview(), /note/);
    admin.request.body.reply = '请重新核实';
    await admin.postReview();
    await self.get();
    assert.equal(self.response.body.requests[0].reply, '请重新核实');
    assert.equal(user.studentId, '008');
    await store.setLock(admin, 2, false);
    await assert.rejects(submitProfile(store, self, true), /profile changed/);
});

test('the two simultaneous reviewers cannot both decide a request', async () => {
    const { admin } = await pending();
    const results = await Promise.allSettled([admin.postReview(), admin.postReview()]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('an interrupted approval resumes remaining writes and retains one audit record', async () => {
    const { admin, self, item, store, user } = await pending();
    const displayName = { field: 'displayName', before: user.displayName, after: '新姓名' };
    await store.requests.updateOne({ _id: item._id }, { $set: { diff: [...item.diff, displayName] } });
    admin.request.body.reply = '已核对';
    const setUserInDomain = hydro.DomainModel.setUserInDomain;
    const updateOne = store.requests.updateOne;
    try {
        hydro.DomainModel.setUserInDomain = async () => { throw new Error('domain write failed'); };
        await assert.rejects(admin.postReview(), /domain write failed/);
        assert.equal(user.major, '计算机科学与技术');
        assert.equal(user.displayName, displayName.before);
        assert.equal((await store.requests.findOne({ _id: item._id })).status, 'pending');
        assert.equal(await store.audit.countDocuments({ action: 'Approved profile change' }), 0);
        await self.get();
        assert.equal(self.response.body.requests[0].approval, true);
        assert.equal(self.response.body.requests[0].reply, undefined);
        self.request.body = { requestId: item._id };
        await assert.rejects(self.postWithdraw(), /Approval has already started/);
        admin.request.query = { requests: 'pending' };
        await admin.prepare();
        await admin.get();
        assert.equal(admin.response.body.requests[0].problem, '');
        assert.match(render(admin.response.template, admin.response.body, { translate }), /先前的审批未完成/);
        hydro.DomainModel.setUserInDomain = setUserInDomain;
        store.requests.updateOne = async (query, update) => {
            if (update.$set.status === 'approved') throw new Error('request status write failed');
            return updateOne(query, update);
        };
        await assert.rejects(decideRequest(store, admin), /request status write failed/);
        assert.equal(user.displayName, displayName.after);
        assert.equal(await store.audit.countDocuments({ action: 'Approved profile change' }), 1);
        assert.equal((await store.requests.findOne({ _id: item._id })).status, 'pending');
    } finally {
        hydro.DomainModel.setUserInDomain = setUserInDomain;
        store.requests.updateOne = updateOne;
    }
    admin.user._id = 10;
    user.major = '其他';
    admin.request.body.decision = 'rejected';
    admin.request.body.reply = '无法驳回';
    await assert.rejects(admin.postReview(), /Finish the approval/);
    admin.request.body.decision = 'approved';
    admin.request.body.reply = '重试';
    await admin.postReview();
    const reviewed = await store.requests.findOne({ _id: item._id });
    assert.equal(reviewed.status, 'approved');
    assert.equal(reviewed.decidedBy, 8);
    assert.equal(reviewed.reply, '已核对');
    assert.equal(user.major, '其他');
    assert.equal(await store.audit.countDocuments({ action: 'Approved profile change' }), 1);
    assert.equal((await store.audit.findOne({ action: 'Approved profile change' })).diff.length, 3);
});

test('an interrupted approval cannot overwrite intervening edits to its requested fields', async () => {
    const { admin, item, store, user } = await pending();
    const insertOne = store.audit.insertOne;
    try {
        store.audit.insertOne = async () => { throw new Error('audit unavailable'); };
        await assert.rejects(decideRequest(store, admin), /audit unavailable/);
    } finally {
        store.audit.insertOne = insertOne;
    }
    user.major = '其他';
    await assert.rejects(admin.postReview(), /Values changed/);
    assert.equal(user.major, '其他');
    assert.equal((await store.requests.findOne({ _id: item._id })).status, 'pending');
});

test('all filtered pages export without OAuth, preserve text IDs, and never evaluate formulas', async () => {
    const { store, admin } = setup();
    users.clear();
    for (let id = 2; id < 58; id++) {
        users.set(id, {
            _id: id, uname: id === 2 ? '=SUM(1)' : 'u' + id, gender: 0, school: '东南大学',
            displayName: '甲<&', major: '计算机科学与技术', enrollmentYear: '2025', studentId: String(id).padStart(5, '0'),
        });
    }
    await store.setLock(admin, 6, true);
    users.get(7).major = '软件工程';
    users.get(8).gender = 1;
    users.get(9).enrollmentYear = '2024';
    users.get(10).school = '东南大学成贤学院';
    const filters = { filter: 'complete', verified: 'no', gender: '0', enrollmentYear: '2025级', major: '计科', school: '东南大学' };
    admin.request.query = filters;
    const list = await listProfiles(store, admin);
    assert.equal(list.total, 51);
    assert.equal(list.rows.length, 50);
    assert.match(list.nextUrl, /verified=no/);
    assert.match(list.xlsxUrl, /format=xlsx/);
    admin.request.query = { ...filters, page: '2', format: 'csv' };
    await admin.prepare();
    await admin.get();
    const csv = await text(admin.response.body);
    assert.equal(csv.trimEnd().split('\r\n').length, 52);
    assert.ok(csv.includes(`"'=SUM(1)"`));
    assert.ok(csv.includes('00057'));
    admin.request.query.format = 'xlsx';
    await admin.get();
    const sheet = new Zip(admin.response.body).readAsText('xl/worksheets/sheet1.xml');
    assert.equal((sheet.match(/<row /g) || []).length, 52);
    assert.ok(sheet.includes('00002') && sheet.includes('00057') && sheet.includes('甲&lt;&amp;'));
    assert.ok(sheet.includes('=SUM(1)') && !sheet.includes('<f>'));
    assert.equal(admin.response.headers['Cache-Control'], 'no-store');
    admin.checkPriv = () => { throw Error('no access'); };
    await assert.rejects(admin.get(), /no access/);
});

test('optional reminders respect completed logins and preserve only a local destination', async () => {
    const { self, ctx, user } = setup('remind');
    assert.equal(ctx.listeners.has('handler/before'), false);
    self.session.uid = user._id;
    self.response.redirect = '/contest?q=a';
    await ctx.serial('handler/after/UserLogin#post', self);
    assert.equal(self.response.redirect, '/contest?q=a');
    for (const event of ['UserLogin#post', 'UserWebauthn#post', 'OauthCallback#get']) {
        self.response.redirect = '/contest?q=a';
        await ctx.serial('auth/login', self, user);
        await ctx.serial('handler/after/' + event, self);
        assert.equal(self.response.redirect, '/register-profile');
        await self.get();
        assert.equal(self.response.body.next, '/contest?q=a');
        await self.postContinue();
        assert.equal(self.response.redirect, '/contest?q=a');
        assert.equal(self.session.registrationNext, null);
    }
    self.response.redirect = '//elsewhere.example/';
    await ctx.serial('handler/after/UserLogin#post', self);
    await self.postContinue();
    assert.equal(self.response.redirect, '/');
    self.response.redirect = '/contest';
    Object.assign(user, { enrollmentYear: '2020', major: '其他' });
    await ctx.serial('handler/after/UserLogin#post', self);
    assert.equal(self.response.redirect, '/contest');
});

test('required mode leaves API, POST, login, settings and personal pages alone', async () => {
    const { ctx, self, user } = setup('required');
    user.hasPriv = () => false;
    const page = handlerBase(ctx, { user, session: self.session });
    page.context = { search: '?page=2' };
    page.request.headers = { accept: 'text/html' };
    const visit = (path) => {
        page.request.path = path;
        return ctx.serial('handler/before', page);
    };
    for (const path of ['/register-profile', '/home/settings/account', '/user/sudo', '/login', '/logout', '/oauth/cpoauth/callback']) {
        assert.equal(await visit(path), undefined);
    }
    page.request.method = 'post';
    assert.equal(await visit('/problem'), undefined);
    page.request.method = 'get';
    page.request.json = true;
    assert.equal(await visit('/contest'), undefined);
    page.request.json = false;
    for (const query of [{ noTemplate: '1' }, { pjax: '1' }]) {
        page.request.query = query;
        assert.equal(await visit('/contest'), undefined);
    }
    page.request.query = {};
    assert.equal(await visit('/contest'), 'after');
    assert.equal(page.response.redirect, '/register-profile');
    await assert.rejects(self.postContinue(), /Complete your profile/);
    self.request.body = { enrollmentYear: '2024', major: '未分专业' };
    await self.postComplete();
    assert.equal(self.response.redirect, '/contest?page=2');
    assert.equal(await visit('/contest'), undefined);
});

test('required mode exempts system administrators from the login reminder and continue gate', async () => {
    const { ctx, self, user } = setup('required');
    user.hasPriv = (priv) => priv === hydro.PRIV.PRIV_EDIT_SYSTEM;
    self.session.uid = user._id;
    self.response.redirect = '/contest';
    await ctx.serial('auth/login', self, user);
    await ctx.serial('handler/after/UserLogin#post', self);
    assert.equal(self.response.redirect, '/contest');
    await self.get();
    assert.equal(self.response.body.required, false);
    await self.postContinue();
    assert.equal(self.response.redirect, '/');
});

test('staff-provisioned contest accounts skip reminder and completion gates only in their own domain', async () => {
    for (const mode of ['remind', 'required']) {
        const { ctx, self, user } = setup(mode);
        user.hasPriv = () => false;
        const page = handlerBase(ctx, { user, session: self.session });
        page.request.headers = { accept: 'text/html' };
        page.request.path = '/contest';
        page.context = {};
        self.session.uid = user._id;
        const login = async () => {
            self.response.redirect = '/contest';
            await ctx.serial('auth/login', self, user);
            await ctx.serial('handler/after/UserLogin#post', self);
            return self.response.redirect;
        };
        user._udoc = { contestMode: 'system' };
        assert.equal(await login(), '/contest');
        assert.equal(await ctx.serial('handler/before', page), undefined);
        user._udoc.contestMode = 'other';
        user.mail = 'hcb-lab.' + 'a'.repeat(36) + '@contest.invalid';
        assert.equal(await login(), '/register-profile');
        const claims = ctx.db.collection('hcb.lab.account-claims');
        const item = { _id: 'system/abc/alex', domain: 'system', tid: 'abc', uid: 2, mail: user.mail, joined: false };
        await claims.insertOne(item);
        assert.equal(await login(), '/register-profile');
        await claims.updateOne({ _id: item._id }, { $set: { joined: true } });
        assert.equal(await login(), '/contest');
        assert.equal(await ctx.serial('handler/before', page), undefined);
        await self.get();
        assert.equal(self.response.body.required, false);
        await self.postContinue();
        user.uname = 'another';
        assert.equal(await login(), '/register-profile');
    }
});

test('a failed completion lookup keeps a successful sign-in redirect', async (t) => {
    const { ctx, self, user } = setup('remind');
    t.mock.method(ctx.db.collection('registration.profile.lock'), 'find', () => { throw new Error('database unavailable'); });
    const warn = t.mock.method(console, 'warn', () => {});
    self.session.uid = user._id;
    self.response.redirect = '/contest';
    await ctx.serial('auth/login', self, user);
    await ctx.serial('handler/after/UserLogin#post', self);
    assert.equal(self.response.redirect, '/contest');
    assert.equal(warn.mock.callCount(), 1);
});

test('UID preview and history render field names and normalized values beside every change', async () => {
    const { admin } = setup();
    admin.request.body = { input: '2,,女,,,软工,2026级', mode: 'replace' };
    await admin.prepare();
    await admin.postPreview();
    function checkLabels() {
        const html = render(admin.response.template, admin.response.body, { translate });
        assert.match(html, /性别 · <del>男<\/del> → <strong>女/);
        assert.match(html, /专业 · <del>—<\/del> → <strong>软件工程/);
        assert.match(html, /年级（入学年份） · <del>—<\/del> → <strong>2026级/);
    }
    checkLabels();
    admin.request.body = { token: admin.response.body.token };
    await admin.postConfirm();
    admin.request.query = { history: '2' };
    await admin.get();
    checkLabels();
});

test('unlocked legacy profiles can supply all six missing values without creating a review', async () => {
    const { user, self, store } = setup();
    for (const key of ['displayName', 'school', 'studentId', 'gender']) delete user[key];
    await self.get();
    assert.equal(self.response.body.fields.length, 6);
    self.request.body = {
        displayName: '李同学', school: '南京大学', studentId: '00071', gender: '0',
        major: '未分专业', enrollmentYear: '2025',
    };
    await self.postComplete();
    await self.get();
    assert.equal(self.response.body.profile.percent, 100);
    assert.equal(self.response.body.profile.displayName, '李同学');
    assert.equal(self.response.body.profile.gender, 0);
    assert.equal(await store.requests.countDocuments({}), 0);
    self.request.body.major = '其他';
    await assert.rejects(self.postComplete(), /profile changed/);
});

test('form pages preserve the browser origin for Hydro 5.1.5 without sharing referrers with other sites', async () => {
    const ctx = makeCtx();
    apply(ctx, { cpoauth: { enabled: true, clientId: 'test', clientSecret: 'fixture', syncCompetitiveData: true } });
    for (const route of [MINE, ADMIN, 'manage_cpoauth']) {
        const h = Object.assign(new (ctx.routes.get(route))(), handlerBase(ctx));
        await h.prepare();
        assert.equal(h.response.headers['Cache-Control'], 'no-store');
        assert.equal(h.response.headers['Referrer-Policy'], 'same-origin');
    }
    const h = Object.assign(new (ctx.routes.get('registration_profile_schools'))(), handlerBase(ctx));
    let checked;
    h.checkPriv = (...privs) => { checked = privs; };
    h.request.query.q = '北大';
    await h.get();
    assert.deepEqual(checked, [hydro.PRIV.PRIV_REGISTER_USER, hydro.PRIV.PRIV_USER_PROFILE]);
    assert.equal(h.response.body.schools[0].name, '北京大学');
    h.checkPriv = () => { throw Error('denied'); };
    await assert.rejects(h.get(), /denied/);
});

test('a locked user can save one missing field at a time and cannot change it during the second fill', async () => {
    const { admin, store, user, self } = setup();
    await store.setLock(admin, 2, true);
    await self.get();
    const html = render(self.response.template, self.response.body, { translate });
    assert.match(html, /可以分次保存/);
    assert.doesNotMatch(html, /<select[^>]+required/);
    self.request.body = { major: '软工', enrollmentYear: '' };
    await self.postComplete();
    await self.get();
    assert.equal(self.response.body.profile.percent, 83);
    assert.deepEqual(self.response.body.fields, ['enrollmentYear']);
    assert.ok(!self.response.body.majorOptions);
    self.request.body = { major: 'AI', enrollmentYear: '2024' };
    await assert.rejects(self.postComplete(), /locked/);
    assert.equal(user.enrollmentYear, undefined);
    self.request.body = { enrollmentYear: '2024' };
    await self.postComplete();
    await self.get();
    assert.equal(self.response.body.profile.percent, 100);
    assert.equal(self.response.body.profile.locked, true);
    assert.equal(user.major, '软件工程');
});

test('validation returns only allowed fields to the form, including zero gender and escaped notes', async () => {
    const { admin, store, self, user } = setup();
    delete user.school;
    delete user.studentId;
    delete user.gender;
    self.request.method = 'post';
    self.request.body = {
        displayName: 'hidden', gender: '0', major: 'CS', enrollmentYear: '２０２５级', school: '北京大学',
        studentId: '-bad', password: 'private', reason: 'not a request',
    };
    await self.postComplete();
    assert.equal(self.response.status, 400);
    assert.deepEqual(self.response.body.values, {
        gender: 0, major: '计算机科学与技术', enrollmentYear: '2025', school: '北京大学', studentId: '-bad',
    });
    const html = render(self.response.template, self.response.body, { translate });
    assert.match(html, /role="alert"[^>]*>请输入有效学号/);
    assert.match(html, /value="0" selected/);
    assert.match(html, /value="北京大学"/);
    assert.match(html, /value="计算机科学与技术" selected/);
    assert.match(html, /value="2025" selected/);
    assert.equal(user.major, undefined);
    await store.setLock(admin, 2, true);
    self.request.body = { reason: '备注</textarea><b>测试', studentId: '-bad', major: '计科', actor: 8 };
    await self.postRequest();
    const retry = render(self.response.template, self.response.body, { translate });
    assert.match(retry, /备注&lt;\/textarea&gt;&lt;b&gt;测试/);
    assert.equal(self.response.body.values.major, undefined);
    assert.equal(self.response.body.values.actor, undefined);
    assert.equal(await store.requests.countDocuments({}), 0);
    self.request.json = true;
    await assert.rejects(self.postRequest(), /student number/);
});

test('the displayed form sends its current filters for either export, even after a zero-result search', async () => {
    const { admin } = setup();
    admin.request.query = { q: 'missing' };
    await admin.prepare();
    await admin.get();
    assert.equal(admin.response.body.total, 0);
    const html = render(admin.response.template, admin.response.body, { translate });
    const form = html.match(/<form method="get">[\s\S]+?<\/form>/)[0];
    for (const name of ['major', 'pending', 'enrollmentYear', 'school', 'gender', 'verified', 'filter', 'q']) {
        assert.ok(form.includes('name="' + name + '"'));
    }
    for (const format of ['csv', 'xlsx']) assert.ok(form.includes('name="format" value="' + format + '"'));
    assert.doesNotMatch(form, /href="[^"]*format=/);
});

test('review filters match literal names, precise UIDs and actual fields only in the current domain', async () => {
    const { admin, store, item } = await pending();
    await store.requests.insertOne({ ...item, _id: 'elsewhere', domainId: 'other' });
    await admin.prepare();
    const count = async (applicant, field = 'major') => {
        admin.request.query = { requests: 'pending', applicant, field };
        await admin.get();
        return admin.response.body.total;
    };
    assert.equal(await count('.*'), 0);
    assert.equal(await count('ＡLe'), 1);
    assert.equal(await count('２', 'studentId'), 1);
    assert.equal(await count('2', 'school'), 0);
    assert.equal(await count('22'), 0);
    await store.requests.insertOne({ ...item, _id: 'number-user', uname: '22', uid: 19 });
    assert.equal(await count('22'), 1);
    await store.requests.insertOne({ ...item, _id: 'number-uid', uname: 'other', uid: 22 });
    assert.equal(await count('22'), 2);
    assert.equal(await count('uid:22'), 1);
    assert.equal(admin.response.body.requests[0].uid, 22);
    assert.equal(await count('Ａle'), 1);
    const html = render(admin.response.template, admin.response.body, { translate });
    assert.match(html, /name="applicant"[^>]+value="Ale"/);
    assert.match(html, /value="major" selected/);
    assert.match(html, /value="approved"/);
    admin.user = { _id: item.uid };
    await admin.get();
    const own = render(admin.response.template, admin.response.body, { translate });
    assert.match(own, /不能审核自己的申请/);
    assert.doesNotMatch(own, /name="decision"/);
    await assert.rejects(admin.postReview(), /Another administrator/);
});

test('legacy exact filters remain selected for resubmission and download', async () => {
    const { admin, user } = setup();
    Object.assign(user, { major: '历史专业', enrollmentYear: '1949' });
    await admin.prepare();
    admin.request.query = { major: user.major, enrollmentYear: user.enrollmentYear };
    await admin.get();
    assert.equal(admin.response.body.total, 1);
    const html = render(admin.response.template, admin.response.body, { translate });
    assert.match(html, /value="历史专业" selected/);
    assert.match(html, /value="1949" selected/);
});

test('a changed profile cannot be approved and retains its review filters and escaped reply on retry', async () => {
    const { admin, item, user, store } = await pending();
    admin.request.query = { requests: 'pending', applicant: '２', field: 'major', page: '3' };
    await admin.prepare();
    await admin.get();
    assert.equal(admin.response.body.requests[0].problem, '');
    user.major = '其他';
    admin.request.method = 'post';
    admin.request.body.reply = '请核实</textarea><b>';
    await admin.postReview();
    assert.equal(admin.response.status, 400);
    assert.match(admin.response.body.reviewError, /Values changed/);
    const stale = render(admin.response.template, admin.response.body, { translate });
    assert.match(stale, /请核实&lt;\/textarea&gt;&lt;b&gt;/);
    assert.doesNotMatch(stale, /name="decision" value="approved"/);
    assert.match(stale, /name="decision" value="rejected"/);
    assert.equal((await store.requests.findOne({ _id: item._id })).status, 'pending');
    await store.setLock(admin, 2, false);
    await admin.get();
    assert.match(admin.response.body.requests[0].problem, /unlocked/);
    user.uname = 'renamed';
    await admin.get();
    assert.match(admin.response.body.requests[0].problem, /account has changed/);
    admin.request.body.decision = 'rejected';
    await admin.postReview();
    const query = Object.fromEntries(new URL(admin.response.redirect, 'http://localhost').searchParams);
    assert.deepEqual(query, { requests: 'pending', applicant: '2', field: 'major', page: '3' });
    assert.equal((await store.requests.findOne({ _id: item._id })).status, 'rejected');
    assert.equal(user.major, '其他');
});

test('pending badges, clamped pages, school duplicates and streamed exports agree across batches', async () => {
    const { store, admin, user, item } = await pending();
    user.enrollmentYear = '2025';
    for (let id = 3; id <= 254; id++) {
        users.set(id, {
            _id: id, uname: 'u' + id, school: user.school, enrollmentYear: '2025',
            studentId: id === 254 ? '００２' : String(id),
        });
    }
    await store.requests.insertOne({ ...item, _id: 'elsewhere', domainId: 'other', uid: 254 });
    admin.request.query = { pending: 'no', q: '２０２５级', page: '999' };
    const last = await listProfiles(store, admin);
    assert.equal(last.total, 252);
    assert.equal(last.page, 6);
    assert.deepEqual(last.rows.map((r) => r.uid), [253, 254]);
    assert.equal(last.summary.all, 253);
    assert.equal(last.summary.duplicates, 2);
    assert.ok(last.rows[1].duplicate && !last.rows[1].hasPending);
    assert.match(last.previousUrl, /pending=no/);
    assert.equal(last.nextUrl, null);
    admin.request.query = { pending: 'yes', filter: 'duplicates' };
    const waiting = await listProfiles(store, admin);
    assert.equal(waiting.pendingCount, 1);
    assert.equal(waiting.total, 1);
    assert.ok(waiting.rows[0].hasPending);
    assert.equal(waiting.rows[0].uid, 2);
    await admin.prepare();
    admin.request.query.format = 'csv';
    await admin.get();
    const csv = await text(admin.response.body);
    assert.equal(csv.trimEnd().split('\r\n').length, 2);
    assert.match(csv, /alex/);
    assert.doesNotMatch(csv, /u254/);
});
