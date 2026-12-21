// An opt-in local Hydro workload. The caller creates and removes a unique CLI test database.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

module.exports = async function load({ ctx, domain, request, account, pair, pid, control, code }) {
    assert.match(ctx.db.db.databaseName, /^hcb_review_[a-f0-9]{32}$/);
    const { ContestModel, RecordModel } = require('hydrooj');
    // The loopback desks share a single address. Use Hydro's lab setting only in this throwaway DB.
    const { SystemModel } = require('hydrooj');
    await SystemModel.set('limit.by_user', true, false);
    assert.equal(SystemModel.get('limit.by_user'), true);
    const count = Number(process.env.HCB_CC_LOAD);
    assert.ok(Number.isInteger(count) && count > 0 && count <= 1000);
    const concurrency = Math.min(24, count);
    const teams = Array.from({ length: count }, (_, i) => ({
        uid: 5000 + i, nonce: randomBytes(16).toString('hex'),
    }));
    const tid = await ContestModel.add(domain, 'CC load', '', 82, 'acm',
        new Date(Date.now() - 1000), new Date(Date.now() + 600000), [pid]);
    const path = '/contest/' + tid;
    await control(path, 'cc');
    const api = (team, action, data = {}) => request(path + '/cc/' + action, team.pc.auth, data);
    async function run(step, work) {
        let index = 0;
        const start = performance.now();
        const latency = [];
        await Promise.all(Array.from({ length: concurrency }, async () => {
            while (index < count) {
                const row = teams[index++];
                const before = performance.now();
                await work(row);
                latency.push(performance.now() - before);
            }
        }));
        latency.sort((a, b) => a - b);
        const percentile = p => Math.ceil(latency[Math.ceil(count * p) - 1]);
        console.log('OK CC load ' + JSON.stringify({
            step, count, concurrency, wallMs: Math.ceil(performance.now() - start),
            p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99),
        }));
    }
    await run('create', async team => {
        team.session = await account(team.uid);
        await ContestModel.attend(domain, tid, team.uid);
    });
    await run('enter', async team => {
        team.pc = await pair(path, team.session);
        assert.equal((await team.pc.confirm()).stage, 'running');
    });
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
    await ContestModel.edit(domain, tid, { endAt: new Date(Date.now() - 1) });
    await run('close', async team => {
        assert.equal((await api(team, 'receipt', { nonce: team.nonce })).rid, team.rid);
        const result = await api(team, 'status');
        assert.equal(result.stage, 'ended');
        assert.equal(result.summary.count, 1);
        assert.equal(result.summary.rid, team.rid);
    });
    assert.equal(await RecordModel.coll.countDocuments({ contest: tid }), count);
};
