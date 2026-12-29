import type { Tdoc } from 'hydrooj';
import { enabled } from './contest-features';
import { entryOf, stagedContest } from './contest-entry';
import { isPointsRule } from './contest-sites';
import type { inspectContest } from './contest-health';
import type { BoardSettings } from './settings';
import { hasAwardRules } from './results';

export type Readiness = 'ok' | 'attention' | 'blocked' | 'unknown' | 'off';
export type CheckItem = { title: string; detail: string; state: Readiness; page: string; section?: string; paused?: true };
type Checks = Awaited<ReturnType<typeof inspectContest>>;
export interface CheckInputs {
    problems: number | null;
    settings: BoardSettings | null;
    staff: number | null;
    tickets: { enabled: boolean; delivery: boolean; available: number; blocked: number } | null;
    capture: {
        enabled: boolean;
        recording: boolean;
        relay: boolean;
        online: boolean;
        recordable?: boolean;
        standby: boolean;
        standbyOnline: boolean;
        warning: string;
    } | null;
}
export function preflight(t: Tdoc, health: Checks, extra: CheckInputs) {
    const items: CheckItem[] = [];
    const sections = new Map([
        ['比赛时间', 'schedule'],
        ['题目可用性', 'schedule'],
        ['参赛范围', 'schedule'],
        ['参赛入口', 'participation'],
        ['当前中转', 'relay'],
        ['主备状态', 'relay'],
        ['备用中转', 'relay'],
        ['视频线路', 'relay'],
        ['存储读写', 'trial'],
        ['全场试录', 'trial'],
        ['录像空间', 'capacity'],
        ['并发与带宽', 'capacity'],
    ]);
    const add = (title: string, page: string, detail: string, state: Readiness = 'ok') => {
        items.push({ title, page, detail, state, section: sections.get(title) });
    };
    const unknown = (title: string, page: string) => add(title, page, '未能读取，请重新检查', 'unknown');
    const disabled = (title: string, page: string) => add(title, page, '本场未启用', 'off');
    // A deliberate pause is not a readiness failure. Keep the off bucket for
    // older clients, but distinguish it from a service missing from the contest.
    const paused = (title: string, page: string, detail: string) => items.push({ title, page, detail, state: 'off', paused: true });
    const devices = (title: string, page: string, v: Checks['screens'], needed: boolean) => {
        if (!v) return unknown(title, page);
        add(
            title,
            page,
            v.online + ' / ' + v.total + ' 在线',
            !v.online && needed ? 'blocked' : !v.total || v.total > v.online ? 'attention' : 'ok',
        );
    };
    const { roster, judges, printCheck, capture, screens, review, storage, capacity, recording, snapshots } = health;
    const { settings, staff, problems, capture: policy } = extra;
    const ended = +t.endAt <= health.checkedAt;
    const now = +t.beginAt <= health.checkedAt;
    const schedule = +t.endAt > +t.beginAt && (!t.lockAt || (+t.lockAt > +t.beginAt && +t.lockAt < +t.endAt));
    add(
        '比赛时间',
        'configuration',
        schedule ? (ended ? '已结束' : now ? '比赛进行中' : '未开赛') : '请核对比赛起止和封榜时间',
        schedule ? 'ok' : 'blocked',
    );
    if (problems === null) unknown('题目可用性', 'configuration');
    else
        add(
            '题目可用性',
            'configuration',
            !t.pids.length ? '请先添加比赛题目' : problems + ' / ' + t.pids.length + ' 道题存在',
            problems && problems === t.pids.length ? 'ok' : 'blocked',
        );
    if (stagedContest(t)) add('参赛范围', 'configuration', '复制的比赛尚未开放，请先核对题单与参赛范围', 'blocked');
    const entry = entryOf(t);
    const sites = roster?.sites;
    const physical = sites?.physical ?? entry.mode !== 'cc';
    const points = isPointsRule(t.rule);
    if (!roster) unknown('参赛入口', 'sites');
    else if (sites) {
        const modes = [sites.policies.web && 'Web ' + sites.web + ' 队',
            sites.policies.agent && 'Web + Agent ' + sites.agent + ' 队',
            sites.policies.onsiteCC && '现场 CC ' + sites.onsiteCC + ' 队',
            sites.remote && '网络 CC ' + sites.onlineCC + ' 队'].filter(Boolean);
        const missing = roster.missingWarmup || [];
        if (missing.length) modes.push(missing.slice(0, 3).join('、') + (missing.length > 3 ? ' 等 ' + missing.length + ' 个考点' : '') + ' 未设置自测题');
        add('参赛入口', 'sites', modes.join(' · '), missing.length ? 'attention' : 'ok');
        add('考点与分区', 'sites', sites.count + ' 个考点 · ' + sites.sections + ' 个分区 · '
            + (sites.pending ? sites.pending + ' 队待分配，完成排区后方可入场' : sites.entered + ' 队已入场'),
        sites.pending ? 'blocked' : 'ok');
    } else {
        add('参赛入口', 'configuration',
            entry.mode === 'cc' ? (entry.warmup ? 'HCB CC · 已设置测试题' : 'HCB CC · 未设置测试题') : 'Web 与 Agent',
            entry.mode === 'cc' && !entry.warmup ? 'attention' : 'ok');
    }
    if (!roster) unknown('参赛名单', 'sites');
    else add('参赛名单', sites ? 'sites' : 'presence', roster.count + ' 队', roster.count ? 'ok' : 'attention');
    if (physical && (sites || enabled(t, 'presence'))) {
        if (!roster) unknown('机位分配', 'floor');
        else add('机位分配', 'floor', (sites ? '现场 ' + sites.onsite + ' 队 · ' : '') + roster.missing + ' 队尚未安排座位',
            roster.missing ? 'attention' : 'ok');
    } else if (physical) disabled('机位监控', 'presence');
    if (sites) add('考点授权', 'sites', sites.admins ? sites.admins + ' 个考点管理员账号' : '由比赛管理员统一管理');
    else if (staff === null) unknown('岗位分配', 'staff');
    else add('岗位分配', 'staff', staff + ' 个授权账号，不含默认管理权限', staff ? 'ok' : 'attention');
    if (points) {
        add('计分规则', 'ranking', (t.rule === 'strictioi' ? '严格 IOI · 各子任务取最高分' : 'IOI · 每题取最高分') + '，以 Hydro 得分榜为准');
    } else if (enabled(t, 'board')) {
        if (!settings) unknown('分榜奖项', 'divisions');
        else {
            const missing = settings.manualBoards.filter((b) => !hasAwardRules(settings, 'manual-' + b.id)).length;
            const empty = settings.manualBoards.filter((b) => !b.teamIds.length).length;
            add(
                '分榜奖项',
                'divisions',
                settings.manualBoards.length + ' 个分榜 · ' + missing + ' 个未设奖 · ' + empty + ' 个未选队伍',
                missing || empty ? 'attention' : 'ok',
            );
        }
    } else disabled('榜单', 'ranking');
    if (!ended) {
        devices('评测机', 'monitor', judges, true);
        if (!now) {
            const trial = health.judgeTrial;
            if (!trial) unknown('评测试交', 'checks');
            else add('评测试交', 'checks', trial.text, trial.state === 'passed' ? 'ok'
                : trial.state === 'failed' || trial.state === 'timeout' ? 'blocked' : 'attention');
        }
        if (!sites || physical) {
            if (!enabled(t, 'print')) disabled('文档打印', 'devices');
            else if (!t.allowPrint) paused('文档打印', 'devices', '已开启文档打印，暂不接受新申请');
            else if (!printCheck) unknown('文档打印', 'devices');
            else if (printCheck.state === 'off') paused('文档打印', 'devices', printCheck.detail);
            else add('文档打印', 'devices', printCheck.detail, printCheck.state);
        }
    }
    if (!ended && !points && (!sites || physical)) {
        const { tickets } = extra;
        if (!enabled(t, 'balloons')) disabled('气球小票', 'receipts');
        else if (!tickets) unknown('气球小票', 'receipts');
        else if (!tickets.enabled) paused('气球小票', 'receipts', tickets.delivery
            ? '气球配送中，未开启小票打印' : '已开启气球配置，暂不配送');
        else {
            const { available, blocked } = tickets;
            add(
                '气球小票',
                'receipts',
                available + ' 台小票机可用' + (blocked ? ' · ' + blocked + ' 条分单规则没有可用设备' : ''),
                !available || blocked ? 'blocked' : 'ok',
            );
        }
        if (enabled(t, 'screens')) devices('场馆大屏', 'screens', screens, false);
        else disabled('场馆大屏', 'screens');
    }
    if (points) {
        if (!review) unknown('待评测', 'monitor');
        else add('待评测', 'monitor', review.pending + ' 次提交等待评测', review.pending ? 'attention' : 'ok');
    } else if (!review) unknown('待评测与暂缓', 'jury');
    else
        add(
            '待评测与暂缓',
            'jury',
            review.pending + ' 次待评测，' + review.holds + ' 项暂缓',
            review.pending || review.holds ? 'attention' : 'ok',
        );
    if (!enabled(t, 'capture')) disabled('视频采集', 'recording');
    else if (!policy) unknown('视频采集', 'recording');
    else {
        if (policy.enabled && !ended) {
            devices('采集设备', 'recording', capture, false);
            if (now) {
                const coverage = health.captureCoverage;
                if (!coverage) unknown('监考画面', 'recording');
                else if (coverage.total) {
                    const missing = coverage.total - coverage.online;
                    add('监考画面', 'recording', coverage.online + ' / ' + coverage.total + ' 队画面齐全'
                        + (missing ? '，请核查缺失画面并报告主裁。选手可继续答题' : ''), missing ? 'attention' : 'ok');
                }
            }
        }
        else if (!policy.enabled && policy.recording) add('视频采集', 'recording', '尚未启用采集，录像不会开始', 'blocked');
        else if (!policy.enabled) paused('视频采集', 'recording', '已开启采集配置，尚未启动采集');
        const venue = capacity?.venue;
        if (venue && !ended) {
            const short = (venue.utilization || 0) > 1 || (venue.outputLoad || 0) > 1;
            add('并发与带宽', 'recording', venue.stations + ' 台 · 监看 ' + venue.sources +
                ' 路 · 建议上行 ' + venue.requiredMbps.toFixed(1) + ' Mbps' +
                (venue.relay ? ' · Relay 出口 ' + venue.relayOutMbps.toFixed(1) + ' Mbps' : '') +
                (venue.warnings[0] ? ' · ' + venue.warnings[0] : ''), short ? 'blocked' : venue.warnings.length ? 'attention' : 'ok');
        }
        if (policy.relay) {
            const unavailable = !policy.online || (policy.recording && policy.recordable === false);
            add(
                '当前中转',
                'recording',
                unavailable ? policy.warning || (policy.online ? '当前线路在线，但无法录制' : '中转离线，禁止回退直连') : '当前线路在线',
                unavailable ? policy.enabled ? 'blocked' : 'attention' : 'ok',
            );
            if (policy.standby)
                add(
                    '主备状态',
                    'recording',
                    policy.warning || '主备在线',
                    policy.warning || !policy.standbyOnline ? 'attention' : 'ok',
                );
            else add('备用中转', 'recording', '未指定备用节点', 'off');
        } else
            add(
                '视频线路',
                'recording',
                policy.recording ? '录像必须使用 Relay' : '未指定中转，仅支持实时直连',
                policy.recording ? 'blocked' : 'off',
            );
        if (policy.recording) {
            if (!ended) {
                if (!storage) unknown('存储读写', 'recording');
                else
                    add(
                        '存储读写',
                        'recording',
                        storage === 'passed'
                            ? '当前中转已验证存储读写'
                            : storage === 'failed'
                              ? '最近一次存储测试失败'
                              : '当前中转尚未验证读写',
                        storage === 'passed' ? 'ok' : storage === 'failed' ? 'blocked' : 'attention',
                    );
                if (!health.trial) unknown('全场试录', 'recording');
                else
                    add(
                        '全场试录',
                        'recording',
                        health.trial === 'passed' ? '当前线路试录通过' : health.trial === 'running'
                            ? '试录进行中，结束后请重新检查' : health.trial === 'failed'
                                ? '当前线路试录未达标，请核对异常设备和上传情况' : '当前线路尚未完成全场试录',
                        health.trial === 'passed' ? 'ok' : 'attention',
                    );
                if (capacity?.free == null) unknown('录像空间', 'recording');
                else
                    add(
                        '录像空间',
                        'recording',
                        '预计 ' +
                            (capacity.planned / 2 ** 30).toFixed(1) +
                            ' GiB · 含预留 ' + ((capacity.required ?? capacity.planned) / 2 ** 30).toFixed(1) +
                            ' GiB · 可用 ' +
                            (capacity.free / 2 ** 30).toFixed(1) +
                            ' GiB',
                        capacity.low ? 'blocked' : 'ok',
                    );
            }
            if (now) {
                if (!recording) unknown('录像回执', 'replay');
                else
                    add(
                        '录像回执',
                        'replay',
                        recording.gaps + ' 条中断上报 · ' + recording.missing + ' 个不完整片段',
                        recording.gaps || recording.missing ? 'attention' : 'ok',
                    );
            }
        }
    }
    if (ended && !points && enabled(t, 'results')) {
        if (!snapshots) unknown('赛后成绩快照', 'archive');
        else add('赛后成绩快照', 'archive', snapshots.afterEnd + ' 份', snapshots.afterEnd ? 'ok' : 'attention');
    }
    const counts = { blocked: 0, attention: 0, unknown: 0, ok: 0, off: 0 };
    for (const item of items) counts[item.state]++;
    return { checkedAt: health.checkedAt, items, counts };
}
