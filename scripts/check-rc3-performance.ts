// Local deterministic checks. These count write calls, not database throughput.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { feedPage, matchingFeeds } from '../desktop/ui/src/feeds';
import { CaptureHeartbeat } from '../lib/live/capture-heartbeat';

async function heartbeat(count: number, interval: number) {
    const beats = Array.from({ length: count }, () => new CaptureHeartbeat());
    let writes = 0, previous = 0, changed = 0;
    const write = async (first: boolean) => { writes++; if (first) changed++; };
    for (let t = 0, last = -Infinity; t < 60000; t += interval) {
        if (t - last >= 2000) { previous += count; last = t; }
        await Promise.all(beats.map(beat => beat.report('screen,webcam|1920x1080', t, write)));
    }
    assert.equal(changed, count);
    assert.equal(writes, interval === 3000 ? previous / 4 : previous);
    console.log(JSON.stringify({ label: 'simulated-heartbeat', count, interval, previous, writes }));
}

function patrol(count: number) {
    const devices = Array.from({ length: count }, (_, n) => ({
        id: String(n), name: '队伍' + n, seat: 'A-' + n, online: true, streams: ['screen', 'webcam'],
    }));
    const limit = 20, groups = count / limit;
    // RC2 refiltered on every group switch. Include the initial filter in both timings.
    function cycle(reuse: boolean) {
        const live = reuse ? matchingFeeds(devices, 'screen', 'a-') : null;
        const pages = [];
        for (let i = 0; i < groups; i++) {
            const rows = live ?? matchingFeeds(devices, 'screen', 'a-');
            pages.push(feedPage(rows, 'screen', i, limit));
        }
        return pages;
    }
    assert.deepEqual(cycle(true), cycle(false));
    assert.deepEqual(cycle(true).flatMap(p => p.feeds.map(f => f.id)), devices.map(d => d.id));
    const samples = [[], []] as number[][];
    for (let i = 0; i < 40; i++) {
        for (const mode of [i % 2, 1 - i % 2]) {
            const start = performance.now();
            cycle(Boolean(mode));
            if (i >= 10) samples[mode].push(performance.now() - start);
        }
    }
    const [refilterMs, snapshotMs] = samples.map(s => +s.sort((a, b) => a - b)[28].toFixed(3));
    console.log(JSON.stringify({ label: 'patrol-p95', count, groups, limit, refilterMs, snapshotMs }));
}

async function main() {
    for (const count of [500, 1000]) {
        await heartbeat(count, 3000);
        await heartbeat(count, 15000);
        patrol(count);
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
