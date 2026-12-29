import { ContestModel, UserModel, type Context, type Tdoc } from 'hydrooj';
import { ccVersionStatus } from './cc-contest-version';
import { entryOf, entryStage } from './contest-entry';
import { enabled } from './contest-features';
import type { CaptureEntry } from './live/capture-coverage';
import type { MonitorMachine } from './monitor';
import { check, checkDevice, checkLogin, checkPrinter, checkReceipts, checkSeat, summarizeTeams, teamState } from './ops-center-checks';
import { centerDevices } from './ops-center-devices';
import { centerMedia, type Probe } from './ops-center-media';
import type { CenterCheck, CenterHost, CenterSnapshot, CenterTeam } from './ops-center-types';
import { readHostStats } from './ops-host';
import { observationScope } from './presence-scope';
import { seatOf, type PrintCoverage } from './print';
import type { Qualifications } from './qualification';
import { openReservations, sameMembers } from './site-reservations';
import { readSitePlan } from './site-store';
import { describeTeam, loadSeats, memberIds } from './teams';

export interface CenterSources {
    machines(now: number): Promise<MonitorMachine[]>;
    printers(key: string, now: number): Promise<PrintCoverage>;
    qualification: Qualifications;
    capture: boolean;
}

export async function centerHost(systemAdmin: boolean): Promise<CenterHost> {
    if (!systemAdmin) return { systemAdmin, host: null, hostReason: '仅系统管理员可查看 Hydro 服务器资源' };
    try { return { systemAdmin, host: await readHostStats(), hostReason: '' }; }
    catch { return { systemAdmin, host: null, hostReason: '暂时无法读取 Hydro 服务器资源，请稍后重试' }; }
}

function coverage(stats: PrintCoverage | null, scoped: boolean) {
    const rooms = new Map(stats?.rooms.map(room => [room.siteId + '/' + room.section, room]));
    return (site: string, section: string) => {
        if (!stats) return null;
        if (!scoped) return { enabled: true, available: stats.available, degraded: false, dedicated: false };
        const room = rooms.get(site + '/' + section);
        return room ? { enabled: room.enabled, available: room.available, degraded: !!room.offline.length, dedicated: room.dedicated } : null;
    };
}

// Read one roster and join by (contest, current site, assignment revision,
// team), never by the text painted on the desk. No per-team database queries.
export async function centerSnapshot(ctx: Context, t: Tdoc, sources: CenterSources,
    systemAdmin: boolean, operator: number | null): Promise<CenterSnapshot> {
    const checkedAt = Date.now();
    const warnings: string[] = [];
    const probe: Probe = async (source, read) => {
        try { return await read(); }
        catch (err) {
            ctx.logger('hcb').warn('办赛中心读取失败 %s/%s %s', t.domainId, t.docId, source, err);
            warnings.push(source + '暂不可用，请重新检查');
            return null;
        }
    };
    const [plan, entries] = await Promise.all([readSitePlan(ctx, t), ContestModel.getMultiStatus(t.domainId,
        { docId: t.docId, attend: 1 }).project<CaptureEntry>({
        uid: 1, attend: 1, members: 1, displayName: 1, startAt: 1, endAt: 1,
    }).toArray().then(rows => rows.filter(row => !!row.attend))]);
    const scope = observationScope(plan, { contest: true, siteIds: [] }, false, undefined, undefined);
    const base = '/d/' + encodeURIComponent(t.domainId) + '/contest/' + t.docId;
    const ids = [...entries.map(row => row.uid), ...memberIds(t, entries)];
    const key = t.domainId + '/' + t.docId;
    const print = enabled(t, 'print') && !!(t as { allowPrint?: boolean }).allowPrint;
    const [users, seats, qualified, live, stats, judges, cc, host] = await Promise.all([
        probe('队伍信息', () => UserModel.getList(t.domainId, ids)),
        probe('座位表', () => loadSeats(ctx.db, ids, t, undefined, plan)),
        probe('参赛资格', () => sources.qualification(t)),
        centerDevices(ctx, t, scope, checkedAt, operator, probe),
        print ? probe('打印服务', () => sources.printers(key, checkedAt)) : null,
        probe('评测机', async () => {
            const machines = await sources.machines(checkedAt);
            return { total: machines.length, online: machines.filter(m => m.tracked?.disconnectedAt === null).length };
        }),
        probe('CC 版本', () => ccVersionStatus(ctx, t)),
        centerHost(systemAdmin),
    ]);
    const { services, evaluate } = await centerMedia(ctx, t, scope, entries, checkedAt, live.machines, live.grants, sources.capture, probe);
    const printer = coverage(stats, !!plan);
    const assignments = new Map(plan?.assignments.map(row => [row.uid, row]));
    const reservations = plan ? openReservations(plan, checkedAt) : [];
    if (reservations.length) warnings.push('当前有 ' + reservations.length + ' 个限时保留名额，尚未计入报名队伍');
    const sections = new Map(plan?.sites.flatMap(site => site.sections.map(room => [site.id + '/' + room.code, room] as const)));
    const entry = entryOf(t);
    const teams = entries.map((e): CenterTeam => {
        const uid = e.uid, row = scope.teams.get(uid), assignment = assignments.get(uid);
        const phase = entryStage(t.beginAt, t.endAt, e, t.duration, checkedAt).stage;
        const label = users && describeTeam(e, users, true);
        const siteId = assignment?.siteId || '';
        const site = scope.sites.get(siteId);
        const section = row ? sections.get(siteId + '/' + row.section) : undefined;
        const seat = plan ? seats?.locations?.get(uid)?.seat || '' : seats ? seatOf(seats, uid, e.members) : '';
        const policy = plan ? section?.policy || 'pending' : entry.mode;
        const signal = live.signal(e, policy, seat);
        const mode = signal.legacyLab ? 'agent' : policy;
        const onsite = plan ? row?.kind === 'onsite' : mode !== 'cc' && (mode === 'agent' || !!seat || print);
        const checks: CenterCheck[] = [];
        const admission = (state: CenterCheck['state'], detail: string) => checks.push(check('admission', state, detail));
        if (qualified?.excluded.has(String(uid))) admission('blocked', '该队已被取消参赛资格');
        else if (plan && !row) admission(assignment?.lease ? 'attention' : 'blocked',
            assignment?.lease ? '报名已写入，考点名额待确认' : '已报名，尚未分配有效考点与分区');
        else if (row?.members && !sameMembers(row.members, e.members || [])) admission('blocked', '报名成员与分区记录不一致，请重新核对');
        else if (!label || !qualified) admission('unknown', '无法确认账号或参赛资格');
        else admission('ok', plan ? '报名和考点分配已确认' : '已在 Hydro 报名');
        checks.push(
            { topic: 'seat', ...checkSeat(seat, onsite, !!seats, !!(plan ? seats?.locations?.get(uid)?.published : seats?.labPublished), mode === 'agent') },
            { topic: 'device', ...checkDevice(mode, phase, checkedAt, signal.device) },
            { topic: 'login', ...checkLogin(mode, phase, checkedAt, signal.login, signal.loginKnown, signal.entered, live.watch || mode === 'cc') },
            { topic: 'print', ...checkPrinter(printer(siteId, row?.section || ''), onsite && print && site?.printEnabled !== false) },
            evaluate(uid, phase),
            { topic: 'submission', ...checkReceipts(signal.received, signal.pending, mode) },
        );
        return {
            uid, name: label?.name || e.displayName || 'UID ' + uid, school: label?.school || '',
            siteId, siteName: site?.name || (plan ? '待分配' : '全场'), section: row?.section || '', seat, mode,
            state: teamState(checks), checks, lastSeen: Math.max(signal.device?.lastSeen || 0, signal.login || 0) || null,
            ...(signal.machineId ? { machineId: signal.machineId } : {}), received: signal.received, pending: signal.pending,
        };
    });
    const links: CenterSnapshot['links'] = {
        admission: base + '/sites', seat: base + '/workstations',
        ...(live.watch ? { device: base + '/presence', login: base + '/presence' } : {}),
        ...(print ? { print: systemAdmin ? '/manage/xcpcio-printers' : base + '/control#venue' } : {}),
        ...(sources.capture && enabled(t, 'capture') ? { capture: base + '/live/capture', relay: base + '/live/capture' } : {}),
        ...(enabled(t, 'monitor') ? { monitor: base + '/monitor' } : {}),
        ...(cc?.enabled ? { cc: base + '/control#features', submission: base + '/control#incident' } : {}),
    };
    return {
        checkedAt, contest: { title: t.title, beginAt: +t.beginAt, endAt: +t.endAt, rule: t.rule },
        summary: summarizeTeams(teams), teams, warnings, links, labs: live.labs,
        services: { ...services, printEnabled: print, printers: stats?.available ?? null, judges }, cc, ...host,
    };
}
