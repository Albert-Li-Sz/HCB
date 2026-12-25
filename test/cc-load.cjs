// An opt-in local Hydro workload. The caller creates and removes a unique CLI test database.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

module.exports = async function load({ ctx, domain, request, account, pair, pid, control, code, browser, monitor }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, RecordModel, ObjectId } = require('hydrooj');
    const { JudgeResultCallbackContext } = require('hydrooj/src/handler/judge');
    // The loopback desks share a single address. Use Hydro's lab setting only in this throwaway DB.
    const { SystemModel } = require('hydrooj');
    await SystemModel.set('limit.by_user', true, false);
    assert.equal(SystemModel.get('limit.by_user'), true);
    const count = Number(process.env.HCB_CC_LOAD);
    const soakSeconds = Number(process.env.HCB_CC_SOAK_SECONDS || 0);
    assert.ok(Number.isInteger(count) && count > 0 && count <= 1000);
    // Allow a synchronized burst of real HTTP operations in the local rehearsal.
    // Keep the default and database fixture preparation at the original 24 workers.
    const requested = Number(process.env.HCB_CC_CONCURRENCY || 24);
    assert.ok(Number.isInteger(requested) && requested >= 1 && requested <= 200, 'HCB_CC_CONCURRENCY must be 1–200');
    const burst = Math.min(requested, count);
    // A test client and Hydro share this event loop. Optionally allow the
    // listener to accept each group of cold connections before opening more.
    // No retries or pacing are added to submissions or other operations.
    const batch = Number(process.env.HCB_CC_CONNECT_BATCH || burst);
    assert.ok(Number.isInteger(batch) && batch >= 1 && batch <= 200, 'HCB_CC_CONNECT_BATCH must be 1–200');
    const connectIntervalMs = 100;
    const teams = Array.from({ length: count }, (_, i) => ({
        uid: 5000 + i, nonce: randomBytes(16).toString('hex'),
    }));
    const tid = await ContestModel.add(domain, 'CC load', '', 82, 'acm',
        new Date(Date.now() - 1000), new Date(Date.now() + 600000 + soakSeconds * 1000), [pid]);
    const path = '/contest/' + tid;
    if (monitor) await monitor.prepare(path, tid);
    else await control(path, 'cc');
    const api = (team, action, data = {}) => request(path + '/cc/' + action, team.pc.auth, data);
    async function run(step, work, concurrency = burst) {
        // Reserve one account per worker before starting the next group.
        let next = concurrency, active = 0, peak = 0, lastStart = 0;
        const start = performance.now();
        const latency = [];
        let gate = Promise.resolve();
        await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
            if (step === 'enter' && worker >= batch) {
                if (worker % batch === 0) gate = gate.then(() => new Promise(resolve => setTimeout(resolve, connectIntervalMs)));
                await gate;
            }
            for (let index = worker; index < count; index = next++) {
                const row = teams[index];
                const before = performance.now();
                lastStart = Math.ceil(before - start);
                peak = Math.max(peak, ++active);
                try {
                    await work(row);
                } catch (err) {
                    const reason = err.cause?.code || err.cause?.message || '';
                    throw new Error(`CC load ${step} uid=${row.uid}, peak=${peak}, elapsed=${Math.ceil(performance.now() - start)}ms: ${err.message} ${reason}`, { cause: err });
                }
                active--;
                latency.push(performance.now() - before);
            }
        }));
        latency.sort((a, b) => a - b);
        const percentile = p => Math.ceil(latency[Math.ceil(count * p) - 1]);
        console.log('OK CC load ' + JSON.stringify({
            step, count, concurrency, peak, lastStartMs: lastStart,
            ...(step === 'enter' && batch < concurrency ? { connectBatch: batch, connectIntervalMs } : {}),
            wallMs: Math.ceil(performance.now() - start),
            p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
        }));
    }
    await run('create', async team => {
        team.session = await account(team.uid);
        await ContestModel.attend(domain, tid, team.uid);
    }, Math.min(24, burst));
    await run('enter', async team => {
        team.pc = await pair(path, team.session);
        if (monitor) await monitor.preview(team);
        team.clock = await team.pc.confirm();
        assert.equal(team.clock.stage, 'running');
    });
    if (monitor) {
        // Pair secondary devices in smaller groups as in a venue. The problem,
        // submission, receipt and status bursts below keep their full concurrency.
        await run('pairCameras', monitor.start, Math.min(24, burst));
        await run('monitorReady', monitor.check);
        await monitor.roster(count);
    }
    await run('problem', async team => {
        assert.equal((await api(team, 'problem', { problem: 'A' })).label, 'A');
    });
    await run('submit', async team => {
        const result = await api(team, 'submit', { ...code, nonce: team.nonce });
        assert.equal(result.state, 'received');
        assert.ok(result.rid);
        team.rid = result.rid;
    });
    assert.equal(new Set(teams.map(t => t.rid)).size, count);
    await run('retry', async team => {
        assert.equal((await api(team, 'submit', { ...code, nonce: team.nonce })).rid, team.rid);
    });
    // Inject native callbacks in the isolated Hydro server. This exercises
    // records and scoring without claiming to measure compiler or judge speed.
    await run('judgementCallback', async team => {
        const accepted = team.uid % 2 === 0;
        await JudgeResultCallbackContext.end(domain, new ObjectId(team.rid), {
            status: accepted ? 1 : 2, score: accepted ? 100 : 0, time: 5, memory: 1024,
        });
    });
    const interrupted = teams.filter((_, index) => index % 10 === 0);
    await ctx.db.collection('hcb.cc.grants').updateMany({ domain, tid: String(tid), team: { $in: interrupted.map(t => t.uid) } },
        { $set: { lastSeen: new Date(Date.now() - 55000) } });
    const inspect = () => request(path + '/control/checks?view=incident', browser);
    const before = await inspect();
    assert.equal(before.offline, interrupted.length);
    assert.equal(before.received, count);
    const echo = async team => {
        const { begin: knownBegin, end: knownEnd } = team.clock;
        team.clock = await api(team, 'status', { knownBegin, knownEnd, inboxBadges: true });
        assert.equal(team.clock.stage, 'running');
    };
    await run('refresh', echo);
    assert.equal(teams[0].clock.begin, before.begin, 'a problem view must not change the ACM contest start');
    assert.equal((await inspect()).synced, count, 'all active devices must echo the shared contest time');
    const { schedule } = await request(path + '/control/data', browser);
    await request(path + '/control', browser, {
        operation: 'schedule', payload: JSON.stringify({ version: schedule.version, extendMinutes: 10, _reason: '隔离联调延时' }),
    });
    assert.equal((await inspect()).waiting, count);
    await run('receiveExtension', echo);
    assert.equal((await inspect()).synced, 0);
    await run('echoExtension', echo);
    const clocks = await inspect();
    assert.equal(clocks.synced, count);
    assert.equal(clocks.end, before.end + 600000);
    assert.equal(clocks.attention.length, 0);
    console.log('OK CC load ' + JSON.stringify({ step: 'clock', received: before.received, offline: before.offline,
        extendedMinutes: 10, synced: clocks.synced, waiting: clocks.waiting }));
    const silenced = soakSeconds ? await require('./cc-endurance.cjs')({ teams, burst, echo, inspect, api, seconds: soakSeconds, monitor }) : [];
    if (monitor) {
        await monitor.finishPolling(count);
        await run('monitorRefresh', monitor.pulse);
        await run('monitorCheck', monitor.check);
        await monitor.roster(count);
    }
    await ContestModel.edit(domain, tid, { endAt: new Date(Date.now() - 1) });
    await run('close', async team => {
        assert.equal((await api(team, 'receipt', { nonce: team.nonce })).rid, team.rid);
        const result = await api(team, 'status');
        assert.equal(result.stage, 'ended');
        assert.equal(result.summary.count, 1);
        assert.equal(result.summary.rid, team.rid);
    });
    await run('exit', async team => { assert.equal((await api(team, 'exit')).exited, true); });
    if (monitor) await monitor.verifyClosed();
    assert.equal(await RecordModel.coll.countDocuments({ contest: tid }), count);
    assert.equal((await inspect()).stations, 0);
    const started = performance.now();
    const report = await request(path + '/results/reconcile', browser);
    assert.equal(report.ended, true);
    assert.equal(report.teams, count);
    assert.equal(report.cc.matched, count);
    assert.equal(report.cc.total, count);
    assert.equal(report.cc.pending, 0);
    assert.equal(report.cc.other, 0);
    assert.equal(report.grades.matched, count);
    assert.equal(report.issues.length, 0);
    assert.equal(report.activity.filter(t => t.counts.exit === 1 && t.counts.enter === 1).length, count);
    const returns = new Map(teams.map(team => [team.uid, 0]));
    for (const uid of [...interrupted.map(team => team.uid), ...silenced]) returns.set(uid, returns.get(uid) + 1);
    for (const { team, counts } of report.activity) {
        assert.equal(counts.return || 0, returns.get(team), 'unexpected recovery count for team ' + team);
        returns.delete(team);
    }
    assert.equal(returns.size, 0);
    assert.equal(await ctx.db.collection('hcb.cc.grants').countDocuments({ domain, tid: String(tid) }), 0);
    console.log('OK CC load ' + JSON.stringify({ step: 'reconcile', count, wallMs: Math.ceil(performance.now() - started),
        matched: report.cc.matched, grades: report.grades.matched, issues: report.issues.length,
        simulatedRecoveries: interrupted.length, timedRecoveries: silenced.length, exits: report.activity.length }));
};
