// Runs only in the isolated Hydro CLI test server owned by desktop-hydro.cjs.
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');

module.exports = async function contestCenterTrial({ ctx, request, browser, host, WS, staff }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, DomainModel, PERM, PRIV, ProblemModel, TokenModel, UserModel } = require('hydrooj');
    // Hydro maps both a first-counter insertion race and a full bucket to
    // OpcountExceededError. Exercise both deterministically on the real class.
    const { limitCCConnection } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/cc-guard');
    const { OpcountExceededError } = require('hydrooj');
    for (const [operation, max] of [['hcb_cc_connect', 1200], ['hcb_cc_camera_pair', 3000]]) {
        const limited = new OpcountExceededError(operation, 60, max);
        let attempts = 0;
        const limits = { async limitRate(...args) {
            assert.deepEqual(args, [operation, 60, max]);
            if (++attempts !== 2) throw limited;
        } };
        await limitCCConnection(limits, operation);
        assert.equal(attempts, 2);
        await assert.rejects(limitCCConnection(limits, operation), error => error === limited);
        assert.equal(attempts, 4);
        await assert.rejects(limitCCConnection({ async limitRate() { attempts++; throw Error('unavailable'); } }, operation), /unavailable/);
        assert.equal(attempts, 5);
    }
    // The CLI omits the site's UI plugin. Register its actual renderer for the embedded pages.
    if (!ctx.server.renderers['ui-default']) {
        const ui = require('node:path').dirname(require.resolve('@hydrooj/ui-default/package.json'));
        global.addons['@hydrooj/ui-default'] = ui;
        await require('hydrooj/src/entry/common').locale({ '@hydrooj/ui-default': ui }, []);
        // ui-default 4.59 registers the statement formats in its entry point.
        const { presetRenderers } = require('@hydrooj/ui-default/backendlib/contentRenderer');
        for (const [ext, renderer] of Object.entries(presetRenderers)) ctx.provideModule('contentRenderer', ext, renderer);
        const { TemplateService } = require('@hydrooj/ui-default/backendlib/template');
        const service = new TemplateService(ctx);
        await service[require('hydrooj').Service.init]();
    }
    // CLI skips worker routes. Exercise the actual HTTP handlers and their permission checks.
    ctx.Route('contest_detail', '/contest/:tid', require('hydrooj/src/handler/contest').ContestDetailHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('contest_print', '/contest/:tid/print', require('hydrooj/src/handler/contest').ContestPrintHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('problem_detail', '/p/:pid', require('hydrooj/src/handler/problem').ProblemDetailHandler);
    ctx.Route('problem_submit', '/p/:pid/submit', require('hydrooj/src/handler/problem').ProblemSubmitHandler, PERM.PERM_SUBMIT_PROBLEM);
    ctx.Route('contest_problemlist', '/contest/:tid/problems', require('hydrooj/src/handler/contest').ContestProblemListHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('record_main', '/record', require('hydrooj/src/handler/record').RecordListHandler);
    ctx.Route('contest_clarification', '/contest/:tid/clarification', class TrialClarifications extends require('hydrooj').Handler {});
    ctx.Route('record_detail', '/record/:rid', require('hydrooj/src/handler/record').RecordDetailHandler);
    const domain = 'trial';
    const account = async (uid) => {
        await UserModel.create('cc' + uid + '@example.invalid', 'cc' + uid, randomUUID(), uid, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
        await DomainModel.setUserRole(domain, uid, 'default', true);
        const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 300, { uid, scope: PERM.PERM_ALL.toString() });
        return { cookie: 'sid=' + sid };
    };
    const first = await account(801), other = await account(802), teammate = await account(803);
    const pid = 77001;
    await ProblemModel.addWithId(domain, pid, 'P77001', '求和', [
        '## 求和', '输入两个整数 $A_i$、$B_i$，输出它们的和。', '',
        '```input1', '2 3', '```', '```output1', '5', '```', '',
        '```input2', '6 7', '```', '```output2', '13', '```',
        '', '![示意图](file://diagram%20a.png)',
    ].join('\n'), 82);
    const diagram = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    await ProblemModel.addAdditionalFile(domain, pid, 'diagram a.png', Buffer.from(diagram, 'base64'), 82);
    await ProblemModel.addTestdata(domain, pid, '1.in', Buffer.from('2 3\n'), 82);
    await ProblemModel.addTestdata(domain, pid, '1.out', Buffer.from('5\n'), 82);
    await ProblemModel.edit(domain, pid, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n', hidden: true });
    const create = async (starts, team = false) => {
        const id = await ContestModel.add(domain, 'HCB CC', '', 82, 'acm', new Date(starts), new Date(Date.now() + 3600000), [pid]);
        if (team) {
            await ContestModel.edit(domain, id, { allowTeam: true });
            await ContestModel.attend(domain, id, -801, { members: [801, 803], displayName: '水豚队' });
        } else await ContestModel.attend(domain, id, 801);
        await ContestModel.attend(domain, id, 802);
        return '/contest/' + id;
    };
    const beginAt = Date.now() - 1000;
    const path = await create(beginAt, true);
    // A private contest still has to be able to check its signed CC version
    // before login. The test server never contacts the live update service.
    const originalFetch = global.fetch;
    const manifest = require('node:path').resolve(__dirname, '../.github/cc-updates/preview/latest.json');
    const channel = 'https://raw.githubusercontent.com/Albert-Li-Sz/HCB/main/.github/cc-updates/preview/latest.json';
    try {
        global.fetch = (url, init) => {
            if (url === channel || url === channel + '.sig') {
                const bytes = require('node:fs').readFileSync(manifest + url.slice(channel.length));
                return Promise.resolve(new Response(bytes));
            }
            return originalFetch(url, init);
        };
        // The native fallback has no Hydro session, AJAX header or referer.
        const response = await fetch(host + '/d/trial/hcb-cc/version/preview', { redirect: 'error' });
        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control'), /no-store/);
        const report = await response.json();
        assert.equal(Buffer.from(report.manifest, 'base64').toString(), require('node:fs').readFileSync(manifest, 'utf8'));
        assert.ok(Math.abs(Date.now() - report.checkedAt) < 10000);
        await request('/hcb-cc/version/unknown', {}, undefined, 503);
        await request(path + '/cc', first, undefined, 403);
    } finally {
        global.fetch = originalFetch;
    }
    const control = (p, mode, revision = 0, auth = browser, status = 200) => request(p + '/control', auth,
        { operation: 'participation', payload: JSON.stringify({ mode, editor: 'both', revision }) }, status);
    async function startPrinting(p) {
        const current = await request(p + '/control/data', browser);
        assert.equal(current.services.current.features.print, true);
        assert.equal(current.contest.allowPrint, false);
        await request(p + '/control', browser, {
            operation: 'print', payload: JSON.stringify({ allowPrint: true, _versions: current.versions }),
        });
    }
    async function pair(p, user) {
        const { proof, code, protocol } = await request(p + '/cc/connect', {}, { client: '0.6.0', protocol: 2, build: '7.000000000abc' });
        assert.equal(protocol, 2);
        const auth = { 'X-HCB-CC': proof };
        assert.equal((await request(p + '/cc/status', auth, {})).stage, 'pending');
        const { nonce, address } = await request(p + '/cc', user);
        assert.equal(new URL(address).hostname, '127.0.0.1', address);
        assert.equal(new URL(address).pathname, '/d/trial' + p);
        await request(p + '/cc', user, { code, nonce });
        const state = await request(p + '/cc/status', auth, {});
        assert.equal(state.stage, 'confirm');
        return { auth, state, confirm: (status) => request(p + '/cc/enter', auth, { revision: state.revision, takeover: state.takeover }, status) };
    }
    await request(path + '/cc/connect', {}, {}, 403);
    await control(path, 'cc', 0, first, 403);
    await control(path, 'cc');
    {
        const contestId = path.split('/')[2];
        const probe = channel => fetch(host + '/d/trial' + path + '/hcb-cc/version/' + channel, { redirect: 'error' });
        // The mirror observation above was made after the start, so the old contest
        // must not silently adopt it. Seed a separate persisted pre-start fixture.
        assert.equal((await probe('preview')).status, 204);
        const pins = ctx.db.collection('hcb.cc.versions');
        const _id = JSON.stringify([domain, contestId, beginAt, 'preview']);
        const report = { checkedAt: beginAt - 1000, manifest: require('node:fs').readFileSync(manifest, 'base64'),
            signature: require('node:fs').readFileSync(manifest + '.sig', 'utf8').trim() };
        await pins.insertOne({ _id, domainId: domain, contestId, beginAt, channel: 'preview', report });
        try {
            const response = await probe('preview');
            assert.equal(response.status, 200);
            assert.match(response.headers.get('cache-control'), /no-store/);
            const admission = await response.json();
            assert.equal(admission.domainId, domain);
            assert.equal(admission.contestId, contestId);
            assert.equal(admission.channel, 'preview');
            assert.equal(admission.beginAt, beginAt);
            assert.ok(admission.servedAt >= beginAt && admission.servedAt < admission.endAt);
            assert.equal(admission.checkedAt, report.checkedAt);
            assert.equal(admission.manifest, report.manifest);
            assert.equal(admission.signature, report.signature);
            assert.equal((await probe('stable')).status, 204);
            await pins.updateOne({ _id }, { $set: { 'report.signature': 'invalid' } });
            assert.equal((await probe('preview')).status, 503);
        } finally {
            await pins.deleteOne({ _id });
        }
    }
    await request(path + '/cc/connect', {}, { client: '0.2.0' }, 403);
    await request(path + '/cc/connect', {}, { client: '0.6.0', protocol: 1, build: '7.000000000abc' }, 403);
    await request(path + '/cc/connect', {}, { client: 'invalid', protocol: 2, build: '7.000000000abc' }, 403);
    for (const client of ['0.5.0', '0.6.0-rc.1', '0.6.0-rc.2', '0.6.0-rc.3', '0.6.0-rc.4', '1.0.0-rc.2']) {
        const compatible = await request(path + '/cc/connect', {}, { client, protocol: 2, build: '7.000000000abc', manual: true });
        assert.equal(compatible.protocol, 2);
        await request(path + '/cc/exit', { 'X-HCB-CC': compatible.proof }, {});
    }
    const before = await pair(path, first);
    await control(path, 'web', 1);
    await before.confirm(403);
    await control(path, 'cc', 2);
    const settings = await request(path + '/control/data', browser);
    const onsite = settings.services.builtins.find(profile => profile.id === 'onsite');
    await request(path + '/control', browser, {
        operation: 'features',
        payload: JSON.stringify({ kind: 'onsite', features: onsite.features,
            revision: settings.services.current.revision, _versions: settings.versions, _reason: '线下试赛' }),
    });
    await startPrinting(path);
    assert.equal((await request(path + '/control/data', browser)).participation.mode, 'cc');
    const a = await pair(path, first);
    const concurrent = await pair(path, first);
    assert.equal((await a.confirm()).stage, 'running');
    await concurrent.confirm(409);
    await request(path + '/problems', first, undefined, 403);
    await request('/p/' + pid + '/submit?tid=' + path.split('/')[2], first, { lang: 'cc', code: 'int main(){}' }, 403);
    await request('/hcb-agent', { 'X-HCB-Agent': randomBytes(32).toString('hex') },
        { action: 'start', tid: path.split('/')[2], host: 'CC trial' }, 403);
    await request(path + '/submit-client', first, undefined, 403);
    await request(path + '/file/private/test.pdf', first, undefined, 403);
    await request(path + '/cc/status', { ...first, ...a.auth }, {}, 403);
    await control(path, 'web', 3, browser, 409);
    const action = (op, data, status = 200, auth = a.auth) => request(path + '/cc/' + op, auth, data, status);
    await action('cliInfo', {}, 404);
    await action('submit', { origin: 'cli', problem: 'A', ext: 'cpp', code: 'int main(){}' }, 403);
    await action('print', { origin: 'cli', filename: 'A.cpp', code: 'int main(){}' }, 403);
    await action('page', { view: 'admin' }, 403);
    await action('page', { view: 'problem', problem: 'B' }, 400);
    await action('page', { view: 'detail' }, 403, first);
    const problem = await action('problem', { problem: 'A' });
    const statementPage = await action('page', { view: 'problem', problem: 'A' });
    assert.match(statementPage.html, /data-fragment-id="problem-description"/);
    assert.match(statementPage.html, /<img [^>]*src="\.\/77001\/file\/diagram%20a\.png\?tid=/);
    for (const fence of ['input1', 'output1', 'input2', 'output2']) {
        assert.ok(statementPage.html.includes('language-' + fence), statementPage.html.slice(0, 2048));
    }
    const listPage = await action('page', { view: 'problems' });
    assert.equal(listPage.domainId, domain);
    assert.deepEqual(listPage.problems, [pid]);
    assert.deepEqual(listPage.aliases, ['P77001']);
    assert.match(listPage.html, /\/p\/P77001\?tid=/);
    assert.match(listPage.html, /\/p\/77001\/submit\?tid=/);
    assert.equal(problem.title, '求和');
    assert.match(problem.content, /输入两个整数/);
    assert.deepEqual(problem.pictures, [{ name: 'diagram a.png', src: 'data:image/png;base64,' + diagram }]);
    const state = await action('status', {});
    assert.equal('workspace' in state, false);
    assert.ok(state.can.desk && state.can.print);
    await action('file', { problem: 'A', name: '../secret' }, 404);
    await action('ask', { problem: 'A', content: '私下提问 **样例**' });
    await action('ask', { problem: 'technical', content: '鼠标故障' });
    await action('ask', { problem: 'Z', content: '无效题目' }, 400);
    await action('help', { content: '旧入口' }, 403);
    const { ObjectId } = require('hydrooj');
    const contestId = new ObjectId(path.split('/')[2]);
    const incidentPath = path + '/control/checks?view=incident';
    const incident = () => request(incidentPath, browser);
    const centerTeam = async (contest, uid) => {
        const snapshot = await request(contest + '/control/center', browser);
        const row = snapshot.teams.find(item => item.uid === uid);
        assert.equal(row?.mode, 'cc');
        assert.equal(row.checks.length, 7);
        return { ...row, status: topic => row.checks.find(check => check.topic === topic).state };
    };
    await request(incidentPath, first, undefined, 403);
    const initialClock = await incident();
    assert.equal((await request(incidentPath, staff)).stations, initialClock.stations);
    assert.equal(initialClock.stations, 1);
    assert.equal(initialClock.waiting, 1); // RC1 has not echoed a clock
    assert.equal(initialClock.synced, 0);
    const echo = { knownBegin: state.begin, knownEnd: state.end };
    const help = (await ContestModel.getMultiClarification(domain, contestId)).find(item => item.content === '鼠标故障');
    await ContestModel.addClarificationReply(domain, help.docId, 82, '技术员已出发，请继续答题。', '127.0.0.1');
    const my = await action('messages', { inboxBadges: true });
    assert.equal(my.items.length, 2);
    const form = await action('page', { view: 'messages' });
    assert.match(form.html, /section--clarifications/);
    assert.match(form.html, /name="subject"/);
    assert.doesNotMatch(form.html, /鼠标故障/);
    const inbox = await action('page', { view: 'messages', inbox: true });
    assert.deepEqual(inbox.threads, my.items.map(m => m.id));
    assert.match(inbox.html, /鼠标故障/);
    const printer = await action('page', { view: 'print' });
    assert.match(printer.html, /printKioskContainer/);
    if (process.env.CC_REVIEW_DIR) {
        await require('node:fs/promises').writeFile(require('node:path').join(process.env.CC_REVIEW_DIR, 'services.json'),
            JSON.stringify({ form, inbox, printer, items: my.items, listPage, statementPage, pictures: problem.pictures }), { mode: 0o600 });
    }
    assert.equal(my.items[0].topic, '设备求助');
    assert.equal(my.unread, 1);
    const replyVersion = my.items[0].id;
    const personal = (await action('status', { inboxBadges: true })).notifications;
    assert.equal(personal[0].text, '技术员已出发，请继续答题。');
    await action('read', { delivered: true, ids: [replyVersion] });
    await ContestModel.addClarification(domain, contestId, 0, '请确认更正', '127.0.0.1', 0);
    const notice = await action('messages', {});
    assert.equal(notice.unread, 1);
    await action('read', { id: notice.items[0].id });
    assert.equal((await action('status', {})).unread, 0);
    const revised = await ctx.db.collection('document').updateOne(
        { domainId: domain, parentId: contestId, owner: 0, content: '请确认更正' },
        { $set: { hcbRevision: 'amended' } },
    );
    assert.equal(revised.matchedCount, 1);
    await action('read', { id: notice.items[0].id }, 409);
    const correction = await action('messages', {});
    assert.equal(correction.unread, 1);
    assert.equal(correction.items[0].important, true);
    const notifications = (await action('status', {})).notifications;
    assert.equal(notifications[0].text, '请确认更正');
    assert.equal(notifications[0].id, correction.items[0].id);
    await action('read', { delivered: true, ids: [notice.items[0].id] }, 409);
    await action('read', { delivered: true, ids: [correction.items[0].id] });
    const delivery = await ctx.db.collection('hcb.cc.read').findOne({ delivered: correction.items[0].id });
    assert.ok(delivery && !delivery.seen.includes(correction.items[0].id));
    assert.deepEqual((await action('status', {})).notifications, []);
    assert.equal((await action('status', echo)).unread, 0); // legacy inbox
    await action('print', { code: '  test print\n', filename: 'A.cpp' });
    assert.equal((await action('printStatus', {})).tasks[0].status, 'pending');
    assert.equal((await ContestModel.getMultiPrintTask(domain, contestId, { owner: 801 }).next()).content, '  test print\n');
    await action('print', { code: 'x\0y', filename: 'binary' }, 400);
    await action('print', { code: 'z'.repeat(65536), filename: 'large.txt' }, 413);
    assert.equal(typeof state.can.board, 'boolean');
    if (state.can.board) {
        const { ticket } = await action('board', {});
        assert.equal((await request(path + '/cc-board', {}, { ticket })).ok, true);
        await request(path + '/cc-board', {}, { ticket }, 403);
        const staleTicket = await action('board', {});
        const active = { domain, tid: String(contestId), uid: 801, machine: { $exists: true } };
        const grants = ctx.db.collection('hcb.cc.grants');
        const { lastSeen } = await grants.findOne(active);
        await grants.updateOne(active, { $set: { lastSeen: new Date(Date.now() - 80000) } });
        await request(path + '/cc-board', {}, staleTicket, 403);
        await grants.updateOne(active, { $set: { lastSeen } });
        await request(path + '/cc-board', {}, staleTicket, 403);
    } else await action('board', {}, 403);
    const code = { nonce: randomBytes(16).toString('hex'), problem: 'A', lang: 'cc', code: 'int main() {}', origin: 'internal' };
    const custom = { problem: 'A', lang: 'cc', origin: 'internal', code: code.code, input: '17 25\n' };
    const { JudgeResultCallbackContext } = require('hydrooj/src/handler/judge');
    await action('pretest', { ...custom, problem: 'B' }, 400);
    await action('pretest', { ...custom, input: ['1', '2'] }, 400);
    await action('pretest', { ...custom, lang: 'java' }, 403);
    await action('pretest', { ...custom, file: 'a.cpp' }, 403);
    const test = await action('pretest', custom);
    const lookup = { problem: 'A', rid: test.rid };
    const raw = await ctx.db.collection('record').findOne({ _id: new ObjectId(test.rid) });
    assert.equal(String(raw.contest), String(require('hydrooj').RecordModel.RECORD_PRETEST));
    assert.equal(raw.uid, 801);
    assert.equal(raw.pid, pid);
    assert.deepEqual(raw.input, [custom.input]);
    const queued = await ctx.db.collection('task').findOne({ domainId: domain, rid: raw._id });
    assert.equal(queued?.meta?.type, 'pretest');
    assert.equal(queued.code, custom.code);
    assert.deepEqual(queued.input, [custom.input]);
    assert.equal((await action('pretestResult', lookup)).pending, true);
    await JudgeResultCallbackContext.end(domain, raw._id, { status: 1, time: 7, memory: 2048, score: 100,
        case: { id: 1, status: 1, message: ' 42\n' } });
    const judged = await action('pretestResult', lookup);
    assert.equal(judged.code, 'AC');
    assert.equal(judged.out, ' 42\n');
    assert.equal(judged.ms, 7);
    assert.equal(JSON.stringify(judged).includes(custom.code), false);
    assert.equal((await action('history', {})).records.length, 0);
    assert.equal((await ProblemModel.get(domain, pid)).nSubmit || 0, 0);
    assert.equal(await ctx.db.collection('record').countDocuments({ contest: contestId }), 0);
    assert.deepEqual(problem.languages.map(v => v.key), ['cc']);
    for (const origin of ['arbitrary', 'file']) await action('submit', { ...code, origin }, 403);
    await action('submit', { ...code, filename: 'test.cpp' }, 403);
    await action('submit', { ...code, files: ['upload.cpp'] }, 403);
    await action('submit', { ...code, lang: 'java' }, 403);
    await action('page', { view: 'records', number: 0 }, 400);
    await action('page', { view: 'record', rid: 'invalid' }, 400);
    // Record insertion succeeds while the receipt store cannot persist the final state.
    const receipts = ctx.db.collection('hcb.cc.receipts');
    const proto = Object.getPrototypeOf(receipts);
    const update = proto.updateOne;
    let lost = 0, rid;
    proto.updateOne = function(filter, change, ...options) {
        if (this.collectionName === 'hcb.cc.receipts' && change?.$set?.state === 'received') {
            lost++;
            throw Error('simulated receipt outage');
        }
        return update.call(this, filter, change, ...options);
    };
    try {
        ({ rid } = await action('submit', code));
        assert.equal((await action('receipt', { nonce: code.nonce })).rid, rid);
        assert.equal((await action('submit', code)).rid, rid);
        assert.equal(lost, 3);
    } finally {
        proto.updateOne = update;
    }
    const linked = await receipts.findOne({ 'link.rid': new ObjectId(rid) });
    assert.equal(linked.state, 'pending');
    const unconfirmed = await centerTeam(path, linked.team);
    assert.equal(unconfirmed.pending, 1);
    assert.equal(unconfirmed.received, 0);
    assert.equal(unconfirmed.status('submission'), 'attention');
    assert.ok(!JSON.stringify(unconfirmed).includes(linked.digest));
    assert.ok(!JSON.stringify(unconfirmed).includes(linked._id));
    assert.equal((await centerTeam(path, 802)).pending, 0);
    assert.equal((await incident()).pending, 1);
    assert.equal((await action('receipt', { nonce: code.nonce })).state, 'received');
    assert.equal((await receipts.findOne({ _id: linked._id })).state, 'received');
    const acknowledged = await centerTeam(path, linked.team);
    assert.equal(acknowledged.pending, 0);
    assert.equal(acknowledged.received, 1);
    assert.equal(acknowledged.status('submission'), 'ok');
    assert.equal((await incident()).received, 1);
    // A reserved ID with no matching insert must not pick up a similar submission.
    await receipts.updateOne({ _id: linked._id }, { $set: { state: 'pending', 'link.rid': new ObjectId() },
        $unset: { rid: '', receivedAt: '' } });
    assert.deepEqual(await action('receipt', { nonce: code.nonce }), { state: 'pending' });
    await receipts.updateOne({ _id: linked._id }, { $set: { link: linked.link } });
    assert.ok(rid);
    await action('pretestResult', { problem: 'A', rid }, 403);
    assert.equal((await action('submit', code)).rid, rid);
    assert.equal((await action('submit', { ...code, origin: 'paste' })).rid, rid);
    await action('submit', { ...code, code: 'changed' }, 409);
    assert.equal((await action('receipt', { nonce: code.nonce })).rid, rid);
    const initial = await action('history', {});
    assert.equal(initial.records.length, 1);
    assert.equal(initial.records[0].rid, rid);
    // As in Submit, the history field "code" is a short verdict, never the source.
    assert.equal(initial.records[0].code, 'WAIT');
    assert.equal(JSON.stringify(initial.records).includes(code.code), false);
    await action('history', { problem: 'B' }, 400);
    await action('source', { rid: 'invalid' }, 400);
    assert.equal((await action('source', { rid })).code, code.code);
    // Exercise Hydro's own record storage, not a client-side list of the last ten submissions.
    const versions = [{ rid, code: code.code }];
    // A post-insert error must not be translated into a rejection by CC.
    let handler;
    ctx.withHandlerClass('ProblemSubmit', cls => { handler = cls.prototype; });
    const submitPost = handler.post;
    const late = { ...code, nonce: randomBytes(16).toString('hex'), code: 'int main() { return 2; }\n' };
    try {
        handler.post = async function (...args) {
            await submitPost.apply(this, args);
            throw Object.assign(Error('simulated late handler error'), { code: 409 });
        };
        const result = await action('submit', late);
        assert.equal(result.state, 'received');
        assert.ok(result.rid);
        assert.equal((await action('submit', late)).rid, result.rid);
        versions.push({ rid: result.rid, code: late.code });
    } finally {
        handler.post = submitPost;
    }
    for (let n = 3; n <= 12; n++) {
        const text = 'int main() { return ' + n + '; }\n';
        const result = await action('submit', {
            ...code, nonce: randomBytes(16).toString('hex'), code: text,
        });
        versions.push({ rid: result.rid, code: text });
    }
    assert.equal(new Set(versions.map(v => v.rid)).size, 12);
    await request('/record/' + rid, first, undefined, 403);
    const b = await pair(path, other);
    await b.confirm();
    const secondTest = await action('pretest', { ...custom, input: '' }, 200, b.auth);
    await action('pretestResult', lookup, 403, b.auth);
    await JudgeResultCallbackContext.end(domain, new ObjectId(secondTest.rid),
        { status: 7, compilerText: 'main.cpp:4: error: missing token' });
    const failed = await action('pretestResult', { problem: 'A', rid: secondTest.rid }, 200, b.auth);
    assert.equal(failed.code, 'CE');
    assert.match(failed.diagnostic, /missing token/);
    await action('pretestResult', { problem: 'A', rid: secondTest.rid }, 403);
    assert.equal((await action('messages', {}, 200, b.auth)).items.length, 1);
    const others = await action('page', { view: 'messages', inbox: true }, 200, b.auth);
    assert.doesNotMatch(others.html, /鼠标故障|私下提问/);
    assert.match(others.html, /请确认更正/);
    assert.equal((await action('printStatus', {}, 200, b.auth)).tasks.length, 0);
    assert.deepEqual((await action('history', {}, 200, b.auth)).records, []);
    await action('source', { rid }, 404, b.auth);
    const replacement = await pair(path, teammate);
    assert.equal(replacement.state.team, '水豚队');
    assert.equal(replacement.state.takeover, true);
    await action('enter', { revision: replacement.state.revision, takeover: false }, 409, replacement.auth);
    assert.equal((await action('source', { rid })).code, code.code);
    const previousSynced = (await incident()).synced;
    const unclaimedBoard = state.can.board && await action('board', {});
    await replacement.confirm();
    if (unclaimedBoard) await request(path + '/cc-board', {}, unclaimedBoard, 403);
    assert.equal(await ctx.db.collection('hcb.cc.grants').countDocuments({
        domain, tid: String(contestId), uid: 801, machine: { $exists: true },
    }), 0, 'retired machine should have no remaining active credential');
    assert.equal((await incident()).synced, previousSynced - 1); // never count a replaced grant
    await action('source', { rid }, 403);
    await action('history', {}, 403);
    await action('board', {}, 403);
    await action('page', { view: 'problem', problem: 'A' }, 403);
    assert.deepEqual((await action('history', {}, 200, replacement.auth)).records, []);
    await action('source', { rid }, 404, replacement.auth);
    assert.deepEqual((await action('printStatus', {}, 200, replacement.auth)).tasks, []);
    await action('page', { view: 'record', rid }, 404, replacement.auth);
    assert.equal((await action('receipt', { nonce: code.nonce }, 200, replacement.auth)).state, 'unknown');
    const same = await pair(path, first);
    await same.confirm();
    // The device that displayed the announcement has gone away. On return the
    // badges survive, but neither an earlier popup nor an old correction repeats.
    const badges = { inboxBadges: true };
    const waitingInbox = await action('status', badges, 200, same.auth);
    assert.equal(waitingInbox.unread, 2);
    assert.deepEqual(waitingInbox.notifications, []);
    assert.equal((await action('messages', badges, 200, same.auth)).items[0].unread, true);
    await action('read', { opened: true, ids: [notice.items[0].id] }, 409, same.auth);
    await action('read', { opened: true, ids: [correction.items[0].id] }, 200, same.auth);
    assert.equal((await action('status', badges, 200, same.auth)).unread, 1);
    const openedNotice = await ctx.db.collection('hcb.cc.read').findOne({ opened: correction.items[0].id });
    assert.ok(openedNotice && !openedNotice.seen.includes(correction.items[0].id));
    await action('read', { opened: true, ids: [replyVersion] }, 200, same.auth);
    assert.equal((await action('status', badges, 200, same.auth)).unread, 0);
    const history = await action('history', { problem: 'A' }, 200, same.auth);
    assert.deepEqual(history.records.map(v => v.rid), versions.map(v => v.rid).reverse());
    const older = await action('history', { problem: 'A', before: versions[3].rid }, 200, same.auth);
    assert.deepEqual(older.records.map(v => v.rid), versions.slice(0, 3).reverse().map(v => v.rid));
    assert.equal(older.more, false);
    for (const version of versions) {
        assert.equal((await action('source', { rid: version.rid }, 200, same.auth)).code, version.code);
    }
    // Even after a restart with identical later submissions, repair by the original ID at cutoff.
    await receipts.updateOne({ _id: linked._id }, { $set: { state: 'pending' }, $unset: { rid: '', receivedAt: '' } });
    await ContestModel.edit(domain, new (require('hydrooj').ObjectId)(path.split('/')[2]), { endAt: new Date(Date.now() - 1) });
    const finished = await action('status', {}, 200, same.auth);
    assert.equal(finished.stage, 'ended');
    assert.equal(finished.summary.count, versions.length);
    assert.equal(finished.summary.rid, versions.at(-1).rid);
    assert.equal((await action('receipt', { nonce: code.nonce }, 200, same.auth)).rid, rid);
    const missing = { nonce: randomBytes(16).toString('hex') };
    const closed = await Promise.all([1, 2].map(() => action('receipt', missing, 200, same.auth)));
    assert.ok(closed.every(r => r.state === 'rejected' && r.reason.includes('截止')));
    await action('submit', { ...code, ...missing }, 403, same.auth);
    await action('exit', {}, 200, same.auth);
    await action('status', {}, 403, same.auth);
    const future = await create(Date.now() + 600000);
    const warmup = pid + 1;
    await ProblemModel.addWithId(domain, warmup, 'P77002', '独立自测', 'sum', 82);
    await ProblemModel.edit(domain, warmup, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n', hidden: false });
    const setup = id => ({operation:'participation',payload:JSON.stringify({mode:'cc',revision:0,warmup:id,contact:'举手'})});
    await request(future + '/control', browser, setup(pid), 400);
    await request(future + '/control', browser, setup(warmup));
    {
        // Send an actual organizer pretest into Hydro's queue, then emulate only the external judge's reply.
        const checks = future + '/control/checks';
        const status = async () => (await request(checks + '?view=trial', browser)).judgeTrial;
        assert.equal((await status()).warmup, warmup);
        assert.equal((await status()).state, 'idle');
        await request(checks, first, { pid: warmup }, 403);
        await request(checks, browser, { pid }, 400);
        await request(checks, browser, { pid: warmup, code: 'not allowed' }, 400);
        const submits = (await ProblemModel.get(domain, warmup)).nSubmit;
        const userSubmits = (await DomainModel.getDomainUser(domain, { _id: 82 })).nSubmit;
        const { judgeTrial } = await request(checks, browser, { pid: warmup });
        assert.equal(judgeTrial.state, 'pending');
        assert.equal(judgeTrial.available, true);
        await request(checks, browser, { pid: warmup }, 409);
        const id = new ObjectId(judgeTrial.rid);
        const record = await ctx.db.collection('record').findOne({ _id: id, uid: 82, domainId: domain, pid: warmup });
        assert.equal(String(record.contest), String(require('hydrooj').RecordModel.RECORD_PRETEST));
        const task = await ctx.db.collection('task').findOne({ domainId: domain, rid: id });
        assert.equal(task.meta.type, 'pretest');
        assert.deepEqual(task.input, ['17 -22\n']);
        await JudgeResultCallbackContext.end(domain, id, { status: 1, time: 7, memory: 2048, score: 100,
            case: { id: 1, status: 1, message: '-5\n' } });
        assert.equal((await status()).state, 'passed');
        assert.equal((await ProblemModel.get(domain, warmup)).nSubmit, submits);
        const tid = new ObjectId(future.split('/')[2]);
        assert.equal(await ctx.db.collection('record').countDocuments({ contest: tid }), 0);
        assert.equal((await DomainModel.getDomainUser(domain, { _id: 82 })).nSubmit, userSubmits);
        assert.equal(await ContestModel.getMultiPrintTask(domain, tid, {}).next(), null);
        assert.equal(await ContestModel.getMultiBalloon(domain, tid).next(), null);
    }
    const launch = await request(future + '/control/data', browser);
    await request(future + '/control', browser, { operation:'features', payload:JSON.stringify({
        kind:'onsite', features:onsite.features, revision: launch.services.current.revision,
        _versions: launch.versions, _reason:'确认自测与监考协作',
    }) });
    await startPrinting(future);
    const wait = await pair(future, first);
    const probe = (op, data = {}, expected = 200) => request(future + '/cc/' + op, wait.auth, data, expected);
    assert.equal(wait.state.contact, undefined, 'offline contacts are handled outside the contest');
    assert.ok((await probe('ping')).now);
    assert.equal((await probe('check', { replies:3, latency:12, tools:['cpp'], missing:[] })).check.latency, 12);
    assert.equal((await probe('trialConfig')).languages[0].key, 'cc');
    const trial = await probe('trial', { lang: 'cc',
        code: '#include <iostream>\nint main(){int x,y;std::cin>>x>>y;std::cout<<x+y;}' });
    assert.match(trial.rid,/^[a-f0-9]{24}$/);
    assert.equal((await probe('trialResult')).pending, true);
    // Exercise the result callback separately from a real external judger.
    await JudgeResultCallbackContext.end(domain, new (require('hydrooj').ObjectId)(trial.rid),
        { status: 1, score: 100, time: 10, memory: 1024 });
    const tested = await probe('trialResult');
    assert.equal(tested.pending, false);
    assert.equal(tested.code, 'AC');
    assert.equal(await ctx.db.collection('record').countDocuments({ contest:new (require('hydrooj').ObjectId)(future.split('/')[2]) }), 0);
    assert.equal((await probe('trialPrint')).queued,true);
    const reviewPath = future + '/presence/data';
    const report = (await request(reviewPath, staff)).reports.find(r => r.uid===801);
    assert.equal(report.check.replies, 3);
    assert.equal(report.client, '0.6.0');
    assert.equal(report.build, '7.000000000abc');
    await probe('urgent', {}, 403);
    assert.match(report.status, /自测评测 · 通过/);
    assert.equal(report._id, undefined);
    const response = {action:'review',ref:report.ref,previous:0,text:'请重新连接屏幕',done:false};
    await request(reviewPath, first, response, 403);
    await request(reviewPath, staff, response);
    await request(reviewPath, staff, response, 409);
    assert.equal((await probe('status')).review.text, response.text);
    assert.deepEqual((await wait.confirm()).problems, []);
    assert.ok((await probe('urgent')).at);
    assert.ok((await probe('status')).help);
    for (const view of ['problem', 'problems', 'submit', 'record', 'records', 'messages', 'print']) {
        await request(future + '/cc/page', wait.auth, { view, problem: 'A' }, 403);
    }
    await request(future + '/cc/problem', wait.auth, { problem: 'A' }, 403);
    await request(future + '/cc/pretest', wait.auth, custom, 403);
    await request(future + '/cc/source', wait.auth, { rid }, 403);
    await request(future + '/cc/history', wait.auth, {}, 403);
    await request(future + '/cc/board', wait.auth, {}, 403);
    await request(future + '/file/private/test.pdf', first, undefined, 403);
    // Keep a real legacy entry in the database to verify that historical flags are inert.
    const withCli = await create(Date.now() - 1000);
    await request(withCli + '/control', browser, {
        operation: 'participation', payload: JSON.stringify({ mode: 'cc', editor: 'internal', revision: 0, cliSubmit: true }),
    });
    const pageStation = await pair(withCli, other);
    const beforeClock = await pageStation.confirm();
    assert.ok(!('cli' in beforeClock));
    await ctx.db.collection('document').updateOne({ domainId: domain, docType: 30, docId: new (require('hydrooj').ObjectId)(withCli.split('/')[2]) },
        { $set: { 'hcbEntry.cliSubmit': true, 'hcbEntry.cliPrint': true } });
    const inspectTime = () => request(withCli + '/control/checks?view=incident', browser);
    const heartbeat = ({ begin, end }) =>
        request(withCli + '/cc/status', pageStation.auth, { knownBegin: begin, knownEnd: end });
    assert.ok(!('cli' in await heartbeat(beforeClock)));
    assert.equal((await inspectTime()).synced, 1);
    const activeGrant = await ctx.db.collection('hcb.cc.grants').findOne({ tid: withCli.split('/')[2], domain, machine: { $exists: true } });
    const centerStatus = () => centerTeam(withCli, activeGrant.team);
    const connected = await centerStatus();
    assert.equal(connected.status('device'), 'ok');
    assert.equal(connected.status('login'), 'ok');
    assert.equal(connected.received, 0);
    assert.ok(!JSON.stringify(connected).includes(activeGrant._id) && !JSON.stringify(connected).includes(activeGrant.ip));
    const labKey = domain + '/' + activeGrant.tid;
    const lab = ctx.db.collection('hcb.venues');
    for (const policy of ['manual', 'mixed']) {
        await lab.updateOne({ _id: labKey }, { $set: { policy, revision: 1, hasLoginOverrides: false, seats: [
            { uid: 801, ip: activeGrant.ip, room: '别组', zone: '西', seat: '01' },
            { uid: activeGrant.uid, ip: activeGrant.ip, room: '本队', zone: '东', seat: '02' },
        ] } }, { upsert: true });
        const current = await heartbeat(beforeClock);
        assert.equal(current.seat, '本队 · 东 · 02');
        assert.ok(!JSON.stringify(current).includes('别组'));
    }
    await lab.deleteOne({ _id: labKey });
    assert.equal(+(await ctx.db.collection('hcb.cc.grants').findOne({ _id: activeGrant._id })).lastSeen,
        +activeGrant.lastSeen, 'unchanged rapid heartbeats need no duplicate write');
    await ctx.db.collection('hcb.cc.grants').updateOne({ _id: activeGrant._id }, { $set: { lastSeen: new Date(Date.now() - 46000) } });
    const stale = await inspectTime();
    const interrupted = await centerStatus();
    assert.equal(interrupted.status('device'), 'attention');
    assert.equal(interrupted.status('login'), 'attention');
    assert.equal(stale.offline, 1);
    assert.equal(stale.synced, 0);
    assert.equal(stale.attention[0].team, activeGrant.team);
    assert.ok(!JSON.stringify(stale).includes(activeGrant._id) && !JSON.stringify(stale).includes(activeGrant.ip));
    await Promise.all([heartbeat(beforeClock), heartbeat(beforeClock), heartbeat(beforeClock)]);
    const activity = await ctx.db.collection('hcb.cc.activity').findOne({ domain, tid: activeGrant.tid, team: activeGrant.team });
    assert.equal(activity.counts.return, 1, 'one interruption must be counted once across simultaneous refreshes');
    assert.equal((await centerStatus()).status('device'), 'ok');
    const schedule = (await request(withCli + '/control/data', browser)).schedule;
    assert.equal(schedule.extension.blocked, '');
    const extend = (minutes, reason, status, auth = browser) => request(withCli + '/control', auth, {
        operation: 'schedule', payload: JSON.stringify({ version: schedule.version, extendMinutes: minutes, _reason: reason }),
    }, status);
    await extend(10, '网络恢复', 403, other);
    await extend(10, '', 400);
    await extend(-1, '回退', 400);
    await extend(10, '网络恢复', 200);
    await extend(10, '防止重复', 409);
    assert.equal((await inspectTime()).waiting, 1);
    assert.equal((await centerStatus()).status('device'), 'attention');
    const extended = await heartbeat(beforeClock);
    assert.equal(extended.end, Date.parse(schedule.endAt) + 600000);
    assert.equal((await inspectTime()).synced, 0);
    await heartbeat(extended);
    assert.equal((await inspectTime()).synced, 1);
    const pageRequest = (name, body = {}, status) => request(withCli + '/cc/' + name, pageStation.auth, body, status);
    const attempt = { ...code, nonce: randomBytes(16).toString('hex') };
    for (const [name, body] of Object.entries({
        history: {}, receipt: { nonce: attempt.nonce }, submit: { ...attempt, ext: 'cpp' },
        print: { filename: 'A.cpp', code: code.code }, printStatus: { nonce: attempt.nonce },
    })) await pageRequest(name, { ...body, origin: 'cli' }, 403);
    await pageRequest('cliInfo', {}, 404);
    assert.equal((await pageRequest('history')).records.length, 0);
    const result = await pageRequest('submit', attempt);
    assert.ok(result.rid);
    assert.equal((await pageRequest('submit', attempt)).rid, result.rid);
    assert.equal((await pageRequest('receipt', { nonce: attempt.nonce })).rid, result.rid);
    assert.equal((await pageRequest('history')).records.length, 1);
    await pageRequest('exit');
    await pageRequest('cliInfo', {}, 404);

    const printOnly = await create(Date.now() - 1000);
    await request(printOnly + '/control', browser, {
        operation: 'participation', payload: JSON.stringify({ mode: 'cc', editor: 'internal', revision: 0 }),
    });
    const printSetup = await request(printOnly + '/control/data', browser);
    await request(printOnly + '/control', browser, {
        operation: 'features', payload: JSON.stringify({ kind: 'onsite', features: onsite.features,
            revision: printSetup.services.current.revision, _versions: printSetup.versions, _reason: '检验 CC 页面打印' }),
    });
    await startPrinting(printOnly);
    const printing = await pair(printOnly, other);
    await printing.confirm();
    const printPage = (name, body = {}, status) => request(printOnly + '/cc/' + name, printing.auth, body, status);
    await printPage('print', { origin: 'cli', filename: 'denied.txt', code: 'never queued' }, 403);
    const printJobs = ['first', 'second'].map(code => ({ filename: 'A.cpp', code, nonce: randomBytes(16).toString('hex') }));
    const tasks = await Promise.all(printJobs.map(job => printPage('print', job)));
    assert.ok(tasks.every(item => item.queued && /^[0-9a-f]{24}$/.test(item.taskId)));
    assert.notEqual(tasks[0].taskId, tasks[1].taskId);
    await printPage('printStatus', { nonce: 'invalid' }, 400);
    assert.equal((await printPage('printStatus', { nonce: 'd'.repeat(32) })).state, 'unknown');
    const saved = await printPage('printStatus', { nonce: printJobs[0].nonce });
    assert.equal(saved.taskId, tasks[0].taskId);
    assert.equal(saved.taskStatus, 'pending');
    assert.ok(!saved.code && !saved.tasks && !saved.content);
    assert.equal((await printPage('print', printJobs[0])).taskId, saved.taskId);
    await printPage('print', { ...printJobs[0], code: 'different' }, 409);
    const samePrint = { ...printJobs[0], nonce: randomBytes(16).toString('hex') };
    const competingPrints = await Promise.all([printPage('print', samePrint), printPage('print', samePrint)]);
    const actual = await printPage('printStatus', { nonce: samePrint.nonce });
    assert.ok(actual.queued && actual.taskId && actual.taskId !== saved.taskId);
    for (const item of competingPrints) assert.ok(item.state === 'pending' || item.taskId === actual.taskId);
    tasks.push(actual);
    const queue = (await request(printOnly + '/cc/printStatus', printing.auth, {})).tasks;
    assert.deepEqual(queue.map(item => item.id).sort(), tasks.map(item => item.taskId).sort());
    assert.ok(queue.every(item => item.status === 'pending'));
    const otherPrinter = await pair(printOnly, first);
    await otherPrinter.confirm();
    assert.equal((await request(printOnly + '/cc/printStatus', otherPrinter.auth, { nonce: samePrint.nonce })).state, 'unknown');
    await request(printOnly + '/cc/exit', printing.auth, {});
    await printPage('printStatus', { nonce: samePrint.nonce }, 403);

    const online = await create(Date.now() + 120000);
    const onlineId = online.split('/')[2];
    await request(online + '/control', browser, {
        operation: 'participation', payload: JSON.stringify({ mode: 'cc', editor: 'internal', revision: 0, rear: true }),
    });
    await ctx.db.collection('document').updateOne({ docId: new ObjectId(onlineId), domainId: domain },
        { $set: { 'xcpcioProfile.features.capture': true } });
    await ctx.db.collection('xcpcio.live.capture.config').updateOne({ _id: domain + '/' + onlineId },
        { $set: { 'settings.enabled': true, 'settings.monitorOnly': true } }, { upsert: true });
    const monitorPlan = { operation: 'capacity', payload: JSON.stringify({ recording: { planning: {
        uplinkMbps: 120, venue: { stations: 60, people: 180, screens: 8, fronts: 4, rears: 2, viewers: 2 } },
        archive: { enabled: true } } }) };
    const monitorLoad = await request(online + '/live/capture', browser, monitorPlan);
    assert.equal(monitorLoad.venue.stations, 60);
    assert.equal(monitorLoad.venue.people, 180);
    assert.equal(monitorLoad.venue.rear, true);
    assert.equal(monitorLoad.venue.sources, 14);
    assert.equal(monitorLoad.venue.diskBytes, 0);
    assert.equal(monitorLoad.estimate.storageBytes, 0);
    await request(online + '/live/capture', first, monitorPlan, 403);
    const monitorSaved = await request(online + '/live/capture/data', browser);
    assert.equal(monitorSaved.settings.recording.planning.venue.stations, null);
    assert.equal(monitorSaved.settings.monitorOnly, true);
    console.log('OK capacity rehearsal independent concurrent counts with rear monitoring and zero recording permissions');
    const onlinePC = await pair(online, first);
    await request(online + '/cc/capture', onlinePC.auth, { slot: 'side' }, 403);
    assert.equal(onlinePC.state.allowEntryWithMissingMedia, false);
    assert.equal(onlinePC.state.sharing.broadcast, false);
    assert.equal(onlinePC.state.sharing.recording, false);
    await request(online + '/cc/capture', onlinePC.auth, { slot: 'rear', policyId: onlinePC.state.sharing.policyId }, 403);
    await onlinePC.confirm(409);
    const camera = async (slot, policyId) => {
        const { ticket } = await request(online + '/cc/capture', onlinePC.auth, { slot, policyId });
        const data = { token: ticket, redeem: true };
        const { channel } = await request(online + '/cc-camera', {}, data);
        await request(online + '/cc-camera', {}, data, 403);
        await request(online + '/cc/problem', { 'X-HCB-CC': channel }, { problem: 'A' }, 403);
        return { token: channel, streams: ['screen', 'webcam'] };
    };
    const changeCamera = (webcam, audio = false) => ctx.db.collection('xcpcio.live.capture.config').updateOne(
        { _id: domain + '/' + onlineId }, { $set: { 'settings.webcam': webcam, 'settings.webcamAudio': audio } });
    await changeCamera(false);
    const screenOnly = await camera('main');
    await request(online + '/cc-camera', {}, screenOnly);
    const preview = (await request(online + '/cc/status', onlinePC.auth, {})).sharing;
    assert.equal(preview.webcam, false);
    assert.equal(preview.webcamOn, false);
    assert.equal(preview.ready, true);
    assert.ok(preview.policyId);
    await changeCamera(true, true);
    await request(online + '/cc/capture', onlinePC.auth, { slot: 'main', policyId: preview.policyId }, 403);
    const monitor = async () => (await request(online + '/cc/status', onlinePC.auth, {})).sharing;
    const updated = await monitor();
    assert.equal(updated.ready, false);
    assert.notEqual(updated.policyId, preview.policyId);
    const microphone = await camera('main', updated.policyId);
    await request(online + '/cc-camera', {}, microphone);
    assert.equal((await monitor()).ready, false);
    await onlinePC.confirm(409);
    await request(online + '/cc-camera', {}, { ...microphone, audioOn: true });
    assert.equal((await monitor()).audioOn, true);
    assert.equal((await monitor()).ready, true);
    await changeCamera(true);
    await request(online + '/cc-camera', {}, microphone, 403);
    await request(online + '/cc-camera', {}, screenOnly, 403);
    const main = await camera('main');
    const mainBeat = streams => request(online + '/cc-camera', {}, { token: main.token, streams });
    const sharing = async () => (await request(online + '/cc/status', onlinePC.auth, {})).sharing;
    for (const kind of ['screen', 'webcam']) {
        assert.equal((await mainBeat([kind])).active, false);
        const preview = await sharing();
        assert.equal(preview.ready, false);
        assert.equal(preview.screenOn, kind === 'screen');
        assert.equal(preview.webcamOn, kind === 'webcam');
    }
    await onlinePC.confirm(409);
    await ContestModel.edit(domain, new ObjectId(onlineId), { beginAt: new Date(Date.now() - 1000) });
    const started = await request(online + '/cc/status', onlinePC.auth, {});
    assert.equal(started.allowEntryWithMissingMedia, true);
    assert.equal(started.sharing.ready, false);
    const missingMedia = await onlinePC.confirm();
    assert.equal(missingMedia.stage, 'running');
    assert.ok(missingMedia.mediaIssue, 'missing screen signals staff without locking the contestant out');
    assert.ok((await request(online + '/cc/problem', onlinePC.auth, { problem: 'A' })).languages.length);
    assert.equal((await request(online + '/cc-camera', {}, main)).active, true);
    const sockets = [];
    async function share(beat) {
        const ws = new WS(host.replace('http:', 'ws:') + '/d/trial' + online + '/cc-camera/' + beat.token + '/ws');
        sockets.push(ws);
        const [data] = await once(ws, 'message', { signal: AbortSignal.timeout(4500) });
        const config = JSON.parse(data.toString());
        assert.equal(config.type, 'config');
        assert.equal(config.monitorOnly, true);
        assert.equal(config.recording.archive.enabled || config.recording.clips.enabled, false);
        ws.send(JSON.stringify({ type: 'status', streams: beat.streams }));
        return ws;
    }
    try {
        const primary = await share(main);
        const progress = async () => (await request(online + '/cc/status', onlinePC.auth, {})).sharing;
        for (let i = 0; i < 30 && !(await progress()).ready; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal((await progress()).ready, true);
        await request(online + '/cc-camera', {}, { ...main, flow: { screen: 'sending', webcam: 'stalled' }, backlog: 120, recordIssue: true });
        const alarm = await request(online + '/cc/status', onlinePC.auth, {});
        assert.equal(alarm.mediaIssue, '摄像头传输停滞');
        assert.equal(alarm.sharing.health.backlog, 0);
        assert.equal(alarm.sharing.health.screen, 'sending');
        await request(online + '/cc-camera', {}, { ...main, flow: { screen: 'sending', webcam: 'sending' } });
        assert.equal((await request(online + '/cc/status', onlinePC.auth, {})).mediaIssue, '');
        const localPolicy = (await progress()).policyId;
        await request(online + '/cc/capture', onlinePC.auth, { slot: 'rear', policyId: 'stale' }, 403);
        const rear = await camera('rear', localPolicy);
        rear.streams = ['webcam'];
        await request(online + '/cc-camera', {}, rear);
        const secondary = await share(rear);
        for (let i = 0; i < 30 && (await progress()).rearState !== 'online'; i++) await new Promise(r => setTimeout(r, 50));
        assert.equal((await progress()).rearState, 'online');
        const adminDevices = (await request(online + '/live/capture/data', browser)).devices;
        const privateCamera = adminDevices.find(device => device.rear);
        assert.ok(privateCamera?.online);
        assert.equal(privateCamera.url, undefined);
        const removal = await request(online + '/live/capture', browser, {
            operation: 'delete', payload: JSON.stringify({ ids: [privateCamera.id] }),
        });
        assert.equal(removal.deleted, 0);
        assert.equal((await progress()).rearState, 'online');
        assert.equal((await progress()).ready, true);
        const revoked = once(secondary, 'close', { signal: AbortSignal.timeout(4000) });
        const reissued = await camera('rear', localPolicy);
        assert.equal((await revoked)[0], 4004);
        await request(online + '/cc-camera', {}, rear, 403);
        assert.equal((await progress()).ready, true);
        await request(online + '/cc-camera', {}, { ...reissued, stop: true });
        const closed = once(primary, 'close', { signal: AbortSignal.timeout(4000) });
        await request(online + '/cc/closeCapture', onlinePC.auth, { slot: 'main' });
        assert.equal((await closed)[0], 4004);
        await request(online + '/cc-camera', {}, main, 403);
        assert.equal((await request(online + '/cc/problem', onlinePC.auth, { problem: 'A' })).label, 'A');
        const second = await camera('main');
        const newPC = await pair(online, first);
        assert.equal((await newPC.confirm()).stage, 'running');
        await request(online + '/cc-camera', {}, second, 403);
        await request(online + '/cc/exit', newPC.auth, {});
    } finally {
        for (const ws of sockets) ws.terminate();
    }
    const web = await create(Date.now() - 1000);
    const labAccount = await account(804);
    await ContestModel.attend(domain, new (require('hydrooj').ObjectId)(web.split('/')[2]), 804);
    const labProfile = await request(web + '/control/data', browser);
    await request(web + '/control', browser, { operation: 'features', payload: JSON.stringify({
        kind: 'onsite', features: onsite.features, revision: labProfile.services.current.revision,
        _versions: labProfile.versions, _reason: '机房演练',
    }) });
    await request(web + '/problems', labAccount);
    const submission = await request('/p/' + pid + '/submit?tid=' + web.split('/')[2], labAccount, { lang: 'cc', code: code.code });
    assert.ok(submission.rid);
    await control(web, 'cc', 0, browser, 409);
    // Exercise a full web → CC → web → CC outage. Two operators confirming
    // one preview may commit once, no earlier access can be revived by switching back.
    const webId = web.split('/')[2];
    const venueRoute = web + '/workstations/data';
    const seatChange = async ip => request(venueRoute, browser, {
        action: 'venue', revision: (await request(venueRoute, browser)).revision,
        policy: 'manual', seats: '804,东楼,A,A01,' + ip + ',LAB-01',
    });
    await seatChange('');
    const agent = { 'X-HCB-Agent': randomBytes(32).toString('hex') };
    const agentPair = await request('/hcb-agent', agent, { action: 'start', tid: webId });
    const approve = await request(web + '/agent', labAccount);
    await request(web + '/agent', labAccount, { nonce: approve.nonce, code: agentPair.code });
    assert.equal((await request('/hcb-agent', agent, { action: 'heartbeat' })).account, 804);
    const transfer = (payload, status = 200, auth = browser) => request(web + '/control', auth,
        { operation: 'emergency', payload: JSON.stringify(payload) }, status);
    const inspect = { preview: true, mode: 'cc', revision: 0 };
    await transfer(inspect, 403, labAccount);
    const risk = await transfer(inspect);
    assert.equal(risk.agents, 1);
    assert.equal(risk.machines, 1);
    assert.equal(risk.pending, 0);
    assert.ok(!JSON.stringify(risk).includes(agent['X-HCB-Agent']));
    const commit = { ...risk, confirm: true, _reason: '机房入口故障演练' };
    await transfer({ ...commit, _reason: ' ' }, 400);
    await transfer({ ...commit, confirm: false }, 400);
    await transfer({ ...commit, version: 'outdated' }, 409);
    await transfer({ ...commit, expires: Date.now() - 1000 }, 409);
    const both = await Promise.all([transfer(commit, [200, 409]), transfer(commit, [200, 409])]);
    assert.deepEqual(both.sort(), [200, 409]);
    await request('/hcb-agent', agent, { action: 'heartbeat' }, 403);
    await request(web + '/problems', labAccount, undefined, 403);
    const ccAgain = await pair(web, labAccount);
    assert.equal(!!ccAgain.state.takeover, false);
    assert.equal((await ccAgain.confirm()).stage, 'running');
    const back = await transfer({ preview: true, mode: 'web', revision: 1 });
    const key = 'handover/' + webId;
    const receipt = ctx.db.collection('hcb.cc.receipts');
    await receipt.insertOne({ _id: key, tid: webId, domain, team: 804, created: new Date(), state: 'pending', digest: 'test' });
    await transfer({ ...back, confirm: true, _reason: '提交期间' }, 409);
    const pending = await transfer({ preview: true, mode: 'web', revision: 1 });
    assert.equal(pending.pending, 1);
    await transfer({ ...pending, confirm: true, _reason: '恢复浏览器' });
    await request(web + '/cc/status', ccAgain.auth, {}, 403);
    await request('/hcb-agent', agent, { action: 'heartbeat' }, 403);
    // The retained CC machine row belongs to an earlier entry. Reassigning
    // that seat before a new login must still require an explicit confirmation.
    await seatChange('10.0.0.91');
    const renewed = await request(web + '/machine', labAccount);
    assert.equal(renewed.old?.revoked, true);
    await request(web + '/machine', labAccount, { nonce: renewed.nonce, revision: renewed.old.revision });
    await request(web + '/problems', labAccount);
    const final = await transfer({ preview: true, mode: 'cc', revision: 2, cliPrint: true, rear: true });
    assert.ok(!('cliPrint' in final) && !('cliSubmit' in final));
    assert.equal(final.rear, true);
    await transfer({ ...final, rear: false, confirm: true, _reason: '改变后置机位' }, 409);
    assert.equal(final.pending, 1);
    await transfer({ ...final, cliSubmit: true, cliPrint: true, confirm: true, _reason: '恢复监考' });
    await request(web + '/cc/status', ccAgain.auth, {}, 403);
    const activeCC = await pair(web, labAccount);
    assert.equal((await activeCC.confirm()).stage, 'running');
    const after = await request(web + '/cc/history', activeCC.auth, {});
    assert.equal(after.records.length, 1);
    await receipt.deleteOne({ _id: key });
    const emergencyHistory = (await request(web + '/control/history', browser)).entries;
    assert.equal(emergencyHistory.filter(e => e.action === '应急切换参赛入口' && !e.failed).length, 3);
    assert.equal(emergencyHistory[0].reason, '恢复监考');
    const restored = (await request(web + '/control/data', browser)).participation;
    assert.ok(restored.rear && !('cliPrint' in restored) && !('cliSubmit' in restored));
    assert.ok(emergencyHistory.every(e => e.changes.every(change => !['终端交题', '终端打印'].includes(change.label))));
    console.log('OK emergency entry CAS, concurrent confirmation, stale Agent and CC revocation, receipts and history');
    await require('./reconciliation-hydro.cjs')({ ctx, request, browser, first, withCli, printOnly, future, path, domain, result, attempt, web });
    await require('./jury-hydro.cjs')({ ctx, request, browser, first, domain, pid, warmup, onsite });
    if (process.env.HCB_CC_LOAD) {
        const monitor = process.env.HCB_CC_MONITOR === '1'
            ? require('./cc-load-monitor.cjs')({ ctx, domain, request, browser, host, WS }) : null;
        try {
            await require('./cc-load.cjs')({ ctx, domain, request, account, pair, pid, control, code, browser, monitor });
        } finally {
            monitor?.dispose();
        }
    }
    console.log('OK HCB CC exclusive entry, handover, receipt and account-only records verified');
};
