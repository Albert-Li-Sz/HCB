import { ContestModel, ObjectId, type Context, type Tdoc } from 'hydrooj';

type ScheduleContest = Pick<Tdoc, 'endAt' | 'lockAt' | 'unlocked' | 'rule'>;

export function unfreezeAt(contest: ScheduleContest, minutes: number | null | undefined) {
    if (minutes == null || contest.rule !== 'acm' || !contest.lockAt || contest.unlocked) return null;
    return new Date(contest.endAt.getTime() + minutes * 60_000);
}

/** Claim due schedules in Mongo so the native unlock and its results snapshot run in the same worker. */
export function applyAutoUnfreeze(ctx: Context, inspect?: (contest: Tdoc) => Promise<{ pending: number; holds: number }>,
    onUnlock?: (tdoc: Tdoc) => Promise<void>) {
    const settings = ctx.db.collection('xcpcio.enhanced.settings');
    const leaseMs = 60_000;
    async function check(now = new Date()) {
        const available = { $or: [{ unlockLeaseUntil: { $exists: false } }, { unlockLeaseUntil: { $lte: now } }] };
        const due = await settings.find({ unlockCheckAt: { $gt: new Date(0), $lte: now }, ...available })
            .sort({ unlockCheckAt: 1 }).limit(50).toArray();
        for (const doc of due) {
            const minutes = doc.settings.autoUnfreezeMinutes;
            const filter = { _id: doc._id, revision: doc.revision ?? { $exists: false }, unlockCheckAt: doc.unlockCheckAt, 'settings.autoUnfreezeMinutes': minutes };
            const unlockLeaseUntil = new Date(Date.now() + leaseMs);
            const owned = { ...filter, unlockLeaseUntil };
            const claim = await settings.findOneAndUpdate({ ...filter, ...available }, { $set: { unlockLeaseUntil } }, { returnDocument: 'after' });
            if (!claim) continue;
            try {
                const slash = doc._id.lastIndexOf('/');
                const domain = doc._id.slice(0, slash);
                const tid = new ObjectId(doc._id.slice(slash + 1));
                const contest = await ContestModel.get(domain, tid);
                let at = contest && unfreezeAt(contest, minutes);
                let blocked = false;
                const policy = doc.settings.unfreezePolicy || 'scheduled';
                if (contest && at && at <= now && policy !== 'scheduled') {
                    if (!inspect) throw new Error('无法检查自动解封条件');
                    const state = await inspect(contest);
                    blocked = state.pending > 0 || (policy === 'reviewed' && state.holds > 0);
                    // The contest may have been extended while reading the jury and submission journal.
                    const latest = await ContestModel.get(domain, tid);
                    at = latest && unfreezeAt(latest, minutes);
                }
                if (contest && at && at <= now && !blocked && await settings.findOne(owned)) {
                    // A slow inspection can outlive its claim. Leave the due schedule for a fresh worker.
                    if (unlockLeaseUntil.getTime() <= Date.now()) continue;
                    await ContestModel.unlockScoreboard(domain, tid);
                    await onUnlock?.(contest);
                }
                const next = at && at > now ? at : at && blocked ? new Date(now.getTime() + 30000) : null;
                await settings.updateOne(owned, { $set: { unlockCheckAt: next } });
                await settings.updateOne({ _id: doc._id, unlockLeaseUntil }, { $unset: { unlockLeaseUntil: '' } });
            } catch {
                // A failed worker or transient database error is retried after the lease expires.
            }
        }
    }
    ctx.on('contest/edit', async (tdoc) => {
        const id = `${tdoc.domainId}/${tdoc.docId}`;
        const doc = await settings.findOne({ _id: id });
        if (doc?.settings.autoUnfreezeMinutes == null) return;
        const minutes = doc.settings.autoUnfreezeMinutes;
        await settings.updateOne({ _id: id, 'settings.autoUnfreezeMinutes': minutes }, { $set: { unlockCheckAt: unfreezeAt(tdoc, minutes) } });
    });
    ctx.on('app/started', async () => {
        await settings.createIndex({ unlockCheckAt: 1 }, { partialFilterExpression: { unlockCheckAt: { $type: 'date' } } });
        await check();
    });
    const timer = setInterval(() => { void check().catch(() => undefined); }, 10_000);
    timer.unref();
    ctx.effect(() => () => clearInterval(timer));
    return check;
}
