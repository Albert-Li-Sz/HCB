// pnpm exec tsx scripts/profile-cc-completion.ts [path to a trusted RC2 checkout]
// Replays the same bounded Monaco window against both implementations. No saved
// solutions or contestant accounts are needed. Timings are diagnostics, not CI limits.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as current from '../cc/src/completion';

type Engine = typeof current;
type Lang = Parameters<Engine['localHints']>[0];
const baseline = process.argv[2] ? createRequire(import.meta.url)(resolve(process.argv[2], 'cc/src/completion.ts')) as Engine : null;
const engines: [string, Engine][] = baseline ? [['baseline', baseline], ['current', current]] : [['current', current]];
const fixture = {
    cpp: ['std::vector<int> scoreList;', 'scoreList.', 'pu', 'std::lower_bound(first, last, '],
    java: ['ArrayList<Integer> scoreList = new ArrayList<>();', 'scoreList.', 'ad', 'Math.max(count, '],
    python: ['scoreList = []', 'scoreList.', 'ap', 'range(0, count, '],
};

function exercises(id: Lang) {
    const [declaration, member, prefix, call] = fixture[id];
    const sample = Array.from({ length: 1600 }, (_, i) => id === 'python'
        ? `score_${i} = sum(values)  # hidden_${i}\n`
        : `int score_${i} = sum(values); // hidden_${i}\n`).join('');
    const after = sample.slice(0, 8192);
    return [
        { kind: 'local', end: '\n', word: 'sco' },
        { kind: 'rare', end: '\n', word: 'score_123' },
        { kind: 'member', end: '\n' + declaration + '\n' + member, word: prefix },
        { kind: 'parameters', end: '\n' + call, word: '' },
    ].map(({ kind, end, word }) => {
        const part = (sample + end).slice(-32768 + word.length);
        const text = part + word + after;
        return { kind, run: (engine: Engine) => kind === 'parameters'
            ? engine.callHint(id, text, part.length) : engine.localHints(id, text, part.length, word) };
    });
}

for (const id of Object.keys(fixture) as Lang[]) {
    for (const { kind, run } of exercises(id)) {
        const answer = run(current);
        assert.ok(answer);
        if ('hints' in answer) assert.ok(answer.hints.size > 0 && answer.hints.size <= 128);
        if (baseline) {
            const old = run(baseline);
            assert.deepEqual(answer, old);
            if ('hints' in answer && old && 'hints' in old) assert.deepEqual([...answer.hints], [...old.hints]);
        }
        const elapsed = engines.map(() => [] as number[]);
        const cpu = engines.map(() => 0);
        for (let i = -30; i < 180; i++) {
            for (let n = 0; n < engines.length; n++) {
                const j = (n + i + 30) % engines.length;
                const usage = process.cpuUsage();
                const start = performance.now();
                const result = run(engines[j][1]);
                const time = performance.now() - start;
                const { user, system } = process.cpuUsage(usage);
                assert.ok(result);
                if (i >= 0) {
                    elapsed[j].push(time);
                    cpu[j] += user + system;
                }
            }
        }
        engines.forEach(([label], j) => {
            const times = elapsed[j].sort((a, b) => a - b);
            const at = (p: number) => +times[Math.ceil(p * times.length) - 1].toFixed(3);
            console.log(JSON.stringify({ label, id, kind, n: times.length, p50Ms: at(0.5), p95Ms: at(0.95),
                meanCpuMs: +(cpu[j] / (times.length * 1000)).toFixed(3) }));
        });
    }
}
