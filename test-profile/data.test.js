const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadSchools } = require('../lib/registration/schools');
const { locale } = require('./helpers');
const REGISTRATION = path.dirname(require.resolve('../lib/registration'));

test('the school directory loads completely', () => {
    const records = JSON.parse(fs.readFileSync(path.join(REGISTRATION, 'data', 'schools.json'), 'utf8'));
    assert.equal(records.length, 3196);
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    const schools = loadSchools();
    console.error = original;
    assert.deepEqual(errors, [], 'no load errors');
    assert.equal(schools.get('cn-4111010001').name, '北京大学');
});

test('school search ranks exact names, aliases and place names', () => {
    const schools = loadSchools();
    for (const [query, first] of [
        ['北大', '北京大学'], ['哈工大', '哈尔滨工业大学'], ['成电', '电子科技大学'],
        ['江苏 南京 晓庄', '南京晓庄学院'], ['清华大学', '清华大学'], ['ＮＡＮＪＩＮＧ', undefined],
        ['江苏 南京 南大', '南京大学'], ['北京 北大', '北京大学'], ['苏大 江苏', '苏州大学'],
        ['南京 东大', '东南大学'], ['沈阳 东大', '东北大学'],
        ['４１２３０１０２１３', '哈尔滨工业大学'], ['4144011113 深圳', '深圳职业技术大学'],
        ['无锡 4144011113', undefined],
    ]) {
        assert.equal(schools.search(query).schools[0]?.name, first, query);
    }
    const many = schools.search('南京');
    assert.equal(many.schools.length, 20);
    assert.equal(many.more, true);
    assert.deepEqual(schools.search(''), { schools: [], more: false });
    assert.deepEqual(schools.search('x'.repeat(101)), { schools: [], more: false });
});

test('every English locale key has a Chinese translation', () => {
    const zh = locale('zh');
    const en = locale('en');
    // Hydro itself already translates this one; en.yaml only fixes its English page title.
    const fromHydro = new Set(['user_register_with_code']);
    assert.deepEqual(Object.keys(en).filter((key) => !(key in zh) && !fromHydro.has(key)), []);
});

test('every message thrown by the plugin has a Chinese translation', () => {
    const zh = locale('zh');
    const source = ['index.js', 'profile.js', 'profile-store.js', 'profile-manage.js',
        'profile-mine.js', 'profile-requests.js', 'cpoauth-manage.js', 'cpoauth.js'].map((file) => fs.readFileSync(path.join(REGISTRATION, file), 'utf8')).join('\n');
    const messages = [
        ...source.matchAll(/Error\('([^']+)'/g),
        ...source.matchAll(/this\.msg = \(\) => '([^']+)'/g),
        ...source.matchAll(/^const NOT_SET_UP = '([^']+)'/gm),
        ...source.matchAll(/^\s+\w+: '([A-Z][^']+\.)',$/gm),
    ].map((m) => m[1]);
    assert.ok(messages.length >= 8, `found ${messages.length} messages`);
    assert.deepEqual(messages.filter((message) => !(message in zh)), []);
});

test('the 2026 undergraduate catalogue has unique names, codes and numeric aliases', () => {
    const records = require('../lib/registration/data/majors.json');
    const { majorOptions, normalizeMajor } = require('../lib/registration/majors');
    assert.equal(records.length, 883);
    assert.equal(new Set(records.map(([code]) => code.slice(0, 2))).size, 13);
    assert.equal(new Set(majorOptions.map(([name]) => name)).size, 886);
    for (const [code, name] of records) {
        assert.match(code, /^\d{6,7}(?:T|K|TK)?$/);
        assert.equal(normalizeMajor(code), name);
        assert.equal(normalizeMajor(code.replace(/[TK]+$/, '')), name);
        assert.equal(normalizeMajor(name), name);
    }
    assert.equal(normalizeMajor('0502107tk'), '语言智能');
    assert.equal(normalizeMajor(' １４００１２ＴＫ '), '具身智能');
    for (const name of ['未分专业', '其他']) assert.equal(normalizeMajor(name), name);
    for (const invalid of ['0809', '080901T', 'major', 'constructor', ['其他'], 80901, null]) {
        assert.equal(normalizeMajor(invalid), '');
    }
});
