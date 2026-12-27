import { dispatchStopped, ticketsForSite } from './balloons';
import { ContestModel, ObjectId } from 'hydrooj';
import { CLAIM_TIMEOUT_MS, PrintError, REVIEW_AFTER_MS, TICKET_CLAIM_MS, TYPE_CONTEST_PRINT } from './print';
export const notStarted = { xcpcioGuard: { $exists: false } };

// The claim and the spooler guard live on the SAME Mongo document. A side
// collection would leave a window between releaseStale and authorizing paper.
export function desktopClaims(collection: (name: string) => any) {
    const documents = collection('document');
    const balloons = collection('xcpcio.balloons');
    const settings = collection('xcpcio.balloon.settings');
    function locate(id: string) {
        const m = /^(balloon-)?([a-f\d]{24})\.([a-f\d]{24})$/i.exec(id);
        if (!m) throw new PrintError('无效领取标识');
        const ticket = !!m[1];
        const key = new ObjectId(m[2]);
        return {
            ticket, db: ticket ? balloons : documents,
            selector: ticket
                ? { _id: key, 'ticket.claim': m[3], 'ticket.status': 'printing' }
                : { docType: TYPE_CONTEST_PRINT, docId: key, xcpcioClaim: m[3], status: 'printing' },
        };
    }

    async function start(id: string, server: string, printer: string, scope: Record<string, unknown> = {}, siteId?: string) {
        const { db, ticket, selector } = locate(id);
        const now = new Date();
        const guard = { id, server, printer, at: now };
        const filter = ticket ? {
            'ticket.server': server, 'ticket.printer': printer, state: 'active', held: false, delivered: null,
            'ticket.claimedAt': { $gt: new Date(+now - TICKET_CLAIM_MS) },
        } : {
            xcpcioServer: server, xcpcioClaimedAt: { $gt: new Date(+now - CLAIM_TIMEOUT_MS) },
        };
        if (ticket) {
            const item = await db.findOne({ ...scope, ...selector, ...filter }, { projection: { contest: 1 } });
            const config = item && await settings.findOne({ _id: item.contest, 'settings.enabled': true, 'settings.tickets.enabled': true });
            if (!config || !ticketsForSite(config.settings.tickets, config.siteTickets, siteId).enabled)
                throw new PrintError('小票已暂缓、取消或送达', 409);
            // A ticket claimed before the freeze may not have reached the spooler yet.
            if (config.settings.afterFreeze === 'stop') {
                const [domain, tid] = item.contest.split('/');
                const contest = await ContestModel.get(domain, new ObjectId(tid));
                if (!contest || dispatchStopped('stop', contest)) throw new PrintError('已封榜，暂停打印气球小票', 409);
            }
        }
        const result = await db.updateOne({ ...scope, ...selector, ...filter, ...notStarted }, { $set: { xcpcioGuard: guard } });
        // Only the first caller can dispatch. A lost success must never prompt a second submission.
        if (!result.modifiedCount) throw new PrintError('任务已开始或领取失效，请核对原单', 409);
        return { ok: true };
    }

    async function check(id: string, server: string) {
        const { db, selector } = locate(id);
        const found = await db.findOne({ ...selector, 'xcpcioGuard.server': server, 'xcpcioGuard.id': id }, { projection: { _id: 1 } });
        return { guarded: !!found };
    }

    async function pending() {
        const overdue = { 'xcpcioGuard.at': { $lte: new Date(Date.now() - REVIEW_AFTER_MS) } };
        const entries = await Promise.all([documents, balloons].map((db) =>
            db.find(overdue).project({ xcpcioGuard: 1, _id: 0 }).sort({ 'xcpcioGuard.at': 1 }).limit(100).toArray()));
        return entries.flat().map(item => item.xcpcioGuard);
    }

    async function resolve(id: string, decision: string, reason: string, operator: number, scope: Record<string, unknown> = {}) {
        if (!['printed', 'retry', 'cancel'].includes(decision) || !reason.trim() || reason.length > 240) {
            throw new PrintError('请选择核对结果，填写 1 至 240 字说明');
        }
        const { db, selector, ticket } = locate(id);
        const filter = { ...scope, ...selector, 'xcpcioGuard.id': id, 'xcpcioGuard.at': { $lte: new Date(Date.now() - REVIEW_AFTER_MS) } };
        const job = await db.findOne(filter, { projection: { xcpcioGuard: 1, contest: 1 } });
        if (!job) throw new PrintError('任务已处理或尚未到核对时间', 409);
        const now = new Date();
        const printer = job.xcpcioGuard.printer;
        const retry = decision === 'retry', printed = decision === 'printed';
        const ready = ticket && retry ? { state: 'active', held: false, delivered: null } : {};
        if (ticket && retry && !await settings.findOne({ _id: job.contest, 'settings.enabled': true, 'settings.tickets.enabled': true })) {
            throw new PrintError('小票功能已关闭', 409);
        }
        const update = ticket ? {
            'ticket.status': printed ? 'printed' : retry ? 'pending' : 'none',
            ...(printed ? { 'ticket.printer': printer, 'ticket.printedAt': now } : {}),
        } : {
            status: printed ? 'printed' : retry ? 'pending' : 'failed',
            ...(printed ? { xcpcioPrinter: printer, xcpcioPrintedAt: now } : {}),
            ...(decision === 'cancel' ? { xcpcioError: '人工取消' } : {}),
        };
        const result = await db.updateOne({ ...filter, ...ready }, {
            $set: update,
            $unset: { xcpcioGuard: '', ...(ticket ? { 'ticket.claimedAt': '' } : { xcpcioClaimedAt: '' }) },
            $push: { xcpcioResolutions: { ...job.xcpcioGuard, operator, decision, reason, settledAt: now } },
            ...(ticket && printed ? { $inc: { 'ticket.prints': 1 } } : {}),
        });
        if (!result.modifiedCount) throw new PrintError('状态已变化，请刷新后核对', 409);
        if (ticket) await settings.updateOne({ _id: job.contest }, { $inc: { revision: 1 } });
        return { ok: true };
    }
    return { start, check, pending, resolve };
}
