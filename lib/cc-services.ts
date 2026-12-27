import { participantPrintEnabled as printEnabled, participantPrintStatus } from './participant-print-access';
import { ccPrintReceipts } from './cc-print-receipts';
import type { ProblemDoc, ProblemStatementDoc } from 'hydrooj/src/model/problem';
import { ContestModel, Handler, PERM, StorageModel, type Tdoc, type Context, type ContestStatusDoc } from 'hydrooj';
import type { ContestPrintHandler, ContestProblemListHandler } from 'hydrooj/src/handler/contest';
import { enabled } from './contest-features';
import type { SiteEntry } from './contest-sites';
import { desktopId } from './desktop-access';
import { labelOf, MAX_PRINT_CHARS, parsePrint, problemByLabel, SubmitError } from './submit';

interface ReadState { _id: string; seen?: string[]; delivered?: string[]; opened?: string[]; expires: Date }
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.read': ReadState }
}
const keyOf = (t: Tdoc) => t.domainId + '/' + t.docId;
export async function markNoticeRead(ctx: Context, t: Tdoc, key: string, id: string) {
    await ctx.db.collection('hcb.cc.read').updateOne({ _id: key }, {
        $addToSet: { seen: id }, $set: { expires: new Date(+t.endAt + 86400000) },
    }, { upsert: true });
}
type NoticeMetadata = { hcbRevision?: string; hcbEditedAt?: number };
export function clarificationId(d: { docId: unknown; content: string; reply?: { content: string }[] } & NoticeMetadata) {
    return desktopId(JSON.stringify([d.docId, d.content, (d.reply || []).map(r => r.content), ...(d.hcbRevision ? [d.hcbRevision] : [])]));
}
// Resolve only public attachments on this contest. Never follow a URL in a message.
export async function announcementImages(t: Tdoc, docs: {content: string; reply?: {content: string}[]}[]) {
    const files = new Map((t.files || []).map(file => [file.name, file]));
    const result: {name:string;src:string}[] = [];
    if (!files.size) return result;
    let remaining = 2 * 1024 * 1024;
    for (const doc of docs) for (const row of [doc, ...(doc.reply || [])]) {
        for (const found of row.content.matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)/g)) {
            const raw = found[1];
            let name;
            try { name = decodeURIComponent(raw.split(/[?#]/)[0].split('/').pop() || ''); } catch { continue; }
            const file = files.get(name), ext = name.match(/\.(png|jpe?g|webp|gif)$/i)?.[1];
            if (!file || !ext || !file.size || file.size > remaining || /[/\\\0]/.test(name)) continue;
            files.delete(name);
            try {
                const stream = await StorageModel.get('contest/' + t.domainId + '/' + t.docId + '/public/' + name);
                if (!stream) continue;
                const chunks: Buffer[] = [];
                let length = 0;
                for await (const part of stream) {
                    const bytes = Buffer.from(part);
                    length += bytes.length;
                    if (length > remaining || length > file.size) break;
                    chunks.push(bytes);
                }
                if (length !== file.size) continue;
                remaining -= length;
                result.push({ name, src:'data:image/' + ext.toLowerCase().replace(/^jpg$/, 'jpeg') + ';base64,' +
                    Buffer.concat(chunks).toString('base64') });
                if (result.length >= 12 || !remaining || !files.size) return result;
            } catch { /* One stale attachment must not hide the announcement. */ }
        }
    }
    return result;
}

export function ccServices(ctx: Context) {
    const reads = ctx.db.collection('hcb.cc.read');
    const printReceipts = ccPrintReceipts(ctx);
    ctx.on('app/started', async () => { await reads.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }); });
    let printing: ContestPrintHandler, questions: ContestProblemListHandler;
    ctx.withHandlerClass('ContestProblemList', cls => { questions = cls.prototype as ContestProblemListHandler; });
    ctx.withHandlerClass('ContestPrint', cls => { printing = cls.prototype as ContestPrintHandler; });

    function availability(h: Handler, t: Tdoc, running: boolean, site?: SiteEntry) {
        return {
            board: (running || ContestModel.isDone(t)) && enabled(t, 'board') && h.user.hasPerm(PERM.PERM_VIEW_CONTEST_SCOREBOARD)
                && ContestModel.canShowScoreboard.call(h, t, false),
            desk: enabled(t, 'desk'), print: running && printEnabled(t, site),
            ...(running && site?.printEnabled === false && participantPrintStatus(t, site) ? { printStatus: true } : {}),
        };
    }
    const members = (h: Handler, t: Tdoc, status: ContestStatusDoc) =>
        t.allowTeam && status.members?.includes(h.user._id) ? status.members : [h.user._id];
    async function inbox(h: Handler, t: Tdoc, status: ContestStatusDoc, running: boolean, brief = false) {
        const contest = keyOf(t), _id = contest + '/' + status.uid;
        const [docs, state, claimed] = await Promise.all([
            ContestModel.getMultiClarification(t.domainId, t.docId, members(h, t, status)),
            reads.findOne({ _id }),
            brief ? [] : ctx.db.collection('xcpcio.clarification.claims').find({ contest, until: { $gt: Date.now() } }).project({ _id: 1 }).toArray(),
        ]);
        const claims = new Set(claimed.map(row => row._id));
        // Current clients keep badges until this exact message version has
        // appeared in the inbox. Older clients can only report device delivery.
        const delivered = new Set(state?.delivered);
        const seen = new Set([...(state?.seen ?? []), ...(h.request.body?.inboxBadges === true ? state?.opened ?? [] : delivered)]);
        const items = docs.filter(d => running || !d.subject || d.subject < 0).map(d => {
            const replies = (d.reply || []).map(r => r.content);
            const meta = d as typeof d & NoticeMetadata;
            const id = clarificationId(meta);
            const subject = d.subject || 0;
            return {
                id, problem: subject > 0 && t.pids.includes(subject) ? labelOf(t.pids, subject) : undefined, time: meta.hcbEditedAt || d.docId.getTimestamp().getTime(),
                text: d.content, replies, announcement: !d.owner, important: !d.owner && !!meta.hcbRevision, corrected: !!meta.hcbEditedAt,
                topic: subject < 0 ? '设备求助' : subject ? labelOf(t.pids, subject) + ' 题' : '全场',
                claimed: claims.has(contest + '/' + d.docId), delivered: delivered.has(id), unread: (!d.owner || replies.length > 0) && !seen.has(id),
            };
        });
        return { _id, items, unread: items.filter(x => x.unread).length };
    }
    async function service(h: Handler, t: Tdoc, status: ContestStatusDoc, action: string, running: boolean, site?: SiteEntry) {
        const body = h.request.body, domain = t.domainId, tid = t.docId;
        const can = availability(h, t, running, site);
        if (can.desk && (action === 'messages' || action === 'read')) {
            const { _id, items, unread } = await inbox(h, t, status, running);
            if (action === 'messages') return { items, unread };
            if (body.delivered === true || body.opened === true) {
                // Delivery of this version is separate from a legacy manual acknowledgement.
                const ids: string[] = Array.isArray(body.ids) ? [...new Set<string>(body.ids)] : [];
                const visible = new Set(items.filter(m => m.announcement || m.replies.length).map(m => m.id));
                if (!ids.length || ids.length > 10 || !ids.every(id => visible.has(id)))
                    throw new SubmitError('消息已更新，请刷新', 409);
                const opened = body.opened === true;
                await reads.updateOne({ _id }, { $addToSet: { delivered: { $each: ids }, ...(opened ? { opened: { $each: ids } } : {}) },
                    $set: { expires: new Date(+t.endAt + 86400000) } }, { upsert: true });
                return opened ? { opened: ids } : { delivered: ids };
            }
            if (!items.some(row => row.id === body.id)) throw new SubmitError('通知已更新，请刷新后确认', 409);
            await markNoticeRead(ctx, t, _id, body.id);
            return { read: true };
        }
        if (can.desk && running && action === 'ask') {
            if (!questions) throw new SubmitError('Hydro 赛时答疑尚未就绪', 503);
            const content = typeof body.content === 'string' && body.content.trim();
            if (!content || content.length > 4000) throw new SubmitError('请填写 1 至 4000 字');
            const technical = body.problem === 'technical';
            const problem = !technical && body.problem && problemByLabel(t.pids, body.problem);
            if (!technical && body.problem && !problem) throw new SubmitError('无效的比赛题号');
            const handler = h as unknown as ContestProblemListHandler;
            await questions.__prepare.call(handler, domain, tid);
            await questions.prepare.call(handler, domain, tid);
            await questions.postClarification.call(handler, domain, tid, content, technical ? -1 : problem?.pid || 0);
            delete h.response.redirect;
            delete h.response.template;
            return { sent: true };
        }
        if ((action === 'printStatus' && running && participantPrintStatus(t, site)) || (action === 'print' && can.print)) {
            if (!printing) throw new SubmitError('Hydro 打印服务尚未就绪', 503);
            const handler = h as unknown as ContestPrintHandler;
            await printing.__prepare.call(handler, domain, tid);
            await printing.prepare.call(handler, { domainId: domain }, tid);
            const receipt = printReceipts.forUser(t, h.user._id, status.uid);
            if (action === 'printStatus') {
                if (body.nonce !== undefined) return receipt.lookup(body.nonce);
                await printing.postGetPrintTask.call(handler, domain, tid);
                type Task = { _id: { getTimestamp(): Date }; owner: number; title: string; status: string };
                const rows = (h.response.body.tasks as Task[]).filter(row => row.owner === h.user._id).slice(-100).reverse();
                return { tasks: rows.map(row => ({ id: String(row._id), time: row._id.getTimestamp().getTime(), title: row.title, status: row.status })) };
            }
            const input = parsePrint({ ...body, tid: String(tid) });
            if (body.code.length > MAX_PRINT_CHARS || body.code.includes('\0')) throw new SubmitError('请提供不超过 65535 字符的文本');
            // Preserve the preview exactly, including indentation at the start of the first line.
            const result = await receipt.send(body.nonce, input.filename, body.code,
                () => printing.postPrint.call(handler, domain, tid, input.filename, body.code));
            delete h.response.redirect;
            delete h.response.template;
            return result;
        }
        throw new SubmitError('本场暂未开放这项服务', 403);
    }
    return { availability, service, inbox, printEnabled };
}

export async function attachment(domain: string, pid: number, label: string, files: { name: string; size?: number }[], name: unknown) {
    const f = files.find(a => a.name === name);
    if (!f || !f.name || /[/\\\0]/.test(f.name) || /^\.{1,2}$/.test(f.name)) throw new SubmitError('未找到本题附件', 404);
    const max = 20 * 1024 * 1024;
    if ((f.size || 0) > max) throw new SubmitError('单个附件不能超过 20 MiB', 413);
    const stream = await StorageModel.get('problem/' + domain + '/' + pid + '/additional_file/' + f.name);
    if (!stream) throw new SubmitError('附件已失效', 404);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
        const b = Buffer.from(chunk);
        size += b.length;
        if (size > max) throw new SubmitError('附件过大', 413);
        chunks.push(b);
    }
    return { name: f.name, problem: label, data: Buffer.concat(chunks).toString('base64') };
}

// Resolve the same language, attachments and PDF tabs for both the reader and Hydro's template.
// The caller supplies the statements already obtained by the Hydro handler.
export async function ccStatement(p: ProblemDoc, owner: ProblemDoc, label: string, statements: ProblemStatementDoc[],
    language: unknown, preferred: string) {
    const files = owner.additional_file || [];
    const texts = statements.filter(s => s.content?.trim() || s.file);
    const translations = [...new Set(texts.map(s => s.lang).filter(Boolean))];
    const lang = translations.find(k => k === language) || (texts.find(s => s.lang === preferred) || texts.find(s => s.lang?.startsWith(preferred))
        || texts[0])?.lang;
    const selected = texts.filter(s => s.lang === lang);
    const parts: string[] = [], books = new Set<string>();
    const include = (name: string) => {
        if (/\.pdf$/i.test(name) && files.some(f => f.name === name)) books.add(name);
    };
    const html = selected.some(s => /\.html?$/i.test(s.file || s.name)) || (!texts.length && !!p.html);
    for (const s of selected) {
        if (s.file && /\.pdf$/i.test(s.file)) include(s.file);
        else if (s.file && /\.(md|txt|html?)$/i.test(s.file)) {
            const data = await attachment(owner.domainId, owner.docId, label, files, s.file);
            parts.push(Buffer.from(data.data, 'base64').toString('utf8'));
        } else if (s.content) parts.push(s.content);
    }
    const content = (parts.join('\n\n') || (!texts.length ? p.content : '') || '').replace(
        /@\[PDF\]\(file:\/\/([^)\n]+\.pdf)\)/gi, (original, f) => {
            try { include(decodeURIComponent(f)); } catch { return original; }
            return books.has(decodeURIComponent(f)) ? '' : original;
        },
    ).trim();
    if (!content && !books.size && files.filter(f => /\.pdf$/i.test(f.name)).length === 1)
        include(files.find(f => /\.pdf$/i.test(f.name))!.name);
    return { content, html, translations, lang, books };
}
