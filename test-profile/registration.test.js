const assert = require('node:assert/strict');
const test = require('node:test');
const hydro = require('hydrooj');
const plugin = require('../lib/registration');
const { handlerBase, locale, makeCtx, render } = require('./helpers');

const ctx = makeCtx();
plugin.apply(ctx, {});

function registrationHandler(body, tdoc = { mail: 'a@example.com', identity: { provider: 'mail' }, set: { school: 'stale' } }) {
    const handler = handlerBase(ctx, {
        request: { method: 'post', json: false, body },
        tdoc,
        ctx: { oauth: { providers: { mail: { lockUsername: false } } } },
        async post() {
            await hydro.UserModel.coll.insertOne({ _id: 100 + hydro.__inserted.length, mail: this.tdoc.mail, uname: body.uname });
        },
        async onerror(error) {
            this.response.template = 'error.html';
            this.response.body = { error: { message: error.msg(), params: error.params } };
        },
    });
    return handler;
}

// Mirrors Hydro's order: before hook, post, then the error hook and onerror on failure.
async function submit(handler) {
    try {
        await ctx.serial('handler/before/UserRegisterWithCode#post', handler);
        await handler.post();
    } catch (error) {
        await ctx.serial('handler/error/UserRegisterWithCode', handler, error);
        await handler.onerror(error);
    }
}

test('a valid sign-up stores gender, school, major and student number', async () => {
    const handler = registrationHandler({
        uname: 'u1', displayName: '张三', registrationGender: 'male',
        registrationSchoolName: '  ＮＵＩＳＴ　南京  信息工程大学 ', registrationStudentNumber: '００12-3', registrationMajor: '０８０９０１', registrationEnrollmentYear: '２０２５级',
    });
    await submit(handler);
    const doc = hydro.__inserted.at(-1);
    assert.equal(doc.gender, 0);
    assert.equal(doc.school, 'NUIST 南京 信息工程大学');
    assert.equal(doc.studentId, '0012-3');
    assert.equal(doc.enrollmentYear, '2025');
    assert.equal(doc.major, '计算机科学与技术');
    assert.equal(handler.tdoc.setInDomain.displayName, '张三');
    assert.equal(handler.tdoc.set.school, undefined, 'stale OAuth fields are dropped');
});

test('legacy school picker values are accepted alongside a major', async () => {
    for (const [body, school] of [
        [{ registrationSchool: 'cn-4111010001' }, '北京大学'],
        [{ registrationSchool: 'other', registrationOtherSchool: ' 南京  大学 ' }, '南京 大学'],
    ]) {
        const handler = registrationHandler({
            uname: 'legacy', displayName: '李明', registrationGender: 'female',
            registrationStudentNumber: '1', registrationMajor: '未分专业', registrationEnrollmentYear: '2025', ...body,
        });
        await submit(handler);
        assert.equal(hydro.__inserted.at(-1).school, school);
    }
});

test('a missing gender is reported with the sign-up form', async () => {
    const handler = registrationHandler({
        uname: 'nogender', displayName: '李明', registrationSchoolName: '南京大学', registrationStudentNumber: '1',
    });
    await submit(handler);
    assert.equal(handler.response.template, 'hcb_registration/registration_profile.html');
    assert.equal(handler.response.body.profileError.message, 'Select your gender.');
});

test('the school search route serves the public sign-up form', async () => {
    const Schools = ctx.routes.get('registration_profile_schools');
    for (const [q, expected] of [['北大', '北京大学'], ['', undefined]]) {
        const handler = handlerBase(ctx);
        handler.request.query = { q };
        await Object.assign(new Schools(), handler).get();
        assert.equal(handler.response.body.schools[0]?.name, expected);
    }
});

test('a rejected form is shown again with the message and the entered values', async () => {
    const handler = registrationHandler({
        uname: 'u2', password: 'secret123', verifyPassword: 'secret123', displayName: '李<四>',
        registrationGender: 'female', registrationSchoolName: '南京大学', registrationStudentNumber: '-bad', registrationMajor: '软件工程',
        registrationEnrollmentYear: '２０２５级',
    });
    await submit(handler);
    assert.equal(handler.response.template, 'hcb_registration/registration_profile.html');
    assert.equal(handler.response.body.profileError.message, 'Enter a valid student number.');
    assert.equal(handler.response.body.values.password, undefined);
    assert.equal(handler.response.headers['Cache-Control'], 'no-store');

    const html = render('hcb_registration/registration_profile.html', handler.response.body);
    assert.ok(html.includes('href="/hcb-registration-profile/form.css?v=test"'));
    assert.ok(html.includes('src="/hcb-registration-profile/form.js?v=test"'));
    assert.match(html, /role="alert"[^>]*>\s*Enter a valid student number\./);
    assert.match(html, /name="uname" value="u2"/);
    assert.match(html, /value="李&lt;四&gt;"/, 'values are escaped');
    assert.match(html, /<option value="female" selected>/);
    assert.match(html, /value="南京大学"\s+required/);
    assert.match(html, /<option value="软件工程" selected>软件工程 · 080902<\/option>/);
    assert.match(html, /<option value="2025" selected>2025/);
    assert.doesNotMatch(html, /secret123/);
});

test('an error after the account is saved keeps Hydro\'s error page', async () => {
    const handler = registrationHandler({
        uname: 'u3', displayName: '王五', registrationGender: 'male',
        registrationSchoolName: '清华大学', registrationStudentNumber: '1', registrationMajor: '其他', registrationEnrollmentYear: '2025',
    });
    handler.post = async function post() {
        await hydro.UserModel.coll.insertOne({ _id: 999, mail: this.tdoc.mail });
        throw new hydro.BadRequestError();
    };
    await submit(handler);
    assert.equal(handler.response.template, 'error.html');
});

test('the sign-up page shows the privacy notice by default', async () => {
    const handler = handlerBase(ctx, { response: { template: 'user_register_with_code.html', body: { mail: 'a@example.com' }, addHeader() {} } });
    await ctx.serial('handler/after/UserRegisterWithCode#get', handler);
    assert.equal(handler.response.template, 'hcb_registration/registration_profile.html');
    assert.equal(handler.response.body.privacyNotice, 'registration_privacy_notice');

    const zh = locale('zh');
    const html = render('hcb_registration/registration_profile.html', handler.response.body, { translate: (s) => zh[s] || s });
    assert.match(html, /class="registration-profile__privacy"[^>]*>姓名、学校、专业、年级和学号仅用于/);
    assert.match(html, /你本人和获授权的站点、域管理员可以查看/);
    assert.match(html, /比赛管理员可查看本场资料，考点管理员只能查看本考点资料/);
    const notice = locale('en').registration_privacy_notice;
    assert.match(notice, /contest administrators/i);
    assert.match(notice, /you and authorized site and domain administrators/i);
    assert.match(notice, /venue administrators only their own venue/i);
    assert.match(html, /aria-describedby="registration-profile-privacy"/);
    assert.doesNotMatch(html, /registration-profile__error/);
    assert.match(html, /<option value="" disabled selected>/);
});

test('site and domain administrators keep existing private profile permissions without extra grants', async () => {
    const privateInfo = hydro.PERM.PERM_VIEW_USER_PRIVATE_INFO;
    for (const [priv, perm, expected, role = 'default'] of [
        [0, privateInfo | 7n, 7n],
        [0, privateInfo | 7n, privateInfo | 7n, 'root'],
        [0, 7n, 7n, 'root'],
        [hydro.PRIV.PRIV_USER_PROFILE, -1n, ~privateInfo],
        [hydro.PRIV.PRIV_EDIT_SYSTEM, privateInfo | 7n, privateInfo | 7n],
        [hydro.PRIV.PRIV_MANAGE_ALL_DOMAIN, -1n, -1n],
        [hydro.PRIV.PRIV_EDIT_SYSTEM, 7n, 7n],
    ]) {
        const user = { perm, role, hasPriv: (...privs) => privs.includes(priv), _dudoc: { perm } };
        await ctx.serial('handler/create', { context: { HydroContext: { user } } });
        assert.equal(user.perm, expected);
        assert.equal(user._dudoc.perm, perm);
    }
});

test('male icon gets a truthy HTML key without changing cached users, JSON or other genders', async () => {
    class User { serialize() { return this.gender; } }
    for (const [gender, request, expected] of [
        [0, {}, '0'], [0, { json: true }, 0], [0, { query: { noTemplate: '1' } }, 0],
        [1, {}, 1], [2, {}, 2],
    ]) {
        const udoc = Object.assign(new User(), { gender });
        const response = { template: 'user_detail.html', body: { udoc } };
        await ctx.serial('handler/after/UserDetail#get', { request, response });
        assert.equal(response.body.udoc.serialize(), expected);
        assert.equal(udoc.gender, gender);
    }
});

test('the privacy notice can be replaced or turned off', async () => {
    for (const [config, expected] of [
        [{ privacyNotice: '仅用于校内比赛。' }, '仅用于校内比赛。'],
        [{ showPrivacyNotice: false, privacyNotice: 'ignored' }, ''],
    ]) {
        const local = makeCtx();
        plugin.apply(local, config);
        const handler = handlerBase(local, { response: { template: 'user_register_with_code.html', body: {}, addHeader() {} } });
        await local.serial('handler/after/UserRegisterWithCode#get', handler);
        assert.equal(handler.response.body.privacyNotice, expected);
        const html = render('hcb_registration/registration_profile.html', handler.response.body);
        assert.equal(html.includes('registration-profile__privacy'), !!expected);
    }
});

test('user import saves gender and reports values it does not understand', async () => {
    const messages = [];
    const rows = [
        { email: 'a@x.com', gender: '男' }, { email: 'b@x.com', gender: 'Female' }, { email: 'c@x.com', gender: 0 },
        { email: 'd@x.com', gender: '1' }, { email: 'e@x.com', gender: '未知' }, { email: 'f@x.com' },
    ];
    for (const row of rows) await ctx.serial('user/import/parse', row, messages);
    assert.deepEqual(rows.map((row) => row.gender), [0, 1, 0, 1, undefined, undefined]);
    assert.deepEqual(messages, ['e@x.com: Invalid gender "未知". Use male, female, 男 or 女.']);

    const before = hydro.__setCalls.length;
    for (const [i, row] of rows.entries()) await ctx.serial('user/import/create', 500 + i, row);
    assert.deepEqual(hydro.__setCalls.slice(before).map(([uid, set]) => [uid, set]),
        [[500, { gender: 0 }], [501, { gender: 1 }], [502, { gender: 0 }], [503, { gender: 1 }]]);
});

test('legacy forms keep the selected or typed school on validation failure', async () => {
    for (const [registrationSchool, expected] of [['cn-4111010001', '北京大学'], ['other', '手填学校']]) {
        const handler = registrationHandler({ registrationSchool, registrationOtherSchool: '手填学校',
            displayName: '甲', registrationGender: 'female', registrationStudentNumber: '1 2' });
        await submit(handler);
        assert.equal(handler.response.body.values.registrationSchoolName, expected);
    }
});

test('import preflight reports every invalid row before preview or writes', async () => {
    for (const draft of [true, false]) {
        const users = ['{}', '{"gender":"女"', '{"studentId":"20 03"}', '{"gender":"X"}', '[]']
            .map((value, i) => 'a'+i+'@example.test,user'+i+',password,名,'+value).join('\n');
        const handler = handlerBase(ctx, { args: { users, draft } });
        assert.equal(await ctx.serial('handler/before/SystemUserImport#post', handler), 'after');
        assert.deepEqual(handler.response.body.users, []);
        assert.deepEqual(handler.response.body.messages.map((s) => s.slice(0, 6)), ['Line 2', 'Line 3', 'Line 4', 'Line 5']);
    }
});

test('import accepts optional fields and normalizes school, text IDs and numeric zero', async () => {
    const users = 'a@b.co,abc,secret, 甲 ,{"studentId":0,"gender":"男","group":"group"}\nb@c.co\tuser\tpwd\t乙\t{"school":"ＮＵ","studentId":"００３"}\nc@b.co,other,secret';
    const handler = handlerBase(ctx, { args: { users } });
    await ctx.serial('handler/before/SystemUserImport#post', handler);
    const lines = handler.args.users.split('\n');
    assert.match(lines[0], /"studentId":"0","gender":0,"group":"group"/);
    assert.match(lines[1], /"school":"NU","studentId":"003"/);
    assert.equal(lines[2], 'c@b.co,other,secret');
});

test('import rejects conflicting canonical identities during preview and submission', async (t) => {
    t.mock.method(hydro.UserModel, '_handleMailLower', (mail) => mail.toLowerCase().replace(/\+[^@]*@/, '@'));
    const users = [
        'A@example.test,first,password',
        'a+second@example.test,second,password',
        'b@example.test,FIRST,password',
    ].join('\n');
    for (const draft of [true, false]) {
        const handler = handlerBase(ctx, { args: { users, draft } });
        assert.equal(await ctx.serial('handler/before/SystemUserImport#post', handler), 'after');
        const messages = ['Line 2 — Same email as line 1.', 'Line 3 — Same username as line 1.'];
        assert.deepEqual(handler.response.body, { users: [], messages,
            ...(!draft && { error: { message: messages.join('\n') } }) });
        assert.equal(handler.response.headers['Cache-Control'], 'no-store');
    }
    const invalidThenValid = handlerBase(ctx, {
        args: { users: 'same@example.test,same,1\nsame@example.test,SAME,password', draft: true },
    });
    assert.equal(await ctx.serial('handler/before/SystemUserImport#post', invalidThenValid), undefined);
});

test('native import results never echo submitted account passwords', async () => {
    const handler = handlerBase(ctx);
    handler.response.body = { users: [{ username: 'new', password: 'submitted', major: '其他' }] };
    await ctx.serial('handler/after/SystemUserImport#post', handler);
    assert.deepEqual(handler.response.body.users, [{ username: 'new', major: '其他' }]);
});

test('Ghost scoreboard alone requires access to private user fields', async () => {
    const handler = handlerBase(ctx);
    const permissions = [];
    handler.checkPerm = (perm) => permissions.push(perm);
    for (const view of ['default', 'csv', 'ghost']) {
        handler.args.view = view;
        await ctx.serial('handler/before/ContestScoreboard#get', handler);
    }
    assert.deepEqual(permissions, [hydro.PERM.PERM_VIEW_USER_PRIVATE_INFO]);
});

test('import keeps NFKC punctuation and commas within profile and metadata fields', async () => {
    const users = 'li@example.test,li1,pwd,李，华,{"school":"School, West","studentId":"００４","gender":"男","group":"Class, A"}';
    const handler = handlerBase(ctx, { args: { users } });
    await ctx.serial('handler/before/SystemUserImport#post', handler);
    // Hydro tries tabs first, otherwise splits the first four commas.
    const cells = handler.args.users.split('\t');
    assert.deepEqual(cells.slice(0, 4), ['li@example.test', 'li1', 'pwd', '李,华']);
    assert.equal(cells.length, 5);
    assert.deepEqual(JSON.parse(cells[4]), { school: 'School, West', studentId: '004', gender: 0, group: 'Class, A' });
});

test('a missing or unknown major returns the full picker without creating a user', async () => {
    const n = hydro.__inserted.length;
    for (const major of [undefined, '', '不在目录的专业', ['软件工程'], '080901X']) {
        const handler = registrationHandler({
            uname: 'new', displayName: '王同学', registrationGender: 'female',
            registrationSchoolName: '南京大学', registrationStudentNumber: '123', registrationMajor: major,
        });
        await submit(handler);
        assert.equal(handler.response.body.profileError.message, 'Select a major from the list.');
        assert.equal(handler.response.body.majorOptions.length, 886);
    }
    assert.equal(hydro.__inserted.length, n);
});

test('major validation precedes native import and a valid major persists even without gender', async () => {
    for (const draft of [true, false]) {
        const users = 'a@a.co,user1,pwd,甲,{"major":"软件工程"}\nb@a.co,user2,pwd,乙,{"major":"随便填写"}';
        const h = handlerBase(ctx, { args: { users, draft } });
        assert.equal(await ctx.serial('handler/before/SystemUserImport#post', h), 'after');
        assert.deepEqual(h.response.body.users, []);
        assert.match(h.response.body.messages[0], /Line 2 .*major/);
    }
    const h = handlerBase(ctx, { args: { users: 'a@b.co,abc,pwd,甲,{"major":"080910t"}' } });
    await ctx.serial('handler/before/SystemUserImport#post', h);
    assert.match(h.args.users, /"major":"数据科学与大数据技术"/);
    await ctx.serial('user/import/create', 765, { major: '080910T' });
    assert.equal(hydro.__users.get(765).major, '数据科学与大数据技术');
});

test('enrollment year is mandatory at signup, optional and validated at import', async () => {
    const n = hydro.__inserted.length;
    for (const year of [undefined, '', '1949', '20', ['2026']]) {
        const handler = registrationHandler({
            displayName: '李同学', registrationGender: 'male', registrationSchoolName: '南京大学',
            registrationStudentNumber: '012', registrationMajor: '计科', registrationEnrollmentYear: year,
        });
        await submit(handler);
        assert.equal(handler.response.body.profileError.message, 'Select a valid enrollment year.');
        assert.equal(handler.response.body.yearOptions[1][0], String(new Date().getFullYear() + 1));
    }
    assert.equal(hydro.__inserted.length, n);
    const importEvent = 'handler/before/SystemUserImport#post';
    const users = 'a@a.co,user1,pwd,甲\nb@a.co,user2,pwd,乙,{"major":"软工","enrollmentYear":"２０２５级"}';
    const h = handlerBase(ctx, { args: { users } });
    await ctx.serial(importEvent, h);
    assert.match(h.args.users, /"major":"软件工程","enrollmentYear":"2025"/);
    await ctx.serial('user/import/create', 766, { enrollmentYear: 2025 });
    assert.equal(hydro.__users.get(766).enrollmentYear, '2025');
    for (const draft of [true, false]) {
        const bad = handlerBase(ctx, { args: { users: users.replace('２０２５级', '24'), draft } });
        assert.equal(await ctx.serial(importEvent, bad), 'after');
        assert.match(bad.response.body.messages[0], /Line 2 .*year/);
        assert.deepEqual(bad.response.body.users, []);
    }
});
