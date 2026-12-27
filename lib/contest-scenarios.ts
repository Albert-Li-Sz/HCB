import { copyDigest } from './contest-copy';
import { entryOf, nextEntry, type Participation } from './contest-entry';
import { builtIn, changeProfile, featureKeys, featureNamesForRule, prerequisites, profileOf, scenarioKinds, type Feature, type ScenarioId } from './contest-features';
import type { CaptureSettings } from './live/capture';

const descriptions = {
    'xcpc-onsite': {
        entry: 'web', participants: '网页答题，机房预装 Agent', staff: 'Desktop 排座、配机和候赛放行',
        media: '支持本地 IDE、终端交题和打印。录像需 Relay。',
    },
    'xcpc-online': {
        entry: 'cc', participants: '全程使用 CC 答题与提交', staff: 'Desktop 管理答疑和监考',
        media: '无需配机。监考画面由 CC 授权采集，录像需 Relay。',
    },
    mixed: {
        entry: 'web', participants: '线上用 CC，现场按分区用网页或 CC', staff: '下一步设置线上资格和现场机房',
        media: '预建现场和网络两个考点。录像需 Relay。',
    },
    'daily-onsite': {
        entry: 'web', participants: '网页答题，保留答疑与公告', staff: '可用 Desktop 查看评测队列、管理训练',
        media: '无需设置机房或安装选手端。',
    },
    casual: {
        entry: 'web', participants: '打开网页即可参赛', staff: '在网页查看榜单与成绩',
        media: '无需设置机房或安装客户端。',
    },
} as const;

export const scenarioIds = Object.keys(scenarioKinds) as ScenarioId[];
export const contestScenarios = scenarioIds.map(id => ({ id, name: scenarioKinds[id], ...descriptions[id] }));

export function isScenarioId(value: unknown): value is ScenarioId {
    return typeof value === 'string' && Object.hasOwn(scenarioKinds, value);
}

interface ScenarioContest {
    domainId?: string;
    docId?: unknown;
    beginAt: Date;
    endAt: Date;
    allowPrint?: boolean;
    rule?: string;
    attend?: number;
    hcbSitesRequired?: boolean;
}

export interface ScenarioOptions {
    canApply: boolean;
    relayAvailable: boolean;
    unavailable?: Partial<Record<Feature, string>>;
    participantsEntered?: boolean;
    sitesEnabled?: boolean;
    capture?: Pick<CaptureSettings, 'enabled' | 'allowBroadcast' | 'recording'> | null;
    balloonsEnabled?: boolean;
    now?: number;
}

const toggle = (enabled: boolean) => enabled ? '开启' : '关闭';
const entryLabel = (mode: Participation['mode']) => mode === 'cc' ? 'HCB CC' : '浏览器';

function availableProfile(id: ScenarioId, unavailable: ScenarioOptions['unavailable'], rule?: string) {
    const profile = builtIn(id, rule);
    for (const feature of featureKeys) if (unavailable?.[feature]) profile.features[feature] = false;
    for (const feature of featureKeys) {
        const parent = prerequisites[feature];
        if (parent && !profile.features[parent]) profile.features[feature] = false;
    }
    return profile;
}

export function scenarioDefaults(id: ScenarioId, unavailable?: ScenarioOptions['unavailable'], rule?: string) {
    const mode = descriptions[id].entry;
    return {
        xcpcioProfile: { ...availableProfile(id, unavailable, rule), revision: 1 },
        hcbEntry: { mode, editor: mode === 'cc' ? 'internal' : 'both', revision: 1 } satisfies Participation,
        // If the separate site plan goes missing, never fall back to Web entry.
        ...(id === 'mixed' ? { hcbSitesRequired: true } : {}),
        allowPrint: false,
    };
}

export function scenarioPlan(contest: ScenarioContest, id: ScenarioId, options: ScenarioOptions) {
    const original = profileOf(contest);
    const before = original || builtIn('legacy', contest.rule);
    const entry = entryOf(contest);
    const sitesEnabled = options.sitesEnabled || contest.hcbSitesRequired || before.kind === 'mixed';
    const target = descriptions[id];
    const defaults = builtIn(id, contest.rule);
    const profile = availableProfile(id, options.unavailable, contest.rule);
    const featureNames = featureNamesForRule(contest.rule);
    const blockers: string[] = [];
    const warnings = featureKeys.filter(key => defaults.features[key] && options.unavailable?.[key])
        .map(key => featureNames[key] + '：' + options.unavailable![key]);
    if (!options.canApply) blockers.push('需要本场 Hydro 比赛编辑权限');
    if (sitesEnabled) blockers.push('已启用分区参赛，请在「考点与分区」调整各区的参赛方式。');
    else if ((options.now ?? Date.now()) >= +contest.beginAt || entry.locked)
        blockers.push('比赛已开赛或入口已锁定。赛中更换参赛入口请使用裁判应急交接。');
    else if (options.participantsEntered) blockers.push('已有队伍入场或机房已配机，请先在原入口核对在场队伍。');

    // Reapplying a default cannot resume a saved active capture or public broadcast.
    if (options.capture?.enabled) {
        if (!before.features.capture && profile.features.capture) {
            profile.features.capture = false;
            warnings.push('保留已关闭的画面采集，避免恢复原有采集。可在采集设置中核对后开启。');
        }
        if (!before.features.live && profile.features.live && options.capture.allowBroadcast !== false) {
            profile.features.live = false;
            warnings.push('保留已关闭的直播，避免恢复原有画面转播。可在直播设置中核对后开启。');
        }
    }
    if (target.entry === 'cc') profile.features.submit = false;
    if (id === 'mixed' && !sitesEnabled) {
        warnings.push('请在「考点与分区」指定线上资格。');
        if (contest.attend) warnings.push('已有报名队伍需分配考点和分区后才能入场。');
    }
    if (defaults.features.capture && !options.relayAvailable)
        warnings.push('录制、试录和新反应视频需要 HCB Relay。请在采集与录制设置中接入 Relay。');

    const next = changeProfile(original, { ...profile });
    const changes = featureKeys.filter(key => before.features[key] !== profile.features[key])
        .map(key => ({ label: featureNames[key], before: toggle(before.features[key]), after: toggle(profile.features[key]) }));
    const previousScenario = isScenarioId(before.kind) ? descriptions[before.kind] : null;
    const beforeLabel = sitesEnabled ? '按分区参赛' : entryLabel(entry.mode);
    const afterLabel = id === 'mixed' ? '按分区参赛' : entryLabel(target.entry);
    if (beforeLabel !== afterLabel) changes.unshift({ label: '参赛入口', before: beforeLabel, after: afterLabel });
    if (previousScenario?.staff !== target.staff) changes.push({ label: '工作人员', before: previousScenario?.staff || '沿用当前配置', after: target.staff });
    if (next.print === false && contest.allowPrint) changes.push({ label: '文档接单', before: '接收打印', after: '暂停接单' });
    if (next.balloons === false && options.balloonsEnabled) changes.push({ label: '气球发放', before: '接收配送', after: '暂停配送' });
    if (profile.features.capture && !options.capture?.enabled)
        warnings.push('启用采集配置入口后，仍需单独核对选手授权、采集来源和公开范围。');
    return { profile, changes, blockers, warnings, entry: target.entry };
}

export function scenarioState(contest: ScenarioContest, options: ScenarioOptions) {
    const kind = profileOf(contest)?.kind;
    const presets = contestScenarios.map(item => {
        const { changes, blockers, warnings } = scenarioPlan(contest, item.id, options);
        return { ...item, changes, blockers, warnings };
    });
    const version = copyDigest([contest.domainId, contest.docId, contest.rule, contest.beginAt, contest.endAt, contest.attend, profileOf(contest), entryOf(contest),
        !!contest.allowPrint, !!options.balloonsEnabled, options.relayAvailable, !!options.participantsEntered,
        options.unavailable, options.capture?.enabled, options.capture?.allowBroadcast, presets]);
    return { current: isScenarioId(kind) ? kind : null, canApply: options.canApply, version, presets };
}

/** Updating a same-mode scenario leaves existing entry metadata and revisions untouched. */
export function scenarioEntry(contest: object, mode: Participation['mode']) {
    const current = entryOf(contest);
    if (mode === current.mode) return undefined;
    return nextEntry(contest, { mode, revision: current.revision, contact: current.contact, retention: current.retention });
}
