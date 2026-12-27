import { createHash, randomBytes } from 'node:crypto';
import type { Context, Tdoc } from 'hydrooj';
import { labSeat, type LabTeam } from './lab-seating';
import { claimKey, incompleteAccount, incompleteParticipants } from './registration-attendance';
import { siteVenueKey } from './contest-sites';
import type { LabSite } from './lab-site';

type Host = typeof import('hydrooj');
export interface LabRosterRow {
    name: string;
    english: string;
    school: string;
    username: string;
    account: '' | 'existing' | 'create';
    rank: '' | 'official' | 'unofficial';
    area: string;
    seat: string;
    members: string[];
    coach: string;
}

export interface LabRosterPreviewRow {
    line: number;
    action: 'associate' | 'register' | 'create' | 'conflict';
    row: LabRosterRow;
    uid?: number;
    team?: number;
    currentUnrank?: boolean;
    accountVersion?: string;
    message?: string;
}

export interface LabRosterAppliedRow extends LabRosterPreviewRow {
    status: 'applied' | 'conflict' | 'failed';
    credential?: 'delivered' | 'reset-required';
}

interface RosterAccess {
    allowCreate?: boolean;
    site?: LabSite;
}

interface RosterApplyOptions extends RosterAccess {
    revision: string;
    /** Server-side draft validation. Only conflict decisions are taken from returned rows. */
    validateRows?: (rows: LabRosterPreviewRow[]) => LabRosterPreviewRow[];
    /** Only supply a separately authorized credential channel. Never add it to the roster response. */
    deliverCredential?: (value: { uid: number; username: string; password: string }) => Promise<void>;
}

interface AccountClaim {
    _id: string;
    domain: string;
    tid: string;
    mail: string;
    uid?: number;
    joined?: boolean;
}

declare module 'hydrooj' {
    interface Collections {
        'hcb.lab.account-claims': AccountClaim;
    }
}

interface Account {
    _id: number;
    uname: string;
    unameLower: string;
    mailLower?: string;
    school?: string;
    regat?: Date;
    priv: number;
    xcpcioRetiring?: boolean;
}

interface Membership {
    uid: number;
    join?: boolean;
    role?: string;
    displayName?: string;
}

interface Registration {
    uid: number;
    attend?: number;
    displayName?: string;
    members?: number[];
    unrank?: boolean;
}

type ParticipantIdentity = Pick<LabTeam, 'uid' | 'team'>;

export class LabRosterError extends Error {
    constructor(message: string, readonly status = 400) {
        super(message);
    }
}

const maxRows = 500;
const accountFields = { _id: 1, uname: 1, unameLower: 1, mailLower: 1, school: 1, priv: 1, regat: 1, xcpcioRetiring: 1 };
const accountKey = (value: string) => value.trim().toLowerCase();
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const accountVersion = (account: Account) => digest([account._id, account.unameLower, account.regat || null]);
const isAttending = (registration: Registration) => Number(registration.attend) > 0;
const matchesRegistration = (registration: Registration, uid: number) =>
    isAttending(registration) && (registration.uid === uid || (registration.uid < 0 && registration.members?.includes(uid)));

function registrationsByAccount(t: Tdoc, registrations: Registration[]) {
    const byAccount = new Map<number, Registration | null>();
    const add = (uid: number, registration: Registration) => {
        const existing = byAccount.get(uid);
        if (existing === undefined) byAccount.set(uid, registration);
        else if (existing !== registration) byAccount.set(uid, null);
    };
    for (const registration of registrations) {
        if (registration.uid > 0) add(registration.uid, registration);
        if (t.allowTeam && Array.isArray(registration.members)) {
            for (const uid of registration.members) add(uid, registration);
        }
    }
    return byAccount;
}

const optionsByAccount = new Map<string, LabRosterRow['account']>([['', ''], ['关联已有', 'existing'], ['existing', 'existing'], ['新建并报名', 'create'], ['create', 'create']]);
const optionsByRank = new Map<string, LabRosterRow['rank']>([['', ''], ['正式', 'official'], ['official', 'official'], ['打星', 'unofficial'], ['unofficial', 'unofficial']]);

function normalizeRow(host: Host, input: unknown, index: number): LabRosterPreviewRow {
    const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
    let message = '';
    const text = (value: unknown, label: string, max = 120) => {
        if (value === undefined || value === null) return '';
        if (typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value)) return value.trim();
        message ||= `${label}格式无效或过长`;
        return '';
    };
    const account = optionsByAccount.get(text(raw.account, '账号处理'));
    const rank = optionsByRank.get(text(raw.rank, '参赛资格'));
    if (account === undefined) message ||= '请选择关联已有或新建并报名';
    if (rank === undefined) message ||= '请选择正式或打星';
    const members: string[] = [];
    if (raw.members !== undefined && raw.members !== null) {
        if (!Array.isArray(raw.members) || raw.members.length > 20) message ||= '队员格式无效或过多';
        else for (const value of raw.members) {
            const member = text(value, '队员');
            if (member) members.push(member);
        }
    }
    let username = text(raw.username, '参赛账号');
    if (username && account === 'create') {
        try {
            if (!host.Types.Username[1](username)) throw new Error();
            username = host.Types.Username[0](username).trim();
        } catch {
            message ||= '新账号不符合 Hydro 用户名规则';
        }
    }
    const rawArea = text(raw.area, '区域编号', 64);
    let area = rawArea.toUpperCase();
    let seat = text(raw.seat, '座位号', 82);
    if (rawArea && !/^[A-Za-z0-9]+$/.test(rawArea)) message ||= '区域编号须为英文字母或数字';
    if (seat) {
        try {
            seat = labSeat(seat);
            const prefix = seat.slice(0, seat.indexOf('-'));
            if (area && area !== prefix) message ||= '区域编号与座位前缀不符';
            area ||= prefix;
        } catch {
            message ||= '请输入完整座位号，例如 A-01';
        }
    }
    const row: LabRosterRow = {
        name: text(raw.name, '中文队名'), english: text(raw.english, '英文队名'), school: text(raw.school, '学校'),
        username, account: account || '', rank: rank || '', area, seat, members, coach: text(raw.coach, '教练'),
    };
    if (!row.username) message ||= '请填写明确的参赛账号';
    const line = typeof raw.line === 'number' && Number.isSafeInteger(raw.line) && raw.line > 0 ? raw.line : index + 1;
    return { line, row, action: message ? 'conflict' : 'associate', ...(message ? { message } : {}) };
}

function conflict(item: LabRosterPreviewRow, message: string): LabRosterPreviewRow {
    return { ...item, action: 'conflict', message };
}

function markDuplicates(rows: LabRosterPreviewRow[], keyFor: (item: LabRosterPreviewRow) => string, label: string) {
    const groups = new Map<string, LabRosterPreviewRow[]>();
    for (const item of rows) {
        const key = keyFor(item);
        if (!key) continue;
        const group = groups.get(key);
        if (group) group.push(item);
        else groups.set(key, [item]);
    }
    for (const group of groups.values()) {
        if (group.length < 2) continue;
        const message = `${label}重复，涉及第 ${group.map(({ line }) => line).join('、')} 行`;
        for (const item of group) Object.assign(item, conflict(item, item.message || message));
    }
}

function rosterTeam(account: Account, registration: Registration, row?: LabRosterRow, profile?: { name?: string; school?: string }): LabTeam {
    return {
        id: String(registration.uid), uid: account._id, team: registration.uid, username: account.uname,
        name: row?.name || profile?.name || registration.displayName || account.uname, english: row?.english || '',
        school: row?.school || profile?.school || account.school || '', area: row?.area || '', seat: row?.seat || '', fixed: !!row?.seat,
        ...(row?.members.length ? { members: row.members } : {}), ...(row?.coach ? { coach: row.coach } : {}),
    };
}

export function createLabRoster(host: Host, ctx: Context) {
    const { ContestModel, DomainModel, DocumentModel, PERM, PRIV, UserModel } = host;
    const claims = ctx.db.collection('hcb.lab.account-claims');
    const users = ctx.db.collection('user');
    const virtual = ctx.db.collection('vuser');
    const studentPerm = PERM.PERM_VIEW | PERM.PERM_VIEW_CONTEST | PERM.PERM_ATTEND_CONTEST;
    const staffPerm = PERM.PERM_EDIT_DOMAIN | PERM.PERM_EDIT_CONTEST | PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD
        | PERM.PERM_REJUDGE_PROBLEM | PERM.PERM_REJUDGE | PERM.PERM_EDIT_PROBLEM | PERM.PERM_READ_PROBLEM_DATA
        | PERM.PERM_READ_RECORD_CODE | PERM.PERM_VIEW_PROBLEM_HIDDEN | PERM.PERM_VIEW_HIDDEN_CONTEST;
    const staffPriv = PRIV.PRIV_EDIT_SYSTEM | PRIV.PRIV_SET_PERM | PRIV.PRIV_MANAGE_ALL_DOMAIN | PRIV.PRIV_VIEW_ALL_DOMAIN
        | PRIV.PRIV_VIEW_USER_SECRET | PRIV.PRIV_JUDGE | PRIV.PRIV_REJUDGE | PRIV.PRIV_READ_PROBLEM_DATA
        | PRIV.PRIV_READ_RECORD_CODE | PRIV.PRIV_VIEW_HIDDEN_RECORD;

    async function facts(t: Tdoc, ids: number[], names: string[], all = false, siteId?: string) {
        const requestedIds = { _id: { $in: ids } };
        const [accounts, nameCollisions, domain, venue, savedClaims, local] = await Promise.all([
            users.find(names.length ? { $or: [requestedIds, { unameLower: { $in: names } }] } : requestedIds)
                .project<Account>(accountFields).toArray(),
            names.length ? virtual.find({ unameLower: { $in: names } }).project<{ unameLower: string }>({ _id: 0, unameLower: 1 }).toArray() : [],
            DomainModel.get(t.domainId),
            ctx.db.collection('hcb.venues').findOne({ _id: `${t.domainId}/${t.docId}` }, { projection: { staff: 1 } }),
            names.length ? claims.find({ _id: { $in: names.map(name => claimKey(t, name)) } }).toArray() : [],
            siteId && siteId !== 'main' ? ctx.db.collection('hcb.venues').findOne({
                _id: siteVenueKey(t.domainId, String(t.docId), siteId),
            }, { projection: { staff: 1 } }) : null,
        ]);
        if (!domain || domain._id !== t.domainId) throw new LabRosterError('当前比赛域不存在', 409);
        const identities = [...new Set([...ids, ...accounts.map(a => a._id)])];
        const [memberships, groups, registrations] = await Promise.all([
            DomainModel.getDomainUserMulti(t.domainId, identities).project<Membership>({ uid: 1, join: 1, role: 1, displayName: 1 }).toArray(),
            t.assign?.length ? ctx.db.collection('user.group').find({ domainId: t.domainId, name: { $in: t.assign }, uids: { $in: identities } })
                .project<{ uids: number[] }>({ uids: 1 }).toArray() : [],
            all ? [] : readRegistrations(t, identities),
        ]);
        const membersByUid = new Map(memberships.map(membership => [membership.uid, membership]));
        const grouped = new Set(groups.flatMap(g => g.uids));
        const staffed = new Set(venue?.staff?.map(s => s.uid));
        for (const row of local?.staff || []) staffed.add(row.uid);
        const assignedGroups = new Set(t.assign);
        const maintainers = new Set(t.maintainer);
        const rolePerm = (role: string) => {
            const configured = Object.hasOwn(domain.roles || {}, role) ? domain.roles[role] : undefined;
            return configured ? BigInt(configured) : role === 'default' ? PERM.PERM_DEFAULT : role === 'guest' ? PERM.PERM_BASIC : 0n;
        };
        const canAttend = (role: string) => {
            const perm = rolePerm(role);
            return role !== 'root' && role !== 'guest' && (perm & studentPerm) === studentPerm && !(perm & staffPerm);
        };
        function accountIssue(account: Account, awaitingJoin = false) {
            const uid = account._id;
            if (!Number.isSafeInteger(uid) || uid < 2 || !(account.priv & PRIV.PRIV_USER_PROFILE) || (account.priv & staffPriv)
                || account.xcpcioRetiring || domain!.owner === uid || t.owner === uid || maintainers.has(uid) || staffed.has(uid))
                return '账号已停用或属于受保护人员';
            const membership = membersByUid.get(uid);
            if (!membership?.join && !awaitingJoin) return '账号未加入当前比赛域';
            if (!canAttend(membership?.role || 'default')) return '账号在本域不具备普通参赛权限';
            if (assignedGroups.size && !grouped.has(uid) && !assignedGroups.has(String(uid))) return '账号不在本场允许的分组';
            return '';
        }
        return { accounts, nameCollisions: new Set(nameCollisions.map(a => a.unameLower)), registrations, membersByUid,
            claimsByKey: new Map(savedClaims.map(claim => [claim._id, claim])), canCreate: canAttend('default') && !t.assign?.length, accountIssue };
    }

    function readRegistrations(t: Tdoc, ids?: number[]) {
        const active = t.allowTeam ? [{ attend: { $gt: 0 } }, { members: { $exists: true } }] : [{ attend: { $gt: 0 } }];
        const related = [{ uid: { $in: ids } }, ...(t.allowTeam ? [{ members: { $in: ids } }] : [])];
        const selector = ids ? { $and: [{ $or: active }, { $or: related }] } : { $or: active };
        return ContestModel.getMultiStatus(t.domainId, { docId: t.docId, ...selector })
            .project<Registration>({ uid: 1, attend: 1, members: 1, displayName: 1, unrank: 1 }).toArray();
    }

    function forAccount(t: Tdoc, registrations: Registration[], uid: number) {
        return registrations.filter(r => r.uid === uid || (t.allowTeam && r.members?.includes(uid)));
    }

    function matchesClaim(account: Account, claim: AccountClaim | undefined) {
        return !!claim && account.mailLower === UserModel._handleMailLower(claim.mail) && (claim.uid === undefined || claim.uid === account._id);
    }

    async function sync(t: Tdoc, site?: LabSite): Promise<LabTeam[]> {
        if (site && !site.placements.size) return [];
        const ids = site ? [...site.placements.values()].flatMap(row => [row.uid, ...(row.members || [])]) : undefined;
        const registrations = await readRegistrations(t, ids);
        const byMember = registrationsByAccount(t, registrations);
        const snapshot = await facts(t, [...byMember.keys()], [], true, site?.id);
        const accountById = new Map(snapshot.accounts.map(a => [a._id, a]));
        const result: LabTeam[] = [];
        for (const r of registrations) {
            const assignment = site?.placements.get(r.uid);
            if (!isAttending(r) || (site && !assignment)) continue;
            const choices = r.uid > 0 ? [r.uid] : t.allowTeam ? r.members || [] : [];
            const account = choices.map(uid => accountById.get(uid))
                .find(a => a && (!site || r.uid > 0 || assignment?.members?.includes(a._id))
                    && !site?.managers.has(a._id) && byMember.get(a._id) === r && !snapshot.accountIssue(a));
            if (account) result.push(rosterTeam(account, r, undefined, {
                name: r.displayName || snapshot.membersByUid.get(account._id)?.displayName,
            }));
        }
        return result.sort((a, b) => a.team - b.team);
    }

    /** Validate the selected login account, which may be any eligible member of its registered team. */
    async function validateParticipants(t: Tdoc, identities: ParticipantIdentity[], siteId?: string): Promise<void> {
        const uids = new Set<number>();
        const teams = new Set<number>();
        for (const { uid, team } of identities) {
            if (!Number.isSafeInteger(uid) || uid < 2 || !Number.isSafeInteger(team) || !team || (team > 0 && uid !== team))
                throw new LabRosterError('队伍缺少有效的参赛身份或登录账号', 409);
            if (uids.has(uid) || teams.has(team)) throw new LabRosterError('名单中的登录账号或参赛身份重复', 409);
            uids.add(uid);
            teams.add(team);
        }
        if (!uids.size) return;
        const snapshot = await facts(t, [...uids], [], false, siteId);
        const accountById = new Map(snapshot.accounts.map(a => [a._id, a]));
        const byAccount = registrationsByAccount(t, snapshot.registrations);
        for (const { uid, team } of identities) {
            const account = accountById.get(uid);
            const issue = account ? snapshot.accountIssue(account) : '登录账号不存在';
            if (issue) throw new LabRosterError(`参赛身份 ${team} 的登录账号 ${uid}：${issue}`, 409);
            const registration = byAccount.get(uid);
            if (!registration || registration.uid !== team || !isAttending(registration))
                throw new LabRosterError(`参赛身份 ${team} 的登录账号 ${uid} 缺少唯一且有效的本场报名`, 409);
        }
    }

    async function preview(t: Tdoc, input: unknown, access: RosterAccess = {}) {
        if (!Array.isArray(input) || input.length < 1 || input.length > maxRows) throw new LabRosterError(`请提供 1 至 ${maxRows} 行队伍资料`);
        const source = Array.from(input, (value, index) => normalizeRow(host, value, index));
        markDuplicates(source, item => accountKey(item.row.username), '参赛账号');
        markDuplicates(source, item => accountKey(item.row.name), '中文队名');
        markDuplicates(source, item => item.row.seat, '指定座位号');
        const names = [...new Set(source.filter(item => item.action !== 'conflict').map(item => accountKey(item.row.username)))];
        const snapshot = await facts(t, [], names, false, access.site?.id);
        const accountsByName = new Map(snapshot.accounts.map(account => [account.unameLower, account]));
        const ended = ContestModel.isDone(t);
        const rows = source.map((item): LabRosterPreviewRow => {
            if (item.action === 'conflict') return item;
            const key = accountKey(item.row.username), create = item.row.account === 'create';
            const account = accountsByName.get(key), claim = snapshot.claimsByKey.get(claimKey(t, key));
            if (create && !access.allowCreate) return conflict(item, '新建比赛账号需要站点建号权限');
            if (snapshot.nameCollisions.has(key)) return conflict(item, '参赛账号与 Hydro 虚拟账号同名');
            if (!account) {
                if (!create) return conflict(item, '未找到明确指定的现有账号');
                if (claim?.uid !== undefined) return conflict(item, '先前创建的账号已改名或注销，请核对账号');
                if (ended || !snapshot.canCreate) return conflict(item, '本场当前不能为新账号直接报名');
                return { ...item, action: 'create' };
            }
            if (create && !matchesClaim(account, claim)) return conflict(item, '同名账号已存在，请确认身份后改用关联已有');
            const issue = access.site?.managers.has(account._id) ? '管理员账号不能作为参赛账号'
                : snapshot.accountIssue(account, create && !!claim && !claim.joined);
            if (issue) return conflict(item, issue);
            const registrations = forAccount(t, snapshot.registrations, account._id);
            const [registration] = registrations;
            if (registrations.length > 1 || (registration && !matchesRegistration(registration, account._id)))
                return conflict(item, '账号在本场有不唯一或失效的组队报名');
            if (ended && (!registration || (item.row.rank && (item.row.rank === 'unofficial') !== !!registration.unrank)))
                return conflict(item, '比赛已结束，不能新增报名或改变参赛资格');
            const uid = account._id;
            return { ...item, uid, team: registration?.uid ?? uid, accountVersion: accountVersion(account),
                action: registration ? 'associate' : create ? 'create' : 'register',
                ...(registration ? { currentUnrank: !!registration.unrank } : {}) };
        });
        markDuplicates(rows, item => item.team === undefined ? '' : String(item.team), '本场参赛身份');
        const pending = rows.flatMap(item => item.action === 'register' && item.uid !== undefined ? [item.uid] : []);
        const missing = await incompleteParticipants(ctx, t, pending);
        for (const item of rows) {
            if (item.action === 'register' && item.uid !== undefined && missing.has(item.uid)) {
                item.action = 'conflict';
                item.message = incompleteAccount;
            }
        }
        const scope = access.site ? [access.site.id, access.site.revision] : [];
        return { revision: digest([t.domainId, String(t.docId), t.allowTeam, t.endAt, t.assign, rows, ...scope]), rows };
    }

    async function reserveAccount(t: Tdoc, username: string) {
        const _id = claimKey(t, username);
        const mail = `hcb-lab.${randomBytes(18).toString('hex')}@contest.invalid`;
        try {
            return await claims.findOneAndUpdate({ _id }, { $setOnInsert: { mail, domain: t.domainId, tid: String(t.docId) } },
                { upsert: true, returnDocument: 'after' });
        } catch (error) {
            if ((error as { code?: number }).code !== 11000) throw error;
            return await claims.findOne({ _id });
        }
    }

    async function applyRow(t: Tdoc, item: LabRosterPreviewRow, options: RosterApplyOptions): Promise<{ result: LabRosterAppliedRow; team: LabTeam }> {
        const { row } = item;
        const key = accountKey(row.username);
        const here = async () => await facts(t, [], [key], false, options.site?.id);
        let snapshot = await here();
        const find = () => snapshot.accounts.find(account => account.unameLower === key);
        let account = find();
        let claim = snapshot.claimsByKey.get(claimKey(t, key));
        let password: string | undefined;
        const create = row.account === 'create';
        if (snapshot.nameCollisions.has(key)) throw new LabRosterError('账号与 Hydro 虚拟账号同名，请重新预览', 409);
        if (create && !options.allowCreate) throw new LabRosterError('本次操作没有站点建号权限', 403);
        if (create && account && !matchesClaim(account, claim)) throw new LabRosterError('同名账号已被其他人创建，请重新预览', 409);
        if (!account && create && item.uid === undefined) {
            if (!snapshot.canCreate || ContestModel.isDone(t)) throw new LabRosterError('本场当前不能为新账号直接报名', 409);
            claim = await reserveAccount(t, key) || undefined;
            if (!claim || claim.uid !== undefined) throw new LabRosterError('账号状态已变化，请重新预览', 409);
            password = randomBytes(24).toString('base64url');
            const createdUid = await UserModel.create(claim.mail, row.username, password, undefined, undefined, PRIV.PRIV_DEFAULT).catch(() => undefined);
            snapshot = await here();
            if (snapshot.nameCollisions.has(key)) throw new LabRosterError('账号与 Hydro 虚拟账号同名，请重新预览', 409);
            account = find();
            claim = snapshot.claimsByKey.get(claimKey(t, key));
            if (!account || !matchesClaim(account, claim)) throw new LabRosterError('账号未成功创建，或同名账号已被占用，请重新预览', 409);
            if (account._id !== createdUid) password = undefined;
        }
        if (!account || (item.uid !== undefined && account._id !== item.uid)
            || (item.accountVersion && item.accountVersion !== accountVersion(account))) throw new LabRosterError('账号身份已变化，请重新预览', 409);
        const uid = account._id;
        const awaitingJoin = create && !!claim && !claim.joined;
        const issue = snapshot.accountIssue(account, awaitingJoin);
        if (issue) throw new LabRosterError(issue, 409);
        if (awaitingJoin && claim) {
            if (!snapshot.canCreate || ContestModel.isDone(t)) throw new LabRosterError('本场当前不能为新账号直接报名', 409);
            const claimed = await claims.updateOne({ _id: claim._id, mail: claim.mail, $or: [{ uid }, { uid: { $exists: false } }] }, { $set: { uid } });
            if (!claimed.matchedCount) throw new LabRosterError('先前创建的账号身份已变化，请重新预览', 409);
            if (!snapshot.membersByUid.get(uid)?.join) await DomainModel.setJoin(t.domainId, uid, true);
            await claims.updateOne({ _id: claim._id, uid }, { $set: { joined: true } });
            snapshot = await here();
            account = find();
            if (!account || account._id !== uid || !matchesClaim(account, claim) || snapshot.accountIssue(account))
                throw new LabRosterError('账号状态或域权限已变化，请重新预览', 409);
        }
        let registrations = forAccount(t, snapshot.registrations, uid);
        let [registration] = registrations;
        if (registrations.length > 1 || (registration && !matchesRegistration(registration, uid))
            || (item.action === 'associate' && (!registration || registration.uid !== item.team || !!registration.unrank !== item.currentUnrank))
            || (item.action !== 'associate' && registration && registration.uid !== uid))
            throw new LabRosterError('本场报名身份已变化，请重新预览', 409);
        const requestedUnrank = row.rank ? row.rank === 'unofficial' : undefined;
        let message: string | undefined;
        if (!registration) {
            if (ContestModel.isDone(t)) throw new LabRosterError('比赛已结束，不能新增报名', 409);
            // Creation has already verified the private claim and joined this
            // account. Only new registrations of existing users need a recheck.
            if (!create && (await incompleteParticipants(ctx, t, [uid])).size)
                throw new LabRosterError(incompleteAccount, 409);
            try {
                await ContestModel.attend(t.domainId, t.docId, uid, { subscribe: 1, ...(requestedUnrank !== undefined ? { unrank: requestedUnrank } : {}) });
            } catch (error) {
                // Hydro applies the status and denormalized headcount in separate writes.
                // A current attendance is authoritative. Do not increment blindly on an uncertain retry.
                if (!(error instanceof host.ContestAlreadyAttendedError)) message = '已核对报名记录，请复核 Hydro 汇总人数';
            }
            registrations = forAccount(t, await readRegistrations(t, [uid]), uid);
            [registration] = registrations;
            if (registrations.length !== 1 || !registration || registration.uid !== uid || !isAttending(registration))
                throw new LabRosterError('未能确认唯一的本场报名，请重新预览', 409);
        }
        if (requestedUnrank !== undefined && !!registration.unrank !== requestedUnrank) {
            if (ContestModel.isDone(t)) throw new LabRosterError('比赛已结束，不能改变参赛资格', 409);
            const changed = await DocumentModel.setMultiStatus(t.domainId, t.docType, {
                docId: t.docId, uid: registration.uid, attend: { $gt: 0 }, unrank: registration.unrank ? true : { $ne: true },
            }, { unrank: requestedUnrank });
            if (!changed.matchedCount) throw new LabRosterError('参赛资格已变化，请重新预览', 409);
        }
        let credential: LabRosterAppliedRow['credential'];
        if (create && item.action === 'create') {
            credential = 'reset-required';
            if (password && options.deliverCredential) {
                try {
                    await options.deliverCredential({ uid, username: account.uname, password });
                    credential = 'delivered';
                } catch {
                    // Delivery has to be explicit. Never return or log a secret after a failed delivery.
                }
            }
        }
        const team = rosterTeam(account, registration, row, { name: registration.displayName || snapshot.membersByUid.get(uid)?.displayName });
        return { result: { ...item, uid, team: team.team, status: 'applied', ...(message ? { message } : {}), ...(credential ? { credential } : {}) }, team };
    }

    async function apply(t: Tdoc, input: unknown, options: RosterApplyOptions) {
        const current = await ContestModel.get(t.domainId, t.docId);
        const proposed = await preview(current, input, options);
        if (!options.revision || options.revision !== proposed.revision) throw new LabRosterError('导入预览已变化，请重新预览', 409);
        const checked = options.validateRows?.(structuredClone(proposed.rows));
        if (checked && checked.length !== proposed.rows.length) throw new LabRosterError('名单校验结果已变化，请重新预览', 409);
        const rows: LabRosterAppliedRow[] = [];
        const teams: LabTeam[] = [];
        for (const [index, item] of proposed.rows.entries()) {
            const rejected = checked?.[index];
            if (item.action === 'conflict' || rejected?.action === 'conflict') {
                rows.push({ ...item, action: 'conflict', status: 'conflict', message: item.message || rejected?.message });
                continue;
            }
            try {
                const { result, team } = await applyRow(current, item, options);
                rows.push(result);
                teams.push(team);
            } catch (error) {
                rows.push({ ...item, status: 'failed', message: error instanceof LabRosterError ? error.message : '未能完成本行，请重新预览后重试' });
            }
        }
        return { rows, teams };
    }

    return { sync, preview, apply, validateParticipants };
}
