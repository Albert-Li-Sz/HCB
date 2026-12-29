import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import type { CCVersionChange, CCVersionStatus, Channel } from '../lib/cc-contest-version-types';
import type { CenterSnapshot, CenterTeam } from '../lib/ops-center-types';
import type { HostStats } from '../lib/ops-host-types';
import { check, summarizeTeams, teamState } from '../lib/ops-center-checks';
import { timeZone } from '../lib/time-zone';

const GiB = 1024 ** 3;
export const centerListPath = '/d/system/hcb/center';
export const hydroContestPath = '/d/system/contest';
function capacity(used: number, total: number) {
    return { usedBytes: used * GiB, totalBytes: total * GiB, availableBytes: (total - used) * GiB,
        usagePercent: 100 * used / total, reason: null };
}

// These counters are synthetic. The preview never probes the developer's
// host, queries an update feed or touches the contest clock in /control.
function host(now: number, partial: boolean): HostStats {
    const wave = Math.sin(now / 5100);
    return {
        sampledAt: now, nodeLabel: '场馆主机-01', uptimeSeconds: 104452, scope: 'container', platform: 'linux',
        scopeNote: '容器内的可见资源可能与容器配额不同。当前控制组 · CPU 配额 4 核，内存上限 8192 MiB，当前占用 3120 MiB（含缓存）。',
        cpu: { cores: 16, load: [4.6, 3.5, 2.2], usagePercent: 32 + wave * 12, reason: null },
        memory: capacity(26 + wave, 64), disk: capacity(321, 1024),
        gpus: partial ? [] : [{ model: 'NVIDIA L4', usagePercent: 27 - wave * 8, memoryUsedBytes: 6 * GiB,
            memoryTotalBytes: 24 * GiB, temperatureC: 45, reason: null }],
        gpuReason: partial ? '未检测到可访问的显卡或驱动未提供监控数据' : null,
        network: { rxBytes: 142 * GiB, txBytes: 79 * GiB, rxBytesPerSecond: partial ? null : (12 + wave * 3) * 1024 ** 2,
            txBytesPerSecond: partial ? null : (5 - wave * 2) * 1024 ** 2,
            reason: partial ? '等待下一次采样计算网络速率' : null },
    };
}

function roster(now: number): CenterTeam[] {
    const names = ['星河队', '山海之间', '二叉森林', '蓝色风暴', '夜航船', '春日来信', '海盐汽水', '零点起航'];
    return Array.from({ length: 24 }, (_, i) => {
        const cc = i % 3 === 1;
        const section = cc ? '线上一组' : i % 3 === 2 ? 'B 区' : 'A 区';
        const seat = cc || i === 3 ? '' : (i % 3 === 2 ? 'B' : 'A') + String(i + 1).padStart(2, '0');
        const checks = [
            check('admission', 'ok', '报名信息完整'),
            cc ? check('seat', 'off', '无需现场座位') : seat ? check('seat', 'ok', seat) : check('seat', 'blocked', '尚未分配有效座位'),
            i === 0 ? check('device', 'blocked', '换机后待确认') : i === 1 ? check('device', 'attention', 'CC 心跳中断')
                : check('device', 'ok', cc ? 'CC 在线，赛程已同步' : 'Agent 在线，正在候赛'),
            i === 1 ? check('login', 'attention', '入场后心跳中断') : check('login', 'off', '等待入场'),
            cc ? check('print', 'off', '无需现场打印') : i === 2 ? check('print', 'unknown', '未能确认打印服务覆盖范围')
                : check('print', 'ok', '2 台可用'),
            i === 0 ? check('capture', 'attention', '屏幕采集已断开') : check('capture', 'ok', '采集在线'),
            cc ? check('submission', 'off', '还没有 CC 提交') : check('submission', 'off', '无需 CC 回执'),
        ];
        return {
            uid: 2301 + i, name: names[i % 8] + (i < 8 ? '' : ' ' + (Math.floor(i / 8) + 1)),
            school: ['星海大学', '东湖学院', '南山大学'][i % 3],
            siteId: cc ? 'online' : 'east', siteName: cc ? '网络考点' : '东校区', seat, section,
            mode: cc ? 'cc' : 'agent', machineId: seat && 'LAB-' + seat,
            lastSeen: now - (i === 1 ? 80000 : 3400), state: teamState(checks), checks,
            received: cc ? 0 : null, pending: cc ? 0 : null,
        };
    });
}

export function createCenterPreview(env: Environment, base: string, codeBase: string, title: () => string) {
    const path = base + '/control/center';
    const beginAt = Date.now() + 3600000, endAt = beginAt + 5 * 3600000;
    const series = Array.from({ length: 26 }, (_, i) => {
        const at = i === 0 ? beginAt : i === 1 ? beginAt - 7200000 : beginAt + (i < 6 ? i : 5 - i) * 86400000;
        return { id: String(i), title: i ? '校园选拔赛 · 第 ' + i + ' 场' : title(),
            rule: i % 3 === 1 ? 'ioi' : 'acm', beginAt: at, endAt: at + 5 * 3600000, attend: 24, sites: 2 };
    });
    const freezes = new Map<Channel, number>([['preview', Date.now() - 60000]]);
    function versions(now: number): CCVersionStatus {
        return { enabled: true, serverAt: now, beginAt, endAt, opensAt: beginAt - 86400000,
            channels: (['stable', 'preview'] as const).map(channel => {
                const frozenAt = freezes.get(channel);
                if (!frozenAt) return { channel, state: 'pending', canFreeze: now < beginAt, canRelease: false,
                    message: '尚无快照。断外网前请在线核验并冻结，否则开赛前将自动检查。' };
                return { channel, state: 'frozen', version: channel === 'preview' ? '0.10.0-rc.1' : '0.9.0',
                    by: 1, frozenAt, checkedAt: frozenAt, message: '已冻结。请给备用机保留同版安装包。',
                    canFreeze: false, canRelease: now < beginAt };
            }) };
    }
    return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        const now = Date.now(), view = url.searchParams.get('view');
        const systemAdmin = url.searchParams.get('role') !== 'manager';
        const partial = url.searchParams.get('fixture') === 'partial';
        const json = (body: unknown, code = 200) => {
            response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
            return true;
        };
        const role = systemAdmin ? '' : 'role=manager';
        const listUrl = centerListPath + (role ? '?' + role : '');
        const empty = url.searchParams.get('fixture') === 'empty';
        const contestsUrl = hydroContestPath + (role ? '?' + role : '');
        if (url.pathname === hydroContestPath || url.pathname === hydroContestPath + '/create') {
            if (request.method !== 'GET') return json({ error: '本地演练不修改 Hydro 比赛' }, 405);
            const create = url.pathname.endsWith('/create');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                env.render('preview_contest_entry.html', { create, listUrl,
                    contest: series[0], control: base + '/control' + (role ? '?' + role : '') }));
            return true;
        }
        if (url.pathname === centerListPath) {
            const query = [role, empty && 'fixture=empty'].filter(Boolean).join('&');
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                env.render('hcb_center_list.html', { base: centerListPath, codeBase, centerDemo: true,
                    systemAdmin, timeZone: timeZone(), previewQuery: query ? '?' + query : '',
                    createUrl: systemAdmin ? hydroContestPath + '/create' : null, contestsUrl }));
            return true;
        }
        if (url.pathname === centerListPath + '/data') {
            const q = (url.searchParams.get('q') || '').trim().toLowerCase();
            const page = Number(url.searchParams.get('page')) || 1, phase = url.searchParams.get('phase') || 'all';
            const counts = { all: 0, running: 0, upcoming: 0, ended: 0 };
            const rows = series.filter(c => !empty && c.title.toLowerCase().includes(q)).map(c => {
                const state = now < c.beginAt ? 'upcoming' : now < c.endAt ? 'running' : 'ended';
                counts.all++;
                counts[state]++;
                const query = [role, c.id !== '0' && 'event=' + c.id].filter(Boolean).join('&');
                return { ...c, phase: state, links: {
                    center: path + '?view=page' + (query ? '&' + query : ''),
                    control: base + '/control' + (role ? '?' + role : ''), sites: base + '/sites',
                } };
            }).filter(c => phase === 'all' || c.phase === phase);
            const order = ['running', 'upcoming', 'ended'];
            rows.sort((a, b) => order.indexOf(a.phase) - order.indexOf(b.phase)
                || (a.phase === 'ended' ? b.endAt - a.endAt : a.beginAt - b.beginAt));
            return json({ checkedAt: now, counts, page, pageSize: 20, rows: rows.slice((page - 1) * 20, page * 20) });
        }
        const contest = series[Number(url.searchParams.get('event'))] || series[0];
        if (request.method === 'GET' && view === 'page') {
            const query = new URLSearchParams();
            if (!systemAdmin) query.set('role', 'manager');
            if (partial) query.set('fixture', 'partial');
            if (contest.id !== '0') query.set('event', contest.id);
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(
                env.render('hcb_center.html', { base, codeBase, listUrl, centerDemo: true, tdoc: { title: contest.title },
                    systemAdmin, timeZone: timeZone(), dataUrl: path + (query.size ? '?' + query : '') }));
            return true;
        }
        if (request.method === 'POST') {
            if (url.pathname !== path || view || contest.id !== '0') return json({ error: '该演示比赛未启用 CC' }, 409);
            let body = '';
            for await (const chunk of request) { body += chunk; if (body.length > 2000) return json({ error: '请求过大' }, 400); }
            let input: CCVersionChange;
            try { input = JSON.parse(body); } catch { return json({ error: '请求格式错误' }, 400); }
            if (!['stable', 'preview'].includes(input?.channel) || !['freeze', 'release'].includes(input.action))
                return json({ error: '请选择通道和操作' }, 400);
            const frozenAt = freezes.get(input.channel);
            if (now >= beginAt || input.beginAt !== beginAt || (input.action === 'freeze' ? !!frozenAt : !frozenAt || frozenAt !== input.frozenAt))
                return json({ error: '冻结记录已变化或已开赛，请刷新核对' }, 409);
            if (input.action === 'freeze') freezes.set(input.channel, now);
            else freezes.delete(input.channel);
            return json({ cc: versions(now) });
        }
        const sample = { systemAdmin, host: systemAdmin ? host(now, partial) : null,
            hostReason: systemAdmin ? '' : '服务器状态仅系统管理员可见。' };
        if (view === 'host' || url.pathname === centerListPath + '/host')
            return systemAdmin ? json(sample) : json({ error: sample.hostReason }, 403);
        const teams = roster(now);
        return json({
            checkedAt: now, contest,
            summary: summarizeTeams(teams), teams, warnings: ['备用中转离线，请在开赛前检查备用线路。'], labs: [],
            links: { seat: base + '/sites', device: base + '/presence', login: base + '/presence',
                capture: base + '/live/capture', monitor: base + '/monitor', print: base + '/control#venue', cc: base + '/control#features',
                submission: base + '/control#incident' },
            services: {
                printEnabled: true, captureState: 'active', judges: { total: 4, online: 4 }, printers: 2, capture: { total: 24, online: 23 },
                recording: { missing: 0, gaps: 0 }, relayRequired: true, recordingRequired: true,
                relays: [
                    { role: 'primary', active: true, online: true, recordable: true, reason: '' },
                    { role: 'standby', active: false, online: false, recordable: false, reason: '未收到心跳' },
                ],
                relayWarning: '备用线路离线', freeBytes: 187 * GiB,
            },
            cc: contest.id === '0' ? versions(now) : { enabled: false, channels: [], serverAt: now,
                beginAt: contest.beginAt, endAt: contest.endAt, opensAt: contest.beginAt - 86400000 }, ...sample,
        } satisfies CenterSnapshot);
    };
}
