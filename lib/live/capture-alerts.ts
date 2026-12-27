import { ContestModel, DocumentModel, MessageModel, PRIV, UserModel, type Context, type Tdoc } from 'hydrooj';
import { enabled } from '../contest-features';
import { currentEpoch, entryOf } from '../contest-entry';
import { siteVenueKey, type SitePlan } from '../contest-sites';
import { observationScope } from '../presence-scope';
import { readSitePlan } from '../site-store';
import { readCaptureCoverage, type CaptureEntry, type RequiredFeed } from './capture-coverage';

const POLL = 3000;
const GRACE = 6000;
const BATCH = 15_000;
interface SiteAlerts {
    id: string;
    // Only current faults survive a sample. Zero means the fault was reported.
    faults: Record<string, number>;
    last: number;
    admins: number[];
}
interface AlertDoc {
    _id: string;
    next: number;
    expires: Date;
    sites: SiteAlerts[];
}
declare module 'hydrooj' {
    interface Collections { 'hcb.capture.alerts': AlertDoc }
}
const key = (t: Tdoc) => siteVenueKey(t.domainId, String(t.docId));
const staff = (t: Tdoc, plan: SitePlan | null, id: string) => {
    const local = plan?.sites.find(site => site.id === id)?.admins;
    return [...new Set(local?.length ? local : [t.owner])].filter(uid => Number.isSafeInteger(uid) && uid > 1).sort((a, b) => a - b);
};

function message(t: Tdoc, site: string, name: string, faults: string[]) {
    const count = (kind: RequiredFeed) => faults.filter(id => id.endsWith('/' + kind)).length;
    const teams = new Set(faults.map(id => id.split('/')[0])).size;
    const base = '/d/' + encodeURIComponent(t.domainId) + '/contest/' + t.docId;
    const presence = enabled(t, 'presence');
    return JSON.stringify({
        message: '{0}有 {1} 队监考画面缺失（屏幕 {2}、前摄 {3}、后置 {4}）。选手可继续答题，请核对后交主裁处理。{5}',
        params: [name, teams, count('screen'), count('webcam'), count('rear'),
            presence ? '点击查看机位监控。' : '请在 HCB Desktop 查看视频监考。'],
        url: base + (presence ? '/presence?siteId=' + encodeURIComponent(site) : '/sites'),
    });
}

/** Independent of contestant requests and open monitoring pages. The Mongo lease
 * keeps workers from concurrently inspecting or notifying the same contest. */
export function applyCaptureAlerts(ctx: Context) {
    const states = ctx.db.collection('hcb.capture.alerts');
    const contests = ctx.db.collection('document');
    const configs = ctx.db.collection('xcpcio.live.capture.config' as never) as any;
    const warn = () => ctx.logger('hcb').warn('部分监考提醒未完成，将自动重试');
    let busy = false, stopped = false;
    let timer: NodeJS.Timeout | undefined;

    async function inspect(t: Tdoc, now: number) {
        const _id = key(t);
        const lease = now + 30_000;
        const expires = new Date(+t.endAt + 3600_000);
        let previous = await states.findOneAndUpdate({ _id, next: { $lte: now } }, { $set: { next: lease, expires } },
            { returnDocument: 'before', includeResultMetadata: false });
        if (!previous) {
            if (await states.findOne({ _id }, { projection: { _id: 1 } })) return;
            previous = { _id, next: now, expires, sites: [] };
            try { await states.insertOne({ ...previous, next: lease }); }
            catch (error) { if ((error as { code?: number }).code === 11000) return; throw error; }
        }
        const guard = { _id, next: lease };
        const next = now + POLL - 250;
        try {
            const plan = await readSitePlan(ctx, t);
            const scope = observationScope(plan, { contest: true, siteIds: [] }, false, undefined, undefined);
            const legacyWeb = !plan && entryOf(t).mode === 'web';
            const [entries, machines] = await Promise.all([
                ContestModel.getMultiStatus(t.domainId, { docId: t.docId, attend: 1 })
                    .project<CaptureEntry>({ uid: 1, attend: 1, members: 1, startAt: 1, endAt: 1 }).toArray(),
                legacyWeb ? ctx.db.collection('hcb.machines').find({ key: _id, ...currentEpoch(t), agentSeen: { $exists: true },
                    device: { $ne: '' }, siteVersion: { $exists: false } },
                { projection: { key: 1, epoch: 1, uid: 1, team: 1, device: 1, revision: 1 } }).toArray() : undefined,
            ]);
            const agents = new Set(machines?.map(m => m.team));
            const sections = new Set(plan?.sites.flatMap(s => s.sections.filter(r => r.policy === 'agent').map(r => s.id + '/' + r.code)));
            const monitored = entries.filter(e => {
                if (!plan) return !legacyWeb || agents.has(e.uid);
                const r = scope.teams.get(e.uid);
                return r && (r.cc || sections.has(r.siteId + '/' + r.section));
            });
            const gaps = monitored.length ? (await readCaptureCoverage(ctx, t, now, {
                entries: monitored, scope, machines, formalOnly: true,
            })).missing : [];
            const players = new Set(entries.filter(e => e.attend).flatMap(e => [e.uid, ...e.members || []]));
            const old = new Map(previous.sites.map(s => [s.id, s]));
            const sites = new Map<string, SiteAlerts>();
            for (const team of gaps) {
                const id = team.siteId;
                let site = sites.get(id);
                if (!site) {
                    const admins = staff(t, plan, id).filter(uid => !players.has(uid));
                    if (!admins.length) continue;
                    if (old.get(id)?.admins.join() !== admins.join()) old.delete(id);
                    site = { id, admins, faults: {}, last: old.get(id)?.last || 0 };
                    sites.set(id, site);
                }
                for (const kind of team.missing) {
                    const fault = team.uid + '/' + kind;
                    site.faults[fault] = old.get(id)?.faults[fault] ?? now;
                }
            }
            const values = [...sites.values()];
            const batches = values.flatMap(site => {
                if (site.last && now - site.last < BATCH) return [];
                const pending = Object.keys(site.faults).filter(k => site.faults[k] && now - site.faults[k] >= GRACE);
                return pending.length ? [{ site, pending }] : [];
            });
            if (batches.length) {
                // Revalidate recipients in one batch, including members of virtual teams.
                const ids = [...new Set(batches.flatMap(b => b.site.admins))];
                const [users, enrolled] = await Promise.all([
                    UserModel.getList(t.domainId, ids),
                    ContestModel.getMultiStatus(t.domainId, { docId: t.docId, attend: 1,
                        $or: [{ uid: { $in: ids } }, { members: { $in: ids } }] })
                        .project<CaptureEntry>({ uid: 1, members: 1, attend: 1 }).toArray(),
                ]);
                const recipients = new Set(ids.filter(uid => users[uid]?._id === uid && users[uid].role !== 'guest'
                    && users[uid].hasPriv(PRIV.PRIV_USER_PROFILE)
                    && !enrolled.some(e => e.attend && (e.uid === uid || e.members?.includes(uid)))));
                for (const { site, pending } of batches) {
                    if (stopped || Date.now() >= lease) break;
                    try {
                        // Check site reassignment and revocation immediately before each delivery.
                        const current = await ContestModel.get(t.domainId, t.docId);
                        if (!current || !enabled(current, 'capture') || Date.now() < +current.beginAt || Date.now() >= +current.endAt) break;
                        const fresh = await readSitePlan(ctx, current, 0);
                        if (fresh?.revision !== plan?.revision || current.owner !== t.owner) break;
                        const admins = staff(current, fresh, site.id);
                        const targets = site.admins.filter(uid => recipients.has(uid) && admins.includes(uid));
                        if (!targets.length) continue;
                        if (!await configs.findOne({ _id, 'settings.enabled': true }, { projection: { _id: 1 } })) break;
                        const name = fresh?.sites.find(s => s.id === site.id)?.name || '本场比赛';
                        if (!await states.findOne(guard, { projection: { _id: 1 } }) || stopped || Date.now() >= lease) break;
                        // Hydro's ALERT modal drops the URL. The normal unread notification
                        // retains the link and also reaches staff who are currently offline.
                        await MessageModel.send(1, targets, message(current, site.id, name, pending),
                            MessageModel.FLAG_UNREAD | MessageModel.FLAG_I18N);
                        for (const fault of pending) site.faults[fault] = 0;
                        site.last = now;
                    } catch { warn(); }
                }
            }
            if (JSON.stringify(values) !== JSON.stringify(previous.sites)) await states.updateOne(guard, { $set: { sites: values } });
        } finally {
            await states.updateOne(guard, { $set: { next } });
        }
    }

    async function scan() {
        if (busy || stopped) return;
        busy = true;
        try {
            const at = new Date();
            const active = await contests.find({ docType: DocumentModel.TYPE_CONTEST, beginAt: { $lte: at }, endAt: { $gt: at },
                rule: { $in: ['acm', 'ioi', 'strictioi'] } }).project<Tdoc>({
                domainId: 1, docId: 1, owner: 1, maintainer: 1, rule: 1, beginAt: 1, endAt: 1, duration: 1,
                allowTeam: 1, hcbEntry: 1, hcbSitesRequired: 1, xcpcioProfile: 1,
            }).toArray();
            if (!active.length || stopped) return;
            const configsDue: { _id: string }[] = await configs.find({ _id: { $in: active.map(key) }, 'settings.enabled': true },
                { projection: { _id: 1 } }).toArray();
            const due = new Set(configsDue.map(c => c._id));
            const queue = active.filter(t => enabled(t, 'capture') && due.has(key(t)));
            const disabled = active.filter(t => !enabled(t, 'capture') || !due.has(key(t))).map(key);
            if (disabled.length) await states.deleteMany({ _id: { $in: disabled } });
            const worker = async () => {
                for (let t = queue.shift(); t && !stopped; t = queue.shift()) await inspect(t, +at).catch(warn);
            };
            await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
        } catch { warn(); }
        finally { busy = false; }
    }
    ctx.on('app/started', async () => {
        await Promise.all([
            states.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            contests.createIndex({ docType: 1, endAt: 1, beginAt: 1 }, { partialFilterExpression: { docType: DocumentModel.TYPE_CONTEST } }),
        ]).catch(warn);
        if (!stopped && !timer) {
            timer = setInterval(() => { void scan(); }, POLL);
            timer.unref();
            void scan();
        }
    });
    ctx.effect(() => () => { stopped = true; if (timer) clearInterval(timer); });
    return scan;
}
