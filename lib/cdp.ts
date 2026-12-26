import { balloonUnset, problemColorOrNull, schoolGroup } from './board';
import { judgementTypes } from './ccs/judgement-types';
import { abstime, reltime, SPEC_URL, SPEC_VERSION, stableId, teamId, type Judgement, type Submission } from './ccs/types';
import { writeZip, type ZipEntry } from './ccs/zip';
import { awardList, settled, type ResultBoard, type ResultsData } from './results';
import type { JuryPublication } from './jury';
import pkg from '../package.json';

const verdicts: Record<string, string> = {
    CORRECT: 'AC', WRONG_ANSWER: 'WA', HACKED: 'WA', TIME_LIMIT_EXCEEDED: 'TLE', MEMORY_LIMIT_EXCEEDED: 'MLE',
    OUTPUT_LIMIT_EXCEEDED: 'OLE', RUNTIME_ERROR: 'RTE', COMPILATION_ERROR: 'CE', PRESENTATION_ERROR: 'PE',
    JUDGEMENT_FAILED: 'JE', REJECTED: 'RE', CANCELED: 'SE',
};
const teamKey = (id: string) => /^-\d+$/.test(id) ? teamId(Number(id)) : stableId(id);

/** An offline, staff-only replay of one results version. Never serialize Hydro documents,
 * profile fields, sources, account objects or stream URLs into a portable archive. */
export function contestPackage(id: string, source: ResultsData, board: ResultBoard, currentJury?: JuryPublication): Buffer {
    const { at, beginAt, endAt, lockAt, data } = source;
    const freeze = lockAt !== null && lockAt > beginAt && lockAt < endAt ? lockAt : null;
    const name = data.contest.contest_name;
    const contest = {
        id: stableId(id), name, formal_name: name, start_time: abstime(beginAt), duration: reltime(endAt - beginAt),
        scoreboard_freeze_duration: freeze === null ? null : reltime(endAt - freeze), scoreboard_type: 'pass-fail',
        penalty_time: reltime(20 * 60000),
    };
    const colors = data.contest.balloon_color as { background_color?: string; hydro_unset?: boolean }[] | undefined;
    const problems = board.problems.map(({ id: pid, label }, ordinal) => ({
        id: String(pid), label, ordinal, name: source.problems?.[ordinal]?.title || label,
        test_data_count: source.problems?.[ordinal]?.testCount ?? 0,
        time_limit: (source.problems?.[ordinal]?.timeLimitMs ?? 0) / 1000,
        memory_limit: source.problems?.[ordinal]?.memoryMb ?? 0,
        color: source.problems?.[ordinal]?.colorName ?? null,
        rgb: balloonUnset(colors?.[ordinal]) ? null : problemColorOrNull(colors?.[ordinal]?.background_color),
    }));
    const groups = [{ id: 'official', name: '正式参赛' }, { id: 'unofficial', name: '非正式参赛' }];
    const unofficial = new Set(data.teams.filter(team => team.group.includes('unofficial')).map(team => team.team_id));
    const groupIds = new Map(board.rows.map(row => [row.id, [unofficial.has(row.id) ? 'unofficial' : 'official']]));
    // Keep empty boards in the full archive, but omit unrelated boards from a filtered export.
    for (const manual of source.settings.manualBoards) {
        const key = `manual-${manual.id}`;
        if (board.id !== 'all' && board.id !== key && !manual.teamIds.some(id => groupIds.has(id))) continue;
        const groupId = stableId(key);
        groups.push({ id: groupId, name: manual.name });
        for (const id of new Set(manual.teamIds)) groupIds.get(id)?.push(groupId);
    }
    const schools = new Map<string, string>();
    const teams = board.rows.map(row => {
        const organization = row.school ? schoolGroup(row.school) : null;
        if (organization) schools.set(organization, row.school);
        return {
            id: teamKey(row.id), label: teamKey(row.id), name: row.name, display_name: row.name, organization_id: organization,
            group_ids: groupIds.get(row.id)!,
        };
    });
    const organizations = [...schools].map(([key, school]) => ({ id: key, name: school, formal_name: school }));
    // Older snapshots may lack languages. Never invent one or include compiler commands.
    const languageOf = (language: unknown) => typeof language === 'string' && language ? language : 'unknown';
    const languages = [...new Set(board.runs.map(run => languageOf(run.language)))].map(language => ({
        id: stableId(language), name: language === 'unknown' ? '未记录' : language, extensions: [], entry_point_required: false,
    }));
    const submissions: Submission[] = [];
    const judgements: Omit<Judgement, 'simplified_judgement_type_id'>[] = [];
    for (const run of board.runs) {
        const key = stableId(run.submission_id);
        const absolute = abstime(beginAt + run.timestamp);
        const elapsed = reltime(run.timestamp);
        submissions.push({
            id: key, team_id: teamKey(run.team_id), problem_id: String(run.problem_id), language_id: stableId(languageOf(run.language)),
            time: absolute, contest_time: elapsed, account_id: null, entry_point: null, files: [],
        });
        if (run.status === 'PENDING' || run.status === 'FROZEN') continue;
        const type = verdicts[run.status] || 'CS';
        // Hydro's score journal only stores submission time. Place the verdict at that instant for replay.
        judgements.push({
            id: key, submission_id: key, judgement_type_id: type,
            current: true, start_time: absolute, start_contest_time: elapsed, end_time: absolute, end_contest_time: elapsed, max_run_time: null,
        });
    }
    const awards = awardList(source, board).map(award => {
        const key = award.kind === 'first' ? award.id.replace(/^first-/, 'first-to-solve-')
            : award.kind === 'trophy' ? award.id.replace(/^podium-/, 'rank-') : award.id;
        const scoped = board.id === 'all' && award.boardId !== 'all';
        return {
            id: stableId(scoped ? 'board-' + award.boardId.length + '-' + award.boardId + '-' + key : key),
            citation: scoped ? award.boardName + ' · ' + award.name : award.name,
            team_ids: award.teamIds.map(teamKey),
        };
    });
    const final = settled(source, currentJury);
    const state = {
        started: at >= beginAt ? abstime(beginAt) : null, ended: at >= endAt ? abstime(endAt) : null,
        frozen: freeze !== null && at > freeze ? abstime(freeze) : null,
        thawed: freeze !== null && at > freeze && source.unlocked ? abstime(at) : null,
        finalized: final ? abstime(at) : null, end_of_updates: final ? abstime(at) : null,
    };
    const files: ZipEntry[] = [];
    const lines: string[] = [];
    function file(type: string, value: unknown) {
        files.push({ name: type + '.json', data: Buffer.from(JSON.stringify(value)) });
    }
    function event(type: string, key: string | null, value: unknown) {
        lines.push(JSON.stringify({ type, id: key, data: value, token: 't' + (lines.length + 1) }));
    }
    file('api', { version: SPEC_VERSION, version_url: SPEC_URL, provider: { name: 'Hydro XCPCIO Plus', version: pkg.version } });
    file('contest', contest);
    event('contest', null, contest);
    for (const [type, rows] of Object.entries({ 'judgement-types': judgementTypes, languages, problems, groups, organizations, teams, submissions, judgements, awards })) {
        file(type, rows);
        for (const row of rows) event(type, row.id, row);
    }
    file('state', state);
    event('state', null, state);
    files.push({ name: 'event-feed.ndjson', data: Buffer.from(lines.join('\n') + '\n') });
    return writeZip(files, new Date(at));
}
