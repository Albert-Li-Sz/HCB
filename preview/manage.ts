import { importOnsite, onsiteMailKey, type OnsiteContext } from '../lib/manage/onsite-import';
import type { SchoolLogos } from '../lib/school-logos';
import { timeZone } from '../lib/time-zone';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Environment } from 'nunjucks';
import { resolverCodeBase } from '../lib/resolver-data';
import { toScriptJson } from '../lib/settings';
import { defaultJudgeRule, judgeConfig, judgeHealth, judgePassword, type JudgeRule, judgeScopes, normalizeJudgeRule, checkJudgeName } from '../lib/manage/judges';
import { JudgeTracker } from '../lib/judge-tracker';
import type { MonitorMachine } from '../lib/monitor';
import {
    type Account, ManageError, normalizeTeamEdit, normalizeUserEdit, PRIV_EDIT_SYSTEM, PRIV_JUDGE, protectedReason, searchPattern, uidList,
} from '../lib/manage/users';
import type { ContestLinks } from '../lib/links';
import { createSeatsPreview } from './seats';

/** The preview administrator's password for delete confirmations (local preview only). */
export const previewAdminPassword = 'preview-admin';

interface PreviewUser extends Account { mail: string; displayName: string; school: string; studentId: string; regat: Date; loginat: Date; coach?: string; members?: string[] }

/**
 * Local preview of the /manage pages (lib/manage-routes.ts) with in-memory accounts, teams, judges
 * and records, so the pages run without Hydro or MongoDB.
 */
export function createManagePreview(env: Environment, version: string, demoLinks?: ContestLinks, logos?: SchoolLogos, logoNames?: Record<string, string>) {
    const codeBase = resolverCodeBase(version);
    const day = 86400_000;
    const now = Date.now();
    const schools = ['南京晓庄学院', '南京邮电大学', '东南大学', '河海大学'];
    const users: PreviewUser[] = [
        { _id: 2, uname: 'admin', priv: -1, mail: 'admin@example.com', displayName: '管理员', school: '', studentId: '', regat: new Date(now - 90 * day), loginat: new Date(now) },
        { _id: 3, uname: 'organizer', priv: PRIV_EDIT_SYSTEM, mail: 'organizer@example.com', displayName: '赛务组', school: '', studentId: '', regat: new Date(now - 60 * day), loginat: new Date(now - day) },
        ...Array.from({ length: 64 }, (_, index): PreviewUser => ({
            _id: 10 + index, uname: `player${String(index + 1).padStart(2, '0')}`, priv: 0, mail: `player${index + 1}@example.com`,
            displayName: `选手 ${index + 1}`, school: schools[index % schools.length], studentId: `2026${String(index + 1).padStart(4, '0')}`,
            regat: new Date(now - (30 - (index % 30)) * day), loginat: new Date(now - index * 3600_000),
        })),
        { _id: 100, uname: 'judge-1', priv: PRIV_JUDGE, mail: 'judge-1@judge.hydro.local', displayName: '', school: '', studentId: '', regat: new Date(now - 10 * day), loginat: new Date(now - 600_000) },
        { _id: 101, uname: 'judge-2', priv: PRIV_JUDGE, mail: 'judge-2@judge.hydro.local', displayName: '', school: '', studentId: '', regat: new Date(now - 10 * day), loginat: new Date(now - 3 * day) },
    ];
    const teams = [
        { _id: -1001, uname: 'team:10:ab12cd', displayName: '星火队', members: [10, 11, 12], invite: [] as number[], regat: new Date(now - 5 * day), contests: 2 },
        { _id: -1002, uname: 'team:13:zz00yy', displayName: '破晓', members: [13, 14], invite: [15], regat: new Date(now - 4 * day), contests: 1 },
        { _id: -1003, uname: 'team:16:qq11ww', displayName: '算法小分队', members: [16, 17, 18], invite: [] as number[], regat: new Date(now - 2 * day), contests: 0 },
    ];
    const rules = new Map<number, JudgeRule>([[100, { ...defaultJudgeRule(), concurrency: 4, note: '机房 A · 8 核' }], [101, { ...defaultJudgeRule(), langs: ['java', 'py3'], note: '机房 B' }]]);
    const contests = [
        { id: '6740a0000000000000000001', title: '2026 校赛正式赛', rule: 'acm', beginAt: new Date(now - 3 * day), endAt: new Date(now - 3 * day + 5 * 3600_000), pids: [1001, 1002, 1003, 1004, 1005] },
        { id: '6740a0000000000000000002', title: '2026 校赛热身赛', rule: 'acm', beginAt: new Date(now - 4 * day), endAt: new Date(now - 4 * day + 2 * 3600_000), pids: [1101, 1102] },
    ];

    const menu = [['manage_dashboard', '控制面板', '#'], ['manage_script', '脚本管理', '#'], ['manage_user_import', '导入用户', '#'],
        ['manage_xcpcio_users', '用户配置', '/manage/xcpcio-users'], ['manage_xcpcio_onsite', 'Onsite 名单管理', '/manage/xcpcio-onsite'], ['manage_xcpcio_logos', '校徽管理', '/manage/xcpcio-logos'], ['manage_user_priv', '用户权限', '#'], ['manage_setting', '系统设置', '#'],
        ['manage_config', '配置管理', '#'], ['manage_xcpcio_judges', '评测机控制', '/manage/xcpcio-judges'], ['manage_xcpcio_printers', '打印服务器管理', '/manage/xcpcio-printers']];

    // Judge health: the built-in judge of this server, judge-1 connected, judge-2 known only from its last report.
    const tracker = new JudgeTracker('hydro-server');
    tracker.connect('d1', { uname: 'judge-1', ip: '10.0.0.21' });
    tracker.message('d1', { key: 'config', concurrency: 8 });
    const task = (rid: string, lang: string) => ({ rid, domainId: 'system', uid: 10, pid: 1001, lang, contest: null });
    for (let index = 0; index < 6; index++) {
        tracker.taskStart('d1', task(`r${index}`, 'cc'));
        tracker.message('d1', { key: 'end', rid: `r${index}`, status: index === 5 ? 2 : 1, time: 120, memory: 2048 });
    }
    for (let index = 0; index < 3; index++) tracker.taskStart('d1', task(`a${index}`, 'cc'));
    for (let index = 0; index < 4; index++) tracker.builtinFinish(task(`b${index}`, 'py3'), { status: 1, time: 300, memory: 9000 });
    tracker.builtinChange(task('b9', 'java'), 20, 4, null);
    const machinesNow = (at: number): MonitorMachine[] => tracker.snapshot().map((judge): MonitorMachine => ({
        key: judge.id, kind: judge.kind, tracked: judge,
        name: judge.kind === 'builtin' ? `内置评测（${judge.host}）` : 'judge-1',
        metrics: judge.kind === 'builtin'
            ? { cpu: 38, memoryRate: 61, memoryTotal: 16 * 1024 ** 3, temperature: null, cores: 8, model: 'Preview CPU', os: 'Linux', compilers: null, reportedAt: null }
            : { cpu: 72, memoryRate: 44, memoryTotal: 32 * 1024 ** 3, temperature: 63, cores: 16, model: 'Preview CPU', os: 'Linux', compilers: 12, reportedAt: at - 6 * 60_000 },
    })).concat([{ key: 'report:mid-2', kind: 'remote' as const, tracked: null, name: 'judge-2-host',
        metrics: { cpu: 3, memoryRate: 20, memoryTotal: 8 * 1024 ** 3, temperature: 45, cores: 4, model: 'Preview CPU', os: 'Linux', compilers: 10, reportedAt: at - 12 * 60_000 } }]);

    const verify = (password: unknown) => { if (password !== previewAdminPassword) throw new ManageError('管理员密码错误', 403); };
    const person = (uid: number) => {
        const user = users.find((candidate) => candidate._id === uid);
        return { _id: uid, uname: user?.uname ?? null, displayName: user?.displayName || '' };
    };
    const resolve = (names: unknown) => Array.isArray(names) ? names.map((name) => {
        const user = users.find((candidate) => String(candidate._id) === String(name) || candidate.uname.toLowerCase() === String(name).toLowerCase());
        if (!user) throw new ManageError(`账号 ${name} 不存在`);
        return user._id;
    }) : undefined;
    const isJudge = (user: PreviewUser) => user.priv !== -1 && !!(user.priv & PRIV_JUDGE);
    const page = <T>(rows: T[], number: number) => rows.slice((number - 1) * 50, number * 50);

    const seatsPreview = createSeatsPreview(users, teams, contests, (password) => verify(password), demoLinks);

    let nextOnsiteUid = Math.max(...users.map(u => u._id)) + 1;
    const onsiteRanks = new Map<string, boolean>();
    const onsiteAdapter: OnsiteContext = {
        username(value) {
            const name = value.trim().normalize('NFKC');
            if (!/^(?:.{3,31}|[\u4E00-\u9FA5]{2})$/.test(name)) throw new ManageError('登录名不符合 Hydro 的用户名规则');
            return name;
        },
        async account(mail) {
            const doc = users.find(u => u.mail.endsWith('@onsite.local') && onsiteMailKey(u.mail.split('@')[0]) === onsiteMailKey(mail.split('@')[0]));
            return doc && { uid: doc._id, mail: doc.mail, locked: !!(doc.priv & (PRIV_EDIT_SYSTEM | PRIV_JUDGE)) };
        },
        async named(name) { return [...users, ...teams].find(u => u.uname.toLowerCase() === name.toLowerCase())?._id; },
        async owner(ip) { return seatsPreview.ips.get(ip); },
        async contests(ids) { return ids.every(id => contests.some(c => c.id === id)); },
        async write(row, account, ids, ips) {
            let user = account && users.find(u => u._id === account.uid);
            if (!user) {
                nextOnsiteUid = Math.max(nextOnsiteUid, ...users.map(u => u._id + 1));
                user = { _id: nextOnsiteUid++, mail: row.id + '@onsite.local', uname: row.name, priv: 0, displayName: '', school: '', studentId: '', regat: new Date(), loginat: new Date(0) };
                users.push(user);
            }
            const uid = user._id;
            user.uname = row.name;
            for (const field of ['displayName','school','coach'] as const) if (row[field] !== undefined) user[field] = row[field]!;
            if (row.members !== undefined) user.members = row.members;
            if (row.seat !== undefined) seatsPreview.seats.set(uid, row.seat);
            for (const ip of ips ?? (row.ip ? [row.ip] : [])) seatsPreview.setManual(ip, uid);
            if (ips) for (const [ip, owner] of seatsPreview.ips) if (owner === uid && !ips.includes(ip)) seatsPreview.forgetIp(ip);
            for (const id of ids) {
                if (!seatsPreview.participants[id].includes(uid)) seatsPreview.participants[id].push(uid);
                if (row.rank !== undefined) onsiteRanks.set(id + '/' + uid, row.rank);
            }
        },
    };
    async function operate(name: string, payload: any) {
        const seatResult = seatsPreview.operate(name, payload);
        if (seatResult !== undefined) return seatResult;
        switch (name) {
        case 'update_user': {
            const user = users.find((candidate) => candidate._id === Number(payload.uid));
            if (!user) throw new ManageError('用户不存在', 404);
            const reason = protectedReason(user, 2, 'edit');
            if (reason) throw new ManageError(reason, 403);
            const edit = normalizeUserEdit(payload.edit);
            const mailChanged = !!edit.mail && edit.mail.toLowerCase() !== user.mail.toLowerCase();
            if ((edit.password || mailChanged) && (user.priv & PRIV_EDIT_SYSTEM)) verify(payload.adminPassword);
            if (edit.mail && users.some((other) => other !== user && other.mail.toLowerCase() === edit.mail!.toLowerCase())) throw new ManageError(`邮箱 ${edit.mail} 已被其他账号使用`);
            Object.assign(user, { ...edit, password: undefined });
            return { ok: true };
        }
        case 'delete_users': {
            const uids = uidList(payload.uids);
            verify(payload.password);
            const deleted: number[] = []; const skipped: string[] = [];
            for (const uid of uids) {
                const user = users.find((candidate) => candidate._id === uid);
                if (!user) continue;
                const reason = protectedReason(user, 2, 'delete');
                if (reason) { skipped.push(reason); continue; }
                users.splice(users.indexOf(user), 1);
                for (const team of teams) { team.members = team.members.filter((id) => id !== uid); team.invite = team.invite.filter((id) => id !== uid); }
                deleted.push(uid);
            }
            return { deleted, skipped, missing: 0 };
        }
        case 'update_team': {
            const team = teams.find((candidate) => candidate._id === Number(payload.uid));
            if (!team) throw new ManageError('队伍不存在', 404);
            const edit = normalizeTeamEdit({ ...payload.edit, members: resolve(payload.edit?.members), invite: resolve(payload.edit?.invite) }, 3);
            if (edit.displayName) team.displayName = edit.displayName;
            if (edit.members) team.members = edit.members;
            if (edit.invite) team.invite = edit.invite;
            const passwords = edit.memberPassword
                ? team.members.filter((id) => { const user = users.find((candidate) => candidate._id === id); return user && !protectedReason(user, 2, 'delete'); }).length
                : 0;
            return { ok: true, synced: payload.sync !== false ? team.contests : 0, passwords };
        }
        case 'delete_teams': {
            const uids = uidList(payload.uids, '队伍', true);
            verify(payload.password);
            const deleted = uids.filter((uid) => teams.some((team) => team._id === uid));
            for (const uid of deleted) teams.splice(teams.findIndex((team) => team._id === uid), 1);
            return { deleted, missing: uids.length - deleted.length };
        }
        case 'create': {
            const uname = checkJudgeName(payload.uname);
            if (users.some((user) => user.uname.toLowerCase() === uname.toLowerCase())) throw new ManageError(`账号 ${uname} 已存在`);
            const uid = Math.max(...users.map((user) => user._id)) + 1;
            users.push({ _id: uid, uname, priv: PRIV_JUDGE, mail: `${uname}@judge.hydro.local`, displayName: '', school: '', studentId: '', regat: new Date(), loginat: new Date(0) });
            rules.set(uid, normalizeJudgeRule({ note: payload.note }));
            return { uid, uname, config: judgeConfig({ serverUrl: `${payload.origin}/`, uname, password: judgePassword() }) };
        }
        case 'copy': {
            const user = users.find((candidate) => candidate._id === Number(payload.uid) && isJudge(candidate));
            if (!user) throw new ManageError('评测机账号不存在', 404);
            return { uname: user.uname, config: judgeConfig({ serverUrl: `${payload.origin}/`, uname: user.uname, password: judgePassword() }) };
        }
        case 'rule': {
            const rule = normalizeJudgeRule(payload.rule);
            rules.set(Number(payload.uid), rule);
            return { rule };
        }
        case 'delete': {
            verify(payload.password);
            const deleted = uidList(payload.uids, '评测机').filter((uid) => users.some((user) => user._id === uid && isJudge(user)));
            for (const uid of deleted) users.splice(users.findIndex((user) => user._id === uid), 1);
            return { deleted, skipped: [] };
        }
        default: throw new ManageError('未知操作');
        }
    }

    function data(pathname: string, query: URLSearchParams) {
        if (pathname === '/manage/xcpcio-users/data') {
            const pattern = searchPattern(query.get('q'));
            const number = Math.max(1, Number(query.get('page')) || 1);
            if (['seats', 'seat-roster', 'seat-backups', 'seat-backup'].includes(query.get('tab') || '')) return seatsPreview.data(query);
            if (query.get('tab') === 'teams') {
                const rows = teams.filter((team) => !pattern || pattern.test(team.displayName) || pattern.test(team.uname));
                const current = Math.min(Math.max(1, Math.ceil(rows.length / 50)), number);
                return { total: rows.length, page: current, pageSize: 50, teams: page(rows, current).map((team) => ({ ...team, members: team.members.map(person), invite: team.invite.map(person) })) };
            }
            const rows = users.filter((user) => !pattern || [user.uname, user.mail, user.displayName, user.school, user.studentId, String(user._id)].some((value) => pattern.test(value)));
            const current = Math.min(Math.max(1, Math.ceil(rows.length / 50)), number);
            return {
                total: rows.length, page: current, pageSize: 50,
                users: page(rows, current).map((user) => ({
                    _id: user._id, uname: user.uname, mail: user.mail, school: user.school, studentId: user.studentId, displayName: user.displayName,
                    regat: user.regat, loginat: user.loginat, judge: isJudge(user), admin: user.priv !== -1 && !!(user.priv & PRIV_EDIT_SYSTEM), locked: protectedReason(user, 2, 'edit'), undeletable: protectedReason(user, 2, 'delete'),
                })),
            };
        }
        if (pathname === '/manage/xcpcio-judges/data') {
            const health = judgeHealth(Date.now(), machinesNow(Date.now()), 7);
            return {
                queued: 7, health,
                judges: users.filter(isJudge).map((user) => ({
                    _id: user._id, uname: user.uname, regat: user.regat, loginat: user.loginat, rule: rules.get(user._id) ?? defaultJudgeRule(),
                    connections: health.machines.filter((machine) => machine.kind === 'remote' && machine.online && machine.account === user.uname)
                        .map((machine) => ({ ip: machine.ip, concurrency: machine.concurrency, active: machine.activeCount, name: machine.name })),
                })),
            };
        }
        return null;
    }

    const pages: Record<string, { template: string; runtime: () => object }> = {
        '/manage/xcpcio-onsite': { template: 'xcpcio_manage_onsite.html', runtime: () => ({ domainId: 'system' }) },
        '/manage/xcpcio-logos': { template: 'xcpcio_manage_logos.html', runtime: () => ({}) },
        '/manage/xcpcio-users': { template: 'xcpcio_manage_users.html', runtime: () => ({ domainId: 'system' }) },
        '/manage/xcpcio-judges': {
            template: 'xcpcio_manage_judges.html',
            runtime: () => ({ scopes: judgeScopes, langs: [['c', 'C'], ['cc', 'C++'], ['cc.cc17', 'C++17'], ['java', 'Java'], ['py3', 'Python 3'], ['pypy3', 'PyPy3'], ['go', 'Go'], ['rs', 'Rust']] }),
        },
    };

    const handle = async (request: IncomingMessage, response: ServerResponse, url: URL) => {
        if (logos && request.method === 'GET' && url.pathname.startsWith('/xcpcio-school-logos/')) {
            if (url.pathname === '/xcpcio-school-logos/index.json') response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }).end(JSON.stringify({ names: (await logos.registry()).names }));
            else {
                const id = /^\/xcpcio-school-logos\/([a-f0-9]{64})\.png$/.exec(url.pathname)?.[1];
                const bytes = id && await logos.png(id).catch(() => null);
                if (bytes) response.writeHead(200, { 'Content-Type': 'image/png' }).end(bytes);
                else response.writeHead(404).end();
            }
            return true;
        }
        if (!url.pathname.startsWith('/manage/')) return false;
        const json = (value: unknown, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value));
        try {
            if (url.pathname === '/manage/xcpcio-onsite/data') {
                const q = (url.searchParams.get('q') || '').toLowerCase();
                const rows = users.filter(u => u.mail.endsWith('@onsite.local')).map(u => ({
                    id: u.mail.split('@')[0], uid: u._id, name: u.uname, displayName: u.displayName, school: u.school, coach: u.coach || '',
                    members: u.members || [], seat: seatsPreview.seats.get(u._id) || '', locked: !!(u.priv & (PRIV_EDIT_SYSTEM | PRIV_JUDGE)),
                    ips: [...seatsPreview.ips].filter(([, uid]) => uid === u._id).map(([ip]) => ip),
                    registrations: contests.filter(c => seatsPreview.participants[c.id].includes(u._id)).map(c => ({ id: c.id, title: c.title, rank: onsiteRanks.get(c.id + '/' + u._id) !== false })),
                })).filter(r => [r.id, r.name, r.displayName, r.school, r.seat, r.coach, ...r.members, ...r.ips].some(v => v.toLowerCase().includes(q)));
                const pages = Math.max(1, Math.ceil(rows.length / 50)), current = Math.min(pages, Math.max(1, Number(url.searchParams.get('page')) || 1));
                json({ total: rows.length, page: current, pages, rows: page(rows, current), contests }); return true;
            }
            if (logos && url.pathname === '/manage/xcpcio-logos/data') {
                json(await logos.list(url.searchParams.get('q') || '', Number(url.searchParams.get('page')))); return true;
            }
            const pageInfo = pages[url.pathname];
            if (pageInfo && request.method === 'POST') {
                let text = '';
                for await (const chunk of request) { text += chunk; if (text.length > 3000000) throw new ManageError('请求内容过大'); }
                const body = JSON.parse(text || '{}');
                if (url.pathname === '/manage/xcpcio-onsite') {
                    const payload = JSON.parse(body.payload);
                    if (body.operation === 'delete_onsite') {
                        verify(payload.password);
                        const user = users.find(u => u._id === payload.uid && u.mail === payload.id + '@onsite.local');
                        if (!user || user.priv & (PRIV_EDIT_SYSTEM | PRIV_JUDGE)) throw new ManageError('不能删除此账号');
                        for (const [ip, uid] of seatsPreview.ips) if (uid === user._id) seatsPreview.forgetIp(ip);
                        users.splice(users.indexOf(user), 1);
                        json({ deleted: true }); return true;
                    }
                    if (!['preview_onsite','import_onsite'].includes(body.operation)) throw new ManageError('未知操作');
                    json(await importOnsite(payload, onsiteAdapter, body.operation === 'import_onsite')); return true;
                }
                if (logos && url.pathname === '/manage/xcpcio-logos') {
                    if (!['save_logo', 'delete_logo'].includes(body.operation)) throw new ManageError('未知操作');
                    const result = await logos.save(JSON.parse(body.payload), body.operation === 'delete_logo');
                    if (logoNames) {
                        for (const key of Object.keys(logoNames)) delete logoNames[key];
                        Object.assign(logoNames, (await logos.registry()).names);
                    }
                    json(result); return true;
                }
                json(await operate(body.operation, JSON.parse(body.payload || '{}')));
                return true;
            }
            if (pageInfo) {
                response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(env.render(pageInfo.template, {
                    codeBase, tdoc: { title: '控制面板' },
                    manageMenu: menu.map(([, label, href]) => ({ label, href, active: href === url.pathname })),
                    runtimeJson: toScriptJson({ timeZone: timeZone(), base: url.pathname, dataUrl: `${url.pathname}/data`, ...pageInfo.runtime() }),
                }));
                return true;
            }
            const body = await data(url.pathname, url.searchParams);
            if (!body) return false;
            json(body);
        } catch (error) {
            json({ error: error instanceof Error ? error.message : 'Invalid request' }, error instanceof ManageError ? error.status : 400);
        }
        return true;
    };
    return Object.assign(handle, { collect: seatsPreview.collect });
}
