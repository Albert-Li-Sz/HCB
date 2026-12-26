import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { PassThrough, Readable, Writable } from 'node:stream';
import { enhanceBoard } from './board';
import { contestPackage } from './cdp';
import { codeArchive, type SourceLoader } from './code-archive';
import type { JuryPublication } from './jury';
import { scoreData } from './qualification';
import { awardsCsv, boardOptions, resultBoard, settled, standingsCsv, unsetAwards, type ResultsData } from './results';

export interface BundleAccess {
    code: boolean;
    dq: boolean;
    recordings: boolean;
}
export const sensitiveNames = {
    code: '全部提交源代码（含 DQ 队伍）',
    dq: '取消资格的原因与处理人',
    recordings: '录像索引和完整性报告',
};
export const bundleItems = Object.keys(sensitiveNames) as (keyof BundleAccess)[];
export function chooseAccess(rights: BundleAccess, choice?: unknown): BundleAccess {
    if (choice == null) return { ...rights };
    if (
        !choice ||
        typeof choice !== 'object' ||
        Array.isArray(choice) ||
        Object.keys(choice).some((key) => !Object.hasOwn(sensitiveNames, key))
    )
        throw Error('请选择有效的归档范围');
    const result = { ...rights };
    for (const key of bundleItems) {
        const value = (choice as BundleAccess)[key];
        if (typeof value !== 'boolean' || (value && !rights[key])) throw Error('归档权限已变更，请重新核对下载范围');
        result[key] = value;
    }
    return result;
}

interface Bundle {
    id: string;
    snapshot: string;
    source: ResultsData;
    currentJury?: JuryPublication;
    excluded: ReadonlySet<string>;
    access: BundleAccess;
    qualificationRevision: number;
    decisions?: Record<string, { reason: string; by: number; at: Date }>;
    load?: SourceLoader;
    media?: () => AsyncIterable<{ name: string; data: AsyncIterable<Uint8Array> | string }>;
    checkAccess?: () => Promise<void>;
}
const json = (v: unknown) => JSON.stringify(v, null, 2);
type Data = Uint8Array | string | AsyncIterable<Uint8Array>;

/** A single frozen journal drives every standings table, every award and CDP.
 * ZIP64 and bounded streams avoid a full in-memory source archive. */
export function contestBundle(input: Bundle) {
    const output = new PassThrough();
    const { source, access, snapshot, excluded, id } = input;
    async function generate() {
        const { ZipWriter, Uint8ArrayReader }: typeof import('@zip.js/zip.js') =
            typeof require === 'function'
                ? createRequire(require.resolve('hydrooj/package.json'))('@zip.js/zip.js')
                : await import('@zip.js/zip.js');
        const zip = new ZipWriter(Writable.toWeb(output), { useWebWorkers: false, zip64: true });
        const files: { path: string; bytes: number; sha256: string }[] = [];
        let checkedAt = performance.now();
        async function recheck() {
            if (output.destroyed) throw Error('归档已中断');
            await input.checkAccess?.();
            checkedAt = performance.now();
        }
        async function add(path: string, data: Data, store = false) {
            if (output.destroyed) throw Error('归档已中断');
            const hash = createHash('sha256');
            let bytes = 0;
            const stream = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
            if (stream instanceof Uint8Array) {
                hash.update(stream);
                bytes = stream.byteLength;
                await zip.add(path, new Uint8ArrayReader(stream), { level: store ? 0 : 4 });
            } else {
                async function* digest(items: AsyncIterable<Uint8Array>) {
                    for await (const part of items) {
                        if (output.destroyed) throw Error('归档已中断');
                        if (input.checkAccess && performance.now() - checkedAt >= 5000) await recheck();
                        hash.update(part);
                        bytes += part.byteLength;
                        yield part;
                    }
                }
                const reader = Readable.from(digest(stream), { objectMode: false });
                try {
                    await zip.add(path, Readable.toWeb(reader) as ReadableStream<Uint8Array>, { level: store ? 0 : 4 });
                } finally {
                    reader.destroy();
                }
            }
            files.push({ path, bytes, sha256: hash.digest('hex') });
        }
        const qualified = { ...source, data: scoreData(source.data, { excluded, revision: input.qualificationRevision }) };
        const enhanced = enhanceBoard(qualified.data, qualified.settings);
        const main = resultBoard(qualified, 'all', enhanced);
        const boards = boardOptions(qualified, enhanced);
        const meta = {
            snapshot,
            contest: id,
            title: source.data.contest.contest_name,
            asOf: source.at,
            beginAt: source.beginAt,
            endAt: source.endAt,
            lockAt: source.lockAt,
            unlocked: source.unlocked,
            final: settled(qualified, input.currentJury),
            jury: source.jury,
            publicationJury: input.currentJury,
            qualificationRevision: input.qualificationRevision,
        };
        await recheck();
        await add(
            '成绩/快照.json',
            json({
                ...meta,
                boards,
                problems: main.problems,
                standings: main.rows,
                submissions: main.runs.map(({ team_id, problem_id, submission_id, timestamp, status, score }) => ({
                    team_id,
                    problem_id,
                    submission_id,
                    timestamp,
                    status,
                    score,
                })),
            }),
        );
        await add('成绩/主榜.csv', standingsCsv(main));
        for (const [number, b] of boards.entries()) {
            if (b.id === 'all') continue;
            await add('成绩/分榜-' + number + '.csv', standingsCsv(resultBoard(qualified, b.id, enhanced)));
        }
        await add('成绩/全场获奖名单.csv', awardsCsv(main, qualified));
        await add('成绩/CDP.zip', contestPackage(id, qualified, main, input.currentJury), true);
        if (access.dq) {
            await recheck();
            if (!input.decisions) throw Error('参赛资格记录不可用');
            await add(
                '受限/取消资格.json',
                json(
                    [...excluded].map((uid) => {
                        const decision = input.decisions![uid];
                        return { uid, reason: decision?.reason, by: decision?.by, at: decision?.at };
                    }),
                ),
            );
        }
        if (access.code) {
            await recheck();
            if (!input.load) throw Error('代码来源不可用');
            const all = excluded.size ? resultBoard(source, 'all') : main;
            const code = codeArchive(source, all, 'all', input.load, input.checkAccess);
            try {
                await add('受限/提交代码.zip', code, true);
            } finally {
                code.destroy();
            }
        }
        if (access.recordings) {
            await recheck();
            if (!input.media) throw Error('录像索引不可用');
            for await (const { name, data } of input.media()) {
                if (performance.now() - checkedAt >= 5000) await recheck();
                await add('受限/录像/' + name, data);
            }
        }
        await recheck();
        const manifest = {
            ...meta,
            format: 1,
            files: [...files],
            boards: boards.map((b, i) => ({ ...b, path: i ? '成绩/分榜-' + i + '.csv' : '成绩/主榜.csv' })),
            unsetAwards: unsetAwards(qualified, 'all'),
            included: bundleItems.filter((k) => access[k]).map((k) => sensitiveNames[k]),
            omitted: bundleItems.filter((k) => !access[k]).map((k) => sensitiveNames[k]),
            note: '主包不含录像原片。代码缺失项见提交代码.zip 内的提交记录.csv。',
        };
        await add('manifest.json', json(manifest));
        await zip.add(
            'SHA256SUMS',
            new Uint8ArrayReader(Buffer.from(files.map((f) => f.sha256 + '  ' + f.path + '\n').join(''))),
        );
        await zip.close();
    }
    void generate().catch((error) => output.destroy(error));
    return output;
}
