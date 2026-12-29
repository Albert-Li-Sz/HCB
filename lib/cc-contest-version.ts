import { ContestModel, DocumentModel, Handler, ObjectId, type Context, type Tdoc } from 'hydrooj';
import { objectIdPattern } from './contest-entry';
import { SiteError, supportedRule } from './contest-sites';
import { hasCC } from './cc-site';
import { readSitePlan } from './site-store';
import type { CCVersionChange, CCVersionStatus, ChannelStatus } from './cc-contest-version-types';
import {
    type Channel, type Report, CCVerificationError, ccRelease, checkCCReleaseOrder, makeCCVersionSource, verifyCCReport,
} from './cc-version';

export type { CCVersionChange, CCVersionStatus, ChannelStatus } from './cc-contest-version-types';

type Source = ReturnType<typeof makeCCVersionSource>;
type Contest = Pick<Tdoc, 'domainId' | 'docId' | 'beginAt' | 'endAt' | 'rule'>;
interface Snapshot {
    report: Report;
    _id: string; domainId: string; contestId: string; beginAt: number; channel: Channel;
}
interface Freeze extends Snapshot { frozenAt: number; by: number; version: string }
declare module 'hydrooj' {
    interface Collections {
        'hcb.cc.versions': Snapshot;
        'hcb.cc.freezes': Freeze;
        'hcb.cc.channels': { _id: Channel; report: Report };
    }
}

const channels = ['stable', 'preview'] as const;
const freezeWindow = 24 * 60 * 60_000;
const sources = new WeakMap<Context, Source>();

// The publisher signs a release, not the time we read it. Remember the newest
// observed release across workers and restarts. Never consult this collection
// as a fallback feed, or apply it retroactively to an already pinned contest.
export function makeCCContestSource(ctx: Context, read?: Parameters<typeof makeCCVersionSource>[0]) {
    const high = ctx.db.collection('hcb.cc.channels');
    return makeCCVersionSource(read, Date.now, async (channel, report) => {
        const seen = await high.findOneAndUpdate({ _id: channel }, { $setOnInsert: { report } },
            { upsert: true, returnDocument: 'after' });
        if (!seen) throw Error('无法保存 CC 通道记录');
        const previous = verifyCCReport(channel, seen.report);
        if (previous.signature === report.signature) return;
        checkCCReleaseOrder(previous, report);
        const saved = await high.updateOne({ _id: channel, 'report.signature': previous.signature }, { $set: { report } });
        if (!saved.matchedCount) throw new CCVerificationError('CC 通道记录已更新，请重试');
    });
}

function scope(t: Contest, channel: Channel) {
    const domainId = t.domainId, contestId = String(t.docId), beginAt = +t.beginAt;
    return { _id: JSON.stringify([domainId, contestId, beginAt, channel]), domainId, contestId, beginAt, channel };
}

function verified(channel: Channel, beginAt: number, report: Report) {
    if (report.checkedAt > Math.min(beginAt, Date.now()) || report.checkedAt < beginAt - 90_000)
        throw Error('CC 开赛清单时间无效');
    return verifyCCReport(channel, report);
}

function checkScope(key: ReturnType<typeof scope>, pin: Snapshot) {
    if (pin.domainId !== key.domainId || pin.contestId !== key.contestId || pin.beginAt !== key.beginAt || pin.channel !== key.channel)
        throw Error('CC 开赛清单不匹配');
}

function frozenReport(key: ReturnType<typeof scope>, freeze: Freeze, now: number) {
    checkScope(key, freeze);
    const { frozenAt, by, report } = freeze;
    if (!Number.isSafeInteger(frozenAt) || frozenAt >= key.beginAt || frozenAt > now || !Number.isSafeInteger(by) || by <= 0
        || report.checkedAt < key.beginAt - freezeWindow || report.checkedAt > frozenAt || frozenAt - report.checkedAt > 90_000)
        throw new CCVerificationError('CC 冻结时间或操作记录无效');
    const signed = verifyCCReport(key.channel, report);
    if (ccRelease(signed) !== freeze.version) throw new CCVerificationError('CC 清单与冻结版本不匹配');
    return signed;
}

export async function ccVersionStatus(ctx: Context, t: Contest): Promise<CCVersionStatus> {
    const beginAt = +t.beginAt, endAt = +t.endAt, opensAt = beginAt - freezeWindow;
    const enabled = supportedRule(t.rule) && hasCC(t, await readSitePlan(ctx, t, 0));
    const rows = enabled ? await Promise.all(channels.map(async channel => {
        const key = scope(t, channel);
        const [freeze, pin] = await Promise.all([
            ctx.db.collection('hcb.cc.freezes').findOne({ _id: key._id }),
            ctx.db.collection('hcb.cc.versions').findOne({ _id: key._id }),
        ]);
        return { key, freeze, pin };
    })) : [];
    const serverAt = Date.now();
    const status = rows.map(({ key, freeze, pin }): ChannelStatus => {
        const before = serverAt < beginAt && endAt > beginAt;
        const row = { channel: key.channel, canFreeze: before && serverAt >= opensAt && !freeze,
            canRelease: before && Number.isSafeInteger(freeze?.frozenAt) };
        if (serverAt >= endAt) return { ...row, state: 'ended', message: '比赛已结束，版本记录不再用于入场。' };
        try {
            if (freeze) {
                const report = frozenReport(key, freeze, serverAt);
                return { ...row, state: 'frozen', version: freeze.version, checkedAt: report.checkedAt,
                    by: freeze.by, frozenAt: freeze.frozenAt,
                    message: '已冻结。请给备用机保留同版安装包，断外网后用完整比赛链接复核。' };
            }
            if (pin) {
                checkScope(key, pin);
                const report = verified(key.channel, beginAt, pin.report);
                return { ...row, state: 'ready', version: ccRelease(report), checkedAt: report.checkedAt,
                    message: before ? '已自动核验，开赛前仍会刷新。' : '已固定开赛版本，换机须使用同版安装包。' };
            }
        } catch {
            return { ...row, state: 'invalid',
                ...(row.canRelease ? { frozenAt: freeze!.frozenAt } : {}),
                message: row.canRelease ? '记录的时间、比赛或签名不匹配。请检查时钟，撤销冻结后重新在线核验。'
                    : '记录无法核验，已停止使用。请检查服务器时钟与记录完整性。' };
        }
        if (!before) return { ...row, state: 'missing', message: '没有开赛记录，换机仍需在线核验最新版。' };
        return { ...row, state: 'pending', message: row.canFreeze
            ? '尚无快照。断外网前请在线核验并冻结，否则开赛前将自动检查。'
            : '开赛前 24 小时可在线核验并冻结。' };
    });
    return { enabled, serverAt, beginAt, endAt, opensAt, channels: status };
}

// The calling route authorizes a contest-wide manager and supplies their uid.
// No caller-supplied version, manifest, signature or observation time is used.
export async function changeCCVersion(ctx: Context, t: Contest, input: CCVersionChange, uid: number): Promise<CCVersionStatus> {
    if (!Number.isSafeInteger(uid) || uid <= 0) throw new SiteError('请使用比赛管理员账号', 403);
    if (!channels.includes(input?.channel) || (input.action !== 'freeze' && input.action !== 'release'))
        throw new SiteError('请选择 CC 通道和操作');
    if (!supportedRule(t.rule) || !hasCC(t, await readSitePlan(ctx, t, 0))) throw new SiteError('本场未启用 CC', 409);
    const key = scope(t, input.channel);
    if (input.beginAt !== key.beginAt || !Number.isSafeInteger(key.beginAt) || !(key.beginAt < +t.endAt))
        throw new SiteError('比赛时间已变化，请刷新核对', 409);
    const store = ctx.db.collection('hcb.cc.freezes');
    const changed = () => new SiteError('冻结记录已变化或已开赛，请刷新核对', 409);
    const now = Date.now();
    if (now >= key.beginAt) throw new SiteError('开赛后不能更改 CC 版本', 409);
    if (input.action === 'release') {
        if (!Number.isSafeInteger(input.frozenAt)) throw changed();
        const removed = await store.deleteOne({ _id: key._id, frozenAt: input.frozenAt,
            $expr: { $lt: ['$$NOW', new Date(key.beginAt)] } });
        if (!removed.deletedCount) throw changed();
    } else {
        if (now < key.beginAt - freezeWindow) throw new SiteError('请在开赛前 24 小时内核验并冻结', 409);
        if (await store.findOne({ _id: key._id })) throw changed();
        const source = sources.get(ctx);
        if (!source) throw new SiteError('CC 版本核验服务未启动', 503);
        let report: Report;
        try {
            report = await source(key.channel, true);
        } catch (error) {
            throw new SiteError(error instanceof CCVerificationError ? error.message : '无法连接或核验 CC 官方更新源，请恢复外网后重试', 503);
        }
        const freeze = { ...key, report, version: ccRelease(report), frozenAt: Date.now(), by: uid };
        if (freeze.frozenAt >= key.beginAt) throw changed();
        try {
            frozenReport(key, freeze, freeze.frozenAt);
            await store.insertOne(freeze);
        } catch (error) {
            if ((error as { code?: number }).code === 11000) throw changed();
            if (error instanceof CCVerificationError) throw new SiteError(error.message, 503);
            throw error;
        }
    }
    return ccVersionStatus(ctx, t);
}

export function applyCCContestVersion(ctx: Context, latest = makeCCContestSource(ctx)) {
    sources.set(ctx, latest);
    const pins = ctx.db.collection('hcb.cc.versions');
    const freezes = ctx.db.collection('hcb.cc.freezes');
    const contests = ctx.db.collection('document');
    const warn = (error: unknown) => ctx.logger('hcb').warn('无法记录 CC 开赛版本', error);

    // A changed start identifies a new snapshot. An extension or a seat change
    // leaves the running contest's selection alone, including across restarts.
    async function prepare(t: Contest, channel: Channel) {
        const key = scope(t, channel);
        const report = await latest(channel).catch(error => {
            if (error instanceof CCVerificationError) throw error;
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
                await Promise.all(channels.map(channel => prepare(t, channel).catch(warn)));
            };
            await Promise.all(soon.map(t => preflight(t).catch(warn)));
        } finally {
            scanning = false;
        }
    }

    ctx.on('app/started', async () => {
        await Promise.all([
            pins.createIndex({ domainId: 1, contestId: 1 }),
            freezes.createIndex({ domainId: 1, contestId: 1 }),
            contests.createIndex({ docType: 1, beginAt: 1 }, { partialFilterExpression: { docType: DocumentModel.TYPE_CONTEST } }),
        ]).catch(warn);
        ctx.interval(() => { void scan().catch(warn); }, 5000);
        void scan().catch(warn);
    });
    async function clear(filter: { domainId: string; contestId?: string }) {
        await Promise.all([pins.deleteMany(filter), freezes.deleteMany(filter)]);
    }
    ctx.on('contest/del', (domainId, tid) => clear({ domainId, contestId: String(tid) }));
    ctx.on('domain/delete', domainId => clear({ domainId }));

    async function lookup(t: Contest, channel: Channel) {
        const key = scope(t, channel);
        const { domainId, contestId, beginAt, _id } = key;
        const endAt = +t.endAt, now = Date.now();
        if (now < beginAt - freezeWindow || now >= endAt || !(beginAt < endAt)
            || !supportedRule(t.rule) || !hasCC(t, await readSitePlan(ctx, t, 0))) return;
        const [freeze, automatic] = await Promise.all([freezes.findOne({ _id }), now < beginAt ? null : pins.findOne({ _id })]);
        let pin = automatic;
        if (freeze) {
            const servedAt = Date.now();
            if (servedAt >= endAt) return;
            const report = frozenReport(key, freeze, servedAt);
            // A genuine last-minute check of exactly the same release also
            // satisfies older clients. Never change the date of the older proof.
            if (pin?.report?.signature === report.signature) {
                try {
                    checkScope(key, pin);
                    const fresh = verified(channel, beginAt, pin.report);
                    return { domainId, contestId, channel, beginAt, endAt, servedAt, ...fresh };
                } catch (error) {
                    warn(error);
                }
            }
            return { domainId, contestId, channel, beginAt, endAt, servedAt, frozenAt: freeze.frozenAt, ...report };
        } else if (now < beginAt) return;
        if (!pin) {
            // A very short notice start can beat the scheduler. Only a verified
            // observation already made before the start may fill this gap.
            const saved = latest.atStart(channel, beginAt);
            if (!saved) return;
            const report = verified(channel, beginAt, saved);
            pin = await pins.findOneAndUpdate({ _id }, { $setOnInsert: { domainId, contestId, beginAt, channel, report } },
                { upsert: true, returnDocument: 'after' });
        }
        if (!pin) throw Error('CC 开赛清单不存在');
        checkScope(key, pin);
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
    return { scan, lookup, latest };
}
