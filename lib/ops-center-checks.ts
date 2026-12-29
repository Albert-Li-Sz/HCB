import type { CenterCheck, CenterSnapshot, CenterState, CenterTeam, CenterTopic } from './ops-center-types';
import { OFFLINE_MS, WEAK_MS } from './presence';

export type Phase = 'waiting' | 'running' | 'ended';
export type TeamMode = CenterTeam['mode'];
interface Result { state: CenterState; detail: string }
const result = (state: CenterState, detail: string): Result => ({ state, detail });
export const check = (topic: CenterTopic, state: CenterState, detail: string): CenterCheck => ({ topic, state, detail });

export function checkSeat(seat: string, required: boolean, known: boolean, published: boolean, agent: boolean): Result {
    if (!required) return result('off', '无需现场座位');
    if (!known) return result('unknown', '座位信息暂不可用');
    if (!seat) return result('blocked', '尚未分配有效座位');
    if (agent && !published) return result('blocked', '尚未发布机房座位表');
    return result('ok', seat);
}

export interface StationSignal {
    lastSeen: number | null;
    stage?: string;
    kioskMissing?: boolean;
    launchFailed?: boolean;
    clockSynced?: boolean;
    pendingConfirmation?: boolean;
    paired: boolean;
}
export function checkDevice(mode: TeamMode, phase: Phase, now: number, station: StationSignal | null): Result {
    if (mode === 'web' || mode === 'pending') return result('off', '无需绑定客户端');
    if (phase === 'ended') return result('off', '比赛已结束');
    if (!station) return result('unknown', '无法核对客户端');
    const agent = mode === 'agent';
    if (station.pendingConfirmation) return result('blocked', '换机后待确认');
    if (!station.paired) {
        if (agent) return result('blocked', '座位尚未绑定 Agent');
        return phase === 'running' ? result('attention', '尚未绑定 CC') : result('off', '等待 CC 入场');
    }
    if (station.launchFailed) return result('blocked', '启动比赛桌面或浏览器失败');
    if (station.kioskMissing) return result('blocked', '未进入指定候赛环境');
    if (!station.lastSeen || now - station.lastSeen >= (agent ? 30_000 : 45_000))
        return result('attention', agent ? 'Agent 心跳中断' : 'CC 心跳中断');
    if (station.clockSynced === false) return result('attention', 'CC 尚未确认当前赛程');
    if (!agent) return result('ok', 'CC 在线，赛程已同步');
    if (station.stage === 'waiting')
        return phase === 'running' ? result('blocked', '已开赛，机位仍在候赛') : result('ok', 'Agent 在线，正在候赛');
    return result('ok', 'Agent 在线');
}

export function checkLogin(mode: TeamMode, phase: Phase, now: number, seen: number | null,
    known: boolean, entered: boolean, watching: boolean): Result {
    if (mode === 'pending') return result('off', '等待分配入口');
    if (phase === 'ended') return result('off', '比赛已结束');
    if (watching && !known) return result('unknown', '未能核对登录记录');
    if (watching && seen) {
        const age = now - seen;
        const cc = mode === 'cc';
        if (age < (cc ? 45_000 : WEAK_MS)) return result('ok', cc ? 'CC 已入场' : '比赛页面在线');
        if (age < OFFLINE_MS && !cc) return result('attention', '比赛页面心跳延迟');
        return result('attention', '入场后心跳中断');
    }
    if (entered) return result('ok', '已有入场记录');
    if (!watching) return result('off', '未启用在线状态');
    return phase === 'running' ? result('attention', '暂无入场记录') : result('off', '等待入场');
}

// A shared result only covers the devices included in that particular run.
// A new or additional device needs its own evidence, even on the same team.
export function trialChecks(trial: { targets: string[]; summary?: { passed?: boolean; failedDevices?: string[] } }) {
    const targets = new Set(trial.targets), failed = new Set(trial.summary?.failedDevices);
    const teams = new Map<number, { missing: number; failed: number }>();
    function observe(uid: number, id: string) {
        const row = teams.get(uid) || { missing: 0, failed: 0 };
        if (!targets.has(id)) row.missing++;
        else if (failed.has(id)) row.failed++;
        teams.set(uid, row);
    }
    function evaluate(uid: number) {
        const row = teams.get(uid);
        if (!row) return check('capture', 'attention', '本队在线设备未匹配到本轮试录');
        if (row.failed) return check('capture', 'blocked', '本队有 ' + row.failed + ' 台设备试录未通过');
        if (row.missing) return check('capture', 'attention', '本队有 ' + row.missing + ' 台在线设备未参加本轮试录');
        if (!trial.summary || !Array.isArray(trial.summary.failedDevices)) return check('capture', 'unknown', '本轮试录缺少设备结果');
        return trial.summary.passed ? check('capture', 'ok', '当前线路全场试录通过')
            : check('capture', 'attention', '本队设备已回报，全场试录仍需核对');
    }
    return { observe, evaluate };
}

interface PrinterStatus { enabled: boolean; available: number; degraded: boolean; dedicated: boolean }
export function checkPrinter(printer: PrinterStatus | null, required: boolean): Result {
    if (!required || printer?.enabled === false) return result('off', '无需现场打印');
    if (!printer) return result('unknown', '未能确认打印服务覆盖范围');
    if (!printer.available) return result('blocked', printer.dedicated ? '本机房专用打印机不可用' : '没有可用的打印机');
    const detail = printer.available + ' 台可用' + (printer.degraded ? '，另有设备离线' : '');
    return result(printer.degraded ? 'attention' : 'ok', detail);
}

export function checkReceipts(received: number | null, pending: number | null, mode: TeamMode): Result {
    if (mode !== 'cc') return result('off', '无需 CC 回执');
    if (received == null || pending == null) return result('unknown', '暂时无法核对 CC 回执');
    if (pending) return result('attention', pending + ' 份待核对，' + received + ' 份已确认');
    return received ? result('ok', received + ' 份回执已确认') : result('off', '还没有 CC 提交');
}

const priority: Record<CenterState, number> = { blocked: 0, unknown: 1, attention: 2, ok: 3, off: 4 };
export function teamState(checks: CenterCheck[]): Exclude<CenterState, 'off'> {
    let worst: Exclude<CenterState, 'off'> = 'ok';
    for (const current of checks) if (current.state !== 'off' && priority[current.state] < priority[worst]) worst = current.state;
    return worst;
}
export function summarizeTeams(teams: CenterTeam[]): CenterSnapshot['summary'] {
    const counts = { total: teams.length, blocked: 0, attention: 0, unknown: 0, ok: 0 };
    for (const team of teams) counts[team.state === 'off' ? 'ok' : team.state]++;
    teams.sort((left, right) => priority[left.state] - priority[right.state] || left.uid - right.uid);
    return counts;
}
