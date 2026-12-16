// Run with pnpm exec tsx scripts/check-board-performance.ts. No database or real contest data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { enhanceBoard, type BoardData } from '../lib/board';
import { contestOverview } from '../lib/overview';
import { resolverBoards } from '../lib/resolver-data';
import { defaultSettings, normalizeSettings } from '../lib/settings';

function measure(label: string, task: () => unknown) {
    const times: number[] = [];
    let result: unknown;
    for (let i = 0; i < 35; i++) {
        const start = performance.now();
        result = task();
        if (i >= 5) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const digest = createHash('sha256').update(JSON.stringify(result)).digest('hex');
    console.log(JSON.stringify({ label, n: times.length, p50Ms: +times[14].toFixed(3), p95Ms: +times[28].toFixed(3), digest }));
}

for (const count of [500, 1000]) {
    const groups = count / 5;
    const data: BoardData = {
        contest: { contest_name: 'test', start_time: 0, end_time: 18_000, problem_quantity: 13 },
        teams: Array.from({ length: count }, (_, n) => ({
            team_id: String(n), name: '队伍' + n, organization: '学校' + (n % groups),
            group: [n % 19 ? 'official' : 'unofficial'],
        })),
        submissions: Array.from({ length: count * 30 }, (_, n) => ({
            submission_id: String(n), team_id: String((n * 97) % count), problem_id: (n * 7) % 13,
            timestamp: Math.floor(n * 17_900_000 / (count * 30)),
            status: ['WRONG_ANSWER', 'CORRECT', 'COMPILATION_ERROR', 'REJECTED', 'PENDING', 'CORRECT', 'JUDGEMENT_FAILED'][n % 7],
        })),
    };
    const settings = normalizeSettings({ ...defaultSettings, manualOnly: true,
        manualBoards: Array.from({ length: groups }, (_, i) => ({
            id: 'group-' + i, name: '分榜' + i, teamIds: Array.from({ length: 5 }, (_, k) => String(i + k * groups)),
        })),
    });
    const overview = { title: 'test', beginAt: 0, endAt: 18_000_000, now: 17_900_000, lockAt: null, data };
    assert.equal(contestOverview(overview).submissions, data.submissions.length);
    assert.equal(resolverBoards(data, settings, true).length, groups + 1);
    measure('board-' + count, () => enhanceBoard(data, settings));
    measure('resolver-' + count, () => resolverBoards(data, settings, true));
    measure('overview-' + count, () => contestOverview(overview));
}
