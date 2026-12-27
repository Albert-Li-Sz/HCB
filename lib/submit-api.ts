import { participantPrintEnabled } from './participant-print-access';
import { autoAccount, venueKey } from './workstations';
import { agentContestLoader, agentSession, loginVenue } from './agent-session';
import { enabled } from './contest-features';
import { currentEpoch, entryOf, sameEntry } from './contest-entry';
import { supportedRule, type SiteEntry } from './contest-sites';
import type { Context, ContestStatusDoc, Handler as HydroHandler, Tdoc } from 'hydrooj';
import type { ContestPrintHandler } from 'hydrooj/src/handler/contest';
import type { ProblemSubmitHandler } from 'hydrooj/src/handler/problem';
import { createCcsSourceLoader } from './ccs/source';
import { heldProblems, type JuryState } from './jury';
import { workerOrigin } from './reactions-connection';
import { IP_LOGIN, type IpLoginDoc, normalizeIp } from './onsite';
import { seatOf } from './print';
import { printReceipts } from './print-receipts';
import { alphabeticId, describeLanguage, labelOf, parseAgentPrint, parsePrintReceipt, parseSubmit, pickContest, problemByLabel, requireIpLogin, statusOf, SubmitError } from './submit';
import { submitDownload, submitDownloads } from './submit-download';
import { readSitePlan, siteEntry, siteScope } from './site-store';
import { resolverCodeBase } from './resolver-data';
import { loadPrintSeats } from './teams';
import pkg from '../package.json';

interface Entry { title: string; tid: string; tdoc: Tdoc; status: ContestStatusDoc; site?: SiteEntry }
const canPrint = ({ tdoc, site }: Entry) => participantPrintEnabled(tdoc, site);
const downloadPath = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}/submit-client`;

export function applySubmitApi(host: typeof import('hydrooj'), ctx: Context, loadJury: (tdoc: Tdoc) => Promise<JuryState | null>,
    onEntry?: (ctx: Context, tdoc: Tdoc, team?: number, site?: SiteEntry) => Promise<void>) {
    const { ContestModel, DocumentModel, Handler, NotFoundError, ObjectId, PERM, PRIV, ProblemModel, RecordModel, SettingModel, SystemModel, UserModel } = host;
    const loadAgentContest = agentContestLoader(host);
    const printingReceipts = printReceipts(ctx, host, 'hcb.agents.printReceipts');
    const scoped = new WeakMap<object, {tid:string; team:number; epoch?:number; siteId?:string; siteVersion?:number}>();
    async function participantContests(handler: HydroHandler, feature: 'submit' | 'print'): Promise<Entry[]> {
        const domain = handler.domain._id, uid = handler.user._id, now = new Date();
        const contests = await ContestModel.getMulti(domain, { beginAt: { $lte: now }, endAt: { $gt: now }, rule: { $ne: 'homework' } }).toArray();
        const statuses = await ContestModel.getMultiStatus(domain, { docId: { $in: contests.map(c => c.docId) }, $or: [{ uid }, { members: uid }] }).toArray();
        const groups = contests.some(c => c.assign?.length) ? (await UserModel.listGroup(domain, uid)).map(g => g.name) : [];
        const entries: Entry[] = [];
        for (const tdoc of contests) {
            if (!enabled(tdoc, feature)) continue;
            const binding = scoped.get(handler);
            if (binding && (binding.tid !== String(tdoc.docId) || !sameEntry(tdoc, binding))) continue;
            const enrolled = statuses.filter(s => String(s.docId) === String(tdoc.docId));
            const status = (tdoc.allowTeam && enrolled.find(s => s.members?.includes(uid))) || enrolled.find(s => s.uid === uid);
            if (!status?.attend || binding && binding.team !== status.uid ||
                status.startAt && status.startAt > now || !ContestModel.isOngoing(tdoc, status)) continue;
            const site = await siteEntry(ctx, tdoc, status.uid);
            // Command-line operations require the Agent credential issued for this
            // allocation. The legacy IP login never chooses a site on the user's behalf.
            if (site === null || site && (site.kind !== 'onsite' || site.policy !== 'agent'
                || binding?.siteId !== site.siteId || binding.siteVersion !== site.entry.revision)) continue;
            if (!site && (binding?.siteId || entryOf(tdoc).mode === 'cc')) continue;
            if (!binding) {
                // The old IP client cannot represent a device once the venue or an active seat exists.
                const key = domain + '/' + String(tdoc.docId);
                if (await ctx.db.collection('hcb.venues').findOne({ _id:key }, { projection: { _id: 1 } })) continue;
                if (await ctx.db.collection('hcb.machines').findOne({ _id:key + '/' + status.uid })) continue;
            }
            if (!ContestModel.RULES[tdoc.rule] || ContestModel.RULES[tdoc.rule].hidden) continue;
            if (tdoc.assign?.length && !handler.user.own(tdoc) && !handler.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)
                && !tdoc.assign.some(group => groups.includes(group))) continue;
            entries.push({ title: tdoc.title, tid: String(tdoc.docId), tdoc, status, site });
        }
        return entries;
    }

    const bindings = ctx.db.collection(IP_LOGIN as never);
    const { problemLanguages } = createCcsSourceLoader(host);
    let submission: ProblemSubmitHandler, printing: ContestPrintHandler;
    ctx.withHandlerClass('ProblemSubmit', cls => { submission = cls.prototype as ProblemSubmitHandler; });
    ctx.withHandlerClass('ContestPrint', cls => { printing = cls.prototype as ContestPrintHandler; });

    class SubmitApiHandler extends Handler {
        noCheckPermView = true;

        async prepare() {
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.type = 'application/json';
            const ip = normalizeIp(this.request.ip);
            const proof = this.request.headers['x-hcb-agent'];
            if (proof) {
                const auth = (await agentSession(ctx, proof, this.domain._id, ip, loadAgentContest))?.auth;
                if (!auth?.uid || !auth.team || this.request.headers.cookie || this.request.headers.authorization)
                    throw new SubmitError('授权已失效或机位已变更，请重新执行 submit login',403);
                const account = await UserModel.getById(this.domain._id,auth.uid);
                if (!account) throw new SubmitError('账号不可用',403);
                this.user = await account.private();
                scoped.set(this, { tid: auth.tid, team: auth.team, epoch: auth.epoch, siteId: auth.siteId, siteVersion: auth.siteVersion });
            } else {
                const tid = String(this.request.headers['x-hcb-contest'] || '');
                const venue = /^[a-f0-9]{24}$/.test(tid) && await loginVenue(ctx, venueKey(this.domain._id, tid), ip);
                if (venue) {
                    const uid = autoAccount(venue, ip, 0);
                    const contest = uid && await ContestModel.get(this.domain._id, new ObjectId(tid));
                    const actor = uid && await UserModel.getById(this.domain._id, uid);
                    if (!actor || !uid || !contest || this.request.headers.cookie || this.request.headers.authorization
                        || actor.own(contest) || actor.role === 'root' || actor.hasPerm(PERM.PERM_EDIT_CONTEST) || actor.hasPriv(PRIV.PRIV_EDIT_SYSTEM))
                        throw new SubmitError('当前机位不可自动登录，请执行 submit login',403);
                    const active = await ctx.db.collection('hcb.machines').findOne({ key: venue._id, uid, ip, ...currentEpoch(contest) });
                    if (!active?.device)
                        throw new SubmitError('请先使用本机浏览器进入比赛，换机后请确认接替',403);
                    this.user = await actor.private();
                    scoped.set(this, { tid, team: active.team, epoch: active.epoch });
                } else {
                    const binding = await bindings.findOne<IpLoginDoc>({ _id: ip } as never, { projection: { uid: 1 } });
                    requireIpLogin(ip, this.session.ipLoggedIn, this.user._id, binding?.uid, this.request.headers);
                }
            }
            if (this.request.headers.origin && this.request.headers.origin !== this.context.origin) throw new SubmitError('跨站请求被拒绝', 403);
            if (!this.user.hasPriv(PRIV.PRIV_VIEW_ALL_DOMAIN)) this.checkPerm(PERM.PERM_VIEW);
            this.checkPerm(PERM.PERM_VIEW_CONTEST);
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
        }

        async get() {
            const domain = this.domain._id;
            const { action } = this.request.params;
            if (action === 'print-info') {
                const entries = await participantContests(this, 'print');
                this.response.body = {
                    account: { uid: this.user._id, name: this.user.uname },
                    contests: entries.filter(canPrint).map(({ title, tid }) => ({ title, tid, canPrint: true })),
                };
                return;
            }
            if (action === 'print-status') {
                const { tid, nonce } = parsePrintReceipt(this.request.query.receipt);
                const { tdoc, status } = pickContest(await participantContests(this, 'print'), tid, '查询打印回执');
                this.response.body = await printingReceipts.forUser(tdoc, this.user._id, status.uid).lookup(nonce);
                return;
            }
            if (action !== 'info' && action !== 'status') throw new SubmitError('没有这个读操作', 404);
            const entries = await participantContests(this, 'submit');
            if (action === 'info') {
                const contests = await Promise.all(entries.map(async ({ title, tid, tdoc, site }) => ({
                    title, tid, canPrint: participantPrintEnabled(tdoc, site),
                    problems: await Promise.all(tdoc.pids.map(async (pid, index) => {
                        const pdoc = await ProblemModel.get(domain, pid);
                        const keys = pdoc ? await problemLanguages(tdoc, pdoc) : [];
                        return { label: alphabeticId(index), languages: keys.map(key => describeLanguage(key, SettingModel.langs[key])) };
                    })),
                })));
                this.response.body = { account: { uid: this.user._id, name: this.user.uname }, contests };
                return;
            }
            const { tdoc, status } = pickContest(entries, this.request.query.tid || null, '查看');
            if (!ContestModel.canShowSelfRecord.call(this, tdoc) || !ContestModel.canShowScoreboard.call(this, tdoc)) {
                this.response.body = { hidden: true, records: [] };
                return;
            }
            const members = tdoc.allowTeam && status.members?.includes(this.user._id) ? status.members : [this.user._id];
            const [holds, records] = await Promise.all([
                loadJury(tdoc).then(jury => heldProblems(jury, tdoc.beginAt.getTime())),
                RecordModel.getMulti(domain, { contest: tdoc.docId, pid: { $in: tdoc.pids }, uid: { $in: members } },
                    { projection: { _id: 1, pid: 1, status: 1, lang: 1 } }).sort({ _id: -1 }).limit(10).toArray(),
            ]);
            this.response.body = { records: records.map(r => ({ rid: String(r._id), problem: labelOf(tdoc.pids, r.pid), lang: r.lang,
                ...statusOf(r.status, r._id.getTimestamp().getTime() < (holds.get(r.pid) ?? Infinity)) })) };
        }

        async post() {
            if (String(this.request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json'
                || Object.keys(this.request.files || {}).length) throw new SubmitError('请提交 JSON 请求', 415);
            // Native handlers own judging, contest status updates, rate limits and the print queue.
            // Invoke only the requested native methods; no web form operations are exposed by this route.
            const { action } = this.request.params;
            const domain = this.domain._id;
            if (action === 'submit') {
                this.checkPerm(PERM.PERM_SUBMIT_PROBLEM);
                const input = parseSubmit(this.request.body, SystemModel.get('limit.codelength') || 128 * 1024);
                const { tdoc, status, site } = pickContest(await participantContests(this, 'submit'), input.tid);
                const problem = problemByLabel(tdoc.pids, input.problem);
                if (!problem) throw new SubmitError('该比赛没有这个题号');
                if (!submission) throw new SubmitError('Hydro 提交服务尚未就绪', 503);
                if (supportedRule(tdoc.rule)) await onEntry?.(ctx, tdoc, site ? status.uid : undefined, site);
                if (!status.startAt) {
                    // Starting from the CLI is equivalent to opening the contest problems page.
                    // Never upsert a status or move a teammate's existing start time.
                    await DocumentModel.collStatus.updateOne({ domainId: domain, docType: DocumentModel.TYPE_CONTEST,
                        docId: tdoc.docId, uid: status.uid, attend: 1, startAt: null }, { $set: { startAt: new Date() } });
                }
                const handler = this as unknown as ProblemSubmitHandler;
                await submission.__prepare.call(handler, domain, tdoc.docId);
                await submission._prepare.call(handler, domain, problem.pid, tdoc.docId);
                await submission.prepare.call(handler, domain, tdoc.docId);
                await submission.post.call(handler, domain, input.lang, input.code, false, [], tdoc.docId);
                const rid = this.response.body?.rid;
                this.response.body = { submitted: true, problem: problem.label, rid: rid ? String(rid) : null };
            } else if (action === 'print') {
                const input = parseAgentPrint(this.request.body);
                const entries = await participantContests(this, 'print');
                const { tdoc, tid, status, site } = pickContest(input.tid ? entries : entries.filter(canPrint), input.tid, '打印');
                if (!participantPrintEnabled(tdoc, site)) throw new SubmitError('本场比赛未开放打印', 403);
                if (!printing) throw new SubmitError('Hydro 打印服务尚未就绪', 503);
                const handler = this as unknown as ContestPrintHandler;
                await printing.__prepare.call(handler, domain, tdoc.docId);
                await printing.prepare.call(handler, { domainId: domain }, tdoc.docId);
                const members = tdoc.allowTeam && status.members?.includes(this.user._id) ? status.members : [this.user._id];
                // Supply only the requesting team's venue information. Legacy clients
                // keep their original response and do not need seat lookups.
                const published = input.nonce ? await loadPrintSeats(ctx.db, [status.uid, ...members], tdoc) : null;
                const details = published ? {
                    receipt: tid + '-' + input.nonce, team: published.labels.get(status.uid)?.name || status.displayName || this.user.displayName || this.user.uname,
                    seat: seatOf(published.seats, status.uid, members),
                } : {};
                const result = await printingReceipts.forUser(tdoc, this.user._id, status.uid).send(
                    input.nonce, input.filename, input.code,
                    () => printing.postPrint.call(handler, domain, tdoc.docId, input.filename, input.code),
                );
                this.response.body = { ...result, ...details, filename: input.filename };
            } else throw new SubmitError('没有这个写操作', 404);
            delete this.response.redirect;
            delete this.response.template;
        }

        async onerror(error: any) {
            delete this.response.redirect;
            delete this.response.template;
            const status = error instanceof SubmitError ? error.status : Number(error?.code);
            this.response.status = status >= 400 && status < 600 ? status : 500;
            if (this.response.status === 500) console.error('[submit]', error);
            this.response.type = 'application/json';
            this.response.body = { error: { message: this.response.status === 500 ? '服务器错误' : error.msg?.() || error.message } };
        }
    }

    async function downloadSites(h: HydroHandler, t: Tdoc) {
        const plan = await readSitePlan(ctx, t, 0);
        if (!plan) return;
        const scope = await siteScope(ctx, t, h.user, plan);
        if (scope.contest || scope.siteIds.length) {
            const sites = plan.sites.filter(s => (scope.contest || scope.siteIds.includes(s.id))
                && s.sections.some(section => section.kind === 'onsite' && section.policy === 'agent'));
            return { sites, manager: true };
        }
        if (!h.user._id) return { sites: [], manager: false };
        const team = t.allowTeam && await ContestModel.getTeamVid(t.domainId, t.docId, h.user._id);
        const placement = await siteEntry(ctx, t, team || h.user._id);
        return { sites: placement?.policy === 'agent' ? plan.sites.filter(s => s.id === placement.siteId) : [], manager: false };
    }

    class SubmitDownloadHandler extends Handler {
        async get() {
            const { tid, platform } = this.request.params;
            if (!ObjectId.isValid(tid)) throw new NotFoundError();
            const tdoc = await ContestModel.get(this.domain._id, new ObjectId(tid));
            if (!tdoc || tdoc.rule === 'homework' || !ContestModel.RULES[tdoc.rule] || ContestModel.RULES[tdoc.rule].hidden) throw new NotFoundError();
            const access = await downloadSites(this, tdoc);
            const requested = this.request.query?.siteId;
            const selected = access?.sites.filter(s => requested === undefined || s.id === requested);
            if (access ? (!selected?.length || (platform && selected.length !== 1)) : requested !== undefined) throw new NotFoundError();
            if (!access?.manager && tdoc.assign?.length && !this.user.own(tdoc) && !this.user.hasPerm(PERM.PERM_VIEW_HIDDEN_CONTEST)) {
                const groups = await UserModel.listGroup(this.domain._id, this.user._id);
                if (!groups.some(group => tdoc.assign?.includes(group.name))) throw new NotFoundError();
            }
            // Site metadata preselects a lab. It cannot grant access to equipment.
            if (platform) {
                try {
                    const domainPath = `/d/${encodeURIComponent(this.domain._id)}`;
                    let refererOrigin = this.context.origin;
                    try { if (this.request.headers.referer) refererOrigin = new URL(this.request.headers.referer).origin; } catch { /* use request origin */ }
                    const origin = workerOrigin(refererOrigin, SystemModel.get('server.url'), this.request.host, this.context.protocol);
                    const siteId = selected?.[0].id;
                    const room = !!siteId || !!await ctx.db.collection('hcb.venues').findOne({
                        _id: venueKey(this.domain._id, tid), 'lab.published': { $exists: true },
                    }, { projection: { _id: 1 } });
                    this.response.body = await submitDownload(platform, origin + domainPath, undefined, tid, siteId, room);
                    this.response.type = 'application/zip';
                    this.response.disposition = `attachment; filename="hcb-agent-${siteId ? siteId + '-' : ''}${platform.replace(/\.exe$/, '')}.zip"`;
                } catch (error) {
                    if (!(error instanceof SubmitError)) throw error;
                    this.response.status = error.status;
                    this.response.body = error.message;
                }
                return;
            }
            this.response.template = 'xcpcio_submit_client.html';
            const base = downloadPath(tdoc);
            const downloads = selected ? selected.flatMap(site => submitDownloads(base, site.id)
                .map(item => ({ ...item, title: site.name + ' · ' + item.title }))) : submitDownloads(base);
            this.response.body = { tdoc, codeBase: resolverCodeBase(pkg.version), downloads };
        }
    }

    ctx.Route('xcpcio_submit_api', '/xcpcio-submit/:action', SubmitApiHandler);
    ctx.Route('contest_xcpcio_submit_client', '/contest/:tid/submit-client', SubmitDownloadHandler, PERM.PERM_VIEW_CONTEST);
    ctx.Route('contest_xcpcio_submit_download', '/contest/:tid/submit-client/:platform', SubmitDownloadHandler, PERM.PERM_VIEW_CONTEST);
    ctx.on('handler/after/ContestProblemList', async (h: HydroHandler) => {
        const tdoc: Tdoc | undefined = h.response.body?.tdoc;
        if (tdoc && tdoc.rule !== 'homework'
            && (enabled(tdoc, 'submit') || enabled(tdoc, 'print') || enabled(tdoc, 'presence') || enabled(tdoc, 'capture'))) {
            const access = await downloadSites(h, tdoc);
            if (access ? access.sites.length : entryOf(tdoc).mode === 'web') h.UiContext.xcpcioSubmitClient = downloadPath(tdoc);
        }
    });
}
