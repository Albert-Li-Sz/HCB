import { ContestModel, DocumentModel, Handler, ObjectId, type Context, type Tdoc } from 'hydrooj';
import { objectIdPattern } from './contest-entry';
import { supportedRule } from './contest-sites';
import { hasCC } from './cc-site';
import { readSitePlan } from './site-store';
import { type Channel, type Report, type makeCCVersionSource, verifyCCManifest } from './cc-version';

type Source = ReturnType<typeof makeCCVersionSource>;
type Contest = Pick<Tdoc, 'domainId' | 'docId' | 'beginAt' | 'endAt' | 'rule'>;
interface Snapshot {
    report: Report;
    _id: string; domainId: string; contestId: string; beginAt: number; channel: Channel;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.versions': Snapshot }
}

function scope(t: Contest, channel: Channel) {
    const domainId = t.domainId, contestId = String(t.docId), beginAt = +t.beginAt;
    return { _id: JSON.stringify([domainId, contestId, beginAt, channel]), domainId, contestId, beginAt, channel };
}

function verified(channel: Channel, beginAt: number, report: Report) {
    if (!Number.isSafeInteger(report.checkedAt) || report.checkedAt > beginAt || report.checkedAt < beginAt - 90_000)
        throw Error('CC 开赛清单时间无效');
    return verifyCCManifest(channel, Buffer.from(report.manifest, 'base64'), report.signature, report.checkedAt);
}

export function applyCCContestVersion(ctx: Context, latest: Source) {
    const pins = ctx.db.collection('hcb.cc.versions');
    const contests = ctx.db.collection('document');
    const warn = (error: unknown) => ctx.logger('hcb').warn('无法记录 CC 开赛版本', error);

    // A changed start identifies a new snapshot. An extension or a seat change
    // leaves the running contest's selection alone, including across restarts.
    async function prepare(t: Contest, channel: Channel) {
        const key = scope(t, channel);
        const report = await latest(channel).catch(error => {
            const recent = latest.atStart(channel, key.beginAt);
            if (!recent) throw error;
            return recent;
        });
        if (Date.now() >= key.beginAt) return;
        const value = verified(channel, key.beginAt, report);
        // Multiple workers may observe the same release at different times.
        // A slow response must never roll a newer verified observation back.
        await pins.updateOne({ _id: key._id }, [{ $set: {
            ...key, report: { $cond: [{ $gte: ['$report.checkedAt', report.checkedAt] }, '$report', { $literal: value }] },
        } }], { upsert: true });
    }

    let scanning = false;
    async function scan() {
        if (scanning) return;
        scanning = true;
        try {
            const now = Date.now();
            const soon = await contests.find({
                docType: DocumentModel.TYPE_CONTEST, beginAt: { $gt: new Date(now), $lte: new Date(now + 25_000) },
                rule: { $in: ['acm', 'ioi', 'strictioi'] },
            }).project<Contest>({ domainId: 1, docId: 1, rule: 1, beginAt: 1, endAt: 1,
                hcbEntry: 1, hcbSitesRequired: 1, xcpcioProfile: 1 }).toArray();
            const preflight = async (t: Contest) => {
                if (!hasCC(t, await readSitePlan(ctx, t, 0))) return;
                await Promise.all((['stable', 'preview'] as const).map(channel => prepare(t, channel).catch(warn)));
            };
            await Promise.all(soon.map(t => preflight(t).catch(warn)));
        } finally {
            scanning = false;
        }
    }

    ctx.on('app/started', async () => {
        await Promise.all([
            pins.createIndex({ domainId: 1, contestId: 1 }),
            contests.createIndex({ docType: 1, beginAt: 1 }, { partialFilterExpression: { docType: DocumentModel.TYPE_CONTEST } }),
        ]).catch(warn);
        ctx.interval(() => { void scan().catch(warn); }, 5000);
        void scan().catch(warn);
    });
    ctx.on('contest/del', async (domainId, tid) => { await pins.deleteMany({ domainId, contestId: String(tid) }); });
    ctx.on('domain/delete', async domainId => { await pins.deleteMany({ domainId }); });

    async function lookup(t: Contest, channel: Channel) {
        const { domainId, contestId, beginAt, _id } = scope(t, channel);
        const endAt = +t.endAt, now = Date.now();
        if (now < beginAt || now >= endAt || !supportedRule(t.rule) || !hasCC(t, await readSitePlan(ctx, t, 0))) return;
        let pin = await pins.findOne({ _id });
        if (!pin) {
            // A very short notice start can beat the scheduler. Only a verified
            // observation already made before the start may fill this gap.
            const saved = latest.atStart(channel, beginAt);
            if (!saved) return;
            const report = verified(channel, beginAt, saved);
            pin = await pins.findOneAndUpdate({ _id }, { $setOnInsert: { domainId, contestId, beginAt, channel, report } },
                { upsert: true, returnDocument: 'after' });
        }
        if (!pin || pin.domainId !== domainId || pin.contestId !== contestId || pin.beginAt !== beginAt || pin.channel !== channel)
            throw Error('CC 开赛清单不匹配');
        const report = verified(channel, beginAt, pin.report);
        const servedAt = Date.now();
        if (servedAt >= beginAt && servedAt < endAt) return { domainId, contestId, channel, beginAt, endAt, servedAt, ...report };
    }

    class CCContestVersion extends Handler {
        noCheckPermView = true;
        notUsage = true;
        async get() {
            this.response.addHeader('Cache-Control', 'no-store');
            this.response.type = 'application/json';
            try {
                const tid = String(this.request.params.tid), channel = String(this.request.params.channel);
                if (!objectIdPattern.test(tid) || (channel !== 'preview' && channel !== 'stable')) throw Error('无效的比赛或通道');
                const t = await ContestModel.get(this.domain._id, new ObjectId(tid));
                const result = await lookup(t, channel);
                if (result) this.response.body = result;
                else {
                    this.response.status = 204;
                    this.response.type = 'text/plain';
                    // Hydro only forwards status for a truthy body. An empty string falls through to 404.
                    this.response.body = Buffer.alloc(0);
                }
            } catch {
                this.response.status = 503;
                this.response.body = { error: '暂时无法核验 HCB CC 开赛版本' };
            }
        }
    }
    ctx.Route('hcb_cc_contest_version', '/contest/:tid/hcb-cc/version/:channel', CCContestVersion);
    return { scan, lookup };
}
