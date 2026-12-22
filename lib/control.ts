/**
 * 赛事中控: one page for the settings a contest day needs, which otherwise sit on the settings, balloon, capture
 * and print pages. Pure; lib/control-routes.ts reads and saves through each module.
 */
import { type BoardData, medalPool } from './board';
import { type BalloonSettings } from './balloons';
import { type BoardSettings, awardsFor, defaultPodiumNames, medalCounts, normalizeSettings } from './settings';

export type PresetId = 'hydro' | 'icpc' | 'ccpc';

type BalloonPatch = Partial<Pick<BalloonSettings, 'afterFreeze' | 'teamColors'>> & { first?: Partial<BalloonSettings['first']> };

type BoardPatch = Partial<Omit<BoardSettings, 'ccpcBoard'>> & { ccpcBoard?: Partial<BoardSettings['ccpcBoard']> };

/** 赛制: the ranking rule and what goes with it on the board and the balloons. Only the national CCPC preset specifies a medal formula. Independent divisions retain their own rules. */
export const presets: Record<PresetId, { name: string; board: BoardPatch; balloons: BalloonPatch }> = {
    hydro: {
        name: 'Hydro',
        board: { tieBreak: 'hydro', ccpcBoard: { enabled: false }, ignoreAfterAccept: false, podiumBasis: 'team', podiumTie: 'lastAccept', medalRanking: 'team' },
        balloons: { first: { style: 'problem' }, teamColors: false },
    },
    icpc: {
        name: 'ICPC 区域赛',
        board: { tieBreak: 'icpc', ccpcBoard: { enabled: false }, ignoreAfterAccept: false, podiumBasis: 'team', podiumTie: 'lastAccept', medalRanking: 'team' },
        balloons: { afterFreeze: 'hold', first: { style: 'problem' }, teamColors: false },
    },
    ccpc: {
        name: 'CCPC',
        board: {
            medalBasis: 'ratio', medalBase: 'submitted', medalRounding: 'cumulative',
            medals: { gold: 10, silver: 20, bronze: 30 }, medalFixed: { gold: false, silver: false, bronze: false },
            medalSameScore: true, unofficialMedals: false,
            tieBreak: 'ccpc', ccpcBoard: { enabled: true }, ignoreAfterAccept: true,
            podiumEnabled: true, podiumBasis: 'school', podiumTie: 'lastAccept', podiumNames: defaultPodiumNames, medalRanking: 'team',
            // CCPC 基本规则 6.2: unofficial teams can win first solve.
            firstSolve: true, unofficialFirstSolve: true,
        },
        balloons: { afterFreeze: 'stop', first: { style: 'uniform' }, teamColors: true },
    },
};
export const presetIds = Object.keys(presets) as PresetId[];

/** Show the contest defaults as counts, including an older ratio or multiplier configuration. */
export function controlMedalCounts(settings: BoardSettings, data: BoardData) {
    return medalCounts(settings, medalPool(data, data.teams.map((team) => team.team_id)));
}

const matches = (actual: Record<string, unknown>, wanted: Record<string, unknown>): boolean => Object.entries(wanted).every(([key, value]) => (
    value && typeof value === 'object' && !Array.isArray(value)
        ? matches((actual[key] || {}) as Record<string, unknown>, value as Record<string, unknown>)
        : JSON.stringify(actual[key]) === JSON.stringify(value)));

/** The 赛制 the settings follow now, or null when they were changed by hand. */
export function presetOf(board: BoardSettings, balloons: BalloonSettings | null): PresetId | null {
    return presetIds.find((id) => matches(board as unknown as Record<string, unknown>, presets[id].board as Record<string, unknown>)
        && (id !== 'ccpc' || !board.boardAwards.all || matches(awardsFor(board, 'all') as unknown as Record<string, unknown>, ccpcMedals()))
        && (!balloons?.enabled || matches(balloons as unknown as Record<string, unknown>, presets[id].balloons as Record<string, unknown>))) ?? null;
}

/** Board settings with `patch` merged in (objects one level deep), checked as the settings page saves them. */
export function patchBoard(settings: BoardSettings, patch: Record<string, unknown>): BoardSettings {
    const merged: Record<string, unknown> = { ...settings };
    for (const [key, value] of Object.entries(patch)) {
        const current = merged[key];
        merged[key] = value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)
            ? { ...current as object, ...value as object } : value;
    }
    return normalizeSettings(merged);
}

function ccpcMedals() {
    const { medals, medalBasis, medalBase, medalRounding, medalFixed, medalRanking, medalSameScore, unofficialMedals } = presets.ccpc.board;
    return { medals, medalBasis, medalBase, medalRounding, medalFixed, medalRanking, medalSameScore, unofficialMedals };
}

/** Only an explicit preset confirmation changes awards. Selecting a tie break alone
 * must not rewrite a local contest's medals or the independent division settings. */
export function applyPreset(board: BoardSettings, id: PresetId) {
    const patch = presets[id].board;
    if (id !== 'ccpc' || !board.boardAwards.all) return patchBoard(board, patch);
    return patchBoard(board, { ...patch, boardAwards: { all: { ...board.boardAwards.all, ...ccpcMedals() } } });
}

function medalDescription(rules: ReturnType<typeof awardsFor>) {
    const pool = { solved: '过题', submitted: '有提交', registered: '已报名' };
    const mode = rules.medalBasis === 'count' ? '固定' : pool[rules.medalBase] + '正式队' +
        (rules.medalBasis === 'multiple' ? '，倍数' : rules.medalRounding === 'cumulative' ? '，累计向上取整' : '，分档向上取整');
    const sizes = (['gold', 'silver', 'bronze'] as const).map(k => rules.medals[k] +
        (rules.medalBasis === 'count' || rules.medalFixed[k] ? '队' : rules.medalBasis === 'multiple' && k !== 'gold' ? '倍' : '%'));
    return mode + ' · ' + sizes.join(' / ');
}

/** Use the same merge as the save path so normalized tiers and unchanged settings are shown accurately. */
export function presetChanges(id: PresetId, board: BoardSettings, balloons: BalloonSettings) {
    const preset = presets[id];
    const next = applyPreset(board, id);
    const changes: { label: string; before: string; after: string }[] = [];
    const add = (label: string, before: string | boolean, after: string | boolean) => {
        const display = (value: string | boolean) => typeof value === 'boolean' ? (value ? '开启' : '关闭') : value;
        if (before !== after) changes.push({ label, before: display(before), after: display(after) });
    };
    const ranking = { team: '队伍名次', school: '学校名次' };
    const tie = { shared: '并列同奖', lastAccept: '最后通过较早者优先' };
    const style = { uniform: '统一气球', problem: '题目颜色', sequence: '按顺序编号' };
    const freeze = { stop: '封榜即停发（含积压）', hold: '解封后发放', continue: '继续发放', encourage: '鼓励发放' };
    const rule = { hydro: 'Hydro', icpc: 'ICPC', ccpc: 'CCPC' };
    add('同分规则', rule[board.tieBreak], rule[next.tieBreak]);
    add('封榜前隐藏题号', board.ccpcBoard.enabled, next.ccpcBoard.enabled);
    add('过题后忽略再次提交', board.ignoreAfterAccept, next.ignoreAfterAccept);
    add('冠亚季军奖杯', board.podiumEnabled, next.podiumEnabled);
    add('奖杯排名', ranking[board.podiumBasis], ranking[next.podiumBasis]);
    add('奖杯并列规则', tie[board.podiumTie], tie[next.podiumTie]);
    add('奖杯名称', board.podiumNames.join('、'), next.podiumNames.join('、'));
    add('奖杯数量', board.podiumCounts.join('、'), next.podiumCounts.join('、'));
    add('奖牌排名', ranking[board.medalRanking], ranking[next.medalRanking]);
    if (id === 'ccpc') {
        const before = awardsFor(board, 'all'), after = awardsFor(next, 'all');
        add('默认奖牌名额', medalDescription(board), medalDescription(next));
        if (board.boardAwards.all) add('主榜奖牌名额', medalDescription(before), medalDescription(after));
        add('主榜并列同奖', before.medalSameScore, after.medalSameScore);
        add('主榜打星队获奖', before.unofficialMedals, after.unofficialMedals);
        add('主榜奖牌排名', ranking[before.medalRanking], ranking[after.medalRanking]);
    }
    add('一血奖', board.firstSolve, next.firstSolve);
    add('打星参与一血奖', board.unofficialFirstSolve, next.unofficialFirstSolve);
    add('一血气球', style[balloons.first.style], style[preset.balloons.first?.style ?? balloons.first.style]);
    add('每队各自配色', balloons.teamColors, preset.balloons.teamColors ?? balloons.teamColors);
    add('封榜后的气球', freeze[balloons.afterFreeze], freeze[preset.balloons.afterFreeze ?? balloons.afterFreeze]);
    return changes;
}

/** The board's state in plain words: before, running, frozen, ended but still frozen (until 解除封榜), ended. */
export function contestPhase(contest: { beginAt: Date; endAt: Date; lockAt?: Date | null; unlocked?: boolean }, now: number) {
    const frozen = !!contest.lockAt && contest.lockAt.getTime() < now && !contest.unlocked;
    if (now < contest.beginAt.getTime()) return 'before';
    if (now < contest.endAt.getTime()) return frozen ? 'frozen' : 'running';
    return frozen ? 'sealed' : 'ended';
}
