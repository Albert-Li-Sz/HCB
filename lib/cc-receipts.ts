import { AsyncLocalStorage } from 'node:async_hooks';
import { ObjectId, RecordModel, type Context } from 'hydrooj';
import { SubmitError } from './submit';

export interface Receipt {
    _id: string; domain: string; tid: string; team: number; created: Date; digest: string;
    receivedAt?: Date; state: 'pending' | 'received' | 'rejected'; rid?: string; reason?: string;
    // Private recovery key. Never return this field in a contestant response.
    link?: { rid: ObjectId; uid: number; pid: number };
}
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.receipts': Receipt }
}

type Attempt = Pick<Receipt, '_id' | 'domain' | 'tid' | 'digest'> & { uid: number; pid: number };

/**
 * Hydro 5 allocates the ObjectId inside RecordModel.add, before insertOne, and only
 * broadcasts record/change AFTER insertion. Persist the exact ID before forwarding
 * the write, so a crash between insert and response is recoverable on any worker.
 * Keep Hydro's validation, priority, queue and contest journal intact.
 */
export function ccReceipts(ctx: Context) {
    const receipts = ctx.db.collection('hcb.cc.receipts');
    const active = new AsyncLocalStorage<Attempt>();
    ctx.effect(() => {
        // Scope to this Hydro record collection, never the driver prototype. Neither
        // normal web submissions nor pretests run in the CC submission context.
        const records = RecordModel.coll;
        const insert = records.insertOne;
        const linkedInsert: typeof insert = async function (doc, options) {
            const attempt = active.getStore();
            if (attempt && doc.domainId === attempt.domain && String(doc.contest) === attempt.tid &&
                doc.uid === attempt.uid && doc.pid === attempt.pid) {
                if (!doc._id) throw new SubmitError('无法核对 Hydro 提交编号', 503);
                const link = { rid: doc._id, uid: attempt.uid, pid: attempt.pid };
                const saved = await receipts.updateOne({
                    _id: attempt._id, digest: attempt.digest, state: 'pending', link: { $exists: false },
                }, { $set: { link } });
                if (!saved.matchedCount) throw new SubmitError('提交已处理，请核对回执', 409);
            }
            return insert.call(records, doc, options);
        };
        records.insertOne = linkedInsert;
        return () => {
            if (records.insertOne === linkedInsert) records.insertOne = insert;
            active.disable();
        };
    });

    async function confirm(_id: string, receivedAt: Date, rid?: string) {
        const received = { state: 'received' as const, receivedAt, ...(rid ? { rid } : {}) };
        // The record already exists. A failed cache write must not cause a retry
        // to submit again or hide the receipt from the current request.
        try {
            await receipts.updateOne({ _id, state: 'pending' }, { $set: received });
        } catch {
            ctx.logger('hcb').warn('CC 回执写入失败，后续查收将按已绑定的记录编号复核');
        }
        return received;
    }

    async function lookup(row: Receipt | null, visible: boolean) {
        if (!row) return { state: 'unknown' };
        if (row.state === 'pending' && row.link) {
            const { rid, pid, uid } = row.link;
            const record = await RecordModel.coll.findOne({
                _id: rid, domainId: row.domain, contest: new ObjectId(row.tid), uid, pid,
            }, { projection: { _id: 1 } });
            if (record) {
                const result = await confirm(row._id, rid.getTimestamp(), visible ? String(rid) : undefined);
                return { ...result, receivedAt: +result.receivedAt };
            }
        }
        return { state: row.state, rid: visible ? row.rid : undefined, receivedAt: row.receivedAt?.getTime(), reason: row.reason };
    }

    return { receipts, confirm, lookup, submit: (attempt: Attempt, post: () => Promise<void>) => active.run(attempt, post) };
}
