import { copyDigest } from './contest-copy';
import { entryOf, nextEntry, type Participation } from './contest-entry';
import { builtIn, changeProfile, featureKeys, featureNames, prerequisites, profileOf, scenarioKinds, type Feature, type ScenarioId } from './contest-features';
import type { CaptureSettings } from './live/capture';

const descriptions = {
    'xcpc-onsite': {
        entry: 'web', participants: '网页与 HCB Agent，支持本地 IDE、终端交题与打印', staff: 'HCB Desktop，按岗位分配权限',
        media: '授权机房可配机、候赛与群控。可配置实时监看和直播，录像另需 HCB Relay。',
    },
    'xcpc-online': {
        entry: 'cc', participants: 'HCB CC，编程、提交、打印与答疑均在页面进行', staff: 'HCB Desktop，按岗位分配权限',
        media: '只使用 CC 授权采集。可配置实时监看和直播，录像另需 HCB Relay。',
    },
    'daily-onsite': {
        entry: 'web', participants: '浏览器', staff: 'HCB Desktop，按岗位分配权限',
        media: '默认使用网页参赛，无需安装 Agent、CC 或 Relay。',
    },
    casual: {
        entry: 'web', participants: '浏览器', staff: '网页管理',
        media: '仅需 Hydro 与 HCB 插件，默认关闭机房管理和媒体。',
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
}

export interface ScenarioOptions {
    canApply: boolean;
    relayAvailable: boolean;
    unavailable?: Partial<Record<Feature, string>>;
    participantsEntered?: boolean;
    capture?: Pick<CaptureSettings, 'enabled' | 'allowBroadcast' | 'recording'> | null;
    balloonsEnabled?: boolean;
    now?: number;
}

const toggle = (enabled: boolean) => enabled ? '开启' : '关闭';
const entryLabel = (mode: Participation['mode']) => mode === 'cc' ? 'HCB CC' : '浏览器';

function availableProfile(id: ScenarioId, unavailable: ScenarioOptions['unavailable']) {
    const profile = builtIn(id);
    for (const feature of featureKeys) if (unavailable?.[feature]) profile.features[feature] = false;
    for (const feature of featureKeys) {
        const parent = prerequisites[feature];
        if (parent && !profile.features[parent]) profile.features[feature] = false;
    }
    return profile;
}

export function scenarioDefaults(id: ScenarioId, unavailable?: ScenarioOptions['unavailable']) {
    const mode = descriptions[id].entry;
    return {
        xcpcioProfile: { ...availableProfile(id, unavailable), revision: 1 },
        hcbEntry: { mode, editor: mode === 'cc' ? 'internal' : 'both', revision: 1 } satisfies Participation,
        allowPrint: false,
    };
}

export function scenarioPlan(contest: ScenarioContest, id: ScenarioId, options: ScenarioOptions) {
    const original = profileOf(contest);
    const before = original || builtIn('legacy');
    const entry = entryOf(contest);
    const target = descriptions[id];
    const defaults = builtIn(id);
    const profile = availableProfile(id, options.unavailable);
    const blockers: string[] = [];
    const warnings = featureKeys.filter(key => defaults.features[key] && options.unavailable?.[key])
        .map(key => featureNames[key] + '：' + options.unavailable![key]);
    if (!options.canApply) blockers.push('需要本场 Hydro 比赛编辑权限');
    if ((options.now ?? Date.now()) >= +contest.beginAt || entry.locked)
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
    if ((id === 'xcpc-onsite' || id === 'xcpc-online') && !options.relayAvailable)
        warnings.push('录制、试录和新反应视频需要 HCB Relay。请在采集与录制设置中接入 Relay。');

    const next = changeProfile(original, { ...profile });
    const changes = featureKeys.filter(key => before.features[key] !== profile.features[key])
        .map(key => ({ label: featureNames[key], before: toggle(before.features[key]), after: toggle(profile.features[key]) }));
    const previousScenario = isScenarioId(before.kind) ? descriptions[before.kind] : null;
    if (entry.mode !== target.entry) changes.unshift({ label: '参赛入口', before: entryLabel(entry.mode), after: entryLabel(target.entry) });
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
    const version = copyDigest([contest.domainId, contest.docId, contest.beginAt, contest.endAt, profileOf(contest), entryOf(contest),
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
