import { applyCCContestVersion } from './cc-contest-version';
import { ccActivity } from './cc-activity';
import { ccReceipts } from './cc-receipts';
import { enabled } from './contest-features';
import * as Hydro from 'hydrooj';
import {
    ContestModel, DocumentModel, Handler, ObjectId, PERM, PRIV, ProblemModel, RecordModel, SettingModel, SystemModel, UserModel,
    type Context, type Tdoc,
} from 'hydrooj';
import type { ProblemSubmitHandler } from 'hydrooj/src/handler/problem';
import { contestClock, entryOf, entryStage, objectIdPattern, submissionKey } from './contest-entry';
import { isPointsRule, siteVenueKey, SiteError, supportedRule, type SiteEntry } from './contest-sites';
import { readSitePlan, siteEntry, siteScope } from './site-store';
import { mayForwardSiteSubmission } from './site-transfer';
import { awaitingSection, ccBinding, ccLocation, hasCC, sameCCBinding, type CCBinding } from './cc-site';
import { ccVerdict } from './cc-points';
import { pointsTable } from './points';
import { ccPath, ccStatus, guardContestEntries, limitCCConnection, lockEntry } from './cc-guard';
import { desktopCode, desktopSecret, desktopId, requestTime, isSecret } from './desktop-access';
import { type JuryState, heldProblems } from './jury';
import { normalizeIp } from './onsite';
import { resolverCodeBase } from './resolver-data';
import { alphabeticId, describeLanguage, labelOf, parseSubmit, problemByLabel, statusOf, SubmitError } from './submit';
import { currentMachine, type applyVenue } from './venue-routes';
import { autoAccount, loginPolicy } from './workstations';
import { loginVenue } from './agent-session';
import { canPretest, ccPages, textLanguages } from './cc-pages';
import { makeCCVersionSource } from './cc-version';
import { attachment, ccServices, ccStatement } from './cc-services';
import type { CCCamera } from './cc-camera';
import pkg from '../package.json';

export interface CheckResult { at: number; latency: number; replies: number; tools: string[]; missing: string[] }
export interface Review { at: number; by: number; text: string; done: boolean }
interface Grant extends CCBinding {
    client?: string; build?: string; help?: number; gaps?: { from: number; to?: number; issue: string }[];
    ref?: string; check?: CheckResult; trial?: string; trialResult?: string; testPrint?: number; replacement?: number;
    pretest?: { rid: string; pid: number };
    signal?: string; changed?: number; review?: Review;
    media?: string; gap?: { from: number; to?: number; issue: string };
    _id: string; domain: string; tid: string; ip: string; version: number; expires: Date;
    boardTicket?: string; boardUntil?: Date;
    clockEcho?: string; lastSeen?: Date; code?: string; uid?: number; team?: number; machine?: number; venue?: number; automatic?: boolean;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.grants': Grant }
}
const reject = (message = '本机授权已失效，请重新连接并确认队伍'): never => { throw new SubmitError(message, 403); };
const stale = () => new SubmitError('机位已变化，请刷新后重新确认', 409);
const clientActions = new Set([
    'connect', 'status', 'enter', 'exit', 'urgent', 'help', 'ping', 'check', 'trialConfig', 'trial', 'trialResult', 'trialPrint',
    'capture', 'closeCapture', 'board', 'page', 'ask', 'messages', 'read', 'print', 'printStatus',
    'receipt', 'history', 'source', 'problem', 'file', 'pretestResult', 'submit', 'pretest',
]);

export function applyContestCenter(ctx: Context, bind: ReturnType<typeof applyVenue>['bind'], loadJury: (t: Tdoc) => Promise<JuryState | null>,
    scoreboard: (h: Handler, t: Tdoc, json: boolean) => Promise<void>, camera?: CCCamera) {
    const services = ccServices(ctx);
    const page = ccPages(ctx, loadJury);
    guardContestEntries(ctx);
    ctx.on('handler/after/ContestDetail', async (h: Handler) => {
        const t: Tdoc | undefined = h.response.body?.tdoc;
        if (!t || !supportedRule(t.rule) || ContestModel.isDone(t) || !h.UiContext) return;
        const team = (h as Handler & { team?: number }).team ?? h.user._id;
        const site = await siteEntry(ctx, t, team);
        if (site !== null && (site?.entry ?? entryOf(t)).mode === 'cc') h.UiContext.hcbContestCenter = ccPath(t);
    });
    const grants = ctx.db.collection('hcb.cc.grants');
    const note = ccActivity(ctx);
    // Once a binding is revoked, a camera cleanup failure must not strand the
    // team between machines. The channel also checks the active grant itself.
    const retireMedia = async (id: string, endedAt?: number) => {
        try { await camera?.close(id, undefined, endedAt); }
        catch (error) { console.warn('[HCB CC] 关闭旧采集通道失败', (error as Error)?.name); }
    };
    const receiptStore = ccReceipts(ctx);
    const { receipts } = receiptStore;
    let submit: ProblemSubmitHandler;
    ctx.withHandlerClass('ProblemSubmit', cls => { submit = cls.prototype as ProblemSubmitHandler; });
    ctx.on('app/started', async () => {
        await Promise.all([
            grants.createIndex({ ref: 1 }, { sparse: true }),
            grants.createIndex({ domain: 1, tid: 1, version: 1, lastSeen: -1 }),
            grants.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            grants.createIndex({ domain: 1, tid: 1, code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } }),
            grants.createIndex({ boardTicket: 1 }, { sparse: true }),
            receipts.createIndex({ domain: 1, tid: 1, team: 1, created: -1 }),
        ]);
    });
    async function clear(domain: string, tid?: string) {
        const filter = tid ? { domain, tid } : { domain };
        await Promise.all([grants.deleteMany(filter), receipts.deleteMany(filter)]);
    }
    ctx.on('contest/del', (domain, id) => clear(domain, String(id)));
    ctx.on('domain/delete', domain => clear(domain));

    async function contestant(h: Handler, t: Tdoc, uid: number, automatic: boolean, withSeat = false) {
        const actor = await UserModel.getById(t.domainId, uid);
        if (!actor || !actor.hasPriv(PRIV.PRIV_USER_PROFILE) || actor.role === 'root' || actor.own(t)
            || actor.hasPerm(PERM.PERM_EDIT_CONTEST) || actor.hasPriv(PRIV.PRIV_EDIT_SYSTEM))
            return reject('请使用本场选手账号，管理账号不能代为答题');
        h.user = await actor.private();
        if (!actor.hasPriv(PRIV.PRIV_VIEW_ALL_DOMAIN)) h.checkPerm(PERM.PERM_VIEW);
        h.checkPerm(PERM.PERM_VIEW_CONTEST);
        if (t.assign?.length && !actor.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)) {
            const groups = await UserModel.listGroup(t.domainId, uid);
            if (!groups.some(g => t.assign?.includes(g.name))) return reject('本账号不在参赛范围内');
        }
        const team = (t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, uid)) || uid;
        const ip = normalizeIp(h.request.ip);
        const [status, plan] = await Promise.all([ccStatus(t, team), readSitePlan(ctx, t, team)]);
        if (!status?.attend || (team !== uid && !status.members?.includes(uid)))
            return reject('请先在 Hydro 报名参加这场比赛');
        const site = await siteEntry(ctx, t, team, plan);
        if (site === null) return reject(awaitingSection());
        const entry = site?.entry ?? entryOf(t);
        if (entry.mode !== 'cc') return reject('请使用浏览器打开比赛，你所在的分区使用网页参赛');
        const key = siteVenueKey(t.domainId, String(t.docId), site?.siteId);
        if (site) {
            // A managed CC room uses the verified team, even if its Web
            // neighbours use IP login or a teammate registered the desk.
            if (automatic) return reject('本场已启用分区，请用自己的 Hydro 账号重新授权');
            const scope = await siteScope(ctx, t, actor, plan);
            if (scope.contest || scope.siteIds.length) return reject('管理账号不能代为答题，请使用本场选手账号');
            const venue = site.kind === 'online' ? null : await ctx.db.collection('hcb.venues').findOne({ _id: key }, {
                projection: { revision: 1, ...(withSeat ? { seats: { $elemMatch: { team, siteVersion: site.entry.revision } } } : {}) },
            });
            const seat = withSeat ? ccLocation(site, venue?.seats?.[0]) : undefined;
            return { status, team, venue: venue?.revision ?? 0, seat, site, entry };
        }
        const venue = await loginVenue(ctx, key, ip, uid, withSeat);
        if (automatic || (venue && loginPolicy(venue, ip, uid) === 'ip')) {
            if (!venue || autoAccount(venue, ip, 0) !== uid) return reject('当前 IP 与机位不匹配，请联系管理员核对');
        }
        const seat = withSeat ? ccLocation(undefined, venue?.seats.find(row => row.uid === uid)) : undefined;
        return { status, team, venue: venue?.revision ?? 0, seat, site, entry };
    }

    const latest = makeCCVersionSource();
    class CCVersion extends Handler {
        noCheckPermView = true;
        notUsage = true;
        async get() {
            this.response.type = 'application/json';
            this.response.addHeader('Cache-Control', 'no-store');
            try {
                this.response.body = await latest(String(this.request.params.channel));
            } catch {
                this.response.status = 503;
                this.response.body = { error: '暂时无法核验 HCB CC 最新版' };
            }
        }
    }
    ctx.Route('hcb_cc_version', '/hcb-cc/version/:channel', CCVersion);
    applyCCContestVersion(ctx, latest);

    // Browser authorization confirms identity only. It never takes the active machine.
    class Approval extends Handler {
        notUsage = true;
        contest!: Tdoc;
        site?: SiteEntry;
        async onerror(error: Parameters<Handler['onerror']>[0] | SubmitError) {
            if (error instanceof SubmitError || error instanceof SiteError) return super.onerror(new Hydro.ForbiddenError(error.message));
            return super.onerror(error);
        }
        async prepare() {
            await this.limitRate('hcb_cc_approval', 60, 40, '{{ip}}@{{user}}');
            this.response.addHeader('Cache-Control', 'private, no-store');
            const tid = String(this.request.params.tid);
            if (!objectIdPattern.test(tid)) return reject('比赛地址无效');
            this.contest = await ContestModel.get(this.domain._id, new ObjectId(tid));
            if (!this.contest || !supportedRule(this.contest.rule)) return reject('比赛地址无效');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (this.session.ipLoggedIn || this.session.sudoUid) return reject('请使用自己的 Hydro 账号登录');
            const t = this.contest, uid = this.user._id;
            const team = (t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, uid)) || uid;
            const site = await siteEntry(ctx, t, team);
            if (site === null) return reject((await ccStatus(t, team))?.attend ? awaitingSection() : '请先在 Hydro 报名参加这场比赛');
            if ((site?.entry ?? entryOf(t)).mode !== 'cc') return reject('请使用浏览器打开比赛，你所在的分区使用网页参赛');
            this.site = site;
        }
        page(done = false) {
            this.response.template = 'hcb_cc.html';
            const nonce = desktopSecret();
            this.session.hcbCCNonce = desktopId(nonce);
            const contest = ccPath(this.contest).slice(0, -3);
            const origin = new URL(this.context.protocol + '://' + this.request.host).origin;
            this.response.body = { title: this.contest.title, account: this.user.uname, done, nonce, embedded: this.request.query.embedded === '1',
                location: ccLocation(this.site),
                codeBase: resolverCodeBase(pkg.version), contest, address: origin + contest };
        }
        async get() { this.page(); }
        async post() {
            const { code, nonce } = this.request.body;
            if (!isSecret(nonce) || desktopId(nonce) !== this.session.hcbCCNonce || typeof code !== 'string' || !/^\d{8}$/.test(code))
                return reject('请刷新页面，核对本机八位授权码');
            delete this.session.hcbCCNonce;
            await this.limitRate('hcb_cc_authorize', 60, 8, '{{user}}');
            const t = this.contest, uid = this.user._id;
            const { team, venue, site } = await contestant(this, t, uid, false);
            const result = await grants.updateOne({ domain: t.domainId, tid: String(t.docId), version: entryOf(t).revision,
                code, ip: normalizeIp(this.request.ip), expires: { $gt: new Date() }, uid: { $exists: false } },
            { $unset: { code: '' }, $set: { uid, team, venue, ...ccBinding(site), expires: new Date(Date.now() + requestTime) } });
            if (!result.matchedCount) return reject('授权码无效、已过期或不在同一网络');
            this.page(true);
        }
    }

    class ContestClient extends Handler {
        // A lab may have hundreds of PCs behind a single address. Rate-limit authenticated
        // requests by grant, and invalid credentials separately by IP.
        notUsage = true;
        noCheckPermView = true;
        async post() {
            this.response.type = 'application/json';
            this.response.addHeader('Cache-Control', 'private, no-store');
            const headers = this.request.headers;
            const body = this.request.body;
            if (headers.cookie || headers.authorization || headers.origin || headers['x-hcb-agent'] || headers['x-hcb-desktop']
                || headers['content-type']?.split(';')[0] !== 'application/json' || !body || typeof body !== 'object'
                || Array.isArray(body) || 'operation' in body || Object.keys(this.request.files || {}).length) return reject('请从 HCB CC 连接比赛');
            const domain = this.domain._id, tid = String(this.request.params.tid), action = this.request.params.action;
            if (!clientActions.has(action)) throw new SubmitError('没有此操作', 404);
            if (body.origin === 'cli') return reject('请在 HCB CC 页面操作');
            const ip = normalizeIp(this.request.ip);
            if (action !== 'connect' && !isSecret(headers['x-hcb-cc'])) {
                await this.limitRate('hcb_cc_unknown', 60, 120);
                return reject();
            }
            if (!objectIdPattern.test(tid)) return reject('比赛地址无效');
            const t = await ContestModel.get(domain, new ObjectId(tid));
            if (!t || !supportedRule(t.rule)) return reject('找不到本场比赛，请核对地址');
            const scope = { domain, tid, ip, version: entryOf(t).revision };
            if (action === 'connect') {
                if (ContestModel.isDone(t)) return reject('比赛已结束');
                const plan = await readSitePlan(ctx, t, 0);
                if (!hasCC(t, plan)) return reject('本场使用网页参赛，请打开比赛网页');
                const { client, build, protocol } = body;
                // Compatibility follows the wire protocol. Release policy belongs to the client.
                if (protocol !== 2 || typeof client !== 'string' || client.length > 64
                    || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(client)
                    || typeof build !== 'string' || !/^\d{1,8}\.[0-9a-f]{12}$/.test(build))
                    return reject('客户端协议或构建信息不兼容，请联系比赛工作人员');
                await limitCCConnection(this, 'hcb_cc_connect');
                const proof = desktopSecret();
                // The same private address can occur at several sites. Before
                // approval a CC installation has no trusted site identity.
                const venue = !plan && !body.manual && await loginVenue(ctx, siteVenueKey(domain, tid), ip);
                const uid = venue && autoAccount(venue, ip, 0);
                const initial: Grant = { client, build, _id: desktopId(proof), ref: desktopSecret().slice(0, 24), ...scope, expires: new Date(Date.now() + requestTime) };
                if (uid) {
                    const identity = await contestant(this, t, uid, true);
                    Object.assign(initial, { uid, team: identity.team, venue: identity.venue, ...ccBinding(identity.site), automatic: true });
                } else initial.code = desktopCode();
                await grants.insertOne(initial);
                this.response.body = { protocol: 2, plugin: pkg.version, proof, code: initial.code, expires: +initial.expires };
                return;
            }
            const proof = headers['x-hcb-cc'];
            if (!isSecret(proof)) return reject();
            const _id = desktopId(proof);
            const grant = await grants.findOne({ _id, ...scope, expires: { $gt: new Date() } });
            if (!grant) {
                await this.limitRate('hcb_cc_unknown', 60, 120);
                return reject();
            }
            await this.limitRate('hcb_cc_requests', 10, 90, _id);
            if (action === 'exit') {
                const exited = await grants.deleteOne({ _id });
                if (exited.deletedCount && grant.machine && grant.team) await note(t, grant.team, 'exit');
                await retireMedia(_id);
                const key = siteVenueKey(domain, tid, grant.siteId);
                await ctx.db.collection('hcb.machines').updateOne({ key, device: _id }, { $inc: { revision: 1 }, $set: { device: '', updatedAt: new Date() } });
                this.response.body = { exited: true };
                return;
            }
            if (!grant.uid || !grant.team) {
                if (action !== 'status') return reject('请先在 HCB CC 内确认授权');
                this.response.body = { stage: 'pending', expires: +grant.expires };
                return;
            }
            const [{ status, team, venue, seat, site, entry }, current] = await Promise.all([
                contestant(this, t, grant.uid, !!grant.automatic, action === 'status' || action === 'enter'),
                currentMachine(ctx, t, grant.team),
            ]);
            if (grant.team !== team || !sameCCBinding(site, grant)) return reject('分区或队伍已调整，请重新连接并核对入场信息');
            const clock = entryStage(t.beginAt, t.endAt, status, t.duration);
            if (grant.machine && (current?.device !== _id || current.revision !== grant.machine || current.uid !== grant.uid)) return reject();
            if (!grant.machine && venue !== grant.venue) return reject('机位表已调整，请重新核对身份');
            if (action === 'urgent') {
                if (!grant.machine || clock.stage === 'ended' || !enabled(t, 'presence')) return reject('本场未启用机位求助，请联系裁判');
                await this.limitRate('hcb_cc_help', 60, 3, _id);
                const now = Date.now();
                await grants.updateOne({ _id, machine: grant.machine }, { $set: { help: now, lastSeen: new Date(now) } });
                await note(t, team, 'help');
                this.response.body = { at: now };
                return;
            }
            if (['ping', 'check', 'trialConfig', 'trial', 'trialResult', 'trialPrint'].includes(action)) {
                if (clock.stage === 'ended' || (grant.machine && clock.stage !== 'waiting') || (clock.stage !== 'waiting' && (action === 'trial' || action === 'trialConfig'))) return reject('自测只在确认入场前及候考时可用');
                await this.limitRate('hcb_cc_probes', 60, 32, _id);
                const at = Date.now();
                const save = async (values: Partial<Grant>) => grants.updateOne({ _id }, { $set: {
                    ...values, lastSeen: new Date(), ...(!grant.machine ? { expires: new Date(Math.min(at + 600000, +t.endAt)) } : {}),
                } });
                if (action === 'ping') this.response.body = { now: at };
                if (action === 'check') {
                    const list = (raw: unknown) => Array.isArray(raw) ? [...new Set(raw.filter(v =>
                        typeof v === 'string' && /^[a-z0-9+#.-]{1,24}$/i.test(v)))].slice(0, 32) as string[] : [];
                    if (!Number.isInteger(body.latency) || body.latency < 0 || body.latency > 120000 ||
                        !Number.isInteger(body.replies) || body.replies < 1 || body.replies > 3) throw new SubmitError('网络检测数据无效');
                    const check = { at, latency: body.latency, replies: body.replies, tools: list(body.tools), missing: list(body.missing) };
                    await save({ check });
                    this.response.body = { check };
                }
                if (action === 'trialPrint') {
                    if (!services.printEnabled(t, site)) return reject('本分区未启用打印');
                    // A staff acknowledgement of a test ticket never reaches a physical queue.
                    await save({ testPrint: at });
                    this.response.body = { queued: true, at };
                }
                if (action === 'trialResult') {
                    if (!grant.trial) return reject('请先提交自测');
                    const row = await RecordModel.coll.findOne({ _id: new ObjectId(grant.trial), domainId: domain,
                        uid: grant.uid, contest: RecordModel.RECORD_PRETEST }, { projection: { status: 1 } });
                    if (!row) throw new SubmitError('自测记录不存在', 404);
                    const result = statusOf(row.status, true);
                    await save({ trialResult: result.text });
                    this.response.body = result;
                }
                if (action === 'trial' || action === 'trialConfig') {
                    if (!entry.warmup || t.pids.includes(entry.warmup) || !submit) return reject('本场未配置独立的公开自测题');
                    this.checkPerm(PERM.PERM_VIEW_PROBLEM);
                    this.checkPerm(PERM.PERM_SUBMIT_PROBLEM);
                    const h = this as unknown as ProblemSubmitHandler;
                    await submit._prepare.call(h, domain, entry.warmup);
                    await submit.prepare.call(h, domain);
                    await submit.get.call(h);
                    if (h.pdoc.hidden || h.pdoc.reference || h.pdoc.docId !== entry.warmup || typeof h.pdoc.config !== 'object' ||
                        h.pdoc.config?.type !== 'default') return reject('请联系管理员核对公开自测题');
                    const allowed = textLanguages(h);
                    if (action === 'trialConfig') {
                        delete this.response.template;
                        this.response.body = { languages: allowed.map(k => describeLanguage(k, SettingModel.langs[k])) };
                        return;
                    }
                    await this.limitRate('hcb_cc_trial', 60, 4, domain + ':' + grant.uid);
                    if (!allowed.includes(body.lang) || typeof body.code !== 'string'
                        || !body.code.trim() || body.code.length > 16384) return reject('请核对自测题和语言，代码上限 16384 字符');
                    await submit.post.call(h, domain, body.lang, body.code, true, ['2 3', '-4 8']);
                    const rid = String(this.response.body.rid);
                    delete this.response.template;
                    delete this.response.redirect;
                    if (!objectIdPattern.test(rid)) throw new SubmitError('自测未返回记录编号', 503);
                    await save({ trial: rid, trialResult: '等待评测' });
                    this.response.body = { rid };
                }
                return;
            }
            if (action === 'capture' || action === 'closeCapture') {
                if (!camera || clock.stage === 'ended' || (body.slot !== 'main' && body.slot !== 'rear')) return reject('此时无法共享画面');
                await grants.updateOne({ _id }, { $set: { lastSeen: new Date() } });
                if (action === 'capture') this.response.body = await camera.issue(t, _id, team, body.slot, !!grant.machine, body.policyId, site);
                else {
                    await camera.close(_id, body.slot);
                    this.response.body = { stopped: true };
                }
                return;
            }
            let joining = false;
            const allowEntryWithMissingMedia = clock.stage === 'running' || !!current?.revision;
            let mediaUnavailable = false;
            const inspectMedia = async (active: boolean) => {
                try {
                    const sharing = await camera?.inspect(t, _id, active, site);
                    mediaUnavailable = false;
                    return sharing;
                } catch {
                    // Leave the grant and the contestant's submissions alone. Only
                    // the preview may fail, never the checks of the team or seat.
                    mediaUnavailable = true;
                    return null;
                }
            };
            if ((action === 'status' || action === 'enter') && clock.stage === 'ended') await retireMedia(_id, clock.end);
            const detail = { helpEnabled: enabled(t, 'presence'), help: grant.help, plugin: pkg.version, retention: entry.retention, warmup: clock.stage === 'waiting' ? entry.warmup : undefined,
                trial: grant.trial, testPrint: grant.testPrint, review: grant.review, testPrintEnabled: services.printEnabled(t, site) };
            if (!grant.machine) {
                if (clock.stage === 'ended') return reject('比赛已结束，无法重新入场');
                if (action === 'status') {
                    const [sharing] = await Promise.all([
                        inspectMedia(false),
                        grants.updateOne({ _id }, { $set: { lastSeen: new Date() } }),
                    ]);
                    this.response.body = { ...clock, ...detail, stage: 'confirm', sharing, allowEntryWithMissingMedia, mediaUnavailable, returning: !!current?.revision, title: t.title, account: this.user.uname,
                        team: status.displayName || this.user.uname, editor: entry.editor,
                        seat,
                        revision: current?.revision ?? 0, takeover: !!current?.device };
                    return;
                }
                if (action !== 'enter' || clock.stage === 'ended') return reject('请先确认队伍，比赛结束后不能重新入场');
                try {
                    if (body.revision !== (current?.revision ?? 0) || (current?.device && body.takeover !== true)) throw stale();
                    const sharing = await inspectMedia(false);
                    if (!allowEntryWithMissingMedia && (mediaUnavailable || (sharing && (!sharing.ready || sharing.blocked))))
                        throw new SubmitError('请先完成本场要求的共享预览', 409);
                    joining = !!sharing?.ready;
                    await lockEntry(ctx, t, site ? team : undefined, site);
                    const active = await bind(this, t, team, body.revision, _id, site);
                    if (current?.device && current.device !== _id) await retireMedia(current.device);
                    const result = await grants.updateOne({ _id, machine: { $exists: false } }, {
                        $set: { lastSeen: new Date(), machine: active.revision, ...(current?.device ? { replacement: Date.now() } : {}), expires: new Date(+t.endAt + 3600000) },
                    });
                    if (!result.matchedCount) throw stale();
                    if (current?.device && current.device !== _id)
                        await grants.deleteOne({ _id: current.device, domain, tid, team, machine: current.revision });
                } catch (err) {
                    await note(t, team, 'failed');
                    throw err;
                }
                await note(t, team, current?.device ? 'replacement' : 'enter');
            }
            const running = clock.stage === 'running' && ContestModel.isOngoing(t, status);
            if (action === 'status' || action === 'enter') {
                const can = services.availability(this, t, running, site);
                const [inbox, summary, sharing] = await Promise.all([can.desk && clock.stage !== 'ended'
                    ? services.inbox(this, t, status, running, true) : undefined,
                clock.stage === 'ended' ? this.finish(t) : undefined,
                clock.stage !== 'ended' ? inspectMedia(true) : null]);
                const health = sharing?.health;
                const signal = mediaUnavailable ? '采集状态暂不可用' : !sharing ? '' : sharing.blocked ? '中转不可用' : joining ? '' : [
                    !sharing.screenOn ? '屏幕中断' : health?.screen === 'stalled' && '屏幕传输停滞',
                    sharing.webcam && (!sharing.webcamOn ? '摄像头中断' : health?.webcam === 'stalled' && '摄像头传输停滞'),
                    sharing.rear && sharing.rearState === 'offline' && '后置机位中断',
                    sharing.audio && sharing.webcamOn && !sharing.audioOn && '麦克风中断',
                    health?.recordIssue && '录像异常', health && health.backlog >= 30 && '录像积压超过 30 秒',
                ].filter(Boolean).join('、');
                const media = !sharing ? '' : [
                    health?.screen === 'sending' && '屏幕发送中',
                    health?.webcam === 'sending' && '摄像头发送中',
                    sharing.audioOn && '麦克风已开启',
                    health?.recording && !health.recordIssue && '录像中',
                    health?.ack && '最近一段回执 ' + health.ack.ms + ' ms · ' + health.ack.kbps + ' kbps',
                    health?.backlog && '录像待传 ' + health.backlog + ' 秒',
                ].filter(Boolean).join(' · ');
                // Compare the previous on-screen clock, never the response being sent.
                // This is diagnostic only and cannot grant access, extend time or mark a notice read.
                const clockEcho = action === 'status' && body.knownBegin === clock.begin && body.knownEnd === clock.end
                    ? contestClock(t) : '';
                const now = Date.now();
                const last = grant.lastSeen?.getTime() ?? 0;
                const returning = running && grant.machine && last && now - last > 45000;
                const renew = grant.machine && running && +grant.expires < +t.endAt + 3600000;
                const changed = (grant.signal || '') !== signal;
                const mediaChanged = changed || (grant.media || '') !== media;
                // Rapid refreshes share only the liveness write. Authorization, badges,
                // capture state and the active seat are still read on every request.
                if (mediaChanged || (grant.machine && (renew || now - last >= 4000 || clockEcho !== (grant.clockEcho || '')))) {
                    const gap = signal ? { from: grant.gap && !grant.gap.to ? grant.gap.from : now, issue: signal }
                        : grant.gap && !grant.gap.to ? { ...grant.gap, to: now } : grant.gap;
                    const update = await grants.updateOne({ _id, ...scope, signal: grant.signal ?? { $exists: false },
                        ...(returning ? { lastSeen: grant.lastSeen } : {}), expires: { $gt: new Date(now) } }, {
                        $max: { lastSeen: new Date(now), ...(renew ? { expires: new Date(+t.endAt + 3600000) } : {}) },
                        $set: { clockEcho, ...(mediaChanged ? { signal, media } : {}),
                            ...(changed ? { changed: now } : {}), ...(changed && gap ? { gap } : {}) },
                        ...(changed && grant.gap && !grant.gap.to && !signal && gap
                            ? { $push: { gaps: { $each: [gap], $slice: -24 } } } : {}) });
                    if (update.matchedCount && returning) await note(t, team, 'return', '心跳恢复', last);
                    if (update.matchedCount && changed && clock.stage !== 'ended') {
                        if (signal) await note(t, team, 'gap', signal);
                        else if (grant.gap && !grant.gap.to) await note(t, team, 'recovered', grant.gap.issue, grant.gap.from);
                    }
                }
                this.response.body = { ...clock, ...detail, title: t.title, account: this.user.uname, team: status.displayName || this.user.uname,
                    sharing, mediaUnavailable, mediaIssue: signal,
                    seat, can, summary, unread: inbox?.unread || 0,
                    notifications: inbox?.items.filter(m => m.unread && !m.delivered).slice(0, 10).map(m => ({
                        id: m.id, announcement: m.announcement, corrected: m.corrected, topic: m.topic,
                        text: (m.announcement ? m.text : m.replies.at(-1) || '').slice(0, 320),
                    })),
                    editor: entry.editor, problems: clock.stage === 'running' ? t.pids.map((_, i) => alphabeticId(i)) : [] };
                return;
            }
            if (action === 'board') {
                if (!services.availability(this, t, running, site).board) return reject('本场榜单暂未开放');
                const ticket = desktopSecret();
                const issued = await grants.updateOne({ _id, machine: grant.machine },
                    { $set: { boardTicket: desktopId(ticket), boardUntil: new Date(Date.now() + 30000) } });
                if (!issued.matchedCount) return reject();
                this.response.body = { ticket };
                return;
            }
            if (action === 'page') {
                const history = body.view === 'records' || body.view === 'record';
                if (history && !running && clock.stage !== 'ended') return reject('请等待比赛开赛');
                if (!history && clock.stage === 'ended') return reject('比赛已结束');
                if (body.view === 'messages' || body.view === 'print') {
                    const can = services.availability(this, t, running, site);
                    if (!running || !(body.view === 'print' ? can.print : can.desk)) return reject('本场暂未开放这项服务');
                }
                this.response.body = await page(this, t, running, site);
                return;
            }
            if (['ask', 'messages', 'read', 'print', 'printStatus'].includes(action)) {
                if (clock.stage === 'ended') return reject('比赛已结束');
                this.response.body = await services.service(this, t, status, action, running, site);
                return;
            }
            if (action === 'help') return reject('请从答疑与求助中选择技术问题');
            if (clock.stage === 'waiting') return reject('请等待比赛开赛');
            if (action === 'receipt') {
                const id = submissionKey(domain, tid, team, body.nonce, this.user._id);
                // Claim a missing nonce atomically at the deadline. An in-flight submit
                // must claim this same key BEFORE writing to Hydro. Never reject a pending write.
                const receipt = clock.stage === 'ended'
                    ? await receipts.findOneAndUpdate({ _id: id }, { $setOnInsert: {
                        domain, tid, team, created: new Date(), state: 'rejected', digest: '', reason: '已截止，未交成功，可联系裁判',
                    } }, { upsert: true, returnDocument: 'after', includeResultMetadata: false })
                    : await receipts.findOne({ _id: id });
                this.response.body = await receiptStore.lookup(receipt, ContestModel.canShowSelfRecord.call(this, t));
                return;
            }
            if (action === 'history' || action === 'source') {
                await this.history(t, action === 'source');
                return;
            }
            if (clock.stage !== 'running' || !ContestModel.isOngoing(t, status)) return reject('不在本队答题时间内');
            const problem = problemByLabel(t.pids, body.problem);
            if (!problem) throw new SubmitError('题号无效');
            if (!status.startAt) {
                await DocumentModel.collStatus.updateOne({ domainId: domain, docType: DocumentModel.TYPE_CONTEST,
                    docId: t.docId, uid: team, attend: 1, startAt: null }, { $set: { startAt: new Date() } });
            }
            if (action === 'problem' || action === 'file') {
                const p = await ProblemModel.get(domain, problem.pid);
                if (!p) return reject('题目不存在');
                const owner = p.reference ? await ProblemModel.get(p.reference.domainId, p.reference.pid) : p;
                if (!owner) return reject('原题不可用');
                const files = owner.additional_file || [];
                if (action === 'file') {
                    this.response.body = await attachment(owner.domainId, owner.docId, problem.label, files, body.name);
                    return;
                }
                const [languages, statements] = await Promise.all([this.prepareSubmit(t, problem.pid), ProblemModel.getStatements(p)]);
                const { content, html, translations, lang, books } = await ccStatement(
                    p, owner, problem.label, statements, body.language, this.user.viewLang || 'zh',
                );
                // Only embed local image attachments, never fetch external statement URLs from a contestant's machine.
                const pictures: { name: string; src: string }[] = [];
                let remaining = 3 << 20;
                for (const f of files) {
                    const ext = /\.(png|jpe?g|webp|gif)$/i.exec(f.name)?.[1];
                    if (!ext || !f.size || f.size > remaining || pictures.length >= 16 ||
                        (!content.includes('file://' + f.name) && !content.includes('file://' + encodeURIComponent(f.name)))) continue;
                    const pic = await attachment(owner.domainId, owner.docId, problem.label, files, f.name).catch(() => null);
                    if (!pic) continue;
                    remaining -= Math.ceil(pic.data.length * 0.75);
                    if (remaining < 0) break;
                    pictures.push({ name: f.name, src: 'data:image/' + ext.toLowerCase().replace(/^jpg$/, 'jpeg') + ';base64,' + pic.data });
                }
                this.response.body = { ...problem, title: p.title, translations, language: lang, html, pictures, books: [...books],
                    files: files.map(({ name, size }) => ({ name, size })),
                    content: content || (books.size ? '' : '这道题暂时没有可显示的题面，请联系裁判核对附件。'),
                    languages: languages.map(k => ({
                        ...describeLanguage(k, SettingModel.langs[k]),
                        ...(!canPretest(this as unknown as ProblemSubmitHandler, k) ? { pretest: false } : {}),
                    })) };
                return;
            }
            if (action === 'pretestResult') {
                const test = grant.pretest;
                if (!test || test.rid !== body.rid || test.pid !== problem.pid) return reject('请查询本机本题最近一次自测');
                // A Hydro pretest has a sentinel contest id. Never look up a regular submission by rid here.
                const row = await RecordModel.coll.findOne({
                    _id: new ObjectId(test.rid), uid: grant.uid, pid: test.pid, domainId: domain, contest: RecordModel.RECORD_PRETEST,
                }, { projection: { status: 1, time: 1, memory: 1, compilerTexts: 1, judgeTexts: 1, 'testCases.message': 1 } });
                if (!row) throw new SubmitError('自测记录已不可用，请重新自测', 404);
                const status = statusOf(row.status, true);
                // ui-default's scratchpad reads stdout from the first pretest case.
                const output = row.testCases?.[0]?.message;
                this.response.body = status.pending ? status : {
                    ...status, ms: row.time, memory: row.memory,
                    out: typeof output === 'string' ? output : '',
                    diagnostic: [...(row.compilerTexts || []), ...(row.judgeTexts || [])]
                        .filter(text => typeof text === 'string').join('\n').slice(0, 65536),
                };
                return;
            }
            if (action !== 'submit' && action !== 'pretest') throw new SubmitError('没有此操作', 404);
            await this.sendCode(t, team, _id, grant.machine!, problem.pid, action === 'pretest');
        }

        async finish(t: Tdoc) {
            // The final review follows the same visibility and embargo rules as history.
            if (!ContestModel.canShowSelfRecord.call(this, t)) return { withheld: true };
            const filter = { domainId: t.domainId, contest: t.docId, uid: this.user._id, pid: { $in: t.pids } };
            const [count, last, jury] = await Promise.all([
                RecordModel.coll.countDocuments(filter),
                RecordModel.coll.findOne(filter, { sort: { _id: -1 }, projection: { pid: 1, status: 1, score: 1 } }),
                loadJury(t),
            ]);
            if (!last) return { count };
            const time = +last._id.getTimestamp();
            const result = ccVerdict(t.rule, last, time < (heldProblems(jury, +t.beginAt).get(last.pid) ?? Infinity));
            return { count, rid: String(last._id), problem: labelOf(t.pids, last.pid), time,
                verdict: result.code === 'HIDDEN' ? '待公布' : result.text };
        }

        async history(t: Tdoc, source: boolean) {
            const body = this.request.body;
            const visible = ContestModel.canShowSelfRecord.call(this, t);
            if (ContestModel.isDone(t) && !visible) return reject('本场赛后提交记录暂未开放');
            const query = { contest: t.docId, uid: this.user._id, pid: { $in: t.pids } };
            if (source) {
                if (!visible) throw new SubmitError('本场暂未开放提交记录', 403);
                if (typeof body.rid !== 'string' || !objectIdPattern.test(body.rid)) throw new SubmitError('提交编号无效');
                const record = await RecordModel.getMulti(t.domainId, { ...query, _id: new ObjectId(body.rid) },
                    { projection: { pid: 1, code: 1, lang: 1 } }).next();
                if (!record || typeof record.code !== 'string' || !record.code)
                    throw new SubmitError('找不到本账号这次提交的代码', 404);
                this.response.body = { problem: labelOf(t.pids, record.pid), rid: body.rid, code: record.code,
                    lang: describeLanguage(record.lang, SettingModel.langs[record.lang]) };
                return;
            }
            if (body.before && (typeof body.before !== 'string' || !objectIdPattern.test(body.before))) throw new SubmitError('分页位置无效');
            const problem = body.problem && problemByLabel(t.pids, body.problem);
            if (body.problem && !problem) throw new SubmitError('请选择本场题目');
            const [holds, rows] = await Promise.all([
                loadJury(t).then(j => heldProblems(j, +t.beginAt)),
                RecordModel.getMulti(t.domainId, { ...query, ...(problem ? { pid: problem.pid } : {}),
                    ...(body.before ? { _id: { $lt: new ObjectId(body.before) } } : {}) },
                { projection: { pid: 1, lang: 1, status: 1, score: 1 } }).sort({ _id: -1 }).limit(31).toArray(),
            ]);
            const records = rows.slice(0, 30).map(r => {
                const time = +r._id.getTimestamp();
                return { rid: String(r._id), problem: labelOf(t.pids, r.pid), time, lang: r.lang, language: describeLanguage(r.lang, SettingModel.langs[r.lang]).display,
                    ...ccVerdict(t.rule, r, !!visible && time < (holds.get(r.pid) ?? Infinity)) };
            });
            this.response.body = { records, more: rows.length > 30 };
        }

        async prepareSubmit(t: Tdoc, pid: number) {
            const h = this as unknown as ProblemSubmitHandler;
            const domain = t.domainId;
            if (!submit) throw new SubmitError('Hydro 提交服务尚未就绪', 503);
            await submit.__prepare.call(h, domain, t.docId);
            await submit._prepare.call(h, domain, pid, t.docId);
            await submit.prepare.call(h, domain, t.docId);
            await submit.get.call(h);
            delete this.response.template;
            delete this.response.redirect;
            return textLanguages(h);
        }

        async sendCode(t: Tdoc, team: number, device: string, revision: number, pid: number, pretest: boolean) {
            this.checkPerm(PERM.PERM_SUBMIT_PROBLEM);
            const body = this.request.body;
            if (!['internal', 'paste'].includes(body.origin) || 'filename' in body || 'file' in body || 'files' in body)
                return reject('交题仅支持在线编写或粘贴的代码，不能上传文件');
            const input = parseSubmit(body, SystemModel.get('limit.codelength') || 128 * 1024);
            const domain = t.domainId, tid = String(t.docId);
            const h = this as unknown as ProblemSubmitHandler;
            if (!(await this.prepareSubmit(t, pid)).includes(input.lang)) return reject('请重新选择 Hydro 允许的语言');
            if ((h.team ?? this.user._id) !== team || !h.tsdoc?.attend || (typeof h.pdoc.config === 'object' &&
                ['objective', 'submit_answer'].includes(h.pdoc.config.type)) || SettingModel.langs[input.lang]?.isBinary)
                return reject('请核对本场参赛队伍与单文件题类型');
            const current = await currentMachine(ctx, t, team);
            if (current?.device !== device || current.revision !== revision) return reject();
            if (entryStage(t.beginAt, t.endAt, h.tsdoc, t.duration).stage !== 'running')
                return reject('已截止，请核对提交记录');
            if (pretest) {
                if (typeof body.input !== 'string' || Buffer.byteLength(body.input) > 1 << 20)
                    throw new SubmitError('自测仅支持一组不超过 1 MiB 的文本输入');
                if (!canPretest(h, input.lang)) throw new SubmitError('Hydro 不支持当前题目或语言自测');
                // Let Hydro apply language mappings, submission limits and its own pretest queue.
                await submit.post.call(h, domain, input.lang, input.code, true, [body.input], t.docId);
                const rid = String(this.response.body.rid);
                delete this.response.redirect;
                if (!objectIdPattern.test(rid)) throw new SubmitError('Hydro 自测未返回记录编号', 503);
                const saved = await grants.updateOne({ _id: device, machine: revision }, { $set: { pretest: { rid, pid } } });
                if (!saved.matchedCount) return reject();
                this.response.body = { rid };
                return;
            }
            const _id = submissionKey(domain, tid, team, body.nonce, this.user._id);
            const digest = desktopId(JSON.stringify([pid, input.lang, input.code]));
            try {
                await receipts.insertOne({ _id, domain, tid, team, digest, created: new Date(), state: 'pending' });
            } catch (err) {
                if ((err as { code?: number }).code !== 11000) throw err;
                const old = await receipts.findOne({ _id });
                if (old?.state === 'rejected' && !old.digest) {
                    this.response.body = { state: 'rejected', reason: old.reason };
                    return;
                }
                if (old?.digest !== digest) throw new SubmitError('提交编号已用于其他内容，请重新核对代码', 409);
                this.response.body = await receiptStore.lookup(old, ContestModel.canShowSelfRecord.call(this, t));
                return;
            }
            let reason = '';
            if (current.siteVersion != null) {
                try {
                    if (!await mayForwardSiteSubmission(ctx, t, team, current.siteVersion))
                        reason = '分区正在调整或已变更，本次未交题。请核对入场信息后重新提交';
                } catch (error) {
                    ctx.logger('hcb').warn('交题前核对分区失败', error);
                    reason = '暂时无法核对分区，本次未交题。请稍后重新提交';
                }
            }
            if (reason) {
                await receipts.updateOne({ _id, digest, state: 'pending', link: { $exists: false } },
                    { $set: { state: 'rejected', reason } });
                this.response.body = { state: 'rejected', reason };
                return;
            }
            try {
                await receiptStore.submit({ _id, domain, tid, digest, uid: this.user._id, pid },
                    () => submit.post.call(h, domain, input.lang, input.code, false, [], t.docId));
            } catch (err) {
                // A late handler error can follow a committed record. In particular,
                // the CC client would otherwise discard its nonce on a 4xx response.
                const bound = await receipts.findOne({ _id, digest, link: { $exists: true } });
                if (bound) {
                    delete this.response.redirect;
                    delete this.response.template;
                    this.response.body = await receiptStore.lookup(bound, ContestModel.canShowSelfRecord.call(this, t));
                    ctx.logger('hcb').warn('CC 提交处理异常，已按绑定记录复核收件，请检查评测队列和比赛日志', bound.link?.rid);
                    return;
                }
                const code = Number((err as { code?: number }).code);
                if (code >= 400 && code < 500) {
                    await receipts.updateOne({ _id, state: 'pending', link: { $exists: false } }, { $set: { state: 'rejected', reason: 'Hydro 拒绝本次提交，请检查语言和提交频率' } });
                }
                throw err;
            }
            const rid = this.response.body?.rid ? String(this.response.body.rid) : undefined;
            delete this.response.redirect;
            delete this.response.template;
            // A hidden verdict can also suppress rid. Do not guess from the last submission.
            const receivedAt = rid && objectIdPattern.test(rid) ? new ObjectId(rid).getTimestamp() : new Date();
            await receiptStore.confirm(_id, receivedAt, rid);
            this.response.body = { state: 'received', rid, receivedAt: +receivedAt };
        }

        async onerror(error: any) {
            delete this.response.redirect;
            delete this.response.template;
            if (error instanceof Hydro.OpcountExceededError) {
                this.response.type = 'application/json';
                this.response.status = 429;
                this.response.body = { error: '操作太频繁，请稍后再试。机房多人同时遇到时，请联系工作人员检查 Hydro 的限流设置。' };
                return;
            }
            const code = error instanceof SubmitError || error instanceof SiteError ? error.status : Number(error?.code);
            this.response.status = code >= 400 && code < 600 ? code : 500;
            this.response.type = 'application/json';
            this.response.body = { error: this.response.status >= 500 ? '服务器暂时无法确认，请核对提交记录'
                : error instanceof SubmitError || error instanceof SiteError ? error.message : error.msg?.() || '请核对参赛权限和输入' };
        }
    }
    // The isolated scoreboard carries no general Hydro login or CC proof. Its cookie only
    // references a read grant. Recheck the seat, competition clock and board policy on every poll.
    class Board extends Handler {
        notUsage = true;
        noCheckPermView = true;
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
        }
        async post() {
            const ticket = this.request.body?.ticket;
            if (!isSecret(ticket)) throw new Hydro.ForbiddenError('请从 HCB CC 打开榜单');
            const now = new Date();
            const g = await grants.findOneAndUpdate({
                boardTicket: desktopId(ticket), boardUntil: { $gt: now }, expires: { $gt: now },
                tid: this.request.params.tid, domain: this.domain._id, ip: normalizeIp(this.request.ip),
            }, { $unset: { boardTicket: '', boardUntil: '' } }, { returnDocument: 'before', includeResultMetadata: false });
            if (!g) throw new Hydro.ForbiddenError('榜单凭证已失效，请重新打开');
            await this.checkSeat(g);
            this.session.hcbCCBoard = g._id;
            this.response.body = { ok: true };
        }
        private async checkSeat(g: Grant) {
            const deny = () => { throw new Hydro.ForbiddenError('请在 HCB CC 中重新打开本场榜单'); };
            if (!g.uid || !g.team || !g.machine || !g.lastSeen || +g.lastSeen < Date.now() - 75000 || +g.expires <= Date.now()) return deny();
            const t = await ContestModel.get(g.domain, new ObjectId(g.tid));
            if (!t || !supportedRule(t.rule) || entryOf(t).revision !== g.version) return deny();
            const [machine, { status, team, site }] = await Promise.all([
                currentMachine(ctx, t, g.team),
                contestant(this, t, g.uid, !!g.automatic).catch(deny),
            ]);
            if (machine?.device !== g._id || machine.revision !== g.machine || machine.uid !== g.uid) return deny();
            const active = ContestModel.isOngoing(t, status) && entryStage(t.beginAt, t.endAt, status, t.duration).stage === 'running';
            if (team !== g.team || !sameCCBinding(site, g) || !services.availability(this, t, active, site).board) return deny();
            return t;
        }
        async get() {
            const tid = String(this.request.params.tid);
            if (this.request.query.connect === '1') {
                this.response.template = 'hcb_cc_board.html';
                this.response.body = {};
                return;
            }
            const deny = () => { throw new Hydro.ForbiddenError('请在 HCB CC 中重新打开本场榜单'); };
            if (!objectIdPattern.test(tid) || !isSecret(this.session.hcbCCBoard)) return deny();
            const g = await grants.findOne({ _id: this.session.hcbCCBoard, domain: this.domain._id, tid,
                ip: normalizeIp(this.request.ip), expires: { $gt: new Date() } });
            if (!g) return deny();
            const t = await this.checkSeat(g);
            if (isPointsRule(t.rule)) {
                const [current, rows, users] = await ContestModel.getScoreboard.call(this, t.domainId, t.docId, {
                    isExport: false, showDisplayName: false, lockAt: t.unlocked ? undefined : t.lockAt,
                });
                if (current.rule !== t.rule || !ContestModel.canShowScoreboard.call(this, current, false)) return deny();
                this.response.body = {
                    title: current.title, rule: current.rule, locked: ContestModel.isLocked(current),
                    ...pointsTable(rows, users, g.team!),
                };
                if (this.request.query.json !== 'true' && !this.request.json) this.response.template = 'hcb_cc_points.html';
                return;
            }
            await scoreboard(this, t, this.request.query.json === 'true');
        }
    }
    ctx.Route('hcb_cc_board', '/contest/:tid/cc-board', Board);
    ctx.Route('hcb_cc_auth', '/contest/:tid/cc', Approval);
    ctx.Route('hcb_cc_action', '/contest/:tid/cc/:action', ContestClient);
    ctx.i18n.load('zh', { hcb_cc_auth: '授权 HCB CC' });
}
