const assert = require('node:assert/strict');
const test = require('node:test');
const plugin = require('../lib/registration');
const { handlerBase, makeCtx } = require('./helpers');

const ctx = makeCtx();
plugin.apply(ctx, {});

async function save(args, user) {
    const handler = handlerBase(ctx, { args: { domainId: 'system', ...args }, user: { _id: 2, ...user } });
    await ctx.serial('handler/before/HomeSettings#post', handler);
    return handler.args;
}

async function rejects(args, user, message) {
    await assert.rejects(save(args, user), (error) => error.message === message);
}

test('account settings are normalised like the sign-up form', async () => {
    const args = await save(
        { category: 'account', school: ' 南京  大学 ', studentId: '２０２６-01', gender: '1', bio: 'unchanged' },
        { school: '旧学校', studentId: '1', gender: 0 },
    );
    assert.equal(args.school, '南京 大学');
    assert.equal(args.studentId, '2026-01');
    assert.equal(args.gender, 1);
    assert.equal(args.bio, 'unchanged');
});

test('invalid values are rejected with the sign-up messages', async () => {
    const user = { school: '南京大学', studentId: '1', gender: 0 };
    await rejects({ category: 'account', school: '<b>学校</b>' }, user, 'Enter your full school name.');
    await rejects({ category: 'account', studentId: '-1' }, user, 'Enter a valid student number.');
    await rejects({ category: 'account', studentId: '1 2' }, user, 'Enter a valid student number.');
    await rejects({ category: 'account', gender: '2' }, user, 'Select your gender.');
    await rejects({ category: 'domain', displayName: 'x'.repeat(65) }, { displayName: '张三' }, 'Enter a valid full name.');
});

test('a filled-in field cannot be cleared', async () => {
    await rejects({ category: 'account', school: '  ' }, { school: '南京大学' }, 'Enter your full school name.');
    await rejects({ category: 'account', studentId: '' }, { studentId: '001' }, 'Enter a valid student number.');
    await rejects({ category: 'domain', displayName: '' }, { displayName: '张三' }, 'Enter a valid full name.');
});

test('users without a profile can still save their other settings', async () => {
    // Accounts from before the plugin: empty school and student number, Hydro's default gender "Other".
    const args = await save({ category: 'account', school: '', studentId: '', gender: '2', qq: '123' }, { school: '', studentId: '', gender: 2 });
    assert.equal(args.school, '');
    assert.equal(args.studentId, '');
    assert.equal(args.gender, 2);
    const domain = await save({ category: 'domain', displayName: '' }, { displayName: '' });
    assert.equal(domain.displayName, '');
});

test('validates profile fields in every category that can save them', async () => {
    const args = await save({ category: 'domain', displayName: ' 李四 ' }, { displayName: '张三' });
    assert.equal(args.displayName, '李四');
    const preference = await save({ category: 'preference', school: ' 南京大学 ' }, {});
    assert.equal(preference.school, '南京大学');
    await rejects({ category: 'preference', studentId: '' }, { studentId: '001' }, 'Enter a valid student number.');
    await rejects({ category: 'account', gender: ' ' }, { gender: 0 }, 'Select your gender.');
    const domain = await save({ category: 'domain', school: '<x>' }, {});
    assert.equal(domain.school, '<x>', 'Hydro domain settings do not write account fields');
});

test('checkbox defaults apply to other settings but cannot overwrite profile data', async () => {
    const args = await save({
        category: 'account', booleanKeys: {
            school: true, 'studentId.extra': true, gender: true, displayName: true, darkMode: true,
        },
    }, { school: '南京大学', studentId: '001', gender: 0 });
    assert.deepEqual(Object.entries(args.booleanKeys), [['darkMode', true]]);
});

test('the built-in form preserves male gender without mutating settings defaults', async () => {
    const settings = [{ key: 'gender', value: 2 }, { key: 'bio', value: '' }];
    const current = { gender: 0 };
    const handler = handlerBase(ctx);
    handler.response.body = { category: 'account', settings, current };
    await ctx.serial('handler/after/HomeSettings#get', handler);
    const renderedGender = current.gender || handler.response.body.settings[0].value;
    assert.equal(renderedGender, 0);
    assert.equal(settings[0].value, 2);
    const args = await save({ category: 'account', gender: String(renderedGender), bio: 'changed' }, current);
    assert.equal(args.gender, 0);
    assert.equal(args.bio, 'changed');
});

test('unchanged legacy numbers do not block or mutate an unrelated edit', async () => {
    for (const studentId of ['2026 001', '００２３']) {
        const args = await save({ category: 'account', studentId, bio: 'changed' }, { studentId });
        assert.equal(args.studentId, studentId);
        assert.equal(args.bio, 'changed');
    }
});

test('major is a private account setting with the built-in choices and no implicit default', async () => {
    const { SettingModel } = require('hydrooj');
    const setting = SettingModel.ACCOUNT_SETTINGS.find((s) => s.key === 'major');
    assert.equal(setting.flag, SettingModel.FLAG_PRIVATE);
    assert.equal(setting.value, '');
    assert.equal(setting.range.length, 886);
    assert.equal(setting.validation('不存在的专业'), false);
    assert.equal((await save({ category: 'account', major: '080902' }, {})).major, '软件工程');
    assert.equal((await save({ category: 'account', major: '', bio: 'edit' }, {})).major, '');
    await rejects({ category: 'preference', major: '不存在' }, {}, 'Select a major from the list.');
    await rejects({ category: 'account', major: '' }, { major: '其他' }, 'Select a major from the list.');
    const args = await save({ category: 'account', booleanKeys: { major: true, 'major.key': true } }, {});
    assert.deepEqual(Object.keys(args.booleanKeys), []);
});

test('the account view puts the major after school without altering global settings', async () => {
    const settings = ['gender', 'school', 'studentId', 'phone', 'major'].map((key) => ({ key }));
    const handler = handlerBase(ctx);
    handler.response.template = 'home_settings.html';
    handler.response.body = { category: 'account', settings, current: { gender: 1 } };
    await ctx.serial('handler/after/HomeSettings#get', handler);
    assert.equal(handler.response.template, 'hcb_registration/registration_profile_settings.html');
    assert.deepEqual(handler.response.body.settings.map((s) => s.key), ['gender', 'school', 'major', 'studentId', 'phone']);
    assert.equal(settings.at(-1).key, 'major');
});

test('account options retain stored legacy values and refresh enrollment years', async () => {
    const settings = [{ key: 'major', range: [] }, { key: 'enrollmentYear', range: [['2025', '2025']] }];
    const handler = handlerBase(ctx);
    handler.response.template = 'home_settings.html';
    handler.response.body = {
        category: 'account', settings, current: { major: '历史专业', enrollmentYear: 1949 },
    };
    await ctx.serial('handler/after/HomeSettings#get', handler);
    const [major, year] = handler.response.body.settings;
    assert.deepEqual(major.range[0], ['历史专业', '历史专业']);
    assert.deepEqual(year.range[0], ['1949', '1949']);
    assert.equal(year.range[2][0], String(new Date().getFullYear() + 1));
    assert.equal(settings[0].range.length, 0);
    assert.deepEqual(settings[1].range, [['2025', '2025']]);
    assert.equal((await save({ category: 'account', enrollmentYear: '1949' }, { enrollmentYear: 1949 })).enrollmentYear, '1949');
});
