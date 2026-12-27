import { isPointsRule } from './contest-sites';

/** Select services independently of the contest's scoring rule. */
export const featureNames = {
    board: 'XCPCIO 榜单', resolver: '滚榜与颁奖', screens: '场馆大屏', results: '成绩快照与导出',
    archive: '比赛代码归档', overview: '赛况总览', monitor: '评测队列与监控', jury: '裁判操作',
    desk: '答疑与公告', perspective: '选手视角', submit: '命令行提交', print: '文档打印',
    balloons: '气球配送', presence: '机位与在线状态', live: '直播导播与 OBS', capture: '实时画面采集',
    reactions: '反应视频', recording: '全程录制',
};
export type Feature = keyof typeof featureNames;
export type Features = Record<Feature, boolean>;
export const featureKeys = Object.keys(featureNames) as Feature[];
export function featureNamesForRule(rule?: string) {
    return isPointsRule(rule) ? { ...featureNames, board: 'Hydro 得分榜', results: '成绩与导出' } : featureNames;
}
export const scenarioKinds = {
    'xcpc-onsite': 'XCPC 现场赛', 'xcpc-online': '网络赛', mixed: '线上线下并行赛', 'daily-onsite': '日常训练赛', casual: '普通周赛',
};
export type ScenarioId = keyof typeof scenarioKinds;
const legacyKinds = { online: '线上赛', onsite: '线下赛', training: '训练赛', legacy: '原有比赛' };
export const kinds = { ...legacyKinds, ...scenarioKinds };
export type ContestKind = keyof typeof kinds;
export interface ContestProfile { kind: ContestKind; features: Features }
export type ProfileDocument = ContestProfile & { revision: number };
export interface NamedPreset extends ContestProfile { id: string; name: string; revision: number }
export const prerequisites: Partial<Record<Feature, Feature>> = { archive: 'results', reactions: 'capture', recording: 'capture' };

const common: Feature[] = ['board', 'results', 'overview'];
const contestStaff: Feature[] = [...common, 'archive', 'monitor', 'jury', 'desk', 'perspective'];
const xcpcStaff: Feature[] = [...contestStaff, 'resolver', 'screens', 'print', 'live', 'capture'];
const onsiteServices: Feature[] = [...xcpcStaff, 'submit', 'balloons', 'presence'];
const scenarioFeatures: Record<ScenarioId, Feature[]> = {
    'xcpc-onsite': onsiteServices,
    'xcpc-online': xcpcStaff,
    mixed: onsiteServices,
    'daily-onsite': contestStaff,
    casual: common,
};
// Scoring, archive exports and jury workflows here use the ACM result model.
// IOI uses Hydro rejudging. CC monitoring is independent of ICPC Live scores.
export const acmOnly: readonly Feature[] = ['resolver', 'screens', 'balloons', 'live', 'jury', 'archive', 'reactions'];

function featuresFor(kind: ContestKind) {
    if (Object.hasOwn(scenarioFeatures, kind)) return scenarioFeatures[kind as ScenarioId];
    if (kind === 'legacy') return featureKeys;
    const enabled: Feature[] = ['board', 'resolver', 'screens', 'results', 'archive', 'overview'];
    if (kind !== 'training') enabled.push('monitor', 'jury', 'desk', 'perspective', 'live');
    if (kind === 'onsite') enabled.push('submit', 'print', 'balloons', 'presence');
    if (kind === 'online') enabled.push('capture');
    return enabled;
}

// Never rewrite the saved domain preset or the original ACM profile when
// displaying an existing contest after a change of scoring rule.
function forRule<T extends ContestProfile>(profile: T, rule?: string): T {
    if (!isPointsRule(rule)) return profile;
    const features = { ...profile.features };
    for (const key of acmOnly) features[key] = false;
    return { ...profile, features };
}

export function builtIn(kind: ContestKind, rule?: string): ContestProfile {
    const selected = featuresFor(kind);
    const features = Object.fromEntries(featureKeys.map(k => [k, selected.includes(k)])) as Features;
    return forRule({ kind, features }, rule);
}

export function parseProfile(input: unknown, rule?: string): ContestProfile {
    const { kind, features } = (input || {}) as ContestProfile;
    if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind) || !features || typeof features !== 'object' || Array.isArray(features)
        || Object.keys(features).some(key => !Object.hasOwn(featureNames, key))) throw new Error('比赛类型或功能列表无效');
    const result = builtIn(kind);
    for (const key of featureKeys) {
        if (typeof features[key] !== 'boolean') throw new Error('请确认功能开关 ' + featureNames[key]);
        const parent = prerequisites[key];
        if (parent && features[key] && !features[parent]) throw new Error(featureNames[key] + '需要先开启' + featureNames[parent]);
        result.features[key] = features[key];
    }
    return forRule(result, rule);
}

export function changeProfile(previous: ProfileDocument | undefined, input: Record<string, unknown>) {
    const profile = parseProfile(input);
    // Changing a service's availability closes intake. Opening intake is a separate action.
    const pause = (key: 'print' | 'balloons') =>
        (previous?.features?.[key] !== false) !== profile.features[key] ? false : undefined;
    return { profile, print: pause('print'), balloons: pause('balloons') };
}

// A single enable request never accepts a client-supplied profile. In particular,
// a service may be available while its operator has paused intake for the day.
export function enableFeature(previous: ProfileDocument | undefined, input: Record<string, unknown>) {
    const { feature, start } = input;
    if (typeof feature !== 'string' || !Object.hasOwn(featureNames, feature)
        || Object.keys(input).some(key => !['feature', 'revision', 'start'].includes(key)))
        throw new Error('请选择本场要开启的单项功能');
    const key = feature as Feature;
    const intake = key === 'print' || key === 'balloons';
    if (intake ? typeof start !== 'boolean' : start !== undefined) throw new Error('请核对现场服务的启用方式');
    if (!previous || previous.features[key] !== false) throw new Error('这项功能已经开启，请刷新后核对当前设置');
    const features = { ...previous.features, [key]: true };
    const parent = prerequisites[key];
    if (parent) features[parent] = true;
    return {
        profile: parseProfile({ kind: previous.kind, features }),
        print: key === 'print' ? start as boolean : undefined,
        balloons: key === 'balloons' ? start as boolean : undefined,
    };
}

export function namedPreset(input: unknown) {
    const name = (input as { name?: unknown })?.name;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 48) throw new Error('请填写 1 至 48 个字符的预设名称');
    const profile = parseProfile(input);
    const baseKinds = { 'xcpc-onsite': 'onsite', 'xcpc-online': 'online', mixed: 'onsite', 'daily-onsite': 'training', casual: 'training' } as const;
    const kind = Object.hasOwn(baseKinds, profile.kind) ? baseKinds[profile.kind as ScenarioId] : profile.kind;
    return { name: name.trim(), ...profile, kind };
}

export function featureState(profile: ProfileDocument | undefined, presets: NamedPreset[], canManage: boolean, rule?: string) {
    return {
        current: profile ? forRule(profile, rule) : { ...builtIn('legacy', rule), revision: 0 },
        names: featureNamesForRule(rule), prerequisites, canManage, presets: presets.map(item => forRule(item, rule)),
        kinds: profile && Object.hasOwn(scenarioKinds, profile.kind) ? { ...legacyKinds, [profile.kind]: kinds[profile.kind] } : legacyKinds,
        builtins: (['online', 'onsite', 'training'] as const).map(kind => ({ ...builtIn(kind, rule), name: kinds[kind], id: kind })),
    };
}

export function profileOf(doc: unknown): ProfileDocument | undefined {
    return (doc as { xcpcioProfile?: ProfileDocument } | undefined)?.xcpcioProfile;
}
export function enabled(doc: unknown, feature: Feature) {
    if (isPointsRule((doc as { rule?: string } | undefined)?.rule) && acmOnly.includes(feature)) return false;
    const flags = profileOf(doc)?.features;
    const parent = prerequisites[feature];
    return flags?.[feature] !== false && (!parent || flags?.[parent] !== false);
}

const routes: Record<string, Feature> = {
    'desktop-board': 'board', 'xcpcio-audience': 'board', 'xcpcio-public': 'board', 'submit-client': 'submit', print: 'print',
    balloons: 'balloons', 'balloon-desk': 'balloons', jury: 'jury', 'clarification-desk': 'desk',
    resolver: 'resolver', screens: 'screens', screen: 'screens', results: 'results', presence: 'presence',
    perspective: 'perspective', overview: 'overview', monitor: 'monitor', 'ip-collect': 'presence',
    live: 'live', 'live-overlay': 'live', 'live-media': 'live', 'live-capture': 'capture',
    reactions: 'reactions', 'reactions-api': 'reactions',
};
export function routeFeature(path: string): Feature | undefined {
    const [first, second, third] = path.split(/[?#]/)[0].replace(/^\/+/, '').split('/');
    if (first === 'scoreboard' && second === 'xcpcio-plus') return 'board';
    if (first === 'results' && second === 'export' && third === 'code') return 'archive';
    if (first === 'live' && (second === 'capture' || (second === 'ws' && third === 'capture'))) return 'capture';
    return Object.hasOwn(routes, first) ? routes[first] : undefined;
}

export function routeAllowed(doc: unknown, path: string) {
    if (/^submit-client(?:\/|$)/.test(path)) return enabled(doc,'submit') || enabled(doc,'print') || enabled(doc,'presence') || enabled(doc,'capture');
    const feature = routeFeature(path);
    if (feature && !enabled(doc, feature)) return false;
    const screen = /^screen\/[^/]+\/([^/]+)/.exec(path)?.[1];
    if (screen === 'balloons' || screen === 'resolver' || screen === 'reactions') return enabled(doc, screen);
    if (/^(?:live\/capture\/(?:recordings|tests)|live-capture\/.+\/segments)/.test(path)) return enabled(doc, 'recording') || enabled(doc, 'reactions');
    return true;
}
