const assert = require('node:assert/strict');
const { text } = require('node:stream/consumers');
const test = require('node:test');
const Zip = require('adm-zip');
const { __users } = require('hydrooj');
const { applyCpManage } = require('../lib/registration/cpoauth-manage');
const { exportProfiles } = require('../lib/registration/profile-export');
const { handlerBase, makeCtx, render } = require('./helpers');

function setup() {
    __users.clear();
    const ctx = makeCtx();
    const store = { exclusive: (_uids, task) => task(), async record() {} };
    applyCpManage(ctx, store);
    const handler = Object.assign(new (ctx.routes.get('manage_cpoauth'))(), handlerBase(ctx));
    return { ctx, handler };
}

async function snapshot(ctx, uid, data) {
    ctx.oauth.seedBinding(String(uid), uid);
    __users.get(uid).uname = 'u' + uid;
    await ctx.oauth.coll.updateOne({ platform: 'cpoauth', uid }, { $set: { cpoauthData: data } });
}

test('admin reports unsynced claims distinctly from successful empty accounts and preserves valid dates', async () => {
    const { ctx, handler } = setup();
    await snapshot(ctx, 7, { linkedSyncedAt: 'unknown', syncedAt: false });
    await snapshot(ctx, 8, { linked: [], linkedSyncedAt: '2025-06-01T08:00:00Z' });
    await handler.get();
    assert.equal(handler.response.body.summary.accounts, 1);
    assert.equal(handler.response.body.synced, 1);
    const [never, empty] = handler.response.body.rows;
    assert.equal(never.status, 'never');
    assert.equal(never.data.linked, null);
    assert.equal(never.syncedAt, null);
    assert.equal(empty.status, 'success');
    assert.deepEqual(empty.data.linked, []);
    assert.equal(empty.data.linkedSyncedAt.toISOString(), '2025-06-01T08:00:00.000Z');

    handler.request.query = { sort: 'time', order: 'asc', format: 'csv' };
    await handler.get();
    const rows = (await text(handler.response.body)).trimEnd().split('\r\n');
    assert.match(rows[1], /^8,.*2025-06-01T08:00:00\.000Z.*Sync successful/);
    assert.match(rows[2], /^7,.*Not synced/);
});

test('the active platform filter stays selected even with no current matches', async () => {
    const { ctx, handler } = setup();
    await snapshot(ctx, 7, { linked: [] });
    handler.request.query = { platform: 'atcoder' };
    await handler.get();
    assert.equal(handler.response.body.total, 0);
    const html = render(handler.response.template, handler.response.body);
    assert.match(html, /<option value="atcoder" selected>/);
    handler.request.query.format = 'csv';
    await handler.get();
    const csv = (await text(handler.response.body)).trimEnd();
    assert.equal(csv.split('\r\n').length, 1);
});

test('UID descending pagination clamps to the last page and CSV reads each page once', async () => {
    const { ctx, handler } = setup();
    for (let uid = 2; uid <= 52; uid++) ctx.oauth.seedBinding(String(uid), uid);
    handler.request.query = { order: 'desc', page: '8' };
    await handler.get();
    assert.equal(handler.response.body.total, 51);
    assert.equal(handler.response.body.page, 2);
    assert.deepEqual(handler.response.body.rows.map((r) => r.uid), [2]);
    assert.match(handler.response.body.previousUrl, /order=desc.*page=1/);

    const sizes = [];
    const original = handler.rows.bind(handler);
    handler.rows = (bindings) => {
        sizes.push(bindings.length);
        return original(bindings);
    };
    handler.request.query.format = 'csv';
    await handler.get();
    assert.deepEqual(sizes, []);
    const csv = (await text(handler.response.body)).trimEnd().split('\r\n');
    assert.deepEqual(sizes, [50, 1]);
    assert.deepEqual(csv.slice(1).map((line) => Number(line.split(',')[0])),
        Array.from({ length: 51 }, (_, index) => 52 - index));
});

test('binding review returns to the applied filters and page', async () => {
    const { ctx, handler } = setup();
    ctx.oauth.seedBinding('old', 8);
    __users.delete(8);
    handler.request.query = { status: 'orphan', sort: 'time', order: 'desc', q: '8', page: '2' };
    await handler.get();
    const [item] = handler.response.body.rows;
    handler.request.body = { uid: item.uid, key: item.reviewKey, issue: item.issue, reviewed: 'yes' };
    await handler.postResolve();
    const { searchParams } = new URL(handler.response.redirect, 'https://example.test');
    assert.deepEqual(Object.fromEntries(searchParams), {
        q: '8', status: 'orphan', sort: 'time', platform: '', order: 'desc', page: '2',
    });
    assert.equal(await ctx.oauth.get('cpoauth', 'old'), null);
});

test('XLSX keeps formatted identifiers and legacy text as inline cells', async () => {
    const handler = handlerBase(makeCtx());
    await exportProfiles(handler, [{
        uid: 7, uname: '用户', studentId: '00007',
        displayName: '甲<&\r\n_x000D_乙', missing: ['gender'], percent: 83,
    }], 'xlsx');
    const sheet = new Zip(handler.response.body).readAsText('xl/worksheets/sheet1.xml');
    assert.match(sheet, /<autoFilter ref="A1:L2"\/>/);
    assert.match(sheet, /<c r="C2" t="inlineStr"><is><t xml:space="preserve">甲&lt;&amp;&#13;\n_x005F_x000D_乙<\/t>/);
    assert.match(sheet, /<c r="D2" t="inlineStr"><is><t xml:space="preserve"><\/t>/);
    assert.match(sheet, /<c r="F2" t="inlineStr"><is><t xml:space="preserve">00007<\/t>/);
    assert.doesNotMatch(sheet, /<f\b/);
});
