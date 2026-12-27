import { randomBytes } from 'node:crypto';
import { managedProfiles } from './registration-service';
import { profileSearch, registrationOptions, saveProfileEdit } from './manage/registration';
import { saveOnsiteAccount } from './manage/onsite-account';
import { onsiteHydro } from './manage/onsite-hydro';
import { IP_LOGIN } from './onsite';
import { schoolLogos } from './school-logos';
import { timeZone } from './time-zone';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, Context, DomainModel, Handler, NotFoundError, param, PRIV, RecordModel, SettingModel, SystemModel,
    TaskModel, type Tdoc, TokenModel, Types, UserModel,
} from 'hydrooj';
import type { ContestLinks } from './links';
import type { MonitorMachine } from './monitor';
import { applyIpLoginGuard } from './ip-login-guard';
import { createSeatStore, contestKeyOf } from './seat-store';
import {
    backupFile, backupOf, normalizeBackup, normalizeClearOptions, normalizeSeatEdit, normalizeSeatQuery, parseSeatImport, scopeLabel, seatCoverage, seatImportData, selectSeatRows,
} from './manage/seats';
import { resolverCodeBase } from './resolver-data';
import { toScriptJson } from './settings';
import {
    checkJudgeName, type DaemonConfig, defaultJudgeRule, dispatchFor, emptyDaemonConfig, judgeConfig, judgeHealth, judgePassword, type JudgeRule,
    judgeScopes, normalizeJudgeRule, readDaemonConfig,
} from './manage/judges';
import {
    type Account, isTeamDoc, MAX_BATCH, ManageError, normalizeTeamEdit, normalizeUserEdit, PRIV_EDIT_SYSTEM, PRIV_JUDGE, protectedReason,
    searchPattern, uidList,
} from './manage/users';

interface JudgeRuleDoc extends JudgeRule {
    _id: number;
    updatedAt: Date;
    updatedBy: number;
}

const PAGE_SIZE = 50;
const TYPE_CONTEST = 30;
const RULES_REFRESH_MS = 15_000;

interface JudgeConnection {
    category?: string;
    constructor: { name: string };
    user?: { _id: number; uname?: string };
    request?: { ip?: string };
    query?: Record<string, unknown>;
    concurrency?: number;
    consumer?: { setQuery: (query: any) => void; setConcurrency: (value: number) => void } | null;
    message?: (msg: any) => unknown;
    close?: (code: number, reason: string) => void;
}

/**
 * System administration pages in Hydro's control panel (/manage): accounts and Hydro 5.1 teams,
 * judge machines with their dispatch rules. System administrators only.
 */
export function applyManage(ctx: Context, dependencies: {
    /** Every judge machine as the monitor sees it (lib/monitor-routes.ts), built-in judge included. */
    machines: (now: number) => Promise<MonitorMachine[]>;
    /** The contests' no-login links (lib/links.ts), revoked from the 座位与 IP tab. */
    links: ContestLinks<Tdoc>;
}) {
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version);
    // Hydro's own collections without typings for these fields; queries mirror Hydro's models.
    const raw = (name: string): any => ctx.db.collection(name as never);
    const rulesColl = raw('xcpcio.manage.judges');
    const broadcast = ctx.broadcast;
    const forgetUser = (udoc: unknown) => (UserModel as unknown as { _deleteUserCache?: (doc: unknown) => void })._deleteUserCache?.(udoc);
    const seats = createSeatStore(ctx);
    applyIpLoginGuard(ctx);

    abstract class ManageHandler extends Handler {
        async prepare() {
            this.response.addHeader('Cache-Control', 'no-store');
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
        }

        payload(rawPayload: string, max = 200000) {
            if (rawPayload.length > max) throw new ManageError('请求内容过大');
            try { return JSON.parse(rawPayload); } catch { throw new ManageError('请求格式无效'); }
        }

        /** Destructive operations ask for the operator's own Hydro password. */
        async verifyAdmin(password: unknown) {
            await this.limitRate('xcpcio_manage_verify', 300, 20);
            if (typeof password !== 'string' || !password) throw new ManageError('请输入管理员密码', 403);
            try {
                await (this.user as unknown as { checkPassword: (value: string) => Promise<void> }).checkPassword(password);
            } catch {
                throw new ManageError('管理员密码错误', 403);
            }
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | ManageError) {
            if (error instanceof ManageError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    const logos = schoolLogos(ctx.db);
    class OnsiteHandler extends ManageHandler {
        async get() {
            const base = this.url('manage_xcpcio_onsite', { domainId: this.domain._id });
            this.response.template = 'xcpcio_manage_onsite.html';
            this.response.body = { codeBase, runtimeJson: toScriptJson({ base, dataUrl: base + '/data', domainId: this.domain._id }) };
        }
        @param('payload', Types.String)
        async postSaveOnsite(domainId: string, payload: string) {
            this.response.body = await saveOnsiteAccount(this.payload(payload), onsiteHydro(ctx, domainId, this).adapter);
        }
        @param('payload', Types.String)
        async postDeleteOnsite(_domain: string, payload: string) {
            const { uid, id, password } = this.payload(payload);
            await this.verifyAdmin(password);
            const user = await UserModel.coll.findOne({ _id: Number(uid) });
            if (!user || user.mail.toLowerCase() !== String(id).toLowerCase() + '@onsite.local') throw new ManageError('Onsite 账号已变更', 409);
            const reason = protectedReason(user, this.user._id, 'delete');
            if (reason || (user.priv & PRIV_JUDGE)) throw new ManageError(reason || '评测机账号不能删除', 403);
            await deleteAccount(user, false);
            this.response.body = { deleted: true };
        }
    }
    class OnsiteDataHandler extends ManageHandler {
        @param('q', Types.String, true)
        @param('page', Types.PositiveInt, true)
        async get(domainId: string, q = '', page = 1) { this.response.body = await onsiteHydro(ctx, domainId, this).list(q, page); }
    }
    class LogosHandler extends ManageHandler {
        async get() {
            this.response.template = 'xcpcio_manage_logos.html';
            this.response.body = { codeBase, runtimeJson: toScriptJson({ base: this.request.path, dataUrl: this.request.path + '/data' }) };
        }
        @param('payload', Types.String)
        async postSaveLogo(_domain: string, payload: string) { this.response.body = await logos.save(this.payload(payload, 2900000)); }
        @param('payload', Types.String)
        async postDeleteLogo(_domain: string, payload: string) { this.response.body = await logos.save(this.payload(payload), true); }
    }
    class LogoListHandler extends ManageHandler {
        @param('q', Types.String, true)
        @param('page', Types.PositiveInt, true)
        async get(_domain: string, q = '', page = 1) { this.response.body = await logos.list(q, page); }
    }
    class SchoolLogoHandler extends Handler {
        noCheckPermView = true;
        @param('file', Types.String)
        async get(_domain: string, file: string) {
            if (file === 'index.json') {
                this.response.addHeader('Cache-Control', 'no-cache');
                this.response.body = { names: (await logos.registry()).names };
                return;
            }
            const id = /^([a-f0-9]{64})\.png$/.exec(file)?.[1];
            if (!id) throw new NotFoundError('校徽不存在');
            try { this.response.body = await logos.png(id); }
            catch (e) { if (e instanceof ManageError) throw new NotFoundError(e.message); throw e; }
            this.response.addHeader('Cache-Control', 'public, max-age=31536000, immutable');
            this.response.type = 'image/png';
        }
    }

    /** Removes an account: profile, domain memberships, sessions, groups and team memberships. */
    async function deleteAccount(udoc: Account & { mail?: string }, purge: boolean) {
        const uid = udoc._id;
        const reserveUid = udoc.mail?.toLowerCase().endsWith('@onsite.local');
        if (reserveUid) {
            // Hydro allocates max(uid) + 1. Keep this UID reserved for its historical records.
            const marked = await raw('user').updateOne({ _id: uid, mail: udoc.mail, priv: udoc.priv },
                { $set: { xcpcioRetiring: true, priv: 0 } });
            if (!marked.matchedCount) throw new ManageError('账号已变更，请刷新后重试', 409);
            forgetUser(udoc);
        }
        await raw(IP_LOGIN).deleteMany({ uid });
        await Promise.all([
            reserveUid ? null : UserModel.coll.deleteOne({ _id: uid }),
            raw('domain.user').deleteMany({ uid }),
            TokenModel.delByUid(uid),
            raw('user.group').updateMany({ uids: uid }, { $pull: { uids: uid } }),
            raw('vuser').updateMany({ $or: [{ members: uid }, { invite: uid }] }, { $pull: { members: uid, invite: uid } }),
            rulesColl.deleteOne({ _id: uid }),
        ]);
        if (purge) await purgeParticipation(uid, true);
        if (reserveUid) {
            const uname = 'retired-' + uid + '-' + randomBytes(5).toString('hex'), mail = uname + '@retired.invalid';
            await raw('user').replaceOne({ _id: uid, xcpcioRetiring: true, mail: udoc.mail }, {
                _id: uid, uname, unameLower: uname, mail, mailLower: mail, priv: 0, xcpcioRetired: true,
                salt: randomBytes(16).toString('hex'), hash: randomBytes(64).toString('hex'), hashType: 'hydro', regat: new Date(),
            });
        }
        forgetUser(udoc);
        broadcast('user/delcache', true);
    }

    /** Contest registrations (and with `records`, submissions) of a user or team. */
    async function purgeParticipation(uid: number, records: boolean) {
        const statuses = raw('document.status');
        const attended = await statuses.find({ docType: TYPE_CONTEST, uid }).project({ domainId: 1, docId: 1, attend: 1 }).toArray();
        for (const status of attended) {
            if (status.attend) await raw('document').updateOne({ domainId: status.domainId, docType: TYPE_CONTEST, docId: status.docId }, { $inc: { attend: -1 } });
        }
        await statuses.deleteMany({ uid });
        if (records) await RecordModel.coll.deleteMany({ uid });
    }

    async function displayNames(domainId: string, uids: number[]) {
        const docs = uids.length ? await raw('domain.user').find({ domainId, uid: { $in: uids } }).project({ uid: 1, displayName: 1 }).toArray() : [];
        return new Map<number, string>(docs.map((doc: { uid: number; displayName?: string }) => [doc.uid, doc.displayName || '']));
    }

    /** Accounts named by uid or login name, as typed into the team form. */
    async function resolveAccounts(names: unknown, label: string, forImport = false) {
        if (!Array.isArray(names)) return undefined;
        const list = names.map(value => String(value).trim()).filter(Boolean);
        const selector = { $or: [
            { unameLower: { $in: list.map(name => name.toLowerCase()) } },
            { _id: { $in: list.filter(name => /^-?\d+$/.test(name)).map(Number) } },
        ] };
        const fields = { _id: 1, unameLower: 1 };
        const users = await UserModel.coll.find(selector).project<{ _id: number; unameLower: string }>(fields).toArray();
        const virtual: typeof users = forImport ? await raw('vuser').find(selector).project(fields).toArray() : [];
        const docs = [...users, ...virtual];
        const byId = new Map(docs.map(doc => [doc._id, doc]));
        const byName = new Map(docs.map(doc => [doc.unameLower, doc]));
        return list.map(name => {
            const named = byName.get(name.toLowerCase());
            const numbered = /^-?\d+$/.test(name) ? byId.get(Number(name)) : undefined;
            const doc = forImport ? named || numbered : /^\d+$/.test(name) ? numbered : named;
            if (!doc || doc._id === 0 || doc._id === 1) throw new ManageError(`${label} ${name} 不存在`);
            return doc._id;
        });
    }

    /** The 座位与 IP tab's selection: one contest or the whole site, narrowed by room, filter and search. */
    async function seatSelection(domainId: string, input: { contest?: unknown; zone?: unknown; filter?: unknown; q?: unknown }) {
        const key = typeof input.contest === 'string' ? input.contest : '';
        const scope = key ? await seats.contest(key) : null;
        if (key && !scope) throw new ManageError('比赛不存在', 404);
        const query = normalizeSeatQuery(input);
        const all = await seats.rows(scope, domainId);
        const meta = { contest: scope ? { domainId: scope.domainId, tid: String(scope.docId), title: scope.title } : null, ...query };
        return { scope, all, meta, ...selectSeatRows(all, query) };
    }

    // ---------------------------------------------------------------- Users and teams

    class UsersHandler extends ManageHandler {
        async get() {
            this.response.template = 'xcpcio_manage_users.html';
            const registration = managedProfiles(ctx) ? registrationOptions() : undefined;
            this.response.body = {
                codeBase, registrationEnabled: !!registration,
                runtimeJson: toScriptJson({ timeZone: timeZone(), base: this.request.path, dataUrl: `${this.request.path}/data`, domainId: this.domain._id, registration }),
            };
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | ManageError) {
            if (managedProfiles(ctx) && error instanceof require('./registration/profile').RegistrationProfileError) {
                const message = (error as { msg(): string }).msg();
                const { STALE, DUPLICATE, LOCKED } = require('./registration/profile-store');
                const conflict = [STALE, DUPLICATE, LOCKED, 'These records are being updated. Please retry.'].includes(message);
                return super.onerror(new ManageError(this.translate(message), conflict ? 409 : 400));
            }
            return super.onerror(error);
        }

        async editableUser(uid: unknown) {
            const udoc = await UserModel.coll.findOne({ _id: Number(uid) });
            if (!udoc) throw new ManageError('用户不存在', 404);
            const reason = protectedReason(udoc, this.user._id, 'edit');
            if (reason) throw new ManageError(reason, 403);
            return udoc;
        }

        @param('payload', Types.String)
        async postProfileLock(_domainId: string, rawPayload: string) {
            const profiles = managedProfiles(ctx);
            if (!profiles) throw new ManageError('资料管理未开启', 404);
            const { uid, locked, before } = this.payload(rawPayload);
            if (typeof locked !== 'boolean' || !before) throw new ManageError('请刷新后重新核验资料');
            const udoc = await this.editableUser(uid);
            await profiles.setLock(this, udoc._id, locked, before);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postUpdateUser(domainId: string, rawPayload: string) {
            const { uid, edit: input, adminPassword, before } = this.payload(rawPayload);
            const udoc = await this.editableUser(uid);
            const profiles = managedProfiles(ctx);
            const edit = normalizeUserEdit(input, profiles && require('./registration/profile').normalizeFields);
            const mailChanged = !!edit.mail && edit.mail.toLowerCase() !== String(udoc.mail).toLowerCase();
            // A system administrator's sign-in (password, or the mail that resets it) changes only
            // with the operator's own password, as deleting an account does.
            if ((edit.password || mailChanged) && (udoc.priv & PRIV_EDIT_SYSTEM)) await this.verifyAdmin(adminPassword);
            if (edit.mail && mailChanged) {
                const other = await UserModel.getByEmail('system', edit.mail);
                if (other && other._id !== udoc._id) throw new ManageError(`邮箱 ${edit.mail} 已被其他账号使用`);
            }
            if (profiles && edit.registration) {
                await saveProfileEdit(profiles, this, udoc._id, before, edit.registration, require('./registration/profile-store').studentKey);
            }
            if (edit.mail && mailChanged) await UserModel.setEmail(udoc._id, edit.mail);
            if (edit.password) {
                await UserModel.setPassword(udoc._id, edit.password);
                // Signed-in sessions end with the old password.
                await TokenModel.delByUid(udoc._id);
            }
            const profile: Record<string, string> = {};
            if (edit.school !== undefined) profile.school = edit.school;
            if (edit.studentId !== undefined) profile.studentId = edit.studentId;
            if (Object.keys(profile).length) await UserModel.setById(udoc._id, profile);
            // Display names live per domain, as Hydro's own user import sets them.
            if (edit.displayName !== undefined) await DomainModel.setUserInDomain(domainId, udoc._id, { displayName: edit.displayName });
            forgetUser(udoc);
            broadcast('user/delcache', true);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postDeleteUsers(_domainId: string, rawPayload: string) {
            const { uids: input, password, purge } = this.payload(rawPayload);
            const uids = uidList(input);
            if (!uids.length) throw new ManageError('请选择要删除的用户');
            if (uids.length > MAX_BATCH) throw new ManageError(`一次最多删除 ${MAX_BATCH} 个用户`);
            await this.verifyAdmin(password);
            const udocs = await UserModel.coll.find({ _id: { $in: uids } }).toArray();
            const deleted: number[] = [];
            const skipped: string[] = [];
            for (const udoc of udocs) {
                const reason = protectedReason(udoc, this.user._id, 'delete');
                if (reason) { skipped.push(reason); continue; }
                await deleteAccount(udoc, !!purge);
                deleted.push(udoc._id);
            }
            if (deleted.length) broadcast('xcpcio/judge-rules');
            this.response.body = { deleted, skipped, missing: uids.length - udocs.length };
        }

        @param('payload', Types.String)
        async postUpdateTeam(_domainId: string, rawPayload: string) {
            const { uid, edit: input, sync } = this.payload(rawPayload);
            const vuid = Number(uid);
            const team = await raw('vuser').findOne({ _id: vuid });
            if (!team || !isTeamDoc(team)) throw new ManageError('队伍不存在', 404);
            const limit = Number(SystemModel.get('limit.team_members')) || 10;
            const edit = normalizeTeamEdit({
                ...input,
                members: await resolveAccounts(input?.members, '队员'),
                invite: await resolveAccounts(input?.invite, '受邀用户'),
            }, Math.max(limit, 1));
            const $set: Record<string, unknown> = {};
            if (edit.displayName !== undefined) $set.displayName = edit.displayName;
            if (edit.members) $set.members = edit.members;
            if (edit.invite) $set.invite = edit.invite;
            if (Object.keys($set).length) {
                await raw('vuser').updateOne({ _id: vuid }, { $set });
                forgetUser(team);
                broadcast('user/delcache', true);
            }
            let synced = 0;
            const statusSet: Record<string, unknown> = {};
            if (edit.displayName !== undefined) statusSet.displayName = edit.displayName;
            if (edit.members) statusSet.members = edit.members;
            // Hydro copies the name and members into each contest the team attends.
            if (sync !== false && Object.keys(statusSet).length) {
                synced = (await raw('document.status').updateMany({ docType: TYPE_CONTEST, uid: vuid }, { $set: statusSet })).modifiedCount;
            }
            let passwords = 0;
            if (edit.memberPassword) {
                const members = await UserModel.coll.find({ _id: { $in: edit.members || team.members } }).toArray();
                for (const member of members) {
                    // Bulk team password reset has no operator password confirmation, so skip administrators and self.
                    if (protectedReason(member, this.user._id, 'delete')) continue;
                    await UserModel.setPassword(member._id, edit.memberPassword);
                    await TokenModel.delByUid(member._id);
                    passwords++;
                }
            }
            this.response.body = { ok: true, synced, passwords };
        }

        @param('payload', Types.String)
        async postUpdateSeat(_domainId: string, rawPayload: string) {
            const edit = normalizeSeatEdit(this.payload(rawPayload));
            this.response.body = await seats.update(edit, edit.kind === 'user' ? edit.ips : null);
        }

        @param('payload', Types.String)
        async postImportSeats(domainId: string, rawPayload: string) {
            const { mode, text, contest } = this.payload(rawPayload, 1_600_000);
            const entries = parseSeatImport(mode, text);
            const uids = (await resolveAccounts(entries.map(row => row.account), '账号', true))!;
            const chosen = contest ? await seatSelection(domainId, { contest }) : null;
            const data = seatImportData(mode, entries, uids, chosen ? new Set(chosen.all.map(row => row.uid)) : undefined);
            this.response.body = await seats.restore(data, { seats: mode === 'seat', ips: mode === 'ip' }, chosen?.scope?.title || '全站', this.user._id, 'import');
        }

        @param('payload', Types.String)
        async postBackupSeats(domainId: string, rawPayload: string) {
            const selection = await seatSelection(domainId, this.payload(rawPayload));
            const data = backupOf(selection.rows);
            if (!data.seats.length && !data.ips.length) throw new ManageError('当前列表没有座位或 IP 登录');
            const doc = await seats.saveBackup(data, scopeLabel(selection.meta), 'manual', this.user._id);
            this.response.body = { id: String(doc._id), seats: data.seats.length, ips: data.ips.length, file: backupFile(data, doc) };
        }

        @param('payload', Types.String)
        async postClearSeats(domainId: string, rawPayload: string) {
            const input = this.payload(rawPayload);
            const options = normalizeClearOptions(input.options);
            await this.verifyAdmin(input.password);
            const selection = await seatSelection(domainId, input);
            if (!selection.rows.length) throw new ManageError('当前列表为空');
            this.response.body = await seats.clear(selection.rows, options, selection.meta, this.user._id);
        }

        @param('payload', Types.String)
        async postRestoreSeats(_domainId: string, rawPayload: string) {
            const input = this.payload(rawPayload, 1_500_000);
            const options = { seats: input.seats !== false, ips: input.ips !== false };
            if (!options.seats && !options.ips) throw new ManageError('请选择要恢复的内容');
            await this.verifyAdmin(input.password);
            const source = typeof input.id === 'string' && input.id ? await seats.backup(input.id) : null;
            const data = source || normalizeBackup(input.data);
            const label = source ? source.label : typeof input.data?.label === 'string' ? input.data.label.slice(0, 120) : '备份文件';
            this.response.body = await seats.restore(data, options, label, this.user._id);
        }

        @param('payload', Types.String)
        async postRevokeLinks(_domainId: string, rawPayload: string) {
            const scope = await seats.contest(String(this.payload(rawPayload).contest || ''));
            const tdoc = scope ? await ContestModel.get(scope.domainId, scope.docId) : null;
            if (!tdoc) throw new ManageError('比赛不存在', 404);
            this.response.body = { links: await dependencies.links.revoke(tdoc) };
        }

        @param('payload', Types.String)
        async postDeleteTeams(_domainId: string, rawPayload: string) {
            const { uids: input, password, withStatus } = this.payload(rawPayload);
            const uids = uidList(input, '队伍', true).filter((uid) => uid < 0);
            if (!uids.length) throw new ManageError('请选择要删除的队伍');
            if (uids.length > MAX_BATCH) throw new ManageError(`一次最多删除 ${MAX_BATCH} 支队伍`);
            await this.verifyAdmin(password);
            const teams = await raw('vuser').find({ _id: { $in: uids } }).toArray();
            const deleted: number[] = [];
            for (const team of teams.filter(isTeamDoc)) {
                await raw('vuser').deleteOne({ _id: team._id });
                if (withStatus) await purgeParticipation(team._id, false);
                forgetUser(team);
                deleted.push(team._id);
            }
            if (deleted.length) broadcast('user/delcache', true);
            this.response.body = { deleted, missing: uids.length - deleted.length };
        }
    }

    class UsersDataHandler extends ManageHandler {
        notUsage = true;

        @param('tab', Types.String, true)
        @param('q', Types.String, true)
        @param('page', Types.PositiveInt, true)
        @param('contest', Types.String, true)
        @param('zone', Types.String, true)
        @param('filter', Types.String, true)
        @param('id', Types.String, true)
        async get(domainId: string, tab = 'users', q = '', page = 1, contest = '', zone = '', filter = '', id = '') {
            if (tab === 'profile-history') {
                const profiles = managedProfiles(ctx);
                if (!profiles) throw new ManageError('资料管理未开启', 404);
                const uid = Number(id);
                if (!Number.isSafeInteger(uid) || uid <= 1) throw new ManageError('用户编号无效');
                const filter = { domainId, uid };
                const total = await profiles.audit.countDocuments(filter);
                const current = Math.max(1, Math.min(Math.max(1, Math.ceil(total / PAGE_SIZE)), page));
                const history = await profiles.audit.find(filter, { projection: { _id: 0, actor: 1, at: 1, action: 1, diff: 1 } })
                    .sort({ at: -1, _id: -1 }).skip((current - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray();
                this.response.body = { total, page: current, pageSize: PAGE_SIZE, history };
            } else if (tab === 'seats') this.response.body = await this.seats(domainId, { contest, zone, filter, q }, page);
            else if (tab === 'seat-roster') {
                const selection = await seatSelection(domainId, { contest });
                if (!selection.scope) throw new ManageError('请选择比赛');
                this.response.body = seatCoverage(selection.all, await seats.unmatchedIps(selection.all));
            } else if (tab === 'seat-backups') this.response.body = { backups: await seats.listBackups() };
            else if (tab === 'seat-backup') {
                const doc = await seats.backup(id);
                this.response.body = backupFile(doc, doc);
            } else this.response.body = tab === 'teams' ? await this.teams(domainId, q, page) : await this.users(domainId, q, page);
        }

        async seats(domainId: string, input: { contest: string; zone: string; filter: string; q: string }, page: number) {
            const selection = await seatSelection(domainId, input);
            const contestRow = (doc: { domainId: string; docId: unknown; title: string; beginAt: Date; endAt: Date }) => ({
                key: contestKeyOf(doc), title: doc.title, domainId: doc.domainId, beginAt: doc.beginAt, endAt: doc.endAt,
            });
            const tdoc = selection.scope ? await ContestModel.get(selection.scope.domainId, selection.scope.docId) : null;
            const current = Math.max(1, Math.min(Math.max(1, Math.ceil(selection.rows.length / PAGE_SIZE)), page));
            return {
                contests: (await seats.contests()).map(contestRow),
                contest: selection.scope ? contestRow(selection.scope) : null,
                total: selection.rows.length, page: current, pageSize: PAGE_SIZE,
                rows: selection.rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE),
                counts: selection.counts, zones: selection.zones,
                links: tdoc ? await dependencies.links.status(tdoc) : null,
            };
        }

        async users(domainId: string, q: string, page: number) {
            const profiles = managedProfiles(ctx);
            const pattern = searchPattern(q);
            const conditions: object[] = [{ _id: { $gte: 2 }, xcpcioRetired: { $ne: true } }];
            if (pattern) {
                const named = await raw('domain.user').find({ domainId, displayName: pattern }).project({ uid: 1 }).limit(500).toArray();
                const or: object[] = [{ uname: pattern }, { mail: pattern }, { school: pattern }, { studentId: pattern },
                    { _id: { $in: named.map((doc: { uid: number }) => doc.uid) } }];
                if (profiles) or.push(...profileSearch(q.trim(), pattern));
                if (/^\d+$/.test(q.trim())) or.push({ _id: Number(q.trim()) });
                conditions.push({ $or: or });
            }
            const filter = { $and: conditions };
            const total = await UserModel.coll.countDocuments(filter);
            const current = Math.max(1, Math.min(Math.max(1, Math.ceil(total / PAGE_SIZE)), page));
            const udocs = await UserModel.coll.find(filter).sort({ _id: 1 }).skip((current - 1) * PAGE_SIZE).limit(PAGE_SIZE)
                .project({ _id: 1, uname: 1, mail: 1, school: 1, studentId: 1, priv: 1, regat: 1, loginat: 1, xcpcioRetiring: 1,
                    ...(profiles ? { gender: 1, major: 1, enrollmentYear: 1 } : {}) }).toArray();
            const uids = udocs.map((udoc) => udoc._id);
            const rows = await profiles?.load(domainId, uids, udocs);
            const names = rows ? undefined : await displayNames(domainId, uids);
            return {
                total, page: current, pageSize: PAGE_SIZE,
                users: udocs.map((udoc) => ({
                    _id: udoc._id, uname: udoc.uname, mail: udoc.mail, school: udoc.school || '', studentId: udoc.studentId || '',
                    displayName: rows?.get(udoc._id)?.displayName || names?.get(udoc._id) || '', regat: udoc.regat, loginat: udoc.loginat,
                    profile: rows?.get(udoc._id),
                    judge: udoc.priv !== -1 && !!(udoc.priv & PRIV_JUDGE),
                    admin: udoc.priv !== -1 && !!(udoc.priv & PRIV_EDIT_SYSTEM),
                    locked: protectedReason(udoc as Account, this.user._id, 'edit'),
                    undeletable: protectedReason(udoc as Account, this.user._id, 'delete'),
                })),
            };
        }

        async teams(domainId: string, q: string, page: number) {
            const pattern = searchPattern(q);
            const filter: Record<string, unknown> = { members: { $exists: true } };
            if (pattern) filter.$or = [{ displayName: pattern }, { uname: pattern }];
            const vusers = raw('vuser');
            const total = await vusers.countDocuments(filter);
            const current = Math.max(1, Math.min(Math.max(1, Math.ceil(total / PAGE_SIZE)), page));
            const teams = await vusers.find(filter).sort({ _id: -1 }).skip((current - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray();
            const people = [...new Set<number>(teams.flatMap((team: { members?: number[]; invite?: number[] }) => [...team.members || [], ...team.invite || []]))];
            const [udocs, names, counts] = await Promise.all([
                people.length ? UserModel.coll.find({ _id: { $in: people } }).project<{ _id: number; uname: string }>({ _id: 1, uname: 1 }).toArray() : [],
                displayNames(domainId, people),
                teams.length ? raw('document.status').aggregate([
                    { $match: { docType: TYPE_CONTEST, uid: { $in: teams.map((team: { _id: number }) => team._id) } } },
                    { $group: { _id: '$uid', n: { $sum: 1 } } },
                ]).toArray() : [],
            ]);
            const unames = new Map<number, string>(udocs.map((udoc) => [udoc._id, udoc.uname]));
            const person = (uid: number) => ({ _id: uid, uname: unames.get(uid) ?? null, displayName: names.get(uid) || '' });
            const contests = new Map<number, number>(counts.map((row: { _id: number; n: number }) => [row._id, row.n]));
            return {
                total, page: current, pageSize: PAGE_SIZE,
                teams: teams.map((team: { _id: number; uname: string; displayName?: string; members?: number[]; invite?: number[]; regat?: Date }) => ({
                    _id: team._id, uname: team.uname, displayName: team.displayName || '', regat: team.regat,
                    members: (team.members || []).map(person), invite: (team.invite || []).map(person), contests: contests.get(team._id) || 0,
                })),
            };
        }
    }

    // ---------------------------------------------------------------- Judge machines

    const rules = new Map<number, JudgeRule>();
    const daemons = new Map<JudgeConnection, DaemonConfig>();

    function enforce(handler: JudgeConnection) {
        const uid = handler.user?._id;
        const daemon = daemons.get(handler);
        // Judges nobody has configured here keep Hydro's own query untouched.
        if (uid === undefined || !daemon || !rules.has(uid)) return;
        const { query, concurrency } = dispatchFor(rules.get(uid)!, daemon);
        handler.query = query;
        // Hydro starts the consumer with handler.concurrency; 0 keeps a paused judge idle.
        handler.concurrency = concurrency;
        handler.consumer?.setQuery(query);
        handler.consumer?.setConcurrency(concurrency);
    }

    async function loadRules() {
        const docs: JudgeRuleDoc[] = await rulesColl.find({}).toArray();
        rules.clear();
        for (const doc of docs) rules.set(doc._id, normalizeJudgeRule(doc, true));
        const alive = new Set(docs.map((doc) => doc._id));
        for (const handler of daemons.keys()) {
            const uid = handler.user?._id;
            // A judge account deleted elsewhere: end its connection.
            if (uid !== undefined && !alive.has(uid) && !await UserModel.coll.findOne({ _id: uid }, { projection: { _id: 1 } })) {
                handler.close?.(4000, 'Judge account deleted');
                continue;
            }
            enforce(handler);
        }
    }
    const reload = () => { loadRules().catch(() => null); };
    reload();
    ctx.on('xcpcio/judge-rules', reload);
    const refresher = setInterval(reload, RULES_REFRESH_MS);
    refresher.unref?.();
    ctx.effect(() => () => clearInterval(refresher));

    ctx.on('connection/active', (handler: JudgeConnection) => {
        if (handler?.category !== '#judge' && handler?.constructor?.name !== 'JudgeConnectionHandler') return;
        if (typeof handler.message !== 'function') return;
        daemons.set(handler, emptyDaemonConfig());
        const message = handler.message.bind(handler);
        handler.message = async (msg: Record<string, unknown>) => {
            if (msg?.key === 'config') daemons.set(handler, readDaemonConfig(daemons.get(handler) ?? emptyDaemonConfig(), msg));
            // Before `start`, so Hydro creates the consumer with the administrator's limits.
            if (msg?.key === 'start' || msg?.key === 'config') enforce(handler);
            const result = await message(msg);
            if (msg?.key === 'start' || msg?.key === 'config') enforce(handler);
            return result;
        };
    });
    ctx.on('connection/close', (handler: JudgeConnection) => { daemons.delete(handler); });

    async function judgeAccounts() {
        return UserModel.coll.find({ _id: { $gte: 2 }, priv: { $bitsAllSet: PRIV_JUDGE, $ne: -1 } })
            .project({ _id: 1, uname: 1, mail: 1, priv: 1, regat: 1, loginat: 1 }).sort({ _id: 1 }).toArray();
    }

    function serverUrl(origin: unknown) {
        const configured = SystemModel.get('server.url');
        if (typeof configured === 'string' && /^https?:\/\//.test(configured) && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(configured)) return configured;
        if (typeof origin === 'string' && /^https?:\/\/[^\s/]+$/.test(origin)) return `${origin}/`;
        return typeof configured === 'string' && configured ? configured : '/';
    }

    async function issueConfig(uid: number, uname: string, origin: unknown) {
        const password = judgePassword();
        await UserModel.setPassword(uid, password);
        return judgeConfig({ serverUrl: serverUrl(origin), uname, password });
    }

    class JudgesHandler extends ManageHandler {
        async get() {
            this.response.template = 'xcpcio_manage_judges.html';
            this.response.body = {
                codeBase,
                runtimeJson: toScriptJson({ timeZone: timeZone(),
                    base: this.request.path, dataUrl: `${this.request.path}/data`, scopes: judgeScopes,
                    langs: Object.entries(SettingModel.langs || {}).filter(([, lang]) => !(lang as { remote?: unknown }).remote && !(lang as { hidden?: boolean }).hidden)
                        .map(([key, lang]) => [key, (lang as { display?: string }).display || key]),
                }),
            };
        }

        @param('payload', Types.String)
        async postCreate(_domainId: string, rawPayload: string) {
            const { uname: input, note, origin } = this.payload(rawPayload);
            const uname = checkJudgeName(input);
            if (await UserModel.coll.findOne({ unameLower: uname.toLowerCase() })) throw new ManageError(`账号 ${uname} 已存在`);
            const mail = `${uname.toLowerCase()}@judge.hydro.local`;
            if (await UserModel.coll.findOne({ mailLower: mail })) throw new ManageError(`邮箱 ${mail} 已被使用`);
            const password = judgePassword();
            const uid = await UserModel.create(mail, uname, password);
            await UserModel.setJudge(uid);
            const rule = normalizeJudgeRule({ ...defaultJudgeRule(), note });
            await rulesColl.updateOne({ _id: uid }, { $set: { ...rule, updatedAt: new Date(), updatedBy: this.user._id } }, { upsert: true });
            broadcast('xcpcio/judge-rules');
            this.response.body = { uid, uname, config: judgeConfig({ serverUrl: serverUrl(origin), uname, password }) };
        }

        /** Every copy issues a new password, so an earlier copy of the config stops working. */
        @param('payload', Types.String)
        async postCopy(_domainId: string, rawPayload: string) {
            const { uid, origin } = this.payload(rawPayload);
            const udoc = await UserModel.coll.findOne({ _id: Number(uid) });
            if (!udoc || udoc.priv === -1 || !(udoc.priv & PRIV_JUDGE)) throw new ManageError('评测机账号不存在', 404);
            this.response.body = { uname: udoc.uname, config: await issueConfig(udoc._id, udoc.uname, origin) };
        }

        @param('payload', Types.String)
        async postRule(_domainId: string, rawPayload: string) {
            const { uid, rule: input } = this.payload(rawPayload);
            const udoc = await UserModel.coll.findOne({ _id: Number(uid) });
            if (!udoc || udoc.priv === -1 || !(udoc.priv & PRIV_JUDGE)) throw new ManageError('评测机账号不存在', 404);
            const rule = normalizeJudgeRule(input, rules.get(udoc._id)?.scope === 'rejudge');
            await rulesColl.updateOne({ _id: udoc._id }, { $set: { ...rule, updatedAt: new Date(), updatedBy: this.user._id } }, { upsert: true });
            rules.set(udoc._id, rule);
            for (const handler of daemons.keys()) if (handler.user?._id === udoc._id) enforce(handler);
            broadcast('xcpcio/judge-rules');
            this.response.body = { rule };
        }

        @param('payload', Types.String)
        async postDelete(_domainId: string, rawPayload: string) {
            const { uids: input, password } = this.payload(rawPayload);
            const uids = uidList(input, '评测机');
            if (!uids.length) throw new ManageError('请选择要删除的评测机');
            await this.verifyAdmin(password);
            const udocs = await UserModel.coll.find({ _id: { $in: uids } }).toArray();
            const deleted: number[] = [];
            const skipped: string[] = [];
            for (const udoc of udocs) {
                if (udoc.priv === -1 || !(udoc.priv & PRIV_JUDGE)) { skipped.push(`${udoc.uname} 不是评测机账号`); continue; }
                const reason = protectedReason(udoc, this.user._id, 'delete');
                if (reason) { skipped.push(reason); continue; }
                await deleteAccount(udoc, false);
                deleted.push(udoc._id);
            }
            for (const handler of daemons.keys()) if (handler.user && deleted.includes(handler.user._id)) handler.close?.(4000, 'Judge account deleted');
            if (deleted.length) broadcast('xcpcio/judge-rules');
            this.response.body = { deleted, skipped };
        }
    }

    class JudgesDataHandler extends ManageHandler {
        notUsage = true;

        async get() {
            const now = Date.now();
            const [accounts, ruleDocs, machines, queued] = await Promise.all([
                judgeAccounts(),
                rulesColl.find({}).toArray() as Promise<JudgeRuleDoc[]>,
                dependencies.machines(now),
                TaskModel.count({ type: 'judge' }),
            ]);
            const ruleOf = new Map(ruleDocs.map((doc) => [doc._id, normalizeJudgeRule(doc, true)]));
            const health = judgeHealth(now, machines, queued);
            this.response.body = {
                queued, health,
                judges: accounts.map((udoc) => ({
                    _id: udoc._id, uname: udoc.uname, regat: udoc.regat, loginat: udoc.loginat,
                    rule: ruleOf.get(udoc._id) ?? defaultJudgeRule(),
                    connections: health.machines.filter((machine) => machine.kind === 'remote' && machine.online && machine.account === udoc.uname)
                        .map((machine) => ({ ip: machine.ip, concurrency: machine.concurrency, active: machine.activeCount, name: machine.name })),
                })),
            };
        }
    }

    ctx.Route('manage_xcpcio_onsite', '/manage/xcpcio-onsite', OnsiteHandler);
    ctx.Route('manage_xcpcio_onsite_data', '/manage/xcpcio-onsite/data', OnsiteDataHandler);
    ctx.injectUI('ControlPanel', 'manage_xcpcio_onsite', { after: 'manage_xcpcio_users' }, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_xcpcio_onsite: 'Onsite 账号管理' });
    ctx.i18n.load('en', { manage_xcpcio_onsite: 'Onsite accounts' });
    ctx.Route('xcpcio_school_logo', '/xcpcio-school-logos/:file', SchoolLogoHandler);
    ctx.Route('manage_xcpcio_logos', '/manage/xcpcio-logos', LogosHandler);
    ctx.Route('manage_xcpcio_logos_data', '/manage/xcpcio-logos/data', LogoListHandler);
    ctx.injectUI('ControlPanel', 'manage_xcpcio_logos', {}, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_xcpcio_logos: '校徽管理' });
    ctx.i18n.load('en', { manage_xcpcio_logos: 'School logos' });
    ctx.Route('manage_xcpcio_users', '/manage/xcpcio-users', UsersHandler);
    ctx.Route('manage_xcpcio_users_data', '/manage/xcpcio-users/data', UsersDataHandler);
    ctx.Route('manage_xcpcio_judges', '/manage/xcpcio-judges', JudgesHandler);
    ctx.Route('manage_xcpcio_judges_data', '/manage/xcpcio-judges/data', JudgesDataHandler);
    // User configuration directly below Hydro's "Import User"; the others at the end of the menu.
    ctx.injectUI('ControlPanel', 'manage_xcpcio_users', { before: 'manage_user_priv' }, PRIV.PRIV_EDIT_SYSTEM);
    ctx.injectUI('ControlPanel', 'manage_xcpcio_judges', {}, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_xcpcio_users: '用户、队伍与座位', manage_xcpcio_judges: '评测机与调度' });
    ctx.i18n.load('en', { manage_xcpcio_users: 'User Configuration', manage_xcpcio_judges: 'Judge Control' });
}
