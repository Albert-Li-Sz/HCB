// Opt-in only, inside the disposable Hydro profile created by contest-mongo.
// Reproduce CC's 12 s idle heartbeat and check the original receipt each minute.
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { writeFileSync } = require('node:fs');
const { join, basename } = require('node:path');
const { randomInt } = require('node:crypto');

// Optional RC3 transport model. The default still exposes the very first
// failure. Keep transport failures visible, including a successful second read.
const interrupted = new Set(['ECONNRESET', 'ECONNABORTED', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET']);
async function read(step, round, uid, errors, fn) {
    const start = performance.now();
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (e) {
            const code = e.cause?.code || e.code;
            const elapsed = Math.ceil(performance.now() - start);
            const transport = !e.status && interrupted.has(code);
            const reason = transport ? code : 'response or assertion error';
            if (attempt > 1 || !transport || elapsed >= 2000 || process.env.HCB_CC_RETRY_READS !== '1') {
                throw new Error(`CC ${step} round=${round} uid=${uid} attempt=${attempt} elapsed=${elapsed}ms: ${reason}`, { cause: e });
            }
            errors[step]++;
            errors.codes[code] = (errors.codes[code] || 0) + 1;
            // Match read_delay for the two background actions, without
            // extending the retry policy to submissions or server responses.
            await delay(500 + 4 * randomInt(256));
        }
    }
}

function histogram() {
    const buckets = new Map();
    let n = 0;
    return {
        async time(fn) {
            const start = performance.now();
            const result = await fn();
            const ms = Math.ceil(performance.now() - start);
            buckets.set(ms, (buckets.get(ms) || 0) + 1);
            n++;
            return result;
        },
        stats() {
            function p(q) {
                let remaining = Math.ceil(q * n);
                for (const ms of [...buckets.keys()].sort((a, b) => a - b)) {
                    remaining -= buckets.get(ms);
                    if (remaining <= 0) return ms;
                }
                return null;
            }
            return { n, p50Ms: p(.5), p95Ms: p(.95), p99Ms: p(.99) };
        },
    };
}

module.exports = async function endurance({ teams, burst, echo, inspect, api, seconds, monitor }) {
    assert.match(process.env.TRIAL_DB, /^hcb_review_[a-f0-9]{32}$/);
    assert.match(basename(process.env.HOME), /^hcb-contest-test-/);
    const start = performance.now(), cpu = process.cpuUsage();
    const rounds = seconds / 12;
    const down = Math.max(2, Math.floor(rounds / 2) - 2);
    const resume = down + 5;
    const drop = rounds >= 7 ? teams.filter((_, i) => i % 10 === 0) : [];
    const offline = new Set(drop);
    const beats = histogram(), receipts = histogram();
    let rosterChecks = 0;
    const retries = { status: 0, receipt: 0, codes: {} };
    let missed = 0, rejoined = 0, worstLagMs = 0;
    const peak = { rssMiB: 0, heapMiB: 0 };
    // Run the synchronized stress case by default. In the client-timing
    // variant each desk picks its first tick once. Entry and submission peaks
    // remain unchanged. Keep all 1,500 rounds and the same dropout per team.
    const groups = Array.from({ length: process.env.HCB_CC_STAGGER === '1' ? 12 : 1 }, () => []);
    for (const team of teams) groups[randomInt(groups.length)].push(team);
    const phases = groups.map(group => group.length);
    for (let round = 1; round <= rounds; round++) {
        for (let phase = 0; phase < groups.length; phase++) {
            const group = groups[phase];
            const due = start + round * 12000 - (groups.length - 1 - phase) * 1000;
            await delay(Math.max(0, due - performance.now()));
            if (!phase && drop.length && round === resume) assert.equal((await inspect()).offline, drop.length);
            let i = 0;
            await Promise.all(Array.from({ length: Math.min(burst, group.length) }, async () => {
                while (i < group.length) {
                    const team = group[i++];
                    if (round >= down && round < resume && offline.has(team)) {
                        if (round === down && monitor) await monitor.disconnect(team);
                        missed++;
                        continue;
                    }
                    await beats.time(() => read('status', round, team.uid, retries, () => echo(team)));
                    if (monitor && round === resume && offline.has(team)) await monitor.reauthorize(team);
                    if (round % 5 === 0) {
                        const receipt = await receipts.time(() => read('receipt', round, team.uid, retries,
                            () => api(team, 'receipt', { nonce: team.nonce })));
                        assert.equal(receipt.rid, team.rid);
                    }
                }
            }));
            worstLagMs = Math.max(worstLagMs, Math.ceil(performance.now() - due));
        }
        if (round === resume && drop.length) {
            const event = await inspect();
            assert.equal(event.offline, 0);
            assert.equal(event.synced, teams.length);
            rejoined = drop.length;
        }
        // During the intentional outage the roster expires asynchronously.
        // At every other minute boundary verify what the operator actually sees.
        if (monitor && round % 5 === 0 && (!drop.length || round < down || round >= resume)) {
            await monitor.roster(teams.length);
            rosterChecks++;
        }
        const { rss, heapUsed } = process.memoryUsage();
        peak.rssMiB = Math.max(peak.rssMiB, Math.ceil(rss / 1048576));
        peak.heapMiB = Math.max(peak.heapMiB, Math.ceil(heapUsed / 1048576));
        const used = process.cpuUsage(cpu);
        const progress = { step: 'endurance', round, rounds, elapsedSeconds: Math.round((performance.now() - start) / 1000),
            beats: beats.stats(), receipts: receipts.stats(), ...(monitor ? { cameras: monitor.stats(), rosterChecks } : {}),
            missed, rejoined, retries, phases, worstLagMs, peak,
            cpuSeconds: Math.round((used.user + used.system) / 1e6) };
        // This aggregate is deleted along with the test profile, even on failure.
        writeFileSync(join(process.env.HOME, 'cc-progress.json'), JSON.stringify(progress));
        if (round % 25 === 0 || round === rounds) console.log('OK CC load ' + JSON.stringify(progress));
    }
    assert.equal(rejoined, drop.length);
    assert.equal(missed, 5 * drop.length);
    assert.equal(beats.stats().n + missed, rounds * teams.length);
    if (monitor) assert.ok(monitor.stats().n >= beats.stats().n, 'missing periodic camera health checks');
    assert.equal((await inspect()).offline, 0);
    return drop.map(team => team.uid);
};
module.exports.histogram = histogram;
