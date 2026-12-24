import { type Measured, type PlanStats, type RecordingSettings, defaultVenuePlan, STORAGE_RESERVE_BYTES, estimateRecording } from './recording';

interface Conditions { webcam: boolean; rear: boolean; relay: boolean; enabled: boolean; audio?: boolean }

// Capacity inputs are planning assumptions only. They never select a source,
// grant a camera, change an encoder or affect per-team storage limits.
export function estimateVenue(s: RecordingSettings, stats: PlanStats, conditions: Conditions, measured: Measured = {}) {
    const v = s.planning.venue ?? defaultVenuePlan();
    // A rehearsal roster may grow after the first budget. Never size automatic
    // recording for fewer teams than are registered. A rotation plan is explicit.
    const teams = Math.max(v.teams ?? 0, stats.teams) || v.stations || 0;
    const stations = v.stations ?? teams;
    const counts = { ...stats, teams, stations };
    let recording = estimateRecording(s, counts, measured, conditions.webcam);
    // A two-team rehearsal should not erase the expected costs of a full
    // contest. Keep a higher live estimate when the submission rate rises.
    if (v.teams != null && recording.real && s.clips.enabled) {
        const budget = estimateRecording(s, { ...counts, elapsed: 0 }, measured, conditions.webcam);
        if (budget.storageBytes >= recording.storageBytes) recording = budget;
    }
    const { rear, webcam, relay } = conditions;
    const warnings: string[] = [];
    if (!conditions.enabled) warnings.push('当前采集关闭，以下按开启后估算。');
    if (!stations) warnings.push('请填写并发机位数或先导入队伍。');
    if (v.teams != null && stats.teams > v.teams)
        warnings.push('已报名队伍超过预计队数 ' + v.teams + '，本次按 ' + teams + ' 队估算。' +
            (v.stations == null ? '并发机位已随报名数更新。' : '并发机位仍按手填值，请核对。'));
    if (v.stations != null && teams > v.stations)
        warnings.push('并发机位少于参赛队伍，请核对轮换安排。');
    if (v.people != null && v.people < stations) warnings.push('预计人数少于并发机位，请核对备用机。');
    const missing = v.screens == null || (webcam && v.fronts == null) || (rear && v.rears == null);
    if (missing) warnings.push('未填的同时监看路数暂按 0 计算，请逐路核对。');
    if (!webcam && v.fronts) warnings.push('正面摄像头未启用，已排除正面画面。');
    if (!rear && v.rears) warnings.push('本场未要求独立后置机位，已排除后置画面。');
    const feeds = [
        { name: '屏幕', streams: v.screens || 0, kbps: v.screenKbps, enabled: true },
        { name: '正面', streams: webcam ? v.fronts || 0 : 0, kbps: v.frontKbps, enabled: webcam },
        { name: '后置', streams: rear ? v.rears || 0 : 0, kbps: v.rearKbps, enabled: rear },
    ];
    if (feeds.some(f => f.streams > stations)) warnings.push('同时监看的来源多于并发机位，请核对路数。');
    // The current Relay fans out a single publisher per device/stream.
    // Direct WebRTC establishes one upstream connection per viewer.
    const sources = feeds.reduce((total, f) => total + f.streams, 0);
    const mediaMbps = feeds.reduce((total, f) => total + f.streams * f.kbps, 0) / 1000;
    const liveMbps = mediaMbps * (relay ? 1 : v.viewers);
    const outputMbps = relay ? mediaMbps * v.viewers : 0;
    const peakMbps = recording.peakMbps + liveMbps;
    const factor = 1 + v.reserve / 100;
    const requiredMbps = peakMbps * factor, relayOutMbps = outputMbps * factor;
    const diskBytes = recording.storageBytes > 0 ? Math.ceil(recording.storageBytes * factor) + STORAGE_RESERVE_BYTES : 0;
    const relayRequired = !!(s.archive.enabled || s.clips.enabled);
    if (!relay && relayRequired) warnings.push('未接入 Relay。录像带宽和空间仅作预算，当前无法落盘。');
    if (conditions.audio && webcam) warnings.push('已启用麦克风，请将声音流量计入正面码率，并用试录校正录像预算。');
    const utilization = s.planning.uplinkMbps ? requiredMbps / s.planning.uplinkMbps : null;
    const outputLoad = relay && v.relayOutMbps ? relayOutMbps / v.relayOutMbps : null;
    if (s.planning.uplinkMbps && requiredMbps > s.planning.uplinkMbps) {
        const available = s.planning.uplinkMbps;
        const shortage = '场地上行余量不足，还需 ' + (requiredMbps - available).toFixed(2) + ' Mbps。';
        if (recording.peakMbps * factor > available) {
            warnings.push(shortage + '仅录像就需 ' + (recording.peakMbps * factor).toFixed(2) +
                ' Mbps（含预留）。请先降低录像码率或扩容，减少监看仍不够。');
        } else {
            const budget = Math.max(0, available / factor - recording.peakMbps);
            warnings.push(shortage + '保留当前录像设置时，实时上行最多 ' + (Math.floor(budget * 100) / 100).toFixed(2) +
                ' Mbps。请减少同时监看的路数或降低实时码率。');
        }
    }
    if (v.relayOutMbps && relayOutMbps > v.relayOutMbps) {
        const limit = Math.floor(v.relayOutMbps / (mediaMbps * factor));
        warnings.push('Relay 出口余量不足，还需 ' + (relayOutMbps - v.relayOutMbps).toFixed(2) + ' Mbps。' +
            (limit ? '当前路数下，每路最多同时分发给 ' + limit + ' 个观看端。' :
                '每路只接一个观看端仍不够，请减少监看路数或扩容。'));
    }
    if (requiredMbps && !s.planning.uplinkMbps) warnings.push('未填场地上行，暂不能判断网络余量。');
    if (relayOutMbps && !v.relayOutMbps) warnings.push('未填 Relay 出口，暂不能判断分发余量。');
    return {
        recording,
        venue: {
            people: v.people, teams, registered: stats.teams, planned: v.teams != null, stations,
            auto: v.stations == null, feeds, sources, viewers: v.viewers,
            relay, enabled: conditions.enabled, webcam, rear, reserve: v.reserve, missing, liveMbps, outputMbps,
            peakMbps, requiredMbps, relayOutMbps, diskBytes, utilization, outputLoad, warnings,
        },
    };
}
