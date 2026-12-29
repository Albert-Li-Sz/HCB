import type { Collections, Context, Tdoc } from 'hydrooj';
import { enabled } from './contest-features';
import { inspectRelay, recordingIntent } from './contest-health';
import { isCaptureOnline, readCaptureSettings, type CaptureDevice, type CaptureSettings } from './live/capture';
import { effective, needsRecording } from './live/capture-policy';
import { readCaptureCoverage, type CaptureEntry, type RequiredFeed } from './live/capture-coverage';
import type { RelayAssignment } from './live/relay-plan';
import { primaryRelay } from './live/video-relay';
import { observedTeam, type ObservationScope, type ObservedDevice } from './presence-scope';
import { check, trialChecks, type Phase } from './ops-center-checks';
import type { CenterCheck, CenterRelay, CenterSnapshot } from './ops-center-types';

type Device = Pick<CaptureDevice, '_id' | 'connection' | 'lastSeen' | 'streams'> & ObservedDevice;
type Source = Pick<CenterSnapshot['services'], 'recording' | 'capture' | 'relayRequired' | 'recordingRequired'
    | 'relays' | 'relayWarning' | 'freeBytes' | 'captureState'>;
type Count = { _id: { uid: number; site?: string; version?: number }; count: number };
interface Trial {
    startedAt: number;
    endedAt: number | null;
    targets: string[];
    summary?: { passed?: boolean; failedDevices?: string[] };
}
interface MediaResult {
    services: Source;
    evaluate(uid: number, phase: Phase): CenterCheck;
}
export type Probe = <T>(source: string, read: () => Promise<T>) => Promise<T | null>;

const feeds: Record<RequiredFeed, string> = { screen: '屏幕', webcam: '摄像头', rear: '后置机位' };
const empty = (): Source => ({ recording: null, capture: null, captureState: 'disabled', relayRequired: false, recordingRequired: false,
    relays: [], relayWarning: '', freeBytes: null });

/** Only map evidence to its own assignment. Aggregate totals stay contest-wide
 * so that a transfer cannot hide a gap from an earlier site. */
function counts(scope: ObservationScope, rows: Count[] | null) {
    if (!rows) return null;
    let total = 0;
    const teams = new Map<number, number>();
    for (const { _id, count } of rows) {
        total += count;
        const row = scope.teams.get(_id.uid);
        if (scope.plan && !row || row?.siteId !== _id.site || row?.version !== _id.version) continue;
        teams.set(_id.uid, (teams.get(_id.uid) || 0) + count);
    }
    return { total, teams };
}

export async function centerMedia(ctx: Context, t: Tdoc, scope: ObservationScope, entries: CaptureEntry[], now: number,
    machines: Collections['hcb.machines'][] | null, grants: Collections['hcb.cc.grants'][] | null,
    available: boolean, probe: Probe): Promise<MediaResult> {
    const services = empty();
    const off = (detail: string): MediaResult => ({ services, evaluate: () => check('capture', 'off', detail) });
    if (!available || !enabled(t, 'capture')) return off('本场未启用视频采集');
    const contestKey = t.domainId + '/' + t.docId;
    const coll = (name: string): any => ctx.db.collection(('xcpcio.' + name) as never);
    const doc = await probe('视频采集配置', async (): Promise<RelayAssignment & { settings?: CaptureSettings }> =>
        (await coll('live.capture.config').findOne({ _id: contestKey }, { projection: {
            settings: 1, relayId: 1, relayRequired: 1, relayPlan: 1, relayProbe: 1, relaySwitchedAt: 1,
        } })) || {});
    if (!doc) {
        services.captureState = 'unknown';
        services.relayWarning = '无法读取采集配置，请重新核对录制和中转要求';
        return { services, evaluate: () => check('capture', 'unknown', '无法读取采集配置') };
    }
    const settings = readCaptureSettings(doc.settings);
    services.captureState = settings.enabled ? 'active' : 'paused';
    if (!settings.enabled) return off('采集已暂停');
    const { options, recording } = recordingIntent(t, settings, scope.plan);
    const intent = { ...settings, recording: options };
    const forSite = new Map([...scope.sites].map(([id, site]) => [id, needsRecording(intent, { sites: [site] })]));
    services.recordingRequired = recording;
    const count = (kind: 'gaps' | 'clips', filter = {}) => probe(kind === 'gaps' ? '录像缺段' : '缺失片段',
        (): Promise<Count[]> => coll('recording.' + kind).aggregate([
            { $match: { contestKey, ...filter } },
            { $group: { _id: { uid: '$teamUid', site: '$siteId', version: '$siteVersion' }, count: { $sum: 1 } } },
        ]).toArray());
    const [route, missingRows, gapRows, devices, trial] = await Promise.all([
        probe('中转线路', () => inspectRelay(doc, recording)),
        count('clips', { state: { $in: ['partial', 'missing'] } }), count('gaps'),
        probe('采集终端', (): Promise<Device[]> => coll('live.capture').find({ contestKey }, { projection: {
            ccRearTeam: 1, teamUid: 1, recordingTeam: 1, siteId: 1, siteVersion: 1, connection: 1, lastSeen: 1, streams: 1,
        } }).toArray()),
        recording && now < +t.beginAt ? probe('全场试录', async (): Promise<Trial | false> =>
            await coll('recording.tests').findOne({ contestKey, kind: 'venue', relayId: doc.relayId || primaryRelay,
                startedAt: { $gte: doc.relaySwitchedAt?.getTime() || 0 } },
            { projection: { startedAt: 1, endedAt: 1, targets: 1, 'summary.passed': 1, 'summary.failedDevices': 1 },
                sort: { startedAt: -1 } }) || false) : false as const,
    ]);
    const gaps = counts(scope, gapRows), missing = counts(scope, missingRows);
    if (gaps && missing) services.recording = { gaps: gaps.total, missing: missing.total };
    services.relayRequired = !!(route?.relay || doc.relayRequired || doc.relayId || recording);
    services.freeBytes = route?.free ?? null;
    services.relayWarning = !route ? '中转状态暂不可用' : recording && !route.relay ? '录像需要启用中转' : route.warning;
    const health = route?.health;
    if (health) {
        const nodes: CenterRelay[] = [{ role: 'primary', active: !health.onStandby, online: health.primaryOnline,
            recordable: health.primaryRecordable, reason: health.primaryRecordingReason }];
        if (health.standby) nodes.push({ role: 'standby', active: health.onStandby, online: health.standbyOnline,
            recordable: health.standbyRecordable, reason: health.standbyRecordingReason });
        services.relays = nodes;
    }
    const active = services.relays.find(node => node.active);
    const online = devices?.filter(d => isCaptureOnline(d, now) && d.streams?.length);
    if (online && devices) services.capture = { total: devices.length, online: online.length };
    const coverage = devices && machines && grants ? await probe('监考画面', () => readCaptureCoverage(ctx, t, now, {
        scope, entries, devices, machines, grants, settings: effective(settings, t),
    })) : null;
    const teams = coverage && new Map(coverage.teams.map(team => [team.uid, team]));
    const tested = trial && trialChecks(trial);
    if (tested) for (const d of online || []) {
        const uid = scope.plan ? observedTeam(scope, d)?.uid : d.ccRearTeam ?? d.recordingTeam ?? d.teamUid;
        if (uid == null || !scope.plan && (d.siteId != null || d.siteVersion != null || d.teamUid != null && d.teamUid !== uid)) continue;
        tested.observe(uid, d._id);
    }
    function evaluate(uid: number, phase: Phase): CenterCheck {
        const row = scope.teams.get(uid);
        if (scope.plan && !row) return check('capture', 'off', '等待分配入口');
        const record = row ? forSite.get(row.siteId) : recording;
        const issues = (gaps?.teams.get(uid) || 0) + (missing?.teams.get(uid) || 0);
        const historic = issues ? '有 ' + issues + ' 处录像缺段或片段缺失' : '';
        if (phase === 'ended') {
            if (historic) return check('capture', 'attention', historic);
            return record && (!gaps || !missing) ? check('capture', 'unknown', '未能核对录像缺段') : check('capture', 'off', '比赛已结束');
        }
        if (!route) return check('capture', 'unknown', '无法确认中转状态');
        if (route.relay && !active?.online) return check('capture', 'blocked', '当前中转离线');
        if (record && !active?.recordable) return check('capture', 'blocked', active?.reason || '无可写录像节点');
        if (phase === 'waiting') {
            if (!record) return check('capture', 'off', '赛前无需试录');
            if (trial === null || !online) return check('capture', 'unknown', '未能核对试录');
            if (!trial || !tested) return check('capture', 'attention', '当前线路尚未全场试录');
            if (!trial.endedAt) return check('capture', 'attention', '全场试录进行中');
            return tested.evaluate(uid);
        }
        if (!teams) return check('capture', 'unknown', '监考画面暂不可用');
        const signals = teams.get(uid);
        if (signals?.missing.length) return check('capture', 'blocked', '缺少' + signals.missing.map(feed => feeds[feed]).join('、'));
        if (historic) return check('capture', 'attention', historic);
        if (record && (!gaps || !missing)) return check('capture', 'unknown', '未能核对录像缺段');
        return signals ? check('capture', 'ok', '所需监考画面已连接') : check('capture', 'off', '等待正式入场');
    }
    return { services, evaluate };
}
