const assert = require('node:assert/strict');
const test = require('node:test');
const {
    csvRow, describeFields, linkedSummary, normalizeCpData, presentLinked, presentStats, toCsv,
} = require('../lib/registration/cpdata');

test('reads the public-profile style (camelCase) fields', () => {
    const data = normalizeCpData({
        sub: '1',
        linkedAccounts: [{ platform: 'Codeforces', platformUid: '7', platformUsername: 'tourist' }],
        cpStats: {
            highest_rating: { rating: 3800, resource_name: 'codeforces.com' },
            total_contests: 250,
            accounts: [{ resource: 'codeforces.com', resource_name: 'codeforces.com', handle: 'tourist', rating: '3700', n_contests: 250 }],
        },
    });
    assert.deepEqual(data.linked, [{ platform: 'codeforces', uid: '7', username: 'tourist' }]);
    assert.deepEqual(data.stats, {
        highestRating: 3700,
        highestResource: 'codeforces.com',
        highestRatingIsCurrent: true,
        totalContests: 250,
        accounts: [{ resource: 'codeforces.com', handle: 'tourist', rating: 3700, maxRating: null, contests: 250 }],
    });
});

test('reads snake_case claims and claims nested under "cp"', () => {
    const data = normalizeCpData({
        sub: '1',
        cp: {
            linked_accounts: [{ platform: 'atcoder', platform_username: 'snuke' }],
            cp_summary: {
                max_rating: 3000,
                accounts: [
                    { resource_name: 'atcoder.jp', handle: 'snuke', rating: 2800, max_rating: 3000, n_contests: 10 },
                    { resource_name: 'codeforces.com', rating: 2500, n_contests: 5 },
                ],
            },
        },
    });
    assert.deepEqual(data.linked, [{ platform: 'atcoder', uid: '', username: 'snuke' }]);
    assert.equal(data.stats.highestRating, 2800, 'uses the highest current score');
    assert.equal(data.stats.highestResource, 'atcoder.jp');
    assert.equal(data.stats.accounts[0].maxRating, 3000, 'keeps the separate historical score');
    assert.equal(data.stats.totalContests, 15, 'falls back to the sum');
});

test('returns null when neither claim is present, and keeps partial data', () => {
    assert.equal(normalizeCpData({ sub: '1', email: 'a@b.c' }), null);
    assert.equal(normalizeCpData(null), null);
    assert.deepEqual(normalizeCpData({ linked_accounts: [] }), { linked: [], stats: null });
});

test('distinguishes an unavailable Rating response from a successful empty result', () => {
    assert.deepEqual(normalizeCpData({
        linked_accounts: [], cp_summary: { available: false, message: 'Failed to fetch data from Clist.by' },
    }), { linked: [], stats: null, ratingUnavailable: { message: 'Failed to fetch data from Clist.by' } });
    assert.deepEqual(normalizeCpData({
        cp_summary: { available: false, message: 'Link a Clist.by account to enable CP stats' },
    }), { linked: null, stats: null, ratingUnavailable: { message: 'Link a Clist.by account to enable CP stats' } });
    assert.deepEqual(normalizeCpData({
        cp_summary: { available: true, accounts: [], highest_rating: null, total_contests: 0 },
    }).stats, { highestRating: null, highestResource: '', highestRatingIsCurrent: true, totalContests: 0, accounts: [] });
    assert.equal(normalizeCpData({ linked_accounts: [null], cp_summary: { accounts: [null] } }), null);
});

test('trims text and caps list sizes', () => {
    const data = normalizeCpData({
        linked_accounts: [
            { platform: 'luogu', platformUid: 42, platformUsername: `  a\u0000b${'c'.repeat(200)}` },
            ...Array.from({ length: 50 }, (_, i) => ({ platform: 'github', platformUsername: `u${i}` })),
        ],
    });
    assert.equal(data.linked.length, 30);
    assert.equal(data.linked[0].uid, '42');
    assert.equal(data.linked[0].username.length, 100);
    assert.ok(data.linked[0].username.startsWith('abc'));
});

test('a malformed linked claim does not replace the previous snapshot or discard a valid rating', () => {
    const result = normalizeCpData({
        linked_accounts: [{ platform: 'luogu', platformUid: '42' }, { platform: 'codeforces' }],
        cp_summary: { available: true, accounts: [{ resource: 'AtCoder', rating: 900, n_contests: 3 }] },
    });
    assert.equal(result.linked, null);
    assert.equal(result.stats.highestRating, 900);
});

test('builds display names and profile links', () => {
    const linked = presentLinked([
        { platform: 'luogu', uid: '114514', username: '' },
        { platform: 'codeforces', uid: '', username: 'a b' },
        { platform: 'google', uid: 'g', username: 'x@gmail.com' },
        { platform: 'unknown', uid: '1', username: '' },
    ]);
    assert.deepEqual(linked.map((a) => [a.name, a.label, a.url]), [
        ['Luogu', '114514', 'https://www.luogu.com.cn/user/114514'],
        ['Codeforces', 'a b', 'https://codeforces.com/profile/a%20b'],
        ['Google', 'x@gmail.com', ''],
        ['unknown', '1', ''],
    ]);
    assert.equal(linkedSummary(linked.slice(0, 2)), 'Luogu: 114514; Codeforces: a b');
    assert.equal(linkedSummary(null), '');
});

test('describes fields without values', () => {
    assert.equal(describeFields({ sub: 'secret', cp: { linked: [1], summary: {} } }), 'sub, cp{linked,summary}');
    assert.equal(describeFields(null), 'object');
});

test('capping displayed accounts does not truncate the fallback contest total', () => {
    const accounts = Array.from({ length: 31 }, (_, i) => ({ resource: 'r' + i, rating: i, n_contests: 1 }));
    const { stats } = normalizeCpData({ cp_summary: { accounts } });
    assert.equal(stats.accounts.length, 30);
    assert.equal(stats.totalContests, 31);
    assert.equal(stats.highestRating, 30);
});

test('unfamiliar platforms and truncated Unicode handles still render', () => {
    const { linked } = normalizeCpData({ linked_accounts: [
        { platform: 'atcoder', username: 'a'.repeat(99) + '🌙x' },
        { platform: 'constructor', username: 'example' },
    ] });
    const shown = presentLinked(linked);
    assert.equal(shown[0].label, 'a'.repeat(99) + '🌙');
    assert.ok(shown[0].url.endsWith(encodeURIComponent('🌙')));
    assert.equal(shown[1].url, '');
});

test('CSV quotes text, keeps numbers and neutralises formulas', () => {
    const csv = toCsv(['A', 'B'], [[1, '=1+1'], [null, 'say "hi"'], [2.5, '-x'], [3, '@y']]);
    assert.equal(csv, '﻿"A","B"\r\n1,"\'=1+1"\r\n,"say ""hi"""\r\n2.5,"\'-x"\r\n3,"\'@y"\r\n');
});

test('an invalid rating or contest count cannot become a successful empty snapshot', () => {
    for (const fields of [{ rating: 'n/a' }, { n_contests: -1 }, { rating: 2000, n_contests: 'n/a' }]) {
        const data = normalizeCpData({ cp_summary: { accounts: [
            { resource: 'valid', rating: 500 }, { resource: 'broken', ...fields },
        ] } });
        assert.equal(data.stats, null);
        assert.match(data.ratingUnavailable.message, /Invalid/);
    }
    for (const rating of [0, null]) {
        const data = normalizeCpData({ cp_summary: { accounts: [{ resource: 'test', rating, n_contests: 0 }] } });
        assert.equal(data.stats.highestRating, rating);
        assert.equal(data.stats.totalContests, 0);
    }
    assert.deepEqual(normalizeCpData({ cp_summary: { accounts: [] } }).stats.accounts, []);
});

test('derives a contest total only when all account counts are available and sum safely', () => {
    const accounts = [{ resource: 'a', rating: 3, contests: 1 }, { resource: 'b', rating: 5 }];
    const summary = (fields) => normalizeCpData({ cp_summary: { accounts, ...fields } }).stats;
    assert.equal(summary({}).totalContests, null);
    assert.equal(summary({ total_contests: 7 }).totalContests, 7);
    accounts[1].contests = Number.MAX_SAFE_INTEGER;
    assert.equal(summary({}).totalContests, null);
    accounts[1].contests = '0';
    assert.equal(summary({}).totalContests, 1);
    accounts[1].rating = '0x42';
    assert.equal(summary({}), null);
});

test('invalid historical data does not break account links or hide valid current totals', () => {
    assert.deepEqual(presentLinked({}), []);
    const [account] = presentLinked([null, {}, { provider: 'Codeforces', handle: 'legacy-name' }]);
    assert.equal(account.url, 'https://codeforces.com/profile/legacy-name');
    assert.equal(presentStats([]), null);
    const stats = presentStats({
        highestRating: 2200, totalContests: 4,
        accounts: [null, 'old row', { resource: 'AtCoder', rating: '1800', contests: 4 }],
    });
    assert.equal(stats.highestRating, 1800);
    assert.equal(stats.totalContests, 4);
    assert.equal(stats.accounts.length, 1);
});

test('CSV preserves display text while marking special leading characters as text', () => {
    assert.equal(csvRow(['  +label', '\u200b＠student', '\nlabel', 'Alice', -13]),
        '"\'  +label","\'\u200b＠student","\'\nlabel","Alice",-13\r\n');
});
