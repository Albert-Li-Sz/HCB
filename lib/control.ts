/**
 * 赛事中控: one page for the settings a contest day needs, which otherwise sit on the settings, balloon, capture
 * and print pages. Pure; lib/control-routes.ts reads and saves through each module.
 */
import { type BoardData, medalPool } from './board';
import { type BalloonSettings } from './balloons';
import { type BoardSettings, defaultPodiumNames, medalCounts, normalizeSettings } from './settings';

export type PresetId = 'hydro' | 'icpc' | 'ccpc';

type BalloonPatch = Partial<Pick<BalloonSettings, 'afterFreeze' | 'teamColors'>> & { first?: Partial<BalloonSettings['first']> };

type BoardPatch = Partial<Omit<BoardSettings, 'ccpcBoard'>> & { ccpcBoard?: Partial<BoardSettings['ccpcBoard']> };

/** 赛制: the ranking rule and what goes with it on the board and the balloons. Medals, boards and access stay. */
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
            tieBreak: 'ccpc', ccpcBoard: { enabled: true }, ignoreAfterAccept: true,
            podiumEnabled: true, podiumBasis: 'school', podiumTie: 'lastAccept', podiumNames: defaultPodiumNames, medalRanking: 'team',
            // CCPC 基本规则 6.2: unofficial teams can win first solve.
            firstSolve: true, unofficialFirstSolve: true,
        },
        balloons: { afterFreeze: 'hold', first: { style: 'uniform' }, teamColors: true },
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

/** Use the same merge as the save path so normalized tiers and unchanged settings are shown accurately. */
export function presetChanges(id: PresetId, board: BoardSettings, balloons: BalloonSettings) {
    const preset = presets[id];
    const next = patchBoard(board, preset.board as Record<string, unknown>);
    const changes: { label: string; before: string; after: string }[] = [];
    const add = (label: string, before: string | boolean, after: string | boolean) => {
        const display = (value: string | boolean) => typeof value === 'boolean' ? (value ? '开启' : '关闭') : value;
        if (before !== after) changes.push({ label, before: display(before), after: display(after) });
    };
    const ranking = { team: '队伍名次', school: '学校名次' };
    const tie = { shared: '并列同奖', lastAccept: '最后通过较早者优先' };
    const style = { uniform: '统一气球', problem: '题目颜色', sequence: '按顺序编号' };
    const freeze = { hold: '解封后发放', continue: '继续发放', encourage: '鼓励发放' };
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
