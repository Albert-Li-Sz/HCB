import { buffer } from 'node:stream/consumers';
import { PassThrough, Readable, Writable } from 'node:stream';
import { createRequire } from 'node:module';
import { resultsCsv, type ResultBoard, type ResultsData } from './results';
import type { BoardSubmission } from './board';
import { compareSubmissions } from './submission-order';

export const archiveModes = ['all', 'accepted', 'last'] as const;
export type ArchiveMode = typeof archiveModes[number];
export type SourceFile = { data: Uint8Array | Readable; extension: string };
export type SourceLoader = (ids: string[]) => Promise<Map<string, (pid: number) => Promise<SourceFile | null>>>;

export function safePart(text: string, fallback: string) {
    const value = text.normalize('NFKC').replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '_')
        .trim().replace(/^\.+|[. ]+$/g, '');
    const name = [...value].slice(0, 24).join('').replace(/[. ]+$/g, '') || fallback;
    return /^(?:nul|con|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(name) ? '_' + name : name;
}

export function archiveRuns(source: ResultsData, result: ResultBoard, mode: ArchiveMode) {
    const members = new Set(result.rows.map(r => r.id));
    const seen = new Set<string>();
    const chosen: BoardSubmission[] = [];
    for (const run of source.archiveJournal || source.data.submissions) {
        if (!members.has(run.team_id) || seen.has(run.submission_id) || (mode !== 'all' && run.status !== 'CORRECT')) continue;
        const pid = source.problemIds[run.problem_id];
        if (pid === undefined) continue;
        chosen.push({ ...run, problem_id: pid });
        seen.add(run.submission_id);
    }
    chosen.sort(compareSubmissions);
    if (mode !== 'last') return chosen;
    const last = new Map<string, BoardSubmission>();
    for (const run of chosen) last.set(run.team_id + '/' + run.problem_id, run);
    return [...last.values()];
}

const verdicts: Record<string, string> = { CORRECT: 'AC', WRONG_ANSWER: 'WA', TIME_LIMIT_EXCEEDED: 'TLE',
    MEMORY_LIMIT_EXCEEDED: 'MLE', RUNTIME_ERROR: 'RE', COMPILATION_ERROR: 'CE', OUTPUT_LIMIT_EXCEEDED: 'OLE' };

/** Only a batch of records and one open source stream are held at a time. */
export function codeArchive(source: ResultsData, board: ResultBoard, mode: ArchiveMode, load: SourceLoader,
    checkAccess?: () => Promise<void>) {
    const output = new PassThrough();
    const files = archiveRuns(source, board, mode);
    const labels = new Map(board.problems.map(p => [p.id, safePart(p.label, String(p.id))]));
    const paths = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const team of board.rows) {
        const path = safePart(team.school, '未填写学校') + ' - ' + safePart(team.name, '未命名队伍');
        paths.set(team.id, path);
        counts.set(path.toLowerCase(), (counts.get(path.toLowerCase()) || 0) + 1);
    }
    async function generate() {
        // Hydro loads a CommonJS addon without local dependencies. Resolve
        // its ZIP library from Hydro. The ESM preview has its own dependency.
        const { TextReader, Uint8ArrayReader, ZipWriter }: typeof import('@zip.js/zip.js') = typeof require === 'function'
            ? createRequire(require.resolve('hydrooj/package.json'))('@zip.js/zip.js')
            : await import('@zip.js/zip.js');
        const zip = new ZipWriter(Writable.toWeb(output), { useWebWorkers: false, zip64: true });
        // A slow storage read or a paused download can outlive the grant. Check
        // outside the missing-file catch so a revocation always ends the ZIP.
        let nextCheck = Infinity;
        async function recheck() {
            if (output.destroyed) throw Error('下载已中断');
            if (checkAccess) {
                await checkAccess();
                nextCheck = performance.now() + 5000;
            }
        }
        await recheck();
        const used = new Set<string>();
        for (const team of board.rows) {
            if (performance.now() >= nextCheck) await recheck();
            const original = paths.get(team.id)!;
            let dir = original;
            if (counts.get(dir.toLowerCase())! > 1) dir += ' [' + safePart(team.id, 'team') + ']';
            while (used.has(dir.toLowerCase())) dir += '_';
            used.add(dir.toLowerCase());
            paths.set(team.id, dir);
            await zip.add(dir + '/队伍信息.json', new TextReader(JSON.stringify({
                id: team.id, team: team.name, school: team.school, members: team.members, coaches: team.coaches,
            }, null, 2)));
        }
        const rows: (string | number)[][] = [['队伍 ID', '目录', '题目', '提交 ID', '比赛时间（毫秒）', '判定', '文件', '归档状态']];
        let missing = 0;
        for (let i = 0; i < files.length; i += 50) {
            await recheck();
            const batch = files.slice(i, i + 50);
            const sources = await load(batch.map(run => run.submission_id));
            for (const run of batch) {
                if (performance.now() >= nextCheck) await recheck();
                const dir = paths.get(run.team_id)!;
                const problem = labels.get(run.problem_id)!;
                const id = run.submission_id;
                // Complete one source read before touching the ZIP entry. Storage can fail mid-stream.
                let file: { data: Uint8Array; extension: string } | undefined;
                try {
                    const source = await sources.get(id)?.(run.problem_id);
                    if (source) file = { data: source.data instanceof Readable ? await buffer(source.data) : source.data,
                        extension: source.extension };
                } catch { /* report this submission as missing and continue */ }
                if (performance.now() >= nextCheck) await recheck();
                let path = '';
                if (file) {
                    const ext = /^[a-z0-9_+-]{1,18}$/i.test(file.extension) ? file.extension : 'txt';
                    path = dir + '/' + problem + '/' + String(rows.length).padStart(4, '0') + '_'
                        + safePart(verdicts[run.status] || run.status, 'unknown') + '_' + safePart(id, 'record') + '.' + ext;
                    await zip.add(path, new Uint8ArrayReader(file.data));
                } else missing++;
                rows.push([run.team_id, dir, problem, id, run.timestamp, run.status, path, file ? '已归档' : '缺失']);
            }
        }
        if (performance.now() >= nextCheck) await recheck();
        await zip.add('提交记录.csv', new TextReader(resultsCsv(rows)));
        await zip.add('归档说明.txt', new TextReader([
            source.data.contest.contest_name, '成绩版本时间 ' + new Date(source.at).toISOString(),
            '榜单 ' + board.id, '选择范围 ' + ({ all: '全部提交', accepted: '所有通过提交', last: '每题最后一次通过' })[mode],
            '提交 ' + files.length + ' 份，已归档 ' + (files.length - missing) + ' 份，缺失 ' + missing + ' 份。',
            '队伍与判定来自所选成绩版本，源文件在下载时从评测记录读取。缺失记录见提交记录.csv。',
        ].join('\r\n')));
        await zip.close();
    }
    void generate().catch(error => output.destroy(error));
    return output;
}
