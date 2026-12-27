import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context, Tdoc } from 'hydrooj';
import { submissionKey } from './contest-entry';
import { desktopId } from './desktop-access';
import { SubmitError } from './submit';

interface Scope { domain: string; tid: string; uid: number; team: number }
interface Attempt extends Scope { key?: string; taskId?: string }
interface PrintReceipt extends Scope {
    _id: string;
    created: Date;
    digest: string;
    taskId?: string;
}
declare module 'hydrooj' {
    interface Collections {
        'hcb.cc.printReceipts': PrintReceipt;
        'hcb.agents.printReceipts': PrintReceipt;
    }
}

// Hydro creates its own task ID and redirects. Bind that exact ID before the
// insert. A network failure or a repeated click must never enqueue a second
// copy, even when several files have the same name and contents.
export function printReceipts(ctx: Context, { ContestModel, DocumentModel, ObjectId }: Pick<typeof import('hydrooj'), 'ContestModel' | 'DocumentModel' | 'ObjectId'>,
    collection: 'hcb.cc.printReceipts' | 'hcb.agents.printReceipts') {
    const receipts = ctx.db.collection(collection);
    const active = new AsyncLocalStorage<Attempt>();
    ctx.on('app/started', async () => { await receipts.createIndex({ domain: 1, tid: 1, uid: 1 }); });
    ctx.on('contest/del', async (domain, tid) => { await receipts.deleteMany({ domain, tid: String(tid) }); });
    ctx.on('domain/delete', async domain => { await receipts.deleteMany({ domain }); });
    ctx.on('document/add', async doc => {
        const a = active.getStore();
        if (!a || doc.docType !== DocumentModel.TYPE_CONTEST_PRINT || doc.parentType !== DocumentModel.TYPE_CONTEST
            || doc.domainId !== a.domain || String(doc.parentId) !== a.tid || doc.owner !== a.uid) return;
        a.taskId = String(doc.docId);
        if (!a.key) return;
        const pinned = await receipts.updateOne({ _id: a.key, taskId: { $exists: false } }, { $set: { taskId: a.taskId } });
        if (!pinned.matchedCount) throw new SubmitError('请按原打印回执查收，勿重复发送', 409);
    });
    const identify = (s: Scope, nonce: unknown) => desktopId(submissionKey(s.domain, s.tid, s.team, nonce, s.uid));

    async function lookup(s: Scope, nonce: unknown, digest?: string) {
        const row = await receipts.findOne({ _id: identify(s, nonce), ...s });
        if (!row) return { state: 'unknown', queued: false };
        if (digest && row.digest !== digest) throw new SubmitError('本次打印回执已用于另一份文件，请核对队列', 409);
        const task = row.taskId && await ContestModel.getMultiPrintTask(s.domain, new ObjectId(s.tid), {
            owner: s.uid, docId: new ObjectId(row.taskId),
        }).project({ status: 1 }).next();
        if (!task) return { state: 'pending', queued: false };
        return { state: 'queued', queued: true, taskId: row.taskId, taskStatus: task.status };
    }

    async function send(s: Scope, nonce: unknown, filename: string, text: string, insert: () => Promise<unknown>) {
        // RC1 has no request number. Keep its normal Hydro task ID response.
        const key = nonce === undefined ? undefined : identify(s, nonce);
        const attempt: Attempt = { ...s, key };
        if (key) {
            const digest = desktopId(JSON.stringify([filename, text]));
            try {
                await receipts.insertOne({ _id: key, ...s, created: new Date(), digest });
            } catch (e) {
                if ((e as { code?: number }).code !== 11000) throw e;
                return lookup(s, nonce, digest);
            }
        }
        try {
            await active.run(attempt, insert);
        } catch (e) {
            // Only a failure before document/add is known not to have printed.
            if (key && !attempt.taskId) await receipts.deleteOne({ _id: key, taskId: { $exists: false } });
            throw e;
        }
        return { state: 'queued', queued: true, taskId: attempt.taskId };
    }
    return {
        forUser: (t: Tdoc, uid: number, team: number) => {
            const s = { domain: t.domainId, tid: String(t.docId), uid, team };
            return {
                lookup: (nonce: unknown) => lookup(s, nonce),
                send: (nonce: unknown, filename: string, text: string, insert: () => Promise<unknown>) =>
                    send(s, nonce, filename, text, insert),
            };
        },
    };
}
