// Cross-version checks use real HTTP handlers and the same throwaway database.
// All credentials below are generated in this test. Nothing touches the update channel.
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');

module.exports = async function upgrade(ctx, phase, baseline, candidate) {
    await require('./hydro-http.cjs')(ctx);
    const root = global.addons['hydro-scoreboard-xcpcio-plus'];
    const { version } = require(root + '/package.json');
    const previous = phase === 'prepare' || phase === 'rollback';
    // The unreleased development tree and the most recent release can have
    // the same semver. Still prove that we loaded the intended implementation.
    if (baseline === candidate) assert.equal(require('node:fs').existsSync(root + '/lib/deploy-enrollment.ts'), !previous);
    assert.equal(version, previous ? baseline : candidate);
    const [client, build] = {
        '2.7.1': ['0.8.1', 14], '2.8.0-rc.1': ['0.9.0-rc.1', 15], '2.8.0-rc.2': ['0.9.0-rc.2', 16],
        '2.8.0-rc.3': ['0.9.0-rc.3', 17], '2.8.0-rc.4': ['0.9.0-rc.4', 18], '2.8.0-rc.5': ['0.9.0-rc.5', 19],
        '2.8.0-rc.6': ['0.9.0-rc.6', 20],
        '2.8.0-rc.7': ['0.9.0-rc.7', 21], '2.8.0-rc.8': ['0.9.0-rc.8', 22], '2.8.0': ['0.9.0', 23],
    }[baseline];
    const supportsCliPrint = build >= 15 && build < 19;
    const { segmentId } = require(root + '/lib/recording-store');
    const segments = ctx.db.collection('xcpcio.recording.segments');
    const { ContestModel, DomainModel, ProblemModel, RecordModel, UserModel, TokenModel, PRIV, PERM } = require('hydrooj');
    ctx.Route('contest_print', '/contest/:tid/print', require('hydrooj/src/handler/contest').ContestPrintHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('problem_submit', '/p/:pid/submit', require('hydrooj/src/handler/problem').ProblemSubmitHandler, PERM.PERM_SUBMIT_PROBLEM);
    ctx.Route('record_detail', '/record/:rid', require('hydrooj/src/handler/record').RecordDetailHandler);
    const framework = require('node:module').createRequire(require.resolve('hydrooj/package.json'))('@hydrooj/framework');
    const server = framework.httpServer.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const host = 'http://127.0.0.1:' + server.address().port;
        const domain = 'trial', old = ctx.db.collection('test.upgrade.contest');
        const setup = phase === 'prepare';
        const state = setup ? { _id: 'cc' } : await old.findOne({ _id: 'cc' });
        const session = async uid => {
            const [sid] = await TokenModel.add(TokenModel.TYPE_SESSION, 600, { uid, scope: PERM.PERM_ALL.toString() });
            return { cookie: 'sid=' + sid };
        };
        if (setup) {
            for (const [uid, priv] of [[0, 0], [82, PRIV.PRIV_ALL], [801, PRIV.PRIV_USER_PROFILE]]) {
                if (!await UserModel.getById('system', uid))
                    await UserModel.create('trial' + uid + '@example.invalid', uid ? 'trial' + uid : 'guest', randomUUID(), uid, '127.0.0.1', priv);
            }
            if (!await DomainModel.get('system')) await DomainModel.add('system', 82, 'HCB', '');
            await DomainModel.add(domain, 82, 'HCB upgrade', '');
            await DomainModel.setUserRole(domain, 801, 'default', true);
            await ProblemModel.addWithId(domain, 77001, 'P77001', 'A', 'A + B', 82);
            await ProblemModel.edit(domain, 77001, { config: 'time: 1s\nmemory: 256m\nlangs: [cc]\n', hidden: true });
            state.tid = await ContestModel.add(domain, '机房升级彩排', '', 82, 'acm',
                new Date(Date.now() - 5000), new Date(Date.now() + 3600000), [77001]);
            await ContestModel.edit(domain, state.tid, { allowPrint: true });
            await ContestModel.attend(domain, state.tid, 801);
            state.admin = await session(82);
            state.team = await session(801);
            state.submission = { problem: 'A', lang: 'cc', code: 'int main() {}', origin: 'internal', nonce: randomBytes(16).toString('hex') };
        }
        const request = async (route, headers, body, expected = 200) => {
            const response = await fetch(host + '/d/trial/contest/' + state.tid + '/' + route, {
                method: body ? 'POST' : 'GET', redirect: 'manual',
                headers: { Accept: 'application/json', Referer: host + '/', 'Content-Type': 'application/json',
                    'X-Requested-With': 'XMLHttpRequest', ...headers },
                body: body && JSON.stringify(body),
            });
            assert.equal(response.status, expected, phase + ' ' + route + ' HTTP ' + response.status);
            return response.json();
        };
        const admin = () => request('control/data', state.admin);
        const save = (operation, payload) => request('control', state.admin, { operation, payload: JSON.stringify(payload) });
        const cc = (action, body = {}) => request('cc/' + action, { 'X-HCB-CC': state.proof }, body);
        if (setup) {
            await save('participation', { mode: 'cc', revision: 0, ...(supportsCliPrint ? { cliPrint: true } : {}), contact: '找现场裁判' });
            const config = await admin();
            const { features } = config.services.builtins.find(p => p.id === 'onsite');
            await save('features', { kind: 'onsite', features, revision: config.services.current.revision,
                _versions: config.versions, _reason: '升级演练' });
            if (build >= 19) {
                // RC5 separates enabling the print service from opening intake.
                const updated = await admin();
                assert.equal(updated.services.current.features.print, true);
                if (!updated.contest.allowPrint)
                    await save('print', { allowPrint: true, _versions: updated.versions });
                assert.equal((await admin()).contest.allowPrint, true);
            }
            const device = await request('cc/connect', {}, { client, protocol: 2, build: build + '.000000000abc' });
            state.proof = device.proof;
            const { nonce } = await request('cc', state.team);
            await request('cc', state.team, { code: device.code, nonce });
            const { revision } = await cc('status');
            await cc('enter', { revision, takeover: false });
            state.rid = (await cc('submit', state.submission)).rid;
            assert.ok(state.rid);
            await cc('print', { filename: 'before.cpp', code: 'before' });
            await ContestModel.addClarification(domain, state.tid, 0, '原场公告', '127.0.0.1', 0);
            state.entry = (await admin()).participation.revision;
            const now = Date.now();
            state.segment = { contestKey: domain + '/' + state.tid, device: 'seat-1', teamUid: 801, kind: 'archive',
                stream: 'screen', startAt: now - 2000, endAt: now, bytes: 192, mime: 'video/webm', createdAt: now };
            state.segment._id = segmentId(state.segment);
            state.segment.path = 'test/recording/' + state.segment._id + '.webm';
            await segments.insertOne({ ...state.segment });
            await old.insertOne(state);
        }
        const { participation, services } = await admin();
        assert.equal(participation.mode, 'cc');
        assert.equal(participation.locked, true);
        assert.equal(participation.cliPrint === true, previous && supportsCliPrint);
        assert.equal(participation.cliSubmit === true, false);
        const segment = await segments.findOne({ contestKey: domain + '/' + state.tid, _id: segmentId(state.segment) });
        assert.deepEqual(segment, state.segment);
        assert.equal(participation.contact, previous && build < 21 ? '找现场裁判' : undefined);
        assert.equal(participation.revision, state.entry);
        assert.equal(services.current.kind, 'onsite');
        const clock = await cc('status');
        assert.equal(clock.stage, 'running');
        assert.equal(clock.plugin, version);
        if (!previous) {
            const sites = await request('sites/data', state.admin);
            assert.equal(sites.enabled, false);
            assert.equal(sites.locked, true);
            const auth = { 'X-HCB-CC': state.proof };
            assert.ok(!('cli' in clock) && !('cliSubmit' in participation) && !('cliPrint' in participation));
            await request('cc/cliInfo', auth, {}, 404);
            await request('cc/print', auth, { origin: 'cli', filename: 'retired.cpp', code: 'never printed' }, 403);
        }
        assert.ok((await cc('messages')).items.some(i => i.announcement && i.text === '原场公告'));
        assert.equal((await cc('receipt', { nonce: state.submission.nonce })).rid, state.rid);
        assert.equal((await cc('submit', state.submission)).rid, state.rid);
        assert.equal(await RecordModel.coll.countDocuments({ contest: state.tid }), 1);
        if (phase === 'upgrade') {
            state.print = { filename: 'after.cpp', nonce: randomBytes(16).toString('hex'), code: 'after' };
            const { taskId } = await cc('print', state.print);
            assert.ok(taskId);
            await old.updateOne({ _id: 'cc' }, { $set: { print: state.print, taskId } });
        }
        if (!previous) {
            await cc('status', { knownBegin: clock.begin, knownEnd: clock.end });
            const report = await request('control/checks?view=incident', state.admin);
            assert.equal(report.synced, 1);
            assert.equal(report.received, 1);
            if (phase === 'resume') {
                assert.equal((await cc('printStatus', { nonce: state.print.nonce })).taskId, state.taskId);
                assert.equal((await cc('print', state.print)).taskId, state.taskId);
            }
        }
        const jobs = await ContestModel.getMultiPrintTask(domain, state.tid, { owner: 801 }).toArray();
        assert.deepEqual(jobs.map(j => j.content).sort(), setup ? ['before'] : ['after', 'before']);
        console.log('OK isolated upgrade ' + phase + ' ' + version + ' one active seat, recording index, one record, ' + jobs.length + ' print tasks');
    } finally {
        server.close();
    }
};
