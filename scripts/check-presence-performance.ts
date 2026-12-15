// Isolate the server's seat map and JSON cost from HTTP and database latency.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { presenceSnapshot, type PresenceDoc, type PresenceTeam } from '../lib/presence';

const now = Date.UTC(2026, 11, 15, 2);
const running = { beginAt: new Date(now - 3600_000), endAt: new Date(now + 3600_000) };
for (const count of [500, 1000]) {
    const ip = '192.0.2.1';
    const teams: PresenceTeam[] = Array.from({ length: count }, (_, n) => ({
        uid: 100 + n, name: '队伍 ' + n, seat: 'A-' + (n + 1), members: [], mapped: [], capture: null,
    }));
    const at = new Date(now - 1000);
    const docs: PresenceDoc[] = teams.map(({ uid }) => ({
        _id: 'trial/' + uid, contest: 'trial', uid, member: uid, firstSeen: at, lastSeen: at, ip,
        ips: [{ ip, first: at, last: at }], ua: 'Chrome/140.0.0.0',
    }));
    const times: number[] = [];
    let bytes = 0;
    for (let i = 0; i < 35; i++) {
        const start = performance.now();
        const data = presenceSnapshot(teams, docs, running, now);
        const json = JSON.stringify(data);
        const duration = performance.now() - start;
        if (i >= 5) times.push(duration);
        bytes = Buffer.byteLength(json);
        assert.equal(data.alerts.filter(x => x.kind === 'sharedIp').length, count);
        assert.equal(data.zones.flatMap(x => x.teams).filter(x => x.ip === ip).length, count);
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({ count, n: times.length, bytes, p50Ms: +times[14].toFixed(3), p95Ms: +times[28].toFixed(3) }));
}
