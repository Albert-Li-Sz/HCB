// Run through the actual Hydro HTTP, user, domain, ACL and MongoDB layers.
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');

async function readFiles(bytes) {
    const { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } = require('@zip.js/zip.js');
    const zip = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
    const files = new Map();
    try {
        for (const entry of await zip.getEntries())
            if (!entry.directory) {
                files.set(entry.filename, Buffer.from(await entry.getData(new Uint8ArrayWriter(), { checkSignature: true })));
            }
    } finally {
        await zip.close();
    }
    return files;
}

async function readBundle(bytes) {
    const files = await readFiles(bytes);
    const sums = files.get('SHA256SUMS').toString().trim().split('\n');
    assert.equal(sums.length, files.size - 1);
    for (const line of sums) {
        const [hash, path] = line.split('  ');
        assert.equal(createHash('sha256').update(files.get(path)).digest('hex'), hash);
    }
    return files;
}

async function checkUserManagement(request, browser) {
    const { UserModel, DomainModel, PRIV, PERM, TokenModel } = require('hydrooj');
    const uid = 423;
    await UserModel.create('profile@example.invalid', 'ProfileTest', randomUUID(),
        uid, '127.0.0.1', PRIV.PRIV_USER_PROFILE);
    const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid, scope: PERM.PERM_ALL.toString() });
    const restricted = { cookie: 'sid=' + sid };
    const base = '/manage/xcpcio-users';
    const history = base + '/data?tab=profile-history&id=' + uid;
    const get = async (q = 'ProfileTest') => (await request(base + '/data?q=' + encodeURIComponent(q), browser))
        .users.find(row => row._id === uid).profile;
    const post = (operation, data, status = 200) =>
        request(base, browser, { operation, payload: JSON.stringify({ uid, ...data }) }, status);
    await request(history, restricted, undefined, 403);
    await request(base, restricted, { operation: 'profile_lock', payload: JSON.stringify({ uid, locked: true }) }, 403);
    const original = await get();
    assert.equal(original.locked, false);
    await post('profile_lock', { uid: 82, before: original, locked: true }, 403);
    await post('update_user', { before: original, edit: { gender: 2 } }, 400);
    await post('update_user', { edit: { school: '南京大学' } }, 409);
    await post('update_user', { before: original, edit: {
        displayName: '李同学', school: '南京大学', gender: 0, major: '计科', enrollmentYear: '2024级', studentId: 'Ｓ００１',
    } });
    const before = await get('计科');
    assert.equal(before.percent, 100);
    assert.equal(before.gender, 0);
    assert.equal(before.enrollmentYear, '2024');
    assert.equal((await DomainModel.collUser.findOne({ domainId: 'trial', uid })).displayName, '李同学');
    const account = await UserModel.coll.findOne({ _id: uid });
    assert.equal(account.school, '南京大学');
    assert.equal(account.studentId, 'S001');
    await post('profile_lock', { before: original, locked: true }, 409);
    await post('profile_lock', { before, locked: true });
    const locked = await get();
    assert.equal(locked.locked, true);
    await post('update_user', { before: locked, edit: { school: '东南大学' } }, 409);
    await post('profile_lock', { before: locked, locked: false });
    const race = await Promise.all(['乙同学', '丙同学'].map(displayName =>
        post('update_user', { before, edit: { displayName } }, [200, 409])));
    assert.deepEqual(race.sort(), [200, 409]);
    const updated = await get();
    assert.ok(['乙同学', '丙同学'].includes(updated.displayName));
    assert.deepEqual(updated, { ...before, displayName: updated.displayName });
    const log = await request(history, browser);
    assert.equal(log.total, 4);
    assert.deepEqual(log.history.map(row => row.action), ['Admin edit', 'Profile unlocked', 'Profile locked', 'Admin edit']);
    assert.deepEqual(log.history[0].diff, [{ field: 'displayName', before: '李同学', after: updated.displayName }]);
    assert.ok(log.history.every(row => row.actor === 82));

    // The legacy Onsite form posts all visible fields even when only an IP or seat changes.
    const onsite = '/manage/xcpcio-onsite';
    const save = (payload, status = 200) => request(onsite, browser,
        { operation: 'save_onsite', payload: JSON.stringify(payload) }, status);
    const row = { id: 'onsite423', name: 'TeamOnsite423', displayName: '南京队', school: '南京大学' };
    await save({ row: { ...row, school: '<非法>' } }, 400);
    assert.equal(await UserModel.coll.findOne({ mail: row.id + '@onsite.local' }), null);
    await save({ row });
    const read = async () => (await request(onsite + '/data?q=' + row.id, browser)).rows[0];
    const editUid = (await read()).uid;
    const readProfile = async () => (await request(base + '/data?q=' + row.name, browser)).users[0].profile;
    await post('profile_lock', { uid: editUid, before: await readProfile(), locked: true });
    await save({ editUid, row: { ...row, school: '其他学校', name: 'ShouldNotRename' } }, 409);
    await save({ editUid, row: { ...row, displayName: '改名' } }, 409);
    await save({ editUid, row: { ...row, seat: 'A-01', members: ['乙'] }, ips: ['192.0.2.77'] });
    const unchanged = await read();
    assert.equal(unchanged.name, row.name);
    assert.equal(unchanged.seat, 'A-01');
    assert.deepEqual(unchanged.members, ['乙']);
    assert.deepEqual(unchanged.ips, ['192.0.2.77']);
    await post('profile_lock', { uid: editUid, before: await readProfile(), locked: false });
    await save({ editUid, row: { ...row, school: '东南大学' } });
    const audit = await request(base + '/data?tab=profile-history&id=' + editUid, browser);
    assert.equal(audit.total, 4);
    assert.equal(audit.history[0].actor, 82);
    assert.deepEqual(audit.history[0].diff, [{ field: 'school', before: '南京大学', after: '东南大学' }]);
    const onsiteAccount = await UserModel.coll.findOne({ _id: editUid });
    assert.equal(onsiteAccount.contestMode, 'trial');
    assert.equal(onsiteAccount.mail, row.id + '@onsite.local');
}

module.exports = async function management({ ctx, tid, path, request, app, browser, first, second, uid, connect }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    assert.equal(ctx.db.db.databaseName, process.env.TRIAL_DB);
    const { ContestModel, ProblemModel, DomainModel, ObjectId } = require('hydrooj');
    await checkUserManagement(request, browser);
    await DomainModel.setUserRole('trial', 83, 'default', true);
    const call = (route, body, credentials = app, status = 200) => request(path + route, credentials, body, status);
    const add = (params = {}) =>
        ContestModel.add(
            'trial',
            'Upcoming',
            'description',
            82,
            'acm',
            new Date(Date.now() + 86400000),
            new Date(Date.now() + 104400000),
            [],
            false,
            params,
        );
    for (const i of [1, 2]) await ProblemModel.add('trial', 'P' + i, 'Problem ' + i, 'Example', 82);
    const staff = 'workstations/staff',
        seats = 'workstations/seats',
        map = 'workstations/map';
    const profile = await call('control/data?view=profile');
    assert.equal(profile.canGrant, true);
    assert.equal(profile.manager, true);
    const access = await call(staff);
    assert.equal(access.jobs.presence, '机位监控');
    const grant = async (jobs) => call(staff, { action: 'grant', uid, jobs, revision: (await call(staff)).revision });
    await grant(['presence', 'overview', 'exports']);
    assert.equal((await call(staff)).staff[0].uid, uid);
    for (const route of [staff, 'qualification', 'control/audit', 'control/divisions', 'control/copy', seats])
        await call(route, undefined, first, 403);
    await call(staff, { action: 'grant', uid, jobs: ['watch'], revision: access.revision }, second, 403);
    await call(map, { action: 'layout', mode: 'clear', room: 'Lab', zone: 'A', revision: 1 }, first, 403);
    const current = await call(map);
    const layout = {
        action: 'layout',
        mode: 'generate',
        room: 'Lab',
        zone: 'A',
        prefix: 'A',
        count: 12,
        columns: 4,
        revision: current.revision,
    };
    await call(map, layout);
    await call(map, layout, app, 409);
    const bulk = {
        action: 'preview_seats',
        seats: '83,Lab,A,A02,192.0.2.50,PC-02,manual',
        policy: 'manual',
        revision: (await call(seats)).revision,
    };
    const before = await call(seats);
    const check = await call(seats, bulk);
    assert.equal(check.added, 1);
    assert.equal(check.preview, true);
    assert.deepEqual(await call(seats), before);
    await call(seats, { ...bulk, action: 'venue' });
    const plan = await call(map);
    const assigned = plan.positions;
    const unchanged = await call(map + '?layout=' + plan.layout);
    assert.deepEqual(unchanged, { unchanged: true, layout: plan.layout });
    const restricted = await call(map + '?layout=' + plan.layout, undefined, first);
    assert.notEqual(restricted.layout, plan.layout);
    assert.ok(restricted.positions.every((p) => !p.assignment));
    assert.equal((await call(map + '?layout=' + restricted.layout, undefined, first)).unchanged, true);
    assert.equal(assigned.length, 12);
    assert.equal(assigned[1].assignment.ip, '192.0.2.50');
    assert.equal((await call(map, undefined, first)).positions[1].assignment, undefined);
    assert.equal((await call('presence/data', undefined, second)).zones[0].teams[0].seatUid, 83);
    const readiness = await call('control/checks?view=full', undefined, first);
    assert.equal(readiness.report.items.find((i) => i.title === '题目可用性').state, 'ok');
    assert.ok(readiness.report.items.some((i) => i.title === '赛后成绩快照'));
    const divisions = () => call('control/divisions');
    const save = (action, body, version, status = 200) =>
        call('control', { operation: 'divisions', payload: JSON.stringify({ action, ...body, version }) }, app, status);
    const original = await divisions();
    assert.equal(original.teams[0].id, '83');
    const board = { name: '新生组', teamIds: ['83'] };
    await save('create', board, original.version);
    await save('create', board, original.version, 409);
    const created = await divisions();
    const id = created.manualBoards[0].id;
    assert.deepEqual(created.boardAwards['manual-' + id].medals, { gold: 0, silver: 0, bronze: 0 });
    await save('awards', { id, rules: { firstSolve: true } }, created.version);
    assert.equal((await divisions()).boardAwards['manual-' + id].firstSolve, true);
    const award = { name: '新人奖', board: 'manual-' + id, kind: 'manual', teamIds: ['83'] };
    await save('special', { award }, (await divisions()).version);
    assert.equal((await divisions()).specialAwards[0].name, award.name);
    await save('edit', { ...board, id, teamIds: [] }, (await divisions()).version, 400);
    const copy = 'control/copy';
    assert.ok((await call(copy)).canCreate);
    await call(copy + '?after=invalid', undefined, app, 400);
    // More than one page with an identical start time. A timestamp alone would lose the rest.
    const start = new Date(Date.now() + 86400000);
    const targets = Array.from({ length: 53 }, () => new ObjectId());
    const { DocumentModel } = require('hydrooj');
    const contests = ctx.db.collection('document');
    await contests.insertMany(
        targets.map((docId, i) => ({
            _id: docId,
            docId,
            domainId: 'trial',
            docType: DocumentModel.TYPE_CONTEST,
            title: 'Parallel ' + i,
            owner: 82,
            rule: 'acm',
            pids: [],
            attend: 0,
            beginAt: start,
            endAt: new Date(+start + 3600000),
        })),
    );
    const one = await call(copy);
    assert.equal(one.targets.length, 50);
    const two = await call(copy + '?after=' + one.next);
    assert.equal(two.next, '');
    const ids = [...one.targets, ...two.targets].map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const target of targets) assert.ok(ids.includes(String(target)));
    await contests.deleteMany({ _id: { $in: targets } });
    const template = {
        mode: 'create',
        title: 'Clone',
        beginAt: new Date(Date.now() + 7200000).toISOString(),
        endAt: new Date(Date.now() + 10800000).toISOString(),
    };
    const preview = (input, status = 200) => call(copy, { ...input, action: 'preview' }, app, status);
    const apply = (input, p, status = 200) => call(copy, { ...input, action: 'apply', version: p.version }, app, status);
    const drafts = [];
    const reject = ctx.on('contest/before-edit', async (doc) => {
        if (!doc.title.startsWith('Probe draft ')) return;
        drafts.push(doc.docId);
        if (doc.title.endsWith('changed'))
            await ctx.db.collection('document').updateOne({ _id: doc._id }, { $set: { title: 'Keep this draft' } });
        throw Object.assign(Error('Another plugin rejected the draft'), { status: 409 });
    });
    try {
        for (const title of ['Probe draft rejected', 'Probe draft changed']) {
            const input = { ...template, title };
            await apply(input, await preview(input), 409);
        }
    } finally {
        reject();
    }
    assert.equal(drafts.length, 2);
    assert.equal(await ctx.db.collection('document').findOne({ docId: drafts[0] }), null);
    const preserved = await ContestModel.get('trial', drafts[1]);
    assert.equal(preserved.title, 'Keep this draft');
    assert.equal(preserved.assign.length, 1);
    const p = await preview(template);
    assert.equal(p.preview.problems, 0);
    assert.equal(p.preview.omitted, 1);
    assert.equal(p.preview.seats, 12);
    await apply({ ...template, problems: true }, p, 409);
    const done = await apply(template, p);
    assert.equal((await apply(template, p)).id, done.id);
    const cloned = await ContestModel.get('trial', new ObjectId(done.id));
    assert.equal(cloned.title, 'Clone');
    assert.deepEqual(cloned.pids, []);
    assert.equal(cloned.assign.length, 1);
    assert.deepEqual((await request('/contest/' + done.id + '/workstations/staff')).staff, []);
    const empty = (await request('/contest/' + done.id + '/workstations/map')).positions;
    assert.equal(empty.length, 12);
    assert.ok(empty.every((v) => !v.uid && !v.assignment));
    const clonedRules = await request('/contest/' + done.id + '/control/divisions');
    assert.equal(clonedRules.boardAwards['manual-' + id].firstSolve, true);
    assert.deepEqual(clonedRules.manualBoards[0].teamIds, []);
    assert.deepEqual(clonedRules.specialAwards, []);
    const lookup = '/hcb-desktop/contests?tid=' + done.id;
    assert.deepEqual(
        (await request(lookup)).contests.map((c) => c.id),
        [done.id],
    );
    assert.deepEqual((await request(lookup, first)).contests, []);
    const copiedPath = '/contest/' + done.id + '/control';
    const view = async () => (await request(copiedPath + '/data?view=settings')).schedule;
    const schedule = await view();
    assert.equal(schedule.staged, true);
    assert.equal(schedule.locked, '');
    const edit = (fields, status = 200, auth = app) =>
        request(copiedPath, auth, { operation: 'schedule', payload: JSON.stringify({ ...schedule, ...fields }) }, status);
    await edit({ open: true }, 400);
    await edit({ pids: [1, 1] }, 400);
    await edit({ pids: [1000000] }, 400);
    await edit({ pids: [1], lockAt: schedule.beginAt }, 400);
    await edit({ pids: [2, 1] }, 403, first);
    await edit({ pids: [2, 1], title: 'Ready', open: true, lockAt: new Date(+cloned.endAt - 60_000).toISOString() });
    await edit({ pids: [1] }, 409);
    const open = await view();
    assert.equal(open.staged, false);
    assert.equal(open.restricted, false);
    assert.deepEqual(open.pids, [2, 1]);
    assert.equal(open.title, 'Ready');
    assert.equal(+new Date(open.lockAt), +cloned.endAt - 60_000);
    // Isolate a print rehearsal from both the source event and the newly copied venue.
    const rehearsal = await add();
    const { builtIn } = require(global.addons['hydro-scoreboard-xcpcio-plus'] + '/lib/contest-features.ts');
    // Verify the same incremental operation through both real Hydro transports.
    const incremental = await add();
    await ContestModel.edit('trial', incremental, { allowPrint: false, xcpcioProfile: { ...builtIn('training'), revision: 1 } });
    const admin = '/contest/' + incremental + '/control';
    const readConfig = () => request(admin + '/data?view=settings');
    const enable = (feature, revision, options = {}) => ({
        operation: 'enable_feature', payload: JSON.stringify({ feature, revision, ...options }),
    });
    await call('control', enable('desk', 1), first, 403);
    await request('/contest/' + incremental + '/balloons/data', browser, undefined, 404);
    const initial = await readConfig();
    const prepare = enable('balloons', 1, { start: false, _versions: initial.versions });
    assert.equal((await request(admin, browser, prepare)).revision, 2);
    await request(admin, app, prepare, 409);
    const paused = await readConfig();
    assert.equal(paused.services.current.features.balloons, true);
    assert.equal(paused.balloons.enabled, false);
    const preparedChecks = (await request(admin + '/checks?view=full')).report.items;
    const preparedBalloons = preparedChecks.find(i => i.title === '气球小票');
    assert.equal(preparedBalloons.paused, true);
    assert.match(preparedBalloons.detail, /暂不配送/);
    assert.equal(preparedChecks.find(i => i.title === '文档打印').paused, undefined);
    assert.equal((await request(admin, app, enable('print', 2, { start: true, _versions: paused.versions }))).revision, 3);
    const configured = await readConfig();
    assert.equal(configured.contest.allowPrint, true);
    assert.equal(configured.balloons.enabled, false);
    assert.deepEqual(configured.services.current.features, { ...initial.services.current.features, print: true, balloons: true });
    await request(admin, browser, enable('jury', 3, { features: initial.services.current.features }), 400);
    assert.equal((await request(admin, app, enable('desk', 3))).revision, 4);
    assert.equal((await readConfig()).services.current.features.jury, false);

    // Admission permissions and Agent availability are separate even though they share a menu entry.
    const participant = (revision, patch) => ({
        operation: 'participation', payload: JSON.stringify({ mode: 'cc', revision, ...patch }),
    });
    assert.match(configured.links.submit, /\/submit-client$/);
    const notices = { contact: '现场举手', retention: '赛后清理' };
    await request(admin, browser, participant(0, { ...notices, cliPrint: true, rear: true }));
    const beforeLegacy = await readConfig();
    assert.equal(beforeLegacy.links.submit, null);
    assert.equal(beforeLegacy.participation.rear, true);
    assert.equal(beforeLegacy.participation.contact, undefined);
    assert.ok(!('cliSubmit' in beforeLegacy.participation) && !('cliPrint' in beforeLegacy.participation));
    await request(admin, browser, participant(1, { ...notices, cliSubmit: true }));
    const afterLegacy = await readConfig();
    assert.deepEqual(afterLegacy.participation, { ...beforeLegacy.participation, revision: 2 });
    assert.deepEqual(afterLegacy.services.current, beforeLegacy.services.current);
    assert.equal(afterLegacy.services.current.features.submit, false);
    await request(admin, browser, participant(1, { cliPrint: false }), 409);

    // The setup editor needs an explicit feature gate for each track and for live video.
    assert.equal((await request(admin, browser, enable('recording', 4))).revision, 5);
    const video = '/contest/' + incremental + '/live/capture/data';
    const recordingOnly = await request(video, browser);
    assert.equal(recordingOnly.canManageFeatures, true);
    assert.equal(recordingOnly.allowArchive, true);
    assert.equal(recordingOnly.allowClips, false);
    assert.equal(recordingOnly.allowLive, false);
    assert.equal(recordingOnly.settings.enabled, false);
    assert.equal((await request(admin, app, enable('live', 5))).revision, 6);
    const withLive = await request(video, browser);
    assert.equal(withLive.allowLive, true);
    assert.equal(withLive.settings.enabled, false);
    assert.equal(withLive.allowClips, false);

    const editConfig = (operation, fields, versions) => request(admin, browser, {
        operation, payload: JSON.stringify({ ...fields, _versions: versions }),
    });
    const saveFeatures = ({ services: { current }, versions }, changes) => editConfig('features', {
        kind: current.kind, revision: current.revision, features: { ...current.features, ...changes },
    }, versions);
    const printing = await readConfig();
    await editConfig('print', { allowPrint: false }, printing.versions);
    // A different operator may still have the version from before the intake was paused.
    await saveFeatures(printing, { overview: false });
    const afterSave = await readConfig();
    assert.deepEqual(afterSave.services.current.features, { ...printing.services.current.features, overview: false });
    assert.equal(afterSave.contest.allowPrint, false);
    assert.equal(afterSave.balloons.enabled, false);
    await editConfig('print', { allowPrint: true }, afterSave.versions);
    await editConfig('balloons', { enabled: true }, afterSave.versions);
    await saveFeatures(await readConfig(), { print: false, balloons: false });
    const disabled = await readConfig();
    assert.equal(disabled.services.current.features.print, false);
    assert.equal(disabled.services.current.features.balloons, false);
    assert.equal(disabled.contest.allowPrint, false);
    assert.equal(disabled.balloons.enabled, false);
    await saveFeatures(disabled, { print: true, balloons: true });
    const ready = await readConfig();
    assert.equal(ready.services.current.features.print, true);
    assert.equal(ready.services.current.features.balloons, true);
    assert.equal(ready.contest.allowPrint, false);
    assert.equal(ready.balloons.enabled, false);

    await ContestModel.edit('trial', rehearsal, { allowPrint: true, xcpcioProfile: { ...builtIn('onsite'), revision: 1 } });
    const key = 'trial/' + rehearsal;
    const checkPrinter = async (name) =>
        (await request('/contest/' + rehearsal + '/control/checks?view=full')).report.items.find((i) => i.title === name);
    const hosts = ctx.db.collection('xcpcio.print.servers');
    const delivery = ctx.db.collection('xcpcio.balloon.settings');
    assert.equal((await checkPrinter('气球小票')).state, 'off');
    assert.equal(await delivery.findOne({ _id: key }), null, 'Checking an unused printer must not create an access key');
    const printer = new ObjectId();
    const spare = new ObjectId();
    const host = {
        lastSeen: new Date(),
        enabled: true,
        name: '热敏机',
        contests: [key],
        client: { capabilities: ['receipt'] },
        jobs: ['receipts'],
        printers: [
            { name: 'A4', status: 'idle' },
            { name: 'Thermal', status: 'idle' },
        ],
        preferences: { Thermal: { kind: 'receipt', enabled: true }, A4: { kind: 'document', enabled: true } },
    };
    await hosts.insertMany([
        { ...host, _id: printer },
        { ...host, _id: spare, contests: ['trial/' + tid] },
    ]);
    const rules = [{ name: 'A区', zones: ['A'], printers: [{ server: String(printer), printer: 'Thermal' }] }];
    await delivery.insertOne({ _id: key, settings: { enabled: true, tickets: { enabled: true, rules } } });
    assert.equal((await checkPrinter('文档打印')).state, 'blocked', 'Receipt-only workstation must not count as A4');
    assert.equal((await checkPrinter('气球小票')).state, 'ok');
    const changeHost = (id, changes) => hosts.updateOne({ _id: id }, { $set: changes });
    await changeHost(printer, { paused: true });
    assert.match((await checkPrinter('气球小票')).detail, /0 台小票机可用.*1 条分单规则/);
    await changeHost(spare, { contests: [key] });
    assert.equal((await checkPrinter('气球小票')).state, 'blocked', 'A different queue cannot cover an explicit rule');
    await changeHost(printer, { paused: false, jobs: ['documents'] });
    assert.equal((await checkPrinter('文档打印')).state, 'ok');
    assert.match((await checkPrinter('气球小票')).detail, /1 台小票机可用.*1 条分单规则/);
    await changeHost(printer, { jobs: ['receipts', 'documents'], printers: [] });
    assert.equal((await checkPrinter('气球小票')).state, 'blocked');
    await changeHost(printer, { printers: host.printers });
    assert.equal((await checkPrinter('气球小票')).state, 'ok');
    await hosts.deleteMany({ _id: { $in: [printer, spare] } });
    await delivery.deleteOne({ _id: key });
    const target = await add({ assign: ['private'] });
    const old = await ContestModel.get('trial', target);
    const reuse = { mode: 'existing', target: String(target), problems: true };
    const existing = await preview(reuse);
    assert.equal(existing.preview.problems, 2);
    // A parallel edit after the preview must survive even if the template's subdocuments have been written.
    const changed = ctx.on('contest/before-edit', async (doc) => {
        if (String(doc.docId) !== String(target)) return;
        await ctx.db.collection('document').updateOne({ _id: doc._id }, { $set: { title: 'Another organizer' } });
    });
    try {
        await apply(reuse, existing, 409);
    } finally {
        changed();
    }
    assert.equal((await ContestModel.get('trial', target)).title, 'Another organizer');
    for (const name of ['hcb.venues', 'xcpcio.enhanced.settings', 'xcpcio.balloon.settings'])
        assert.equal(await ctx.db.collection(name).findOne({ _id: 'trial/' + target }), null);
    await ContestModel.edit('trial', target, { title: old.title, hcbEntry: { mode: 'web', revision: 0, editor: 'both' } });
    let after;
    const saved = ctx.on('contest/edit', (doc) => {
        if (String(doc.docId) === String(target)) after = doc;
    });
    assert.equal((await apply(reuse, await preview(reuse))).id, String(target));
    saved();
    assert.equal(after.hcbEntry.revision, 1);
    assert.deepEqual(after.pids, [1, 2]);
    const updated = await ContestModel.get('trial', target);
    for (const key of ['title', 'beginAt', 'endAt', 'assign', 'owner', 'content']) assert.deepEqual(updated[key], old[key]);
    assert.deepEqual(updated.pids, [1, 2]);
    await preview(reuse, 409);
    const existingPath = '/contest/' + target + '/control';
    const existingSchedule = (await request(existingPath + '/data?view=settings')).schedule;
    assert.equal(existingSchedule.staged, false);
    await request(
        existingPath,
        app,
        { operation: 'schedule', payload: JSON.stringify({ ...existingSchedule, open: true }) },
        400,
    );
    assert.deepEqual((await ContestModel.get('trial', target)).assign, ['private']);
    const custom = await add({ pids: [2] });
    await ContestModel.edit('trial', custom, { pids: [2] });
    await preview({ ...reuse, target: String(custom) }, 409);
    const targetOptions = { ...reuse, target: String(custom), problems: false };
    // A simple visit to the results page pins a temporary export. Only
    // deliberately saved snapshots make an empty target ineligible.
    const pinned = await request('/contest/' + custom + '/results/bundle', app, { action: 'preview', source: 'current' });
    const snapshots = ctx.db.collection('xcpcio.results.snapshots');
    const temporary = await snapshots.findOne({ _id: pinned.snapshot });
    assert.ok(temporary.expiresAt instanceof Date);
    await preview(targetOptions);
    const permanent = await add();
    await snapshots.insertOne({ _id: 'manual-' + permanent, domainId: 'trial', contestId: String(permanent), reason: 'manual' });
    await preview({ ...targetOptions, target: String(permanent) }, 409);
    const reserved = await preview(targetOptions);
    await ContestModel.attend('trial', custom, 83);
    await apply(targetOptions, reserved, 409);
    const bundle = 'results/bundle';
    const submitted = ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 600);
    const lost = ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 590);
    const privateSource = 'int main() { return 0; } // private test submission';
    const journal = [submitted, lost].map((rid) => ({ rid, pid: 1, status: 1, score: 100, lang: 'cpp' }));
    await ContestModel.setStatus('trial', tid, 83, { journal });
    await ctx.db.collection('record').insertOne({
        _id: submitted,
        uid: 83,
        domainId: 'trial',
        contest: tid,
        code: privateSource,
        pid: 1,
        lang: 'cpp',
        status: 1,
    });
    const rights = await call(bundle, undefined, first);
    assert.deepEqual(rights.rights, { code: false, dq: false, recordings: false });
    const scope = { action: 'preview', source: 'current' };
    await call(bundle, { ...scope, choice: { code: false, dq: true, recordings: false } }, first, 403);
    const limited = await call(bundle, scope, first);
    assert.deepEqual(limited.included, []);
    const file = (id) => 'results/export/bundle?board=all&source=' + id + '&mode=all';
    await call(file(limited.id), undefined, second, 403);
    const publicFiles = await readBundle(await call(file(limited.id), undefined, first));
    assert.ok(![...publicFiles.keys()].some((name) => name.startsWith('受限/')));
    assert.ok(![...publicFiles.values()].some((value) => value.includes(privateSource)));
    assert.ok(JSON.parse(publicFiles.get('成绩/快照.json')).submissions.some((s) => s.submission_id === String(submitted)));
    const records = ctx.db.collection('xcpcio.recording.segments');
    const end = Date.now() - 150000;
    const contestKey = 'trial/' + tid;
    // Keep markers distinct from the print task IDs used in desktop-hydro.
    const nodes = ['a91f'.repeat(6), 'b70e'.repeat(6)];
    await records.insertMany(
        [...nodes, nodes[1], nodes[0], nodes[1]].map((node, i) => ({
            _id: 'archive-' + i,
            contestKey,
            teamUid: i === 2 ? 84 : 83,
            stream: 'screen',
            kind: 'archive',
            device: 'private-device',
            deleting: i === 4,
            startAt: end + i * 10000,
            endAt: end + (i + 1) * 10000,
            createdAt: i === 3 ? Date.now() + 60000 : end,
            bytes: 32,
            mime: 'video/webm',
            path: 'relay/' + node + '/' + 'c'.repeat(31) + i + '/' + 'e'.repeat(64),
        })),
    );
    assert.equal((await call('qualification?view=desktop')).teams[0].id, '83');
    await call('qualification', { action: 'disqualify', uid: 83, revision: 0, reason: 'invalid grant' }, first, 403);
    const beforeRuling = await call(bundle, scope);
    const reason = 'private note not for log';
    await call('qualification', { action: 'disqualify', uid: 83, revision: 0, reason });
    await call(file(beforeRuling.id), undefined, app, 409);
    const full = await call(bundle, scope);
    assert.equal(full.included.length, 3);
    await call(file(full.id), undefined, browser, 403);
    const files = await readBundle(await call(file(full.id)));
    assert.equal(JSON.parse(files.get('受限/取消资格.json'))[0].reason, reason);
    const sources = await readFiles(files.get('受限/提交代码.zip'));
    assert.ok(
        [...sources.values()].some((value) => value.toString() === privateSource),
        'Keep DQ submissions in the code archive',
    );
    const missing = sources
        .get('提交记录.csv')
        .toString()
        .split('\n')
        .find((row) => row.includes(String(lost)));
    assert.match(missing || '', /缺失/);
    const cdp = await readFiles(files.get('成绩/CDP.zip'));
    assert.ok(!cdp.get('event-feed.ndjson').includes(String(submitted)));
    assert.ok(![...cdp.values()].some((value) => value.includes(reason)));
    assert.equal(JSON.parse(files.get('成绩/快照.json')).standings.length, 0);
    const index = files.get('受限/录像/分段索引.jsonl').toString();
    assert.deepEqual(
        index
            .trim()
            .split('\n')
            .map((s) => JSON.parse(s).node)
            .sort(),
        nodes,
    );
    assert.ok(!index.includes('private-device'));
    const summary = JSON.parse(files.get('受限/录像/完整性报告.json'));
    assert.equal(summary.receipts, 2);
    assert.equal(summary.bytes, 64);
    assert.equal(summary.missingHash, 0);
    assert.ok(![...files.keys()].some((name) => /\.webm|\.mp4/.test(name)));
    // Keep the same workstation and the export job. Revoking just replay
    // invalidates the old preview without removing the ability to export results.
    await grant(['exports', 'replay']);
    const mediaScope = await call(bundle, scope, first);
    assert.equal(mediaScope.included.length, 1);
    await grant(['exports']);
    await call(file(mediaScope.id), undefined, first, 403);
    assert.deepEqual((await call(bundle, scope, first)).included, []);
    await call('qualification', { action: 'restore', uid: 83, revision: 1 });
    await grant([]);
    await call(file(limited.id), undefined, first, 403);
    await call(map, undefined, second, 403);
    const log = await call('control/audit');
    assert.ok(
        log.entries.some((e) => e.scope === 'roles' && e.uid === 82 && e.outcome === 'ok' && e.device.startsWith('Desktop ')),
    );
    assert.ok(log.entries.some((e) => e.scope === 'results' && e.outcome === 'ok' && e.target === '提交代码、DQ 原因、录像索引'));
    assert.ok(log.entries.some((e) => e.scope === 'results' && e.outcome === 'ok' && e.target === '仅成绩与榜单文件'));
    assert.ok(!JSON.stringify(log).includes(full.id));
    for (const [label, hidden] of Object.entries({ preview: mediaScope.id, source: privateSource, device: 'private-device', ...nodes })) {
        assert.ok(!JSON.stringify(log).includes(hidden), 'unexpected audit field ' + label + ' in ' +
            log.entries.filter(row => JSON.stringify(row).includes(hidden)).map(row => row.scope + '-' + row.action).join(', '));
    }
    assert.ok(log.entries.some((e) => e.scope === 'qualification' && e.target === 'UID 83' && e.action.includes('取消资格')));
    assert.ok(!JSON.stringify(log).includes(reason));
    assert.ok(log.entries.some((e) => e.outcome === 'failed'));
    assert.ok(!JSON.stringify(log).includes(bulk.seats));
    assert.ok(!JSON.stringify(log).includes(app['X-HCB-Desktop']));
    const denied = (await call('control/audit?uid=' + uid + '&outcome=denied')).entries;
    assert.equal(denied.filter((e) => e.scope === 'seats' && e.status === 403).length, 1);
    assert.equal(denied.filter((e) => e.scope === 'roles' && e.status === 403).length, 1);
    assert.equal(new Set(denied.map((e) => e.device)).size, 2);
    const filtered = await call('control/audit?scope=roles&uid=82&outcome=ok');
    assert.ok(filtered.entries.length >= 2 && filtered.entries.every((e) => e.uid === 82 && e.scope === 'roles'));
    const dest = await request('/contest/' + done.id + '/control/audit');
    assert.ok(dest.entries.some((e) => e.target === String(tid)));
    const secondDevice = await connect(browser);
    const version = (await call(map)).revision;
    const responses = await Promise.all(
        [app, secondDevice].map((headers) =>
            request(path + map, headers, { ...layout, revision: version, prefix: 'B' }, [200, 409]),
        ),
    );
    assert.deepEqual(responses.sort(), [200, 409]);
    await require('./standby-hydro.cjs')({ ctx, request, app, first });
};
