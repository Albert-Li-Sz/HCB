import { setImmediate } from 'node:timers/promises';
import type { Context, Tdoc } from 'hydrooj';
import type { LabPresence } from './lab-store';
import { readSitePlan, sitePlanRequired } from './site-store';

interface Filter {
    _id: string;
    labPublished: boolean;
    'lab.epoch': number;
}

/** The latest advisory report per Agent is sufficient for a single poll group.
 * Every writer still waits for the database, including with a lone Agent. */
export function presenceWriter(ctx: Context) {
    const rows = new Map<string, Omit<LabPresence, '_id'>>();
    let pending: Promise<void> | undefined;
    return ({ _id, ...data }: LabPresence) => {
        rows.set(_id, data);
        pending ??= Promise.resolve().then(async () => {
            const collection = ctx.db.collection('hcb.lab.presence');
            const writes = [...rows].map(([key, fields]) => ({
                updateOne: { filter: { _id: key }, update: { $set: fields }, upsert: true },
            }));
            pending = undefined;
            rows.clear();
            if (writes.length === 1) {
                const { filter, update } = writes[0].updateOne;
                await collection.updateOne(filter, update, { upsert: true });
            } else await collection.bulkWrite(writes, { ordered: false });
        });
        return pending;
    };
}

// Many Agents start together. Read one projection for the requests that were
// already waiting before the database read, never cache an admission decision.
// Keep only their devices, published seats and the labels of recoverable desks.
async function read(ctx: Context, t: Tdoc, filter: Filter, ids: Set<string>) {
    const row = await ctx.db.collection('hcb.venues').findOne(filter, {
        projection: {
            lab: { $let: { vars: {
                devices: { $filter: { input: '$lab.devices', as: 'd', cond: { $in: ['$$d.id', { $literal: [...ids] }] } } },
            }, in: {
                settings: '$lab.settings', pairingUntil: '$lab.pairingUntil', devices: '$$devices',
                published: { teams: { $filter: { input: '$lab.published.teams', as: 'team', cond: { $and: [
                    { $ne: ['$$team.seat', ''] }, { $in: ['$$team.seat', '$$devices.seat'] },
                ] } } } },
                replacements: { $cond: [{ $in: ['', '$$devices.seat'] }, { $map: {
                    input: { $ifNull: ['$lab.replacements', []] }, as: 'r', in: { seat: '$$r.seat' },
                } }, []] },
            } } },
        },
    });
    const lab = row?.lab;
    const teams = lab?.published?.teams.map(team => team.team) || [];
    const plan = await readSitePlan(ctx, t, teams.length > 1 ? teams : teams[0] || 0);
    return {
        lab, plan, report: presenceWriter(ctx), devices: new Map(lab?.devices.map(device => [device.id, device])),
        bySeat: new Map(lab?.published?.teams.map(team => [team.seat, team])),
        assignments: new Map(plan?.assignments.map(row => [row.uid, row])),
    };
}

interface Pending {
    ids: Set<string>;
    result: ReturnType<typeof read>;
}

const queues = new WeakMap<Context, Map<string, Pending>>();

export async function pollRoom(ctx: Context, t: Tdoc, filter: Filter, id: string) {
    let queue = queues.get(ctx);
    if (!queue) {
        queue = new Map();
        queues.set(ctx, queue);
    }
    const key = JSON.stringify([filter._id, filter['lab.epoch'], 'owner' in t, t.maintainer, sitePlanRequired(t)]);
    let batch = queue.get(key);
    if (!batch) {
        const ids = new Set<string>();
        const result = setImmediate().then(() => {
            if (queue.get(key)?.ids === ids) queue.delete(key);
            return read(ctx, t, filter, ids);
        });
        batch = { ids, result };
        queue.set(key, batch);
    }
    batch.ids.add(id);
    if (batch.ids.size >= 64) queue.delete(key);
    // Restore the one-device view before any caller can inspect the result.
    const { lab, plan, devices, bySeat, assignments, report } = await batch.result;
    const device = devices.get(id);
    const team = device?.seat ? bySeat.get(device.seat) : undefined;
    const assignment = team && assignments.get(team.team);
    const replacement = device?.status === 'approved' && !device.seat && lab?.replacements?.find(row =>
        !device.pairArea || row.seat.startsWith(device.pairArea + '-'));
    return {
        device, report,
        lab: lab && device ? { ...lab, devices: [device],
            replacements: replacement ? [replacement] : [],
            published: lab.published && { ...lab.published, teams: team ? [team] : [] } } : undefined,
        plan: plan && { ...plan, assignments: assignment ? [assignment] : [] },
    };
}
