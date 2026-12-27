import { scoreData } from '../lib/qualification';
import { ceremonyScript } from '../lib/ceremony';
import { enhanceBoard, migrateBoards } from '../lib/board';
import { normalizeSettings } from '../lib/settings';
import { defaultResolverConfig, prepareResolver, resolverBoards } from '../lib/resolver-data';
import { awardList, unsetAwards } from '../lib/results';
import { contestPackage } from '../lib/cdp';
import { stableId } from '../lib/ccs/types';
import { readZip } from '../lib/ccs/zip';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { previewDatabase } from '../preview/resolver-memory-db';
import { parseEventFeed } from '../resolver/server/lib/engine.js';
import { resultsPage } from '../lib/results-page';
import { ResultsStore, resultKey } from '../lib/results-store';
import { awardsCsv, compareResults, resultBoard, settled, standingsCsv, type ResultsData } from '../lib/results';
import { defaultSettings, type SpecialAward } from '../lib/settings';
import { demoData } from './fixture';

const unzipPackage = (file: Buffer) => new Map(readZip(file, { maxFiles: 24, maxBytes: 5_000_000 }).map(entry => [entry.name, entry.data.toString()]));

function fixture(): ResultsData {
    const data = demoData();
    const award: SpecialAward = { id: 'end', name: '顽强拼搏奖', kind: 'lastAccept', board: 'all', rank: 1, teamIds: [], unofficial: false, ties: true, count: 1, minTeams: 0, minSolved: 1, floor: 'none', excludeMedalists: false };
    return {
        data,
        settings: { ...defaultSettings, firstSolve: true, specialAwards: [award], participationBoards: true },
        problemIds: [101, 102, 103], beginAt: data.contest.start_time * 1000, endAt: data.contest.end_time * 1000,
        at: data.contest.end_time * 1000 + 1000, lockAt: null, unlocked: true, coaches: { '1': ['周老师'] },
    };
}

describe('contest results and exports', () => {
    it('excludes DQ teams from the CDP, event-feed, manual boards and resolver even on previously saved results', () => {
        const source = fixture();
        source.settings.manualBoards = [{ id: 'subset', name: '小组', teamIds: ['1', '3'] }];
        source.data = scoreData(source.data, { excluded: new Set(['1']), revision: 1 });
        for (const board of ['all', 'manual-subset']) {
            const result = resultBoard(source, board);
            const files = unzipPackage(contestPackage('contest', source, result));
            const teams = JSON.parse(files.get('teams.json')!);
            expect(teams.some((team: any) => team.id === '1')).toBe(false);
            expect(teams.find((team: any) => team.id === '3').group_ids).toContain('manual-subset');
            expect(JSON.parse(files.get('submissions.json')!).some((run: any) => run.team_id === '1')).toBe(false);
            expect(JSON.parse(files.get('awards.json')!).some((item: any) => item.team_ids?.includes('1'))).toBe(false);
            expect(parseEventFeed(files.get('event-feed.ndjson')!).teams.some((t: any) => t.id === '1')).toBe(false);
        }
    });
    it('uses the same ranks and awards, preserves last-minute runs and omits after-contest submissions', () => {
        const source = fixture();
        const duration = source.endAt - source.beginAt;
        source.data.submissions.push(
            { submission_id: 'before-end', team_id: '7', problem_id: 0, timestamp: duration - 1000, status: 'CORRECT' },
            { submission_id: 'at-end', team_id: '8', problem_id: 0, timestamp: duration, status: 'CORRECT' },
        );
        const result = resultBoard(source, 'all');
        expect(result.rows.slice(0, 2).map(({ id, rank, solved, penalty }) => [id, rank, solved, penalty]))
            .toEqual([['1', 1, 3, 6600], ['3', 2, 3, 7800]]);
        expect(result.rows.find(({ id }) => id === '4')).toMatchObject({ rank: 0, medals: [] });
        expect(result.rows.find(({ id }) => id === '7')).toMatchObject({
            solved: 2, cells: { 101: { time: Math.floor(duration / 1000) - 1 } }, specials: ['顽强拼搏奖'],
        });
        expect(result.runs.map(({ submission_id }) => submission_id)).not.toContain('at-end');
    });

    it('applies the selected sub-board rules and recomputes first solves within that board', () => {
        const source = fixture();
        source.settings.manualBoards = [{ id: 'sub', name: '校内榜', teamIds: ['2', '3', '6'] }];
        source.settings.boardAwards = { 'manual-sub': { ...defaultSettings, firstSolve: true, goldCitation: '校内金奖', medals: { gold: 1, silver: 0, bronze: 0 } } };
        const result = resultBoard(source, 'manual-sub');
        expect(result.rows.map(({ id, rank }) => [id, rank])).toEqual([['3', 1], ['2', 2], ['6', 0]]);
        expect(result.rows[0]).toMatchObject({ medals: ['校内金奖'], firsts: ['A 题一血', 'B 题一血', 'C 题一血'] });
        expect(resultBoard(source, 'unofficial').rows.every((row) => row.rank === 0 && !row.medals.length)).toBe(true);
    });

    it('withholds an unsettled first solve when a same-second submission is pending', () => {
        const source = fixture();
        source.data.submissions.push({ submission_id: 'zz-pending', team_id: '2', problem_id: 0, timestamp: 600_000, status: 'PENDING' });
        expect(settled(source)).toBe(false);
        expect(resultBoard(source, 'all').awards.some((award) => award.id === 'first-101')).toBe(false);
    });

    it('treats a lockAt outside the contest interval as no freeze when deciding finality', () => {
        const source = fixture();
        source.at = source.endAt + 1000;
        source.unlocked = false;
        source.lockAt = source.beginAt - 60_000;
        expect(settled(source)).toBe(true);
        source.lockAt = source.endAt;
        expect(settled(source)).toBe(true);
        source.lockAt = source.endAt - 60_000;
        expect(settled(source)).toBe(false);
        source.unlocked = true;
        expect(settled(source)).toBe(true);
    });

    it.each([true, false])('keeps jury-held results and CDP provisional with unlocked=%s', unlocked => {
        const source = { ...fixture(), unlocked, jury: { revision: 1, holdCount: 1 } };
        const released = { revision: 2, holdCount: 0 };
        expect(settled(source)).toBe(false);
        expect(settled(source, released)).toBe(false);
        const state = (value: ResultsData, publication = released) => JSON.parse(
            unzipPackage(contestPackage('contest', value, resultBoard(value, 'all'), publication)).get('state.json')!,
        );
        expect(state(source)).toMatchObject({ finalized: null, end_of_updates: null });
        const fresh = { ...source, jury: released };
        expect(settled(fresh, released)).toBe(true);
        expect(Date.parse(state(fresh).finalized)).toBe(fresh.at);
        expect(state(fresh, { revision: 3, holdCount: 1 })).toMatchObject({ finalized: null, end_of_updates: null });
    });

    it('aggregates awards of automatic boards saved before manual boards existed', () => {
        const source = fixture();
        source.settings.participationBoards = true;
        expect(source.settings.manualOnly).toBeFalsy();
        const official = resultBoard(source, 'official');
        expect(official.awards.length).toBeGreaterThan(0);
        const all = awardList(source, resultBoard(source, 'all'));
        expect(all.some((award) => award.boardId === 'official')).toBe(true);
    });

    it('compares changed ranks, awards, status and score independently of contest problem order', () => {
        const old = fixture();
        const changed = fixture();
        const target = changed.data.submissions.find(({ submission_id }) => submission_id === 's-7')!;
        target.status = 'WRONG_ANSWER';
        target.score = 0;
        changed.problemIds = [102, 101, 103];
        changed.data.contest.problem_id = ['A', 'B', 'C'];
        for (const run of changed.data.submissions) if (run.problem_id < 2) run.problem_id = 1 - run.problem_id;
        const diff = compareResults(resultBoard(old, 'all'), resultBoard(changed, 'all'));
        expect(diff.submissions).toEqual([expect.objectContaining({ id: 's-7', before: 'AC', after: 'WA', beforeScore: null, afterScore: 0 })]);
        expect(diff.rows.find(({ id }) => id === '3')).toMatchObject({ changed: true, before: { solved: 3 }, after: { solved: 2 } });
        expect(diff.rows.find(({ id }) => id === '8')?.changed).toBe(false);
    });

    it('exports UTF-8 BOM CSVs with team, coach, special awards, problem results and safe text', () => {
        const source = fixture();
        source.data.teams[0].name = ' =HYPERLINK("恶意")';
        const result = resultBoard(source, 'all');
        const standings = standingsCsv(result);
        const awards = awardsCsv(result);
        expect(Buffer.from(standings).subarray(0, 3).toString('hex')).toBe('efbbbf');
        expect(standings).toContain('"A 尝试次数","A 计罚次数","A 时间（秒）"');
        expect(standings).toContain('"\' =HYPERLINK(""恶意"")"');
        expect(standings).toContain('"通过",1,0,600');
        expect(awards).toContain('"顽强拼搏奖",3,"陈言","南京邮电大学","陈言",""');
        expect(awards).toContain('"周老师"');
    });

    it('labels the applied board and snapshot before the results script starts', () => {
        const params = {
            tdoc: { title: '测试比赛' }, codeBase: '', contestUrl: '/contest/demo', submissionsUrl: '/record/',
            after: fixture(), beforeId: '', selectedBoard: 'all', allRows: false, saved: false,
            options: [{ id: 'current', name: '当前成绩' }, { id: 'stored', name: '示例快照' }],
        };
        const saved = resultsPage({ ...params, afterId: 'stored' });
        expect(saved.exportScope).toBe('所有队伍 · 示例快照');
        expect(saved.exportQuery).toBe('board=all&source=stored');
        const pinned = resultsPage({ ...params, afterId: 'current', selectedBoard: 'removed', exportSource: 'contest/view-42' });
        expect(pinned.exportScope).toBe('所有队伍 · 当前成绩');
        expect(new URLSearchParams(pinned.exportQuery).get('source')).toBe('contest/view-42');
    });

    it('keeps removed sub-boards available for compare', () => {
        const before = fixture();
        const after = fixture();
        after.settings.participationBoards = false;
        const result = resultsPage({
            tdoc: { title: '测试比赛' }, codeBase: '', contestUrl: '/d/system/contest/id', submissionsUrl: '/record/',
            before, after, beforeId: 'stored', afterId: 'current', selectedBoard: 'official', options: [],
            allRows: false, saved: false,
        });
        expect(result).toMatchObject({ selectedBoard: 'official', beforeId: 'stored', exportable: false, nativeCode: '/d/system/contest/id/code?all=true' });
        expect(result.changes).toHaveLength(6);
    });
});

describe('independent manual awards and playback', () => {
    function manual() {
        const source = fixture();
        source.settings = normalizeSettings({
            ...source.settings, manualOnly: true, manualBoards: [
                { id: 'new', name: '新生榜', teamIds: ['2', '3', '4'] }, { id: 'empty', name: '待定', teamIds: ['1'] },
            ], boardAwards: { 'manual-new': { medals: { gold: 1, silver: 0, bronze: 0 }, goldCitation: '新秀奖' } },
        });
        return source;
    }
    it('exports all and only configured awards in both CDP representations, with stable board-specific ids', () => {
        const source = manual();
        expect(unsetAwards(source, 'all')).toEqual(['待定']);
        expect(resultBoard(source, 'manual-empty').awards).toEqual([]);
        const all = resultBoard(source, 'all');
        const selected = resultBoard(source, 'manual-new');
        expect(selected.awards).toEqual([expect.objectContaining({ name: '新秀奖', teamIds: ['3'] })]);
        expect(all.awards.some(a => a.name === '新秀奖')).toBe(false);
        expect(awardList(source, all).some(a => a.boardId === 'manual-new')).toBe(true);
        expect(awardsCsv(all, source)).toContain('新生榜');
        expect(awardsCsv(selected, source)).not.toContain('顽强拼搏奖');
        const files = unzipPackage(contestPackage('contest', source, all));
        const awards = JSON.parse(files.get('awards.json')!);
        const feed = files.get('event-feed.ndjson')!;
        expect(awards).toContainEqual({ id: expect.stringMatching(/^board-/), citation: '新生榜 · 新秀奖', team_ids: ['3'] });
        expect(new Set(awards.map((a: any) => a.id)).size).toBe(awards.length);
        expect(feed.trim().split('\n').map(l => JSON.parse(l)).filter(e => e.type === 'awards').map(e => e.data)).toEqual(awards);
        expect(parseEventFeed(feed).teams.find((t: { id: string }) => t.id === '4')).toMatchObject({ unrank: true });
        const single = unzipPackage(contestPackage('contest', source, selected));
        expect(JSON.parse(single.get('awards.json')!)).toEqual([{ id: expect.any(String), citation: '新秀奖', team_ids: ['3'] }]);
    });
    it('presents only selected winners even when other teams appear as unofficial', () => {
        const source = manual();
        const boards = resolverBoards(source.data, source.settings, true);
        const config = { ...defaultResolverConfig(source.settings, true), freezeMode: 'custom' as const, freezeAtSeconds: 1800 };
        const play = (boardId: string, mode: 'board' | 'official') => prepareResolver(source.data, boards, { ...config, mode, boardId },
            { contestId: 'demo', ended: true, capturedAt: new Date(source.at), logoNames: {}, result: resultBoard(source, boardId) });
        expect(() => play('all', 'official')).toThrow(/分榜/);
        expect(play('all', 'board').snapshot.awards).not.toContainEqual(expect.objectContaining({ citation: '新秀奖' }));
        const show = play('manual-new', 'official');
        expect(show.snapshot.awards).toEqual([expect.objectContaining({ teamIds: ['3'], citation: '新秀奖' })]);
        expect(show.overview).toMatchObject({ teamCount: 8, officialCount: 2 });
        expect(play('manual-empty', 'board').snapshot.awards).toEqual([]);
        expect(ceremonyScript(show).segments.map(s => s.citation)).toEqual(['新秀奖']);
        source.settings.podiumEnabled = true;
        const main = play('all', 'board');
        const podium = resultBoard(source, 'all').awards.filter(a => a.kind === 'trophy');
        expect(podium).toHaveLength(3);
        expect(main.game.steps.find(s => s.role === 'finale')?.podium)
            .toEqual(podium.map((a, place) => ({ place, name: a.name, teamIds: a.teamIds })));
        const exported = unzipPackage(contestPackage('contest', source, resultBoard(source, 'all')));
        expect(JSON.parse(exported.get('awards.json')!)).toContainEqual({ id: 'rank-1', citation: podium[0].name, team_ids: podium[0].teamIds });
    });
    it('scopes an explicitly picked winner to members of the selected manual board', () => {
        const source = manual();
        source.settings = normalizeSettings({ ...source.settings, specialAwards: [
            { id: 'chosen', kind: 'manual', board: 'manual-x', name: '指定奖', teamIds: ['1', '2'] },
            { id: 'pick', kind: 'manual', board: 'manual-new', name: '评委奖', teamIds: ['1', '2'] },
        ] });
        expect(source.settings.specialAwards).toHaveLength(1);
        expect(resultBoard(source, 'manual-new').awards).toContainEqual({ id: 'special-pick', name: '评委奖', kind: 'special', teamIds: ['2'] });
        expect(resultBoard(source, 'all').awards.some(a => a.name === '评委奖')).toBe(false);
    });
    it('materializes every old board, retaining award overrides, eligibility and roster even above 50 schools', () => {
        const source = fixture();
        const teams = Array.from({ length: 65 }, (_, i) => ({ ...source.data.teams[i % 8], team_id: String(i - 1),
            organization: '学校' + i, girl: i === 0 ? true as const : undefined }));
        const old = normalizeSettings({ ...source.settings, schoolBoards: true, showIdentity: true,
            boardAwards: { girl: { goldCitation: '巾帼奖' } }, specialAwards: [{ ...source.settings.specialAwards[0], board: 'girl' }] });
        const changed = migrateBoards(old, teams);
        expect(changed.manualBoards).toHaveLength(68);
        expect(changed.boardAwards['manual-legacy-girl'].goldCitation).toBe('巾帼奖');
        expect(changed.specialAwards[0].board).toBe('manual-legacy-girl');
        expect(changed.manualBoards.find(b => b.id === 'legacy-girl')?.teamIds).toEqual(['-1']);
        expect(migrateBoards(changed, [])).toEqual(changed);
        const view = enhanceBoard({ ...source.data, teams }, changed, { identity: false });
        expect(Object.keys(view.contest.group as object)).toEqual(['manual-legacy-official', 'manual-legacy-unofficial']);
        expect(view.teams[3].group).toContain('unofficial');
    });
});

describe('results snapshot storage', () => {
    const scope = { domainId: 'system', contestId: 'contest' };
    it('compresses a preserved snapshot, deduplicates concurrent automatic captures and scopes access', async () => {
        const db = previewDatabase();
        const store = new ResultsStore(db.db);
        const source = fixture();
        const _id = resultKey(scope, 'end-test');
        const meta = { _id, reason: 'end' as const, eventAt: new Date(source.endAt) };
        await Promise.all([store.save(scope, meta, async () => source), store.save(scope, meta, async () => source)]);
        expect(await store.list(scope)).toHaveLength(1);
        const saved = await store.read(scope, _id);
        expect(saved).toEqual(source);
        source.settings.goldCitation = '另设金奖';
        expect((await store.read(scope, _id))?.settings.goldCitation).toBe('金奖');
        expect(await store.read({ ...scope, domainId: 'elsewhere' }, _id)).toBeNull();
    });

    it('uses ordered chunks for a payload exceeding the inline document budget', async () => {
        const db = previewDatabase();
        const store = new ResultsStore(db.db);
        const source = fixture();
        source.data.teams[0].random = randomBytes(10 * 1024 * 1024).toString('base64');
        const _id = resultKey(scope, 'large');
        await store.save(scope, { _id, reason: 'manual', eventAt: new Date(source.at) }, async () => source);
        const chunks = [...db.tables.get('xcpcio.results.chunks')!.values()];
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.every((chunk) => chunk.data.length <= 4 * 1024 * 1024)).toBe(true);
        expect((await store.read(scope, _id))?.data.teams[0].random === source.data.teams[0].random).toBe(true);
    });
});

describe('pinned results and offline CDP', () => {
    const scope = { domainId: 'demo', contestId: 'contest' };
    it('pins a displayed generation across workers, expires without fallback and stays out of snapshot history', async () => {
        const { db, tables } = previewDatabase();
        const store = new ResultsStore(db);
        const current = fixture();
        const version = await store.pin(scope, current);
        const first = resultBoard(current, 'all').rows;
        current.data.submissions = [];
        const original = await new ResultsStore(db).read(scope, version);
        expect(resultBoard(original!, 'all').rows).toEqual(first);
        expect(await store.list(scope)).toEqual([]);
        expect(await store.read({ ...scope, domainId: 'other' }, version)).toBeNull();
        const row = tables.get('xcpcio.results.snapshots')!.get(version)!;
        expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
        row.expiresAt = new Date(0);
        expect(await store.read(scope, version)).toBeNull();
    });
    it('exports manual groups and team memberships in the full CDP and its event feed', () => {
        const source = fixture();
        source.settings.participationBoards = false;
        source.settings.manualBoards = [
            { id: 'new', name: '新生榜', teamIds: ['1', '4'] },
            { id: 'local', name: '现场榜', teamIds: ['4'] },
            { id: 'empty', name: '预留榜', teamIds: [] },
        ];
        const files = unzipPackage(contestPackage('contest', source, resultBoard(source, 'all')));
        const groups = JSON.parse(files.get('groups.json')!);
        const teams = JSON.parse(files.get('teams.json')!) as { id: string; group_ids: string[] }[];
        expect(groups).toEqual([
            { id: 'official', name: '正式参赛' }, { id: 'unofficial', name: '非正式参赛' },
            { id: 'manual-new', name: '新生榜' }, { id: 'manual-local', name: '现场榜' }, { id: 'manual-empty', name: '预留榜' },
        ]);
        expect(teams.find(t => t.id === '1')?.group_ids).toEqual(['official', 'manual-new']);
        expect(teams.find(t => t.id === '4')?.group_ids).toEqual(['unofficial', 'manual-new', 'manual-local']);
        expect(teams.find(t => t.id === '6')?.group_ids).toEqual(['unofficial']);
        const events = files.get('event-feed.ndjson')!.trim().split('\n').map(line => JSON.parse(line));
        expect(events.filter(e => e.type === 'groups').map(e => e.data)).toEqual(groups);
        expect(events.filter(e => e.type === 'teams').map(e => e.data)).toEqual(teams);
    });
    it('preserves the selected manual group even when it has no members', () => {
        const source = fixture();
        source.settings.manualBoards = [{ id: 'empty', name: '预留榜', teamIds: [] }];
        const files = unzipPackage(contestPackage('contest', source, resultBoard(source, 'manual-empty')));
        expect(JSON.parse(files.get('groups.json')!)).toContainEqual({ id: 'manual-empty', name: '预留榜' });
        expect(JSON.parse(files.get('teams.json')!)).toEqual([]);
    });
    it('keeps only relevant manual groups on a filtered CDP using the snapshot roster and CCS ids', async () => {
        const store = new ResultsStore(previewDatabase().db);
        const source = fixture();
        const longId = 'a'.repeat(48);
        source.settings.manualBoards = [
            { id: longId, name: '校内榜', teamIds: ['1', '4'] },
            { id: 'new', name: '新生榜', teamIds: ['1', '2'] },
            { id: 'away', name: '外校榜', teamIds: ['3'] },
        ];
        const version = await store.pin(scope, source);
        source.settings.manualBoards = [];
        const saved = (await store.read(scope, version))!;
        const board = 'manual-' + longId;
        const files = unzipPackage(contestPackage('contest', saved, resultBoard(saved, board)));
        expect(JSON.parse(files.get('groups.json')!)).toEqual([
            { id: 'official', name: '正式参赛' }, { id: 'unofficial', name: '非正式参赛' },
            { id: stableId(board), name: '校内榜' }, { id: 'manual-new', name: '新生榜' },
        ]);
        expect(JSON.parse(files.get('teams.json')!)).toEqual([
            expect.objectContaining({ id: '1', group_ids: ['official', stableId(board), 'manual-new'] }),
            expect.objectContaining({ id: '4', group_ids: ['unofficial', stableId(board)] }),
        ]);
    });
    it('round-trips a team in all 50 manual boards through the Resolver event feed reader', () => {
        const source = fixture();
        source.settings.manualBoards = Array.from({ length: 50 }, (_, i) => ({
            id: String(i), name: `分榜 ${i + 1}`, teamIds: ['4'],
        }));
        const files = unzipPackage(contestPackage('contest', source, resultBoard(source, 'all')));
        const expected = ['unofficial', ...source.settings.manualBoards.map(b => `manual-${b.id}`)];
        expect(JSON.parse(files.get('teams.json')!)).toContainEqual(expect.objectContaining({ id: '4', group_ids: expected }));
        const replay = parseEventFeed(files.get('event-feed.ndjson')!);
        expect(replay.teams).toContainEqual(expect.objectContaining({ id: '4', groupIds: expected }));
    });
    it('produces a readable event feed for frozen, unofficial and pending runs without leaking private fields', () => {
        const source = fixture();
        source.lockAt = source.beginAt + 3600000;
        source.unlocked = false;
        source.data.teams[0].credentials = 'sensitive-value';
        source.data.submissions[0].language = 'cc.cc17';
        source.data.submissions.push({ submission_id: 'pending', team_id: '1', timestamp: 8300400, problem_id: 1, status: 'PENDING', code: 'sensitive-value' });
        const selected = resultBoard(source, 'all');
        const files = unzipPackage(contestPackage('contest', source, selected));
        const get = (type: string) => JSON.parse(files.get(type + '.json')!);
        expect(get('contest')).toMatchObject({ id: 'contest', scoreboard_freeze_duration: '4:00:00.000', duration: '5:00:00.000' });
        expect(get('state').frozen).toBeTruthy();
        expect(get('state').finalized).toBeNull();
        expect(get('problems')[0]).toMatchObject({ id: '101', label: 'A', test_data_count: 0 });
        expect(get('submissions')).toHaveLength(selected.runs.length);
        expect(get('judgements')).toHaveLength(selected.runs.length - 1);
        expect(get('judgements').find((j: any) => j.submission_id === 'pending')).toBeUndefined();
        expect(get('judgements').find((j: any) => j.submission_id === 's-2')).toMatchObject({ judgement_type_id: 'AC' });
        expect(get('languages').some((l: any) => l.id === 'cc.cc17')).toBe(true);
        expect(get('awards').some((a: any) => /medal/.test(a.id))).toBe(true);
        expect(get('teams').find((t: any) => t.id === '4').group_ids).toEqual(['unofficial']);
        expect([...files.values()].join('')).not.toContain('sensitive-value');
        const feed = files.get('event-feed.ndjson')!;
        const lines = feed.trim().split('\n').map(row => JSON.parse(row));
        expect(new Set(lines.map(e => e.token)).size).toBe(lines.length);
        expect(lines.at(-1)).toMatchObject({ type: 'state', data: get('state') });
        const contest = parseEventFeed(feed);
        expect(contest.teams).toHaveLength(source.data.teams.length);
        expect(contest.submissions).toHaveLength(selected.runs.length);
        expect(contest.freezeDurationMs).toBe(4 * 3600_000);
    });
    it('limits submissions, awards and schools to the chosen board and preserves virtual-team references', () => {
        const source = fixture();
        source.data.teams[0].team_id = '-100';
        source.data.submissions.forEach(run => { if (run.team_id === '1') run.team_id = '-100'; });
        const files = unzipPackage(contestPackage('contest', source, resultBoard(source, 'official')));
        const get = (type: string) => JSON.parse(files.get(type + '.json')!);
        const teams = new Set(get('teams').map((row: any) => row.id));
        expect(teams.has('t100')).toBe(true);
        expect(teams.has('4')).toBe(false);
        expect(teams.has('6')).toBe(false);
        for (const row of [...get('submissions'), ...get('awards')]) {
            for (const id of row.team_ids || [row.team_id]) expect(teams.has(id)).toBe(true);
        }
    });
});
