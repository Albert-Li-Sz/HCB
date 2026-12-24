import type { Context, Tdoc } from 'hydrooj';

// Keep contest-level operational evidence separate from disposable credentials.
// No device ids, client text, IPs, command bodies or camera URLs are persisted.
export type CCEvent = 'enter' | 'failed' | 'replacement' | 'help' | 'gap' | 'recovered' | 'return' | 'exit';
interface Activity {
    _id: string;
    domain: string;
    tid: string;
    team: number;
    counts: Partial<Record<CCEvent, number>>;
    recent: { at: number; kind: CCEvent; detail: string; duration: number }[];
    longest?: number;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.activity': Activity }
}

export function ccActivity(ctx: Context) {
    const events = ctx.db.collection('hcb.cc.activity');
    ctx.on('app/started', () => events.createIndex({ domain: 1, tid: 1, team: 1 }).then(() => {}));
    ctx.on('contest/del', async (domain, id) => { await events.deleteMany({ domain, tid: String(id) }); });
    ctx.on('domain/delete', async domain => { await events.deleteMany({ domain }); });

    return async (t: Tdoc, team: number, kind: CCEvent, detail = '', from = 0) => {
        const at = Date.now();
        const scope = { domain: t.domainId, tid: String(t.docId), team };
        const duration = from ? Math.max(0, at - from) : 0;
        try {
            await events.updateOne({ _id: JSON.stringify([scope.domain, scope.tid, team]) }, {
                $setOnInsert: scope,
                $inc: { ['counts.' + kind]: 1 },
                $max: { longest: duration },
                $push: { recent: { $each: [{ at, kind, detail, duration }], $slice: -40 } },
            }, { upsert: true });
        } catch {
            ctx.logger('hcb').warn('未能记录本次 CC 现场事件', scope.tid, kind);
        }
    };
}
