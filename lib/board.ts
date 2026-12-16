import { createHash } from 'node:crypto';
import type { BoardSettings, MedalPool, Medals } from './settings';
import { awardsFor, boardMedalCounts, normalizeSettings } from './settings';
import { AWARD_EXEMPT_TAG, DQ_TAG, SCHOOL_TAG } from './award-policy.mjs';

export interface BoardTeam {
    dq?: true;
    team_id: string;
    name: string;
    organization?: string;
    group: string[];
    /** Members of a Hydro team (team contests only); XCPCIO shows them with the team. */
    members?: string[];
    girl?: true;
    coaches?: string[];
    location?: string;
    /** Which school the team counts for in school ranks (`s1`, `s2`…), also when the school name is private. */
    school_key?: string;
    [key: string]: unknown;
}

export interface BoardSubmission {
    submission_id: string;
    team_id: string;
    problem_id: number;
    timestamp: number;
    status: string;
    /** Present in the staff projection only, for score comparisons. */
    score?: number | null;
    [key: string]: unknown;
}

export interface BoardData {
    contest: {
        contest_name: string;
        start_time: number;
        end_time: number;
        problem_quantity: number;
        [key: string]: unknown;
    };
    teams: BoardTeam[];
    submissions: BoardSubmission[];
    /** CCPC 新榜单模式 before the freeze (lib/ccpc-board.ts): the first column that is a position, not a problem. */
    hiddenFrom?: number;
}

/** Sent for problems without a Hydro balloon colour; the board draws those headers plain (see board-ui.js). */
export const UNSET_PROBLEM_COLOR = '#e2e8f0';

/** Hydro stores a contest's balloon colours per problem as `{ color, name }` (older data: a bare string),
 * picked with a hex input. Normalise to `#rrggbb`; anything else counts as not set. */
export function problemColor(entry: unknown): string {
    return problemColorOrNull(entry) ?? UNSET_PROBLEM_COLOR;
}

/** The colour set for a problem, or null when none is: #e2e8f0 chosen on purpose stays a colour. */
export function problemColorOrNull(entry: unknown): string | null {
    const raw = typeof entry === 'string' ? entry : (entry as { color?: unknown } | null | undefined)?.color;
    const hex = typeof raw === 'string' ? /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw.trim())?.[1].toLowerCase() : undefined;
    if (!hex) return null;
    return `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}`;
}

/**
 * A problem's colour in the board data. XCPCIO needs a background for every problem, so one without a colour
 * shows UNSET_PROBLEM_COLOR and says so in `hydro_unset` (Live and CCS then report no colour).
 */
export function boardBalloon(entry: unknown) {
    const color = problemColorOrNull(entry);
    return { color: '#000', background_color: color ?? UNSET_PROBLEM_COLOR, hydro_unset: color === null };
}

/** Whether a board data balloon entry has no colour of its own (older data without `hydro_unset`: by the placeholder). */
export function balloonUnset(entry: { background_color?: string; hydro_unset?: boolean } | undefined) {
    if (typeof entry?.hydro_unset === 'boolean') return entry.hydro_unset;
    return problemColor(entry?.background_color) === UNSET_PROBLEM_COLOR;
}

export function schoolName(name?: string): string {
    return (name || '').normalize('NFKC').trim().replace(/\s+/g, ' ') || '未填写学校';
}

export function schoolGroup(name: string): string {
    return `school-${createHash('sha256').update(schoolName(name)).digest('hex').slice(0, 16)}`;
}

type MedalInput = Pick<BoardData, 'contest' | 'teams' | 'submissions'>;

/** Index official teams once for all boards in this snapshot. Never reuse it across freezes or DQ changes. */
function medalIndex(data: MedalInput) {
    const official = new Map<string, { submitted: boolean; solved: boolean }>();
    for (const team of data.teams) {
        if (!team.dq && !team.group.includes('unofficial')) official.set(team.team_id, { submitted: false, solved: false });
    }
    const duration = (data.contest.end_time - data.contest.start_time) * 1000;
    for (const record of data.submissions) {
        const team = official.get(record.team_id);
        if (!team || team.solved || !(record.timestamp >= 0 && record.timestamp < duration)
            || !(record.problem_id >= 0 && record.problem_id < data.contest.problem_quantity)) continue;
        team.submitted = true;
        if (record.status === 'CORRECT') team.solved = true;
    }
    return (teamIds: Iterable<string>): MedalPool => {
        const pool = { registered: 0, submitted: 0, solved: 0 };
        for (const id of new Set(teamIds)) {
            const team = official.get(id);
            if (!team) continue;
            pool.registered++;
            if (team.submitted) pool.submitted++;
            if (team.solved) pool.solved++;
        }
        return pool;
    };
}

export function medalPool(data: MedalInput, teamIds: Iterable<string>): MedalPool {
    return medalIndex(data)(teamIds);
}

/** Automatic sub-boards derived from public identity fields. */
export function identityBoard(id?: string | null) {
    return id === 'girl' || !!id?.startsWith('school-') || !!id?.match(/^manual-legacy-(?:girl(?:-\d+)?$|school-)/);
}

/** Names already used in the board switcher. */
export function reservedBoardNames(teams: BoardTeam[], settings: BoardSettings): string[] {
    if (settings.manualOnly) return ['所有队伍', '主榜', '总榜'];
    return ['所有队伍', '主榜', '总榜', ...(settings.showIdentity ? ['女队', 'Girls'] : []), ...(settings.participationBoards ? ['正式参赛', '非正式参赛'] : []),
        ...(settings.schoolBoards ? [...new Set(teams.map((team) => `${schoolName(team.organization)}榜`))] : [])];
}

export function automaticBoards(teams: BoardTeam[], includeSchools = true) {
    const schools = includeSchools ? [...new Set(teams.map(team => schoolName(team.organization)))] : [];
    return [{ id: 'girl', name: '女队', kind: 'identity' }, { id: 'official', name: '正式参赛', kind: 'participation' },
        { id: 'unofficial', name: '非正式参赛', kind: 'participation' },
        ...schools.sort((a, b) => a.localeCompare(b, 'zh-CN'))
            .map((school) => ({ id: schoolGroup(school), name: `${school}榜`, kind: 'school' }))];
}

/** Materialize the old roster once. Future roster changes never add a team to a converted board. */
export function migrateBoards(settings: BoardSettings, teams: BoardTeam[]) {
    if (settings.manualOnly) return settings;
    const boards = [...settings.manualBoards];
    const awards = { ...settings.boardAwards };
    const remap = new Map<string, string>();
    const names = new Set(boards.map(b => b.name.normalize('NFKC').toLowerCase()));
    const used = new Set(boards.map(b => b.id));
    const schools = new Map<string, string[]>();
    if (settings.schoolBoards) for (const team of teams) {
        const id = schoolGroup(team.organization || '');
        const ids = schools.get(id);
        if (ids) ids.push(team.team_id);
        else schools.set(id, [team.team_id]);
    }
    for (const b of automaticBoards(teams, settings.schoolBoards)) {
        if (b.kind === 'participation' && !settings.participationBoards) continue;
        if (b.kind === 'identity' && (!settings.showIdentity || !teams.some(t => t.girl))) continue;
        const ids = b.kind === 'school' ? schools.get(b.id)!
            : teams.filter(t => b.kind === 'identity' ? t.girl : t.group.includes(b.id)).map(t => t.team_id);
        let id = 'legacy-' + b.id;
        for (let n = 2; used.has(id); n++) id = 'legacy-' + b.id + '-' + n;
        used.add(id);
        let name = b.name.slice(0, 64);
        for (let n = 2; names.has(name.normalize('NFKC').toLowerCase()); n++) name = b.name.slice(0, 55) + ' (' + n + ')';
        names.add(name.normalize('NFKC').toLowerCase());
        boards.push({ id, name, teamIds: ids, identityOnly: b.kind !== 'participation' });
        remap.set(b.id, 'manual-' + id);
        awards['manual-' + id] = awardsFor(settings, b.id);
    }
    for (const board of settings.manualBoards) awards['manual-' + board.id] = awardsFor(settings, 'manual-' + board.id);
    return normalizeSettings({ ...settings, manualOnly: true, manualBoards: boards, boardAwards: awards,
        specialAwards: settings.specialAwards.map(a => ({ ...a, board: remap.get(a.board) ?? a.board })) });
}

/** Group membership is additive; it never changes Hydro's official/unofficial flag. */
export function projectBoards(data: BoardData, settings: BoardSettings, identity: boolean) {
    // Without identity the school is private: no school column, no school boards.
    const schoolBoards = settings.schoolBoards && identity;
    const groups: Record<string, string> = {};
    if (settings.participationBoards) {
        groups.official = '正式参赛';
        groups.unofficial = '非正式参赛';
    }
    const profiles = settings.showIdentity && identity;
    if (!settings.manualOnly && profiles && data.teams.some((team) => team.girl)) groups.girl = '女队';
    const membership = new Map<string, string[]>();
    for (const board of settings.manualBoards) {
        if (board.identityOnly && !identity) continue;
        const id = `manual-${board.id}`;
        groups[id] = board.name;
        for (const team of board.teamIds) {
            const list = membership.get(team);
            if (list) list.push(id);
            else membership.set(team, [id]);
        }
    }
    const schoolIds = new Map<string, string>();
    function schoolId(name: string) {
        const cached = schoolIds.get(name);
        if (cached) return cached;
        const id = schoolGroup(name);
        schoolIds.set(name, id);
        return id;
    }
    if (schoolBoards) {
        const schools = [...new Set(data.teams.map((team) => schoolName(team.organization)))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
        for (const school of schools) groups[schoolId(school)] = `${school}榜`;
    }
    const teams = data.teams.map(({ girl, coaches, location, ...team }) => ({
        ...team,
        ...(profiles && girl ? { girl } : {}),
        ...(profiles && coaches ? { coaches } : {}),
        ...(profiles && location ? { location } : {}),
        tag: [
            ...(Array.isArray(team.tag) ? team.tag.filter((tag) => typeof tag === 'string' && tag !== AWARD_EXEMPT_TAG && tag !== DQ_TAG && !tag.startsWith(SCHOOL_TAG)) : []),
            ...(team.dq ? [DQ_TAG] : []),
            ...(team.group.includes('unofficial') ? [AWARD_EXEMPT_TAG] : []),
            `${SCHOOL_TAG}${team.school_key ?? (team.organization?.trim() ? schoolId(team.organization).slice('school-'.length) : `#${team.team_id}`)}`,
        ],
        organization: identity ? schoolName(team.organization) : '',
        group: [...new Set([
            ...team.group.filter((id) => id !== 'girl'),
            ...(!settings.manualOnly && profiles && girl ? ['girl'] : []),
            ...(schoolBoards ? [schoolId(schoolName(team.organization))] : []),
            ...(membership.get(team.team_id) ?? []),
        ])],
    }));
    const members = new Map(Object.keys(groups).map(id => [id, [] as string[]]));
    for (const team of teams) {
        for (const id of team.group) members.get(id)?.push(team.team_id);
    }
    const poolFor = medalIndex(data);
    const board = (id: string, name: string, teamIds: string[]) => {
        const awards = awardsFor(settings, id);
        const pool = poolFor(teamIds);
        return { id, name, teamIds, medals: awards.medals, awards, eligible: pool.solved, pool, medalCounts: boardMedalCounts(awards, pool) };
    };
    const boards = [board('all', '主榜', teams.map(team => team.team_id))];
    for (const [id, ids] of members) boards.push(board(id, groups[id], ids));
    return { groups, teams, boards };
}

export function enhanceBoard(data: BoardData, settings: BoardSettings, { identity = true } = {}): BoardData {
    const { groups, teams, boards } = projectBoards(data, settings, identity);
    // CCPC 新榜单模式 (lib/ccpc-board.ts): columns from here on are positions in each team's row, not problems.
    const { hiddenFrom } = data;
    const medal: Record<string, Medals & { hydroAwards: ReturnType<typeof awardsFor> & { hiddenFrom?: number } }> = {};
    for (const { id, awards, medalCounts } of boards) {
        medal[id] = { ...medalCounts, hydroAwards: hiddenFrom === undefined ? awards : { ...awards, hiddenFrom } };
    }
    return {
        ...data,
        contest: { ...data.contest, group: groups, medal, options: {
            ...(data.contest.options && typeof data.contest.options === 'object' ? data.contest.options : {}),
            // Use XCPCIO's native standings table during the countdown, too.
            disable_pending_page: true,
            enable_organization: identity,
            submission_timestamp_unit: 'millisecond',
            // Hydro's ACM rule sums and orders penalty by the second; the ICPC rule by the minute (award-policy.mjs
            // breaks the remaining ties). The board displays minutes either way.
            calculation_of_penalty: settings.tieBreak === 'icpc' || settings.tieBreak === 'ccpc' ? 'in_minutes' : 'in_seconds',
        } },
        teams,
    };
}
