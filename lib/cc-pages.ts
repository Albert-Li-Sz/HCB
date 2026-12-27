import { ContestModel, ObjectId, ProblemModel, PERM, SettingModel, SystemModel, UserModel, type RecordDoc, type Context, type Handler, type Tdoc } from 'hydrooj';
import type { ContestDetailHandler, ContestPrintHandler, ContestProblemListHandler } from 'hydrooj/src/handler/contest';
import type { ProblemDetailHandler, ProblemSubmitHandler } from 'hydrooj/src/handler/problem';
import type { RecordDetailHandler, RecordListHandler } from 'hydrooj/src/handler/record';
import { teamPoints, showTeamPoints } from './cc-team-points';
import { ccDocument } from './cc-document';
import { clarificationId, announcementImages, ccStatement } from './cc-services';
import { objectIdPattern } from './contest-entry';
import { isPointsRule, type SiteEntry } from './contest-sites';
import { participantPrintEnabled } from './participant-print-access';
import { heldProblems, type JuryState } from './jury';
import { labelOf, describeLanguage, problemByLabel, statusOf, SubmitError } from './submit';

export function textLanguages(h: ProblemSubmitHandler) {
    const range = h.response.body.langRange || {};
    const langRange = Object.fromEntries(Object.entries(range).filter(([key]) => {
        const language = SettingModel.langs[key];
        return key !== '_' && language && !language.disabled && !language.isBinary;
    }));
    h.response.body.langRange = langRange;
    return Object.keys(langRange);
}

// Match ui-default's ScratchpadToolbar for both normal and remote-judge languages.
export function canPretest(h: ProblemSubmitHandler, key: string) {
    const lang = SettingModel.langs[key], config = h.pdoc.config;
    if (!lang || lang.pretest === false || typeof config !== 'object') return false;
    return config.type === 'default' ||
        (config.type === 'remote_judge' && !!(lang.pretest || (lang.validAs && !lang.hidden)));
}

// Keep the installed Hydro controller and theme as the source of every contest page.
// These adapters run inside the authenticated CC request. No site-wide login cookie is issued.
export function ccPages(ctx: Context, loadJury: (t: Tdoc) => Promise<JuryState | null>) {
    let detail: ContestDetailHandler, list: ContestProblemListHandler, problem: ProblemDetailHandler, submit: ProblemSubmitHandler;
    ctx.withHandlerClass('ContestDetail', c => { detail = c.prototype as ContestDetailHandler; });
    ctx.withHandlerClass('ContestProblemList', c => { list = c.prototype as ContestProblemListHandler; });
    ctx.withHandlerClass('ProblemDetail', c => { problem = c.prototype as ProblemDetailHandler; });
    ctx.withHandlerClass('ProblemSubmit', c => { submit = c.prototype as ProblemSubmitHandler; });
    let printing: ContestPrintHandler;
    ctx.withHandlerClass('ContestPrint', c => { printing = c.prototype as ContestPrintHandler; });
    let records: RecordListHandler, record: RecordDetailHandler;
    ctx.withHandlerClass('RecordList', c => { records = c.prototype as RecordListHandler; });
    ctx.withHandlerClass('RecordDetail', c => { record = c.prototype as RecordDetailHandler; });

    async function recordPage(handler: Handler, t: Tdoc) {
        const { domainId, docId: tid } = t;
        const { view, rid, number = 1, problem: label, lang, status } = handler.request.body;
        const uid = handler.user._id;
        const mine = (r: RecordDoc) => r.domainId === domainId && r.uid === uid
            && String(r.contest) === String(tid) && t.pids.includes(r.pid);
        if (!ContestModel.canShowSelfRecord.call(handler, t)) throw new SubmitError('本场暂未开放提交记录', 403);
        const holds = heldProblems(await loadJury(t), +t.beginAt);
        const hidden = (r: RecordDoc) => +r._id.getTimestamp() >= (holds.get(r.pid) ?? Infinity);
        const verdict = (r: RecordDoc) => statusOf(r.status, !hidden(r)).code;
        if (view === 'record') {
            if (typeof rid !== 'string' || !objectIdPattern.test(rid)) throw new SubmitError('提交编号无效');
            const h = handler as unknown as RecordDetailHandler;
            const id = new ObjectId(rid);
            await record.prepare.call(h, domainId, id);
            if (!mine(h.rdoc)) throw new SubmitError('未找到本场本账号的提交', 404);
            await record.get.call(h, domainId, id, false);
            const data = h.response.body;
            data.allRevs = {};
            const r = data.rdoc;
            const withheld = hidden(h.rdoc) || typeof r.status !== 'number';
            if (withheld) data.rdoc = { _id: r._id, lang: r.lang, code: r.code };
            return { withheld, problem: labelOf(t.pids, h.rdoc.pid), lang: r.lang, verdicts: withheld ? {} : { [rid]: verdict(r) } };
        }
        const target = label && problemByLabel(t.pids, label);
        if (label && !target) throw new SubmitError('请选择本场题目');
        if (!Number.isSafeInteger(number) || number < 1 || number > 100000) throw new SubmitError('分页位置无效');
        if (lang && (typeof lang !== 'string' || !Object.hasOwn(SettingModel.langs, lang))) throw new SubmitError('编程语言无效');
        const filter = status === '' || status == null ? undefined : status;
        if (filter !== undefined && (!Number.isInteger(filter) || filter < 0 || filter > 99 || holds.size))
            throw new SubmitError('暂不可按该评测状态筛选');
        const h = handler as unknown as RecordListHandler;
        // Hydro normally expands a self-query to all team members. Pin that expansion to this account.
        if (h.tsdoc?.members?.length) h.tsdoc = { ...h.tsdoc, members: [uid] };
        await records.get.call(h, domainId, number, target?.pid, tid, String(uid), lang || undefined, filter);
        const rows: RecordDoc[] = h.response.body.rdocs;
        const concealed: string[] = [];
        h.response.body.rdocs = rows.filter(mine).map(r => {
            if (!hidden(r)) return r;
            concealed.push(String(r._id));
            return { _id: r._id, domainId, uid, pid: r.pid, contest: tid, lang: r.lang, status: 0 };
        });
        return {
            concealed, canFilterStatus: !holds.size, more: rows.length >= SystemModel.get('pagination.record'),
            languages: Object.entries(SettingModel.langs).filter(([k, v]) => k !== '_' && !v.disabled)
                .map(([key, v]) => ({ key, display: v.display || key })),
            verdicts: Object.fromEntries(rows.filter(mine).map(r => [String(r._id), verdict(r)])),
        };
    }
    return async (handler: Handler, t: Tdoc, running: boolean, site?: SiteEntry) => {
        const h = handler as unknown as ProblemSubmitHandler;
        const { view, language } = h.request.body;
        const { domainId, docId: tid } = t;
        const id = String(tid);
        const label = String(h.request.body.problem || '');
        const target = problemByLabel(t.pids, label);
        const history = view === 'records' || view === 'record';
        if (!history && (!['detail', 'problems', 'problem', 'submit', 'messages', 'print'].includes(view) ||
            (view !== 'detail' && !running))) throw new SubmitError('这项比赛内容现在还不能查看', 403);
        if ((view === 'problem' || view === 'submit') && !target) throw new SubmitError('请先选择本场题目');
        if (history && (!records || !record)) throw new SubmitError('Hydro 提交记录暂不可用', 503);
        const service = view === 'messages' || view === 'print';
        if (service && !(view === 'print' ? printing : list)) throw new SubmitError('Hydro 赛时服务暂未就绪', 503);
        if (!history && !service && (!detail || !list || !problem || !submit)) throw new SubmitError('Hydro 竞赛页面暂时不可用', 503);
        h.checkPerm(PERM.PERM_VIEW_CONTEST);
        const controller = history ? records : view === 'print' ? printing : view === 'messages' ? list : detail;
        if (!history) h.tsdocAsPublic = controller.tsdocAsPublic;
        h.args.tid = tid;
        await controller.__prepare.call(h, domainId, tid);
        if (!h.tsdoc?.attend) throw new SubmitError('请先报名参赛', 403);
        let name: string;
        let metadata = {};
        let teamScores: ReturnType<typeof teamPoints> | undefined;
        if (history) {
            metadata = await recordPage(handler, t);
            name = view === 'record' ? 'record_detail' : 'record_main';
        } else if (view === 'detail') {
            await detail.prepare.call(h, domainId, tid);
            await detail.get.call(h, domainId, tid);
            name = 'contest_detail';
        } else if (view === 'print') {
            const print = handler as unknown as ContestPrintHandler;
            await printing.prepare.call(print, { domainId }, tid);
            await printing.get.call(print);
            h.response.body.tsdoc = h.tsdocAsPublic();
            h.response.body.udict = await UserModel.getList(domainId, [t.owner]);
            name = 'contest_print';
        } else if (view === 'messages') {
            // Reuse Hydro's participant template and team visibility. Loading the entire run
            // history as ContestProblemList.get does would be expensive for an inbox refresh.
            await list.prepare.call(h, domainId, tid);
            const users = t.allowTeam && h.tsdoc.members?.includes(h.user._id) ? h.tsdoc.members : [h.user._id];
            const [pdict, udict, tcdocs] = await Promise.all([
                ProblemModel.getList(domainId, t.pids, true, true, ProblemModel.PROJECTION_CONTEST_LIST),
                UserModel.getList(domainId, [t.owner, ...users]),
                h.request.body.inbox === true ? ContestModel.getMultiClarification(domainId, tid, users) : [],
            ]);
            h.response.template = 'contest_problemlist.html';
            h.response.body = { tdoc: t, tsdoc: h.tsdocAsPublic(), pdict, udict, tcdocs, psdict: {}, rdict: {}, rdocs: [] };
            metadata = { threads: tcdocs.map(clarificationId),
                pictures: tcdocs.length ? await announcementImages(t, tcdocs) : [] };
            name = 'contest_problemlist';
        } else if (view === 'problems') {
            // The native problem list also contains an inline table and a link to the best submission.
            // Keep both scoped to this user, even if another team member earned the team's score.
            if (h.tsdoc.members?.length) h.tsdoc = { ...h.tsdoc, members: [h.user._id] };
            await list.prepare.call(h, domainId, tid);
            await list.get.call(h, domainId, tid);
            const data = h.response.body;
            const holds = heldProblems(await loadJury(t), +t.beginAt);
            const own: RecordDoc[] = (data.rdocs || []).filter((r: RecordDoc) => r.uid === h.user._id &&
                String(r.contest) === id && t.pids.includes(r.pid));
            const hidden = (r: RecordDoc) => +r._id.getTimestamp() >= (holds.get(r.pid) ?? Infinity);
            data.rdocs = own.map(r => hidden(r)
                ? { _id: r._id, domainId, uid: r.uid, pid: r.pid, contest: tid, lang: r.lang, status: 0 } : r);
            data.rdict = Object.fromEntries(data.rdocs.map((r: RecordDoc) => [String(r._id), r]));
            if (isPointsRule(t.rule) && h.team) {
                // Ask Hydro for this team's row only. The problem list follows
                // self-record visibility, independently of the public freeze.
                // An empty problem dictionary avoids updating submission stats.
                const row = data.canViewRecord ? await ContestModel.RULES[t.rule].scoreboardRow(
                    { isExport: false, showDisplayName: false }, (key: string) => key, t, {}, h.user, 0, h.tsdoc,
                ) : [];
                teamScores = teamPoints(t.pids, h.tsdoc.detail, row, holds, data.canViewRecord);
            }
            data.psdict = {};
            for (const r of own) {
                const best = h.tsdoc.detail?.[r.pid];
                const chosen = String(best?.rid) === String(r._id);
                if (!data.psdict[r.pid] || chosen) {
                    // Strict IOI combines the best subtasks from multiple runs.
                    // Show Hydro's aggregate on the problem list, keeping each
                    // history row tied to the submitting account and that run.
                    const score = !teamScores && chosen && isPointsRule(t.rule) ? best?.score : r.score;
                    data.psdict[r.pid] = { rid: r._id, score: hidden(r) ? undefined : score };
                }
            }
            data.tcdocs = [];
            metadata = { concealed: own.filter(hidden).map(r => String(r._id)) };
            name = 'contest_problemlist';
        } else {
            if (!target) throw new SubmitError('请先选择本场题目');
            if (typeof language === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(language)) h.request.query.lang = language;
            h.args.pid = target.pid;
            await problem._prepare.call(h, domainId, target.pid, tid);
            if (view === 'problem') {
                await problem.get.call(h, domainId, tid, false);
                name = 'contest_detail_problem';
            } else {
                h.checkPerm(PERM.PERM_SUBMIT_PROBLEM);
                await submit.prepare.call(h, domainId, tid);
                await submit.get.call(h);
                metadata = { languages: textLanguages(h).map(k => ({
                    ...describeLanguage(k, SettingModel.langs[k]), monaco: SettingModel.langs[k].monaco,
                    ...(!canPretest(h, k) ? { pretest: false } : {}),
                })) };
                name = 'contest_detail_problem_submit';
            }
        }
        if (view === 'problem' && target) {
            // Keep the installed problem_detail template and its content filter (Markdown/HTML,
            // math, numbered sample fences). Do not re-render the statement in the client.
            const { pdoc } = h;
            const { statements } = h.response.body;
            const owner = pdoc.reference ? await ProblemModel.get(pdoc.reference.domainId, pdoc.reference.pid) : pdoc;
            if (!owner) throw new SubmitError('原题不可用', 404);
            const { content, html } = await ccStatement(pdoc, owner, target.label, statements, language, h.user.viewLang || 'zh');
            // ProblemDetailHandler skips attachment URLs on JSON requests. Give the content
            // filter the same relative links as a normal page so it can parse images in tables,
            // lists and inline text. CC resolves them against this problem's attachments only.
            const files = new Set(owner.additional_file?.map(f => f.name));
            const linked = files.size ? content.replace(/(\]\(\s*|(?:src|href)\s*=\s*["']|^\s*\[[^\]\n]+\]:\s*)file:\/\/([^\s)"'\\]+)/gmi,
                (original, prefix, raw) => {
                    let name;
                    try { name = decodeURIComponent(raw.split('?')[0]); } catch { return original; }
                    return files.has(name) ? `${prefix}./${target.pid}/file/${encodeURIComponent(name)}?tid=${id}` : original;
                }) : content;
            // ui-default 4.59 renders statement rows ahead of pdoc.content. CC has
            // already selected the language, joined its parts and resolved attachments.
            // Use the theme's legacy content path so it renders that exact document.
            h.response.body.statements = [];
            h.response.body.pdoc = { ...pdoc, content: linked, html };
        }
        const template = h.response.template;
        if (!template) throw new SubmitError('Hydro 未返回竞赛页面', 503);
        if (h.response.body.tdoc?.allowPrint && !participantPrintEnabled(t, site))
            h.response.body.tdoc = { ...h.response.body.tdoc, allowPrint: false };
        const document = String(await h.renderHTML(template, {
            ...h.response.body, page_name: name, UiContext: h.UiContext,
        }));
        delete h.response.template;
        delete h.response.redirect;
        const origin = new URL(handler.context.protocol + '://' + handler.request.host).origin;
        const body = ccDocument(document, origin);
        if (!body && !service) throw new SubmitError('当前 Hydro 主题缺少竞赛正文，请联系管理员检查主题或切换至默认主题', 503);
        const { html, theme } = body || { html: '<main></main>', theme: '' };
        const aliases = view === 'problems' || history
            ? t.pids.map(pid => String(h.response.body.pdict?.[pid]?.pid || (h.response.body.pdoc?.docId === pid && h.response.body.pdoc.pid) || pid))
            : running && (view === 'submit' || view === 'problem')
                ? t.pids.map(pid => String(h.pdoc.docId === pid ? h.pdoc.pid || pid : pid))
                : [];
        return { ...metadata, view, name, html: teamScores ? showTeamPoints(html, teamScores) : html, theme, tid: id, domainId, aliases, problems: running ? t.pids : [] };
    };
}
