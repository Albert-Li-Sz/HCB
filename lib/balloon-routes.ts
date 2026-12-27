import { deskGrant, isDesk } from './workstations';
import { serviceFilters, serviceSite, siteStationKey, stationContest } from './print-sites';
import { readSitePlan, siteScope } from './site-store';
import type { SitePlan } from './contest-sites';
import { checkRevision, contestHistory, revisions, RevisionConflict } from './contest-ops';
import { notStarted } from './desktop-print';
import { timeZone } from './time-zone';
/**
 * 气球配送 in Hydro: the contest's balloons (lib/balloons.ts) kept in MongoDB and in step with the
 * contest's journals, the management page for contest managers, a no-login page for volunteers,
 * and the receipt queue print servers take balloon tickets from (lib/print-routes.ts).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
    ContestModel, Context, getAlphabeticId, Handler, NotFoundError, ObjectId, param, PRIV, ProblemModel, Tdoc, Types, UserModel,
} from 'hydrooj';
import {
    BalloonError, balloonKey, balloonLook, defaultReceiptConfig, dueBalloons, firstBalloons, firstNumbers, normalizeBalloonSettings, pickTarget, problemColors,
    dispatchStopped, receiptBalloons, reconcile, ticketLines, ticketReady, ticketTargets, ticketsForSite, testTicketLines, zoneOf, type SiteTickets,
    type BalloonHoldContext, type BalloonSettings, type ReceiptConfig, type ReceiptPrinter, type StoredBalloon, type TicketStatus,
} from './balloons';
import { gbkAvailable, receiptJob, type ReceiptJob } from './escpos';
import { ONLINE_MS, preferenceOf, PrintError, seatOf, TICKET_CLAIM_MS, useSeatZone, type PrinterPreference } from './print';
import type { ContestLinks } from './links';
import { heldProblems, type JuryState } from './jury';
import { VERDICT_CHANGED } from './verdict-event';
import { resolverCodeBase } from './resolver-data';
import { awardsFor, toScriptJson, type BoardSettings } from './settings';
import { deliverySites, describeTeam, isTeamEntry, loadSeats, memberIds, type TeamEntry, type DeliverySite } from './teams';

interface SettingsDoc {
    _id: string;
    settings: Partial<BalloonSettings>;
    siteTickets?: SiteTickets[];
    token: string;
    siteDesks?: { siteId: string; token: string; tokenAt: Date }[];
    /** When the desk token was issued (absent on documents from early versions). */
    tokenAt?: Date;
    /** Bumped on every change, so pages poll cheaply. */
    revision: number;
    /** Resume scanning past tickets assigned to other servers, then wrap to the oldest. */
    ticketScan?: Record<string, { after: number; until: number }>;
    /** The last ticket number handed out. */
    seq: number;
    /** Secret seed of the teams' own colours (lib/balloons.ts teamPalette); never shown. */
    seed?: string;
    syncedAt?: Date;
    updatedAt?: Date;
}

interface BalloonDoc {
    _id: ObjectId;
    key: string;
    contest: string;
    domainId: string;
    tid: ObjectId;
    uid: number;
    pid: number;
    rid: string;
    submittedAt: Date;
    seq: number;
    state: 'active' | 'revoked';
    held: boolean;
    delivered: { at: Date; by: string } | null;
    ticket: { manualServer?: string; status: TicketStatus; claim?: string; report?: { server: string; status: string }; server?: string; printer?: string; claimedAt?: Date; printedAt?: Date; attempts: number; error?: string; prints: number };
    createdAt: Date;
}

/** A print server as the receipt queue sees it (lib/print-routes.ts ServerDoc). */
interface PrintServerDoc {
    _id: ObjectId;
    paused?: boolean;
    jobs?: string[];
    name: string;
    enabled: boolean;
    contests: string[];
    seatPrefixes: string[];
    lastSeen: Date | null;
    client: { version: string; capabilities?: string[] } | null;
    printers: { name: string; status: string; virtual?: boolean }[];
    preferences: Record<string, Partial<PrinterPreference>>;
}

export interface ReceiptQueue {
    /** Up to `limit` tickets for this print server's receipt printers, taken from the queue. */
    claim(serverId: string, now: number, limit?: number): Promise<ReceiptJob[]>;
    /** A ticket's result from the print client; false when the id is not a ticket this server holds. */
    report(id: string, serverId: string, status: 'printed' | 'failed' | 'released', printer: string, message: string): Promise<boolean | 'duplicate'>;
    testJob(id: string, serverName: string, printer: string, config: ReceiptConfig): ReceiptJob;
}

export interface BalloonScreenData {
    /** Balloons waiting for delivery, as the 气球配送图 lists them. */
    pending: { teamId: string; problemId: string; submissionId: string }[];
    /** `#rrggbb` per problem (index), '' when none is set. */
    colors: string[];
    /** The balloons' colours are not the problems' (teams' own colours, one first-solve balloon): the screen would tell. */
    withheld?: boolean;
}

const MAX_TICKET_ATTEMPTS = 3;
const newToken = () => randomBytes(24).toString('base64url');
const contestKey = (tdoc: Tdoc) => `${tdoc.domainId}/${tdoc.docId}`;
const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;

function holdContext(tdoc: Tdoc, settings: BalloonSettings, jury: JuryState | null, now = Date.now()): BalloonHoldContext {
    return {
        lockAt: tdoc.lockAt ? tdoc.lockAt.getTime() : null, locked: ContestModel.isLocked(tdoc, new Date(now)),
        stopped: dispatchStopped(settings.afterFreeze, tdoc, now), hold: settings.afterFreeze !== 'continue',
        encourage: settings.afterFreeze === 'encourage' ? settings.encourageCount : undefined,
        heldProblems: heldProblems(jury, tdoc.beginAt.getTime()),
    };
}

function toStored(doc: BalloonDoc): StoredBalloon {
    return {
        id: String(doc._id), key: doc.key, uid: doc.uid, pid: doc.pid, rid: doc.rid, submittedAt: new Date(doc.submittedAt).getTime(), seq: doc.seq,
        state: doc.state, held: doc.held, delivered: doc.delivered ? { at: new Date(doc.delivered.at).getTime(), by: doc.delivered.by } : null,
        ticket: {
            ...doc.ticket, claimedAt: doc.ticket.claimedAt ? new Date(doc.ticket.claimedAt).getTime() : undefined,
            printedAt: doc.ticket.printedAt ? new Date(doc.ticket.printedAt).getTime() : undefined,
        },
    };
}

/** Pure-side fields as MongoDB stores them (dates as dates). */
function toDocSet(set: Partial<StoredBalloon>) {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(set)) {
        if (key === 'submittedAt') out.submittedAt = new Date(value as number);
        else if (key === 'delivered') out.delivered = value ? { at: new Date((value as { at: number }).at), by: (value as { by: string }).by } : null;
        else if (key === 'ticket') {
            const ticket = value as StoredBalloon['ticket'];
            out.ticket = { ...ticket, ...ticket.claimedAt ? { claimedAt: new Date(ticket.claimedAt) } : {}, ...ticket.printedAt ? { printedAt: new Date(ticket.printedAt) } : {} };
        } else out[key] = value;
    }
    return out;
}

export function applyBalloons(ctx: Context, dependencies: {
    loadSettings: (tdoc: Tdoc) => Promise<BoardSettings>;
    /** The contest's no-login links, revoked together after the contest (lib/links.ts). */
    links?: ContestLinks<Tdoc>;
    /** 裁判操作: balloons of problems held from the public wait too (lib/jury.ts). */
    jury?: (tdoc: Tdoc) => Promise<JuryState>;
}) {
    const root = path.join(__dirname, '..');
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
    const raw = (name: string): any => ctx.db.collection(name as never);
    const history = contestHistory(ctx);
    const settingsColl = raw('xcpcio.balloon.settings');
    const balloons = raw('xcpcio.balloons');
    const printServers = raw('xcpcio.print.servers');
    const hydroBalloons = raw('contest.balloon');
    ctx.on('app/started', async () => {
        await balloons.createIndex({ key: 1 }, { unique: true }).catch(() => null);
        await balloons.createIndex({ contest: 1, seq: 1 }).catch(() => null);
        await balloons.createIndex({ 'ticket.status': 1, contest: 1, seq: 1 }).catch(() => null);
    });

    async function loadDoc(key: string): Promise<SettingsDoc> {
        await settingsColl.updateOne({ _id: key }, { $setOnInsert: { settings: {}, token: newToken(), tokenAt: new Date(), revision: 1, seq: 0, seed: newToken() } }, { upsert: true });
        return (await withSeed(await settingsColl.findOne({ _id: key })))!;
    }
    /** Documents from early versions have no seed: give them one, once (a concurrent first use keeps the winner's). */
    async function withSeed(doc: SettingsDoc | null): Promise<SettingsDoc | null> {
        if (!doc || doc.seed) return doc;
        await settingsColl.updateOne({ _id: doc._id, seed: { $exists: false } }, { $set: { seed: newToken() } });
        return settingsColl.findOne({ _id: doc._id });
    }
    /** Colour and first-solve mark of every balloon in `stored`, as staff hand them out. */
    function looks(tdoc: Tdoc, settings: BalloonSettings, doc: SettingsDoc, stored: { key: string; uid: number; pid: number; submittedAt: number; seq: number }[], first: Set<string>, numberFirstBefore?: number) {
        const context = { settings, pids: tdoc.pids, colors: problemColors(settings, tdoc.pids, tdoc.balloon as Record<string, unknown> | undefined),
            seed: doc.seed || doc._id, first, numbers: firstNumbers(stored, first, numberFirstBefore) };
        return new Map(stored.map((balloon) => [balloon.key, balloonLook(balloon, context)]));
    }
    const bump = (key: string) => settingsColl.updateOne({ _id: key }, { $inc: { revision: 1 } });
    const resetToken = async (key: string) => {
        const token = newToken();
        await settingsColl.updateOne({ _id: key }, {
            $set: { token, tokenAt: new Date() }, $unset: { siteDesks: '' }, $inc: { revision: 1 },
        });
        return token;
    };
    async function siteDeskToken(key: string, doc: SettingsDoc, siteId: string, reset = false) {
        const existing = doc.siteDesks?.find(d => d.siteId === siteId);
        if (existing && !reset) return existing.token;
        const desk = { siteId, token: newToken(), tokenAt: new Date() };
        const result = await settingsColl.updateOne({ _id: key, token: doc.token,
            ...(existing ? { siteDesks: { $elemMatch: { siteId, token: existing.token } } } : { 'siteDesks.siteId': { $ne: siteId } }) },
        { ...(existing ? { $set: { 'siteDesks.$': desk } } : { $push: { siteDesks: desk } }), $inc: { revision: 1 } });
        if (result.matchedCount) return desk.token;
        if (reset) throw new BalloonError('链接已变化，请刷新后重新确认', 409);
        const current = (await loadDoc(key)).siteDesks?.find(d => d.siteId === siteId);
        if (!current) throw new BalloonError('链接已重置，请刷新页面', 409);
        return current.token;
    }
    const settingsOf = (doc: SettingsDoc | null, tdoc: Tdoc) => normalizeBalloonSettings(doc?.settings || {}, tdoc.pids);

    dependencies.links?.add({
        id: 'balloons', label: '气球台',
        async status(tdoc) {
            const doc: SettingsDoc | null = await settingsColl.findOne({ _id: contestKey(tdoc) });
            return { count: doc ? 1 + (doc.siteDesks?.length || 0) : 0, issuedAt: doc?.tokenAt ?? null };
        },
        // Desks poll with their token, so open ones stop at their next refresh.
        async revoke(tdoc) {
            const doc: SettingsDoc | null = await settingsColl.findOne({ _id: contestKey(tdoc) }, { projection: { 'siteDesks.siteId': 1 } });
            if (!doc) return 0;
            await resetToken(contestKey(tdoc));
            return 1 + (doc.siteDesks?.length || 0);
        },
    });

    /** Teams with what staff need: name, school, members, seat; members of a team map to it. */
    type BalloonTeams = Map<number, { name: string; school: string; members: string[]; seat: string; location?: DeliverySite; unofficial: boolean }>;
    const teamCache = new Map<string, { at: number; revision?: number; value: Promise<{ teams: BalloonTeams; labPublished?: true }> }>();
    ctx.on('hcb/seats-changed', async (key) => {
        const contest = stationContest(key);
        teamCache.delete(contest);
        await bump(contest);
    });
    function contestTeams(tdoc: Tdoc, plan: SitePlan | null) {
        const key = contestKey(tdoc);
        const now = Date.now();
        for (const [k, item] of teamCache) if (now - item.at >= 10_000) teamCache.delete(k);
        const cached = teamCache.get(key);
        if (cached && cached.revision === plan?.revision && now - cached.at < 10_000) return cached.value;
        const value = (async () => {
            const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId })
                .project<TeamEntry & { unrank?: boolean }>({ uid: 1, members: 1, displayName: 1, unrank: 1 }).toArray();
            const uids = [...entries.map((entry) => entry.uid), ...memberIds(tdoc, entries)];
            const [users, seats] = await Promise.all([UserModel.getList(tdoc.domainId, uids), loadSeats(ctx.db, uids, tdoc, undefined, plan)]);
            const teams: BalloonTeams = new Map();
            for (const entry of entries) {
                const team = describeTeam(entry, users, true);
                if (!team) continue;
                const location = seats.locations?.get(entry.uid);
                teams.set(entry.uid, {
                    name: team.name, school: team.school || '', members: team.members || [], unofficial: !!entry.unrank,
                    location, seat: seatOf(seats, entry.uid, isTeamEntry(entry) ? entry.members : [])
                        || (location ? location.siteName + ' · ' + location.section + ' 区（未排座）' : ''),
                });
            }
            return { teams, labPublished: seats.labPublished };
        })();
        value.catch(() => { if (teamCache.get(key)?.value === value) teamCache.delete(key); });
        teamCache.set(key, { at: Date.now(), revision: plan?.revision, value });
        return value;
    }

    // ---------------------------------------------------------------- Keeping balloons in step

    /**
     * Brings the stored balloons in line with the contest's journals. One process at a time per
     * contest (a lease on the settings document); returns `'synced'` on completion, `'busy'` when
     * another process holds the lease, or `'skip'` when disabled/deleted so callers do not retry forever.
     */
    async function sync(key: string, soon = false): Promise<'synced' | 'busy' | 'skip'> {
        const now = Date.now();
        const minGap = soon ? 1500 : 4000;
        const leaseMs = 15_000;
        // This run's own lease: released at the end only if no other process has taken it over meanwhile.
        const leaseUntil = new Date(now + leaseMs);
        const lease = await settingsColl.findOneAndUpdate(
            {
                _id: key, 'settings.enabled': true,
                $and: [
                    { $or: [{ syncedAt: { $exists: false } }, { syncedAt: { $lt: new Date(now - minGap) } }] },
                    { $or: [{ syncLeaseUntil: { $exists: false } }, { syncLeaseUntil: { $lt: new Date(now) } }] },
                ],
            },
            { $set: { syncedAt: new Date(now), syncLeaseUntil: leaseUntil } }, { returnDocument: 'after' },
        ) as SettingsDoc | null;
        if (!lease) {
            const existing = await settingsColl.findOne({ _id: key }, { projection: { 'settings.enabled': 1 } }) as { settings?: { enabled?: boolean } } | null;
            return existing?.settings?.enabled ? 'busy' : 'skip';
        }
        try {
            const [domainId, tid] = key.split('/');
            const tdoc = await ContestModel.get(domainId, new ObjectId(tid));
            if (!tdoc || tdoc.rule !== 'acm') return 'skip';
            const settings = settingsOf(lease, tdoc);
            const [entries, stored, sent, jury, plan] = await Promise.all([
                ContestModel.getMultiStatus(domainId, { docId: tdoc.docId }).project({ uid: 1, journal: 1 }).toArray(),
                balloons.find({ contest: key }).toArray() as Promise<BalloonDoc[]>,
                hydroBalloons.find({ domainId, tid: tdoc.docId, sent: { $exists: true } }).project({ uid: 1, pid: 1 }).toArray() as Promise<{ uid: number; pid: number }[]>,
                dependencies.jury?.(tdoc) ?? null,
                readSitePlan(ctx, tdoc),
            ]);
            // The first solve is contest-wide. A remote first solve must not
            // turn the second solve into an onsite first-solve ticket.
            const locations = deliverySites(plan);
            const due = dueBalloons(key, tdoc, entries as never);
            const { inserts, updates } = reconcile(stored.map(toStored), due, {
                ...holdContext(tdoc, settings, jury), now, tickets: settings.tickets.enabled,
                takesTickets: locations ? uid => {
                    const location = locations.get(uid);
                    return location?.team === uid && ticketsForSite(settings.tickets, lease.siteTickets, location.siteId).enabled;
                } : undefined,
                hydroSent: new Set(sent.map((row) => balloonKey(key, row.uid, row.pid))),
            });
            if (inserts.length) {
                const counter = await settingsColl.findOneAndUpdate({ _id: key }, { $inc: { seq: inserts.length } }, { returnDocument: 'after' }) as SettingsDoc;
                const first = counter.seq - inserts.length + 1;
                const docs = inserts.map((balloon, index) => ({
                    _id: new ObjectId(), contest: key, domainId, tid: tdoc.docId, seq: first + index, createdAt: new Date(now), ...toDocSet(balloon),
                }));
                // Only ignore duplicate-key races (11000); surface real write failures.
                await balloons.insertMany(docs, { ordered: false }).catch((error: { code?: number; writeErrors?: { code?: number }[] }) => {
                    const onlyDup = error?.code === 11000 && (!error.writeErrors || error.writeErrors.every((entry) => entry.code === 11000));
                    if (!onlyDup) throw error;
                });
            }
            for (const update of updates) {
                const { ticket, ...otherFields } = toDocSet(update.set);
                if (Object.keys(otherFields).length) {
                    await balloons.updateOne({ _id: new ObjectId(update.id) }, { $set: otherFields });
                }
                // Guard ticket transitions so sync never clobbers a concurrently claimed/printed receipt.
                if (ticket && typeof ticket === 'object') {
                    const next = ticket as { status?: string; attempts?: number };
                    if (next.status === 'pending' || next.status === 'none') {
                        await balloons.updateOne(
                            { _id: new ObjectId(update.id), 'ticket.status': { $nin: ['printing', 'printed'] } },
                            // A restored balloon's ticket starts its attempts afresh (reconcile sets attempts: 0).
                            { $set: { 'ticket.status': next.status, ...next.status === 'pending' && next.attempts === 0 ? { 'ticket.attempts': 0 } : {} } },
                        );
                    }
                }
            }
            if (inserts.length || updates.length) await bump(key);
            return 'synced';
        } finally {
            await settingsColl.updateOne({ _id: key, syncLeaseUntil: leaseUntil }, { $unset: { syncLeaseUntil: '' } }).catch(() => null);
        }
    }

    // The process that judged a record learns of it first (Hydro's record/judge), after the journal is saved.
    const enabled = { keys: new Set<string>(), at: 0 };
    async function enabledKeys() {
        if (Date.now() - enabled.at > 10_000) {
            const docs = await settingsColl.find({ 'settings.enabled': true }).project({ _id: 1 }).toArray() as { _id: string }[];
            enabled.keys = new Set(docs.map((doc) => doc._id));
            enabled.at = Date.now();
        }
        return enabled.keys;
    }
    const scheduled = new Map<string, NodeJS.Timeout>();
    let disposed = false;
    function schedule(key: string, delay = 300, attempts = 0) {
        if (disposed || scheduled.has(key) || attempts >= 10) return;
        const timer = setTimeout(async () => {
            scheduled.delete(key);
            if (disposed) return;
            // Only retry when another process actively held the lease; never loop if disabled/deleted/errored.
            const outcome = await sync(key, true).catch(() => 'skip' as const);
            if (outcome === 'busy') schedule(key, 1200, attempts + 1);
        }, delay);
        timer.unref?.();
        scheduled.set(key, timer);
    }
    const judged = async (rdoc: { domainId?: string; contest?: unknown } | null) => {
        if (!rdoc?.contest || !rdoc.domainId) return;
        const key = `${rdoc.domainId}/${rdoc.contest}`;
        if ((await enabledKeys().catch(() => new Set<string>())).has(key)) schedule(key);
    };
    ctx.on('record/judge', judged);
    // A verdict changed by hand gives or takes a balloon too.
    ctx.on(VERDICT_CHANGED, judged);
    // Everything else (events another process missed, the freeze and its end): every few seconds while it matters.
    const sweeper = setInterval(async () => {
        try {
            const now = Date.now();
            for (const key of await enabledKeys()) {
                const [domainId, tid] = key.split('/');
                const tdoc = await ContestModel.get(domainId, new ObjectId(tid)).catch(() => null);
                if (!tdoc || now < tdoc.beginAt.getTime() - 30 * 60_000) continue;
                // After the contest only until the board is unlocked (held balloons) or a few hours have passed.
                if (now > tdoc.endAt.getTime() + 6 * 3600_000 && !ContestModel.isLocked(tdoc)) continue;
                await sync(key);
            }
            // Tickets a client claimed and never reported go back to the queue.
            await balloons.updateMany({ ...notStarted, 'ticket.status': 'printing', 'ticket.claimedAt': { $lt: new Date(now - TICKET_CLAIM_MS) } },
                { $set: { 'ticket.status': 'pending' }, $unset: { 'ticket.server': '', 'ticket.claimedAt': '' } });
        } catch { /* the next round tries again */ }
    }, 5000);
    sweeper.unref?.();
    ctx.effect(() => () => {
        disposed = true;
        clearInterval(sweeper);
        for (const timer of scheduled.values()) clearTimeout(timer);
        scheduled.clear();
    });
    ctx.on('contest/del', (domainId: string, tid: ObjectId) => {
        const key = `${domainId}/${tid}`;
        const timer = scheduled.get(key);
        if (timer) { clearTimeout(timer); scheduled.delete(key); }
        teamCache.delete(key);
        enabled.at = 0;
        void Promise.all([settingsColl.deleteOne({ _id: key }), balloons.deleteMany({ contest: key })]).catch(() => null);
    });
    ctx.on('domain/delete', (domainId: string) => {
        const pattern = new RegExp(`^${domainId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
        enabled.at = 0;
        void Promise.all([settingsColl.deleteMany({ _id: pattern }), balloons.deleteMany({ domainId })]).catch(() => null);
    });

    // ---------------------------------------------------------------- Receipt printers

    async function receiptPrinters(now: number, key?: string | string[]): Promise<ReceiptPrinter[]> {
        const scope = Array.isArray(key) ? { contests: { $in: key } }
            : key ? { $or: [{ contests: key }, { contests: { $size: 0 } }, { contests: { $exists: false } }] } : {};
        const docs = await printServers.find(scope).project({
            name: 1, enabled: 1, lastSeen: 1, paused: 1, jobs: 1, contests: 1, seatPrefixes: 1,
            'client.capabilities': 1, printers: 1, preferences: 1,
        }).toArray() as PrintServerDoc[];
        return docs.flatMap((doc) => {
            const online = doc.enabled && !!doc.lastSeen && now - new Date(doc.lastSeen).getTime() < ONLINE_MS;
            const capable = !!doc.client?.capabilities?.includes('receipt') && (!doc.jobs || doc.jobs.includes('receipts'));
            const reported = new Map(doc.printers.map((printer) => [printer.name, printer]));
            const names = [...new Set([...doc.printers.map((printer) => printer.name), ...Object.keys(doc.preferences || {})])];
            return names.flatMap((name) => {
                const preference = preferenceOf(doc.preferences?.[name] as PrinterPreference | undefined, () => ({
                    enabled: !reported.get(name)?.virtual, weight: 1, kind: 'document', receipt: defaultReceiptConfig(),
                }));
                if (preference.kind !== 'receipt') return [];
                const status = reported.get(name)?.status || 'missing';
                return [{
                    server: String(doc._id), serverName: doc.name, printer: name, contests: doc.contests || [], seatPrefixes: doc.seatPrefixes || [],
                    usable: online && !doc.paused && capable && preference.enabled && reported.has(name) && !['offline', 'error', 'paused'].includes(status),
                    config: preference.receipt, online, capable, status,
                } as ReceiptPrinter & { online: boolean; capable: boolean; status: string }];
            });
        });
    }

    /** The contest's dispatchable balloons and their paper appearance. */
    async function ticketContext(key: string) {
        const doc = await withSeed(await settingsColl.findOne({ _id: key }) as SettingsDoc | null);
        const [domainId, tid] = key.split('/');
        const tdoc = await ContestModel.get(domainId, new ObjectId(tid));
        if (!doc || !tdoc || tdoc.rule !== 'acm') return null;
        const settings = settingsOf(doc, tdoc);
        const plan = await readSitePlan(ctx, tdoc);
        const [{ teams, labPublished }, pdict, active, board, jury] = await Promise.all([
            contestTeams(tdoc, plan),
            ProblemModel.getList(domainId, tdoc.pids, true, false, ['docId', 'title'] as never) as Promise<Record<number, { title?: string }>>,
            balloons.find({ contest: key, state: 'active' }).project({
                key: 1, uid: 1, pid: 1, rid: 1, submittedAt: 1, state: 1, seq: 1, held: 1,
            }).toArray() as Promise<Pick<BalloonDoc, 'key' | 'uid' | 'pid' | 'rid' | 'submittedAt' | 'state' | 'seq' | 'held'>[]>,
            dependencies.loadSettings(tdoc),
            dependencies.jury?.(tdoc) ?? null,
        ]);
        const unofficialFirst = awardsFor(board, 'all').unofficialFirstSolve;
        const { visible, first, numberFirstBefore } = receiptBalloons(
            active.map((balloon) => ({ ...balloon, submittedAt: new Date(balloon.submittedAt).getTime() })), holdContext(tdoc, settings, jury),
            (uid) => unofficialFirst || !teams.get(uid)?.unofficial);
        const look = looks(tdoc, settings, doc, visible, first, numberFirstBefore);
        return { tdoc, settings, plan, siteTickets: doc.siteTickets, teams, labPublished, pdict, visible, look,
            visibleRecords: new Map(visible.map((balloon) => [balloon.key, balloon.rid])) };
    }

    function ticketFor(balloon: BalloonDoc, context: NonNullable<Awaited<ReturnType<typeof ticketContext>>>, target: ReceiptPrinter, now: number) {
        const { tdoc } = context;
        const index = tdoc.pids.indexOf(balloon.pid);
        const team = context.teams.get(balloon.uid);
        const label = getAlphabeticId(index);
        const appearance = context.look.get(balloon.key);
        const solved = context.visible.filter((other) => other.uid === balloon.uid).map((other) => tdoc.pids.indexOf(other.pid))
            .filter((value) => value >= 0).sort((a, b) => a - b).map((value) => getAlphabeticId(value));
        const lines = ticketLines({
            contest: tdoc.title, seq: balloon.seq, seat: team?.seat || '', label, problemTitle: context.pdict[balloon.pid]?.title || '',
            color: appearance?.color ?? null, first: appearance?.first ?? false, firstLabel: appearance?.firstLabel || '', team: team?.name || `UID ${balloon.uid}`, school: team?.school || '',
            members: team?.members || [], unofficial: !!team?.unofficial, submittedAt: new Date(balloon.submittedAt).getTime(), beginAt: tdoc.beginAt.getTime(),
            solved, printedAt: now, copy: (balloon.ticket.prints || 0) + 1,
        }, ticketsForSite(context.settings.tickets, context.siteTickets, team?.location?.siteId));
        return receiptJob(`balloon-${balloon._id}.${balloon.ticket.claim}`, `气球 #${balloon.seq} · ${team?.seat || '无座位'} · ${label}`, target.printer, lines, target.config);
    }

    const receipts: ReceiptQueue = {
        async claim(serverId, now, limit = 10) {
            const printers = await receiptPrinters(now);
            if (!printers.some((printer) => printer.server === serverId && printer.usable)) return [];
            const contests = await settingsColl.find({ 'settings.enabled': true, 'settings.tickets.enabled': true }).project({ _id: 1, seq: 1, ticketScan: 1 }).toArray() as SettingsDoc[];
            const jobs: ReceiptJob[] = [];
            for (const doc of contests) {
                if (jobs.length >= limit) break;
                const scan = doc.ticketScan?.[serverId];
                const field = `ticketScan.${serverId}`;
                const pending = { contest: doc._id, 'ticket.status': 'pending', state: 'active', held: false, delivered: null };
                const waiting = await balloons.find({ ...pending, ...(scan ? { seq: { $gt: scan.after, $lte: scan.until } } : {}) })
                    .sort({ seq: 1 }).limit(50).toArray() as BalloonDoc[];
                if (!waiting.length) {
                    if (scan) await settingsColl.updateOne({ _id: doc._id }, { $unset: { [field]: '' } });
                    continue;
                }
                const context = await ticketContext(doc._id);
                if (!context?.settings.enabled || !context.settings.tickets.enabled || dispatchStopped(context.settings.afterFreeze, context.tdoc, now)) continue;
                let taken = 0, after = 0;
                for (const balloon of waiting) {
                    if (jobs.length >= limit) break;
                    after = balloon.seq;
                    if (!ticketReady(toStored(balloon)) || context.visibleRecords.get(balloon.key) !== balloon.rid) continue;
                    const team = context.teams.get(balloon.uid);
                    const location = team?.location;
                    if (context.plan && (!location || location.team !== balloon.uid)) continue;
                    const tickets = ticketsForSite(context.settings.tickets, context.siteTickets, location?.siteId);
                    if (!tickets.enabled) continue;
                    const key = siteStationKey(doc._id, location?.siteId || '');
                    const local = location ? printers.filter(p => p.contests.includes(key)) : printers;
                    const seat = location ? location.seat || '' : team?.seat || '';
                    const manual = balloon.ticket.manualServer;
                    const options = manual ? local.filter(p => p.usable && p.server === manual && p.contests.includes(key))
                        : ticketTargets(balloon, seat, key, tickets.rules, local, useSeatZone(location, context.labPublished)).printers;
                    const target = pickTarget(String(balloon._id), options);
                    if (!target || target.server !== serverId) continue;
                    if (dispatchStopped(context.settings.afterFreeze, context.tdoc)) break;
                    const claimed = await balloons.findOneAndUpdate({ _id: balloon._id, rid: balloon.rid, ...pending, ...notStarted, 'ticket.manualServer': manual ?? null }, {
                        $set: { 'ticket.claim': String(new ObjectId()), 'ticket.status': 'printing', 'ticket.server': serverId, 'ticket.printer': target.printer, 'ticket.claimedAt': new Date(now) },
                        $unset: { 'ticket.report': '' },
                    }, { returnDocument: 'after' }) as BalloonDoc | null;
                    if (!claimed) continue; // another server took it
                    jobs.push(ticketFor(claimed, context, target, now));
                    taken++;
                }
                const until = scan?.until ?? doc.seq;
                if (after < until && (waiting.length === 50 || after < waiting[waiting.length - 1].seq)) {
                    await settingsColl.updateOne({ _id: doc._id }, { $set: { [field]: { after, until } } });
                } else if (scan) await settingsColl.updateOne({ _id: doc._id }, { $unset: { [field]: '' } });
                if (taken) await bump(doc._id);
            }
            return jobs;
        },
        async report(id, serverId, status, printer, message) {
            const match = /^balloon-([a-f\d]{24})(?:\.([a-f\d]{24}))?$/i.exec(id);
            if (!match) return false;
            const identity = { _id: new ObjectId(match[1]), 'ticket.claim': match[2] ?? { $exists: false } };
            const filter = {
                ...identity, 'ticket.server': serverId, 'ticket.status': 'printing',
                ...(status === 'printed' ? { $or: [notStarted, { 'xcpcioGuard.printer': printer }] } : notStarted),
            };
            const balloon = await balloons.findOne(identity) as BalloonDoc | null;
            if (match[2] && balloon?.ticket.report?.server === serverId && balloon.ticket.report.status === status) return 'duplicate';
            if (!balloon || balloon.ticket.server !== serverId || balloon.ticket.status !== 'printing') return false;
            const report = { server: serverId, status };
            let result: { matchedCount?: number };
            if (status === 'released') {
                result = await balloons.updateOne(filter, { $set: { 'ticket.report': report, 'ticket.status': 'pending' }, $unset: { 'ticket.server': '', 'ticket.claimedAt': '' } });
            } else if (status === 'printed') {
                result = await balloons.updateOne(filter, {
                    $set: { 'ticket.report': report, 'ticket.status': 'printed', 'ticket.printer': printer || balloon.ticket.printer, 'ticket.printedAt': new Date(), 'ticket.attempts': 0 },
                    $inc: { 'ticket.prints': 1 }, $unset: { 'ticket.claimedAt': '', 'ticket.error': '', xcpcioGuard: '' },
                });
            } else {
                const attempts = (balloon.ticket.attempts || 0) + 1;
                result = await balloons.updateOne(filter, attempts < MAX_TICKET_ATTEMPTS
                    ? { $set: { 'ticket.report': report, 'ticket.status': 'pending', 'ticket.attempts': attempts, 'ticket.error': message }, $unset: { 'ticket.server': '', 'ticket.claimedAt': '' } }
                    : { $set: { 'ticket.report': report, 'ticket.status': 'failed', 'ticket.attempts': attempts, 'ticket.error': message }, $unset: { 'ticket.claimedAt': '' } });
            }
            if (!result.matchedCount) return false;
            await bump(balloon.contest);
            return true;
        },
        testJob(id, serverName, printer, config) {
            return receiptJob(id, `测试小票 · ${serverName}`, printer, testTicketLines(serverName, printer, config), config);
        },
    };

    /** Saves a contest's balloon settings (the balloon page and 赛事中控), retrying on concurrent revision updates. */
    async function saveSettings(tdoc: Tdoc, input: unknown, uid: number, base?: unknown, reason = '气球配送设置') {
        const key = contestKey(tdoc);
        for (let attempt = 0; attempt < 6; attempt++) {
            const doc = await loadDoc(key);
            const before = settingsOf(doc, tdoc);
            checkRevision(before, base);
            const settings = normalizeBalloonSettings(input, tdoc.pids, before);
            const resetSites = doc.siteTickets && before.tickets.enabled !== settings.tickets.enabled;
            const siteTickets = resetSites ? doc.siteTickets?.map(s => ({ ...s, tickets: { ...s.tickets, enabled: settings.tickets.enabled } })) : undefined;
            const result = await settingsColl.updateOne(
                { _id: key, revision: doc.revision },
                { $set: { settings, ...(siteTickets ? { siteTickets } : {}), updatedAt: new Date() }, $inc: { revision: 1 }, $unset: { syncedAt: '' } },
            );
            if (!result.matchedCount) continue;
            await history.write(tdoc, uid, '气球配送', reason, before, settings);
            // Tickets switched off: those still waiting are not printed later by surprise.
            if (before.tickets.enabled && !settings.tickets.enabled) await balloons.updateMany({ contest: key, 'ticket.status': 'pending' }, { $set: { 'ticket.status': 'none' } });
            enabled.at = 0;
            // Settings have committed. The regular synchronizer retries a transient delivery failure.
            if (settings.enabled) await sync(key).catch(async error => {
                console.warn('[xcpcio] 气球同步延迟', error);
                await history.write(tdoc, uid, '气球同步延迟', '配置已保存，等待再次同步', {}, {}, true);
            });
            return settings;
        }
        throw new BalloonError('其他管理员正在修改气球设置，请重试', 409);
    }

    async function saveLocalTickets(tdoc: Tdoc, plan: SitePlan, siteId: string, input: unknown, uid: number, base: unknown) {
        const key = contestKey(tdoc);
        const sites = plan.sites.filter(s => s.sections.some(r => r.kind === 'onsite'));
        const site = sites.find(s => s.id === siteId);
        if (!site) throw new BalloonError('当前考点不提供现场小票', 403);
        for (let attempt = 0; attempt < 6; attempt++) {
            const doc = await loadDoc(key);
            const settings = settingsOf(doc, tdoc);
            const before = ticketsForSite(settings.tickets, doc.siteTickets, siteId);
            checkRevision({ siteId, tickets: before }, base);
            const next = normalizeBalloonSettings({ tickets: input }, tdoc.pids, { ...settings, tickets: before }).tickets;
            const siteTickets = sites.map(s => ({ siteId: s.id, tickets: s.id === siteId ? next
                : ticketsForSite(settings.tickets, doc.siteTickets, s.id) }));
            settings.tickets.enabled = siteTickets.some(s => s.tickets.enabled);
            const result = await settingsColl.updateOne({ _id: key, revision: doc.revision }, {
                $set: { siteTickets, settings, updatedAt: new Date() }, $inc: { revision: 1 }, $unset: { syncedAt: '' },
            });
            if (!result.matchedCount) continue;
            if (before.enabled && !next.enabled) await balloons.updateMany({
                contest: key, ...serviceFilters(plan, siteId).receipts, 'ticket.status': 'pending',
            }, { $set: { 'ticket.status': 'none' } });
            await history.write(tdoc, uid, '气球小票', site.name + ' · 小票分单', { tickets: before }, { tickets: next });
            return { tickets: next };
        }
        throw new BalloonError('考点分单规则已变化，请刷新后重试', 409);
    }

    // ---------------------------------------------------------------- Pages

    async function view(tdoc: Tdoc, doc: SettingsDoc, manager: boolean, plan: SitePlan | null, siteId = '', localDesk = false) {
        const settings = settingsOf(doc, tdoc);
        const key = contestKey(tdoc);
        const now = Date.now();
        const { teams: allTeams, labPublished } = await contestTeams(tdoc, plan);
        const teams = plan ? new Map([...allTeams].filter(([uid, team]) => team.location?.team === uid
            && (!siteId || team.location.siteId === siteId))) : allTeams;
        const pdict = await ProblemModel.getList(tdoc.domainId, tdoc.pids, true, false, ['docId', 'title'] as never) as Record<number, { title?: string }>;
        const all: BalloonDoc[] = await balloons.find({ contest: key }).sort({ seq: 1 }).toArray();
        const stored = plan ? all.filter(item => teams.has(item.uid)) : all;
        const board = await dependencies.loadSettings(tdoc);
        const printers: ReceiptPrinter[] = manager ? await receiptPrinters(now, plan
            ? plan.sites.map(s => siteStationKey(key, s.id)) : key) : [];
        const unofficialFirst = awardsFor(board, 'all').unofficialFirstSolve;
        const first = firstBalloons(all.map(toStored), (uid) => unofficialFirst || !allTeams.get(uid)?.unofficial);
        const look = looks(tdoc, settings, doc, all.map(toStored), first);
        const stopped = dispatchStopped(settings.afterFreeze, tdoc);
        const zoneFor = (uid: number) => {
            const team = teams.get(uid);
            return team?.location ? team.location.siteName + ' · ' + team.location.section : zoneOf(team?.seat || '', labPublished);
        };
        const backlog = new Map<string, { zone: string; count: number; inTransit: number; minutes: number }>();
        if (stopped) {
            for (const b of stored) {
                if (b.state !== 'active' || b.delivered) continue;
                const zone = zoneFor(b.uid) || '未分区';
                const row = backlog.get(zone) || { zone, count: 0, inTransit: 0, minutes: 0 };
                row.count++;
                if (b.ticket.status === 'printing' || b.ticket.status === 'printed') row.inTransit++;
                if (b.createdAt) row.minutes = Math.max(row.minutes, Math.floor((now - +b.createdAt) / 60000));
                backlog.set(zone, row);
            }
        }
        const serverNames = new Map(printers.map((printer) => [printer.server, printer.serverName]));
        const colors = problemColors(settings, tdoc.pids, tdoc.balloon as Record<string, unknown> | undefined);
        return {
            revision: doc.revision,
            contest: {
                title: tdoc.title, beginAt: tdoc.beginAt, endAt: tdoc.endAt, lockAt: tdoc.lockAt || null,
                locked: stopped || ContestModel.isLocked(tdoc), ended: ContestModel.isDone(tdoc),
            },
            backlog: [...backlog.values()],
            enabled: settings.enabled, tickets: ticketsForSite(settings.tickets, doc.siteTickets, siteId).enabled,
            afterFreeze: settings.afterFreeze, encourageCount: settings.encourageCount,
            firstStyle: settings.first.style, teamColors: settings.teamColors,
            problems: tdoc.pids.map((pid, index) => ({
                pid, label: getAlphabeticId(index), title: pdict[pid]?.title || '', color: colors[index],
            })),
            teams: [...teams].map(([uid, team]) => ({ uid, name: team.name, school: team.school, seat: team.seat, zone: zoneFor(uid), unofficial: team.unofficial })),
            balloons: stored.map((balloon) => ({
                id: String(balloon._id), uid: balloon.uid, pid: balloon.pid, seq: balloon.seq, at: balloon.submittedAt, state: balloon.state, held: balloon.held || (stopped && !balloon.delivered),
                first: first.has(balloon.key), delivered: balloon.delivered,
                // The colour handed out, when it is not the problem's (one first-solve balloon, the team's own colours).
                ...settings.teamColors || settings.first.style !== 'problem' ? { color: look.get(balloon.key)?.color ?? null, firstLabel: look.get(balloon.key)?.firstLabel || '' } : {},
                ticket: { status: balloon.ticket.status, printer: balloon.ticket.printer || '', server: serverNames.get(balloon.ticket.server || '') || '',
                    error: balloon.ticket.error || '', prints: balloon.ticket.prints || 0 },
            })),
            ...(localDesk && siteId ? { deskUrl: `${contestBase(tdoc)}/balloon-desk/${await siteDeskToken(key, doc, siteId)}` } : {}),
            ...manager ? {
                settings, deskUrl: `${contestBase(tdoc)}/balloon-desk/${doc.token}`, gbk: gbkAvailable(),
                hydroColors: tdoc.pids.map((pid) => tdoc.balloon?.[pid] ?? null),
                printers: printers.map((printer) => {
                    const extra = printer as ReceiptPrinter & { online: boolean; capable: boolean; status: string };
                    return { server: printer.server, serverName: printer.serverName, printer: printer.printer, usable: printer.usable, online: extra.online,
                        capable: extra.capable, status: extra.status, config: printer.config, seatPrefixes: printer.seatPrefixes, contests: printer.contests };
                }),
                contestKey: key,
            } : {},
        };
    }

    async function selectedBalloons(key: string, payload: Record<string, unknown>, plan: SitePlan | null, siteId: string) {
        const ids = Array.isArray(payload.ids) ? [...new Set(payload.ids)] : [];
        if (!ids.length || ids.length > 500 || ids.some(id => typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)))
            throw new BalloonError('请一次选择 1 至 500 个气球');
        const filter = { _id: { $in: ids.map(id => new ObjectId(id)) }, contest: key, ...serviceFilters(plan, siteId).receipts };
        if (plan && await balloons.countDocuments(filter) !== ids.length)
            throw new BalloonError('选择中包含非本考点的气球，请刷新后重试', 403);
        return filter;
    }

    async function deliver(tdoc: Tdoc, payload: Record<string, unknown>, by: string, staffUid: number, plan: SitePlan | null, siteId: string) {
        const key = contestKey(tdoc);
        const selected = await selectedBalloons(key, payload, plan, siteId);
        const undo = payload.undo === true;
        if (!undo && dispatchStopped(settingsOf(await loadDoc(key), tdoc).afterFreeze, tdoc))
            throw new BalloonError('本场已封榜，暂停配送，请核对在途气球', 409);
        const filter = { ...selected, ...(!undo ? { state: 'active', held: false } : {}) };
        if (undo) await balloons.updateMany(filter, { $set: { delivered: null } });
        else {
            await balloons.updateMany({ ...filter, delivered: null }, { $set: { delivered: { at: new Date(), by } } });
            // Delivered before its ticket came out: no ticket any more.
            await balloons.updateMany({ ...filter, 'ticket.status': 'pending' }, { $set: { 'ticket.status': 'none' } });
        }
        // Hydro's own balloon page shows the same (its records exist when the contest has balloon colours).
        const touched = await balloons.find(filter).project({ uid: 1, pid: 1 }).toArray() as BalloonDoc[];
        for (const balloon of touched) {
            await hydroBalloons.updateMany({ domainId: tdoc.domainId, tid: tdoc.docId, uid: balloon.uid, pid: balloon.pid },
                undo ? { $unset: { sent: '', sentAt: '' } } : { $set: { sent: staffUid, sentAt: new Date() } }).catch(() => null);
        }
        await bump(key);
        return { updated: touched.length };
    }

    async function reprint(tdoc: Tdoc, payload: Record<string, unknown>, plan: SitePlan | null, siteId: string) {
        const doc = await loadDoc(contestKey(tdoc));
        if (dispatchStopped(settingsOf(doc, tdoc).afterFreeze, tdoc)) throw new BalloonError('本场已封榜，暂停补打气球小票', 409);
        if (!ticketsForSite(settingsOf(doc, tdoc).tickets, doc.siteTickets, siteId).enabled)
            throw new BalloonError('请先在设置中开启小票打印');
        const filter: Record<string, unknown> = { contest: contestKey(tdoc), state: 'active', held: false, delivered: null,
            'ticket.status': { $ne: 'printing' }, ...serviceFilters(plan, siteId).receipts };
        if (payload.all !== true) {
            filter._id = (await selectedBalloons(contestKey(tdoc), payload, plan, siteId))._id;
        } else filter['ticket.status'] = { $in: ['none', 'failed'] };
        const result = await balloons.updateMany(filter, { $set: { 'ticket.status': 'pending', 'ticket.attempts': 0 }, $unset: { 'ticket.error': '', 'ticket.server': '' } });
        await bump(contestKey(tdoc));
        return { updated: result.modifiedCount };
    }

    abstract class BalloonBase extends Handler {
        tdoc!: Tdoc;
        plan: SitePlan | null = null;
        siteId = '';

        payload(input: string): Record<string, unknown> {
            if (input.length > 200000) throw new BalloonError('请求内容过大');
            try {
                const value = JSON.parse(input);
                return value && typeof value === 'object' ? value : {};
            } catch { throw new BalloonError('请求格式无效'); }
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | BalloonError) {
            if (error instanceof BalloonError || error instanceof RevisionConflict || error instanceof PrintError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    /** Contest managers: the same people as for 大屏, 滚榜 and 直播. */
    abstract class ManagerBase extends BalloonBase {
        manager = false;
        localDesk = false;
        sites: { id: string; name: string }[] = [];
        siteName = '';

        requireContest() {
            if (!this.manager) throw new BalloonError('该设置会影响所有考点，请联系比赛管理员', 403);
        }

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            if (!this.user._id) throw new BalloonError('请登录比赛管理账号', 403);
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (tdoc.rule !== 'acm') throw new BalloonError('气球配送仅支持 ACM 比赛');
            this.tdoc = tdoc;
            this.plan = await readSitePlan(ctx, tdoc);
            const access = await siteScope(ctx, tdoc, this.user, this.plan);
            const desktop = isDesk(this, tdoc);
            const read = this.request.method?.toUpperCase() === 'GET';
            const requested = read ? this.request.query?.siteId
                : this.request.body?.siteId ?? (!desktop ? this.request.query?.siteId : undefined);
            const bound = deskGrant(this)?.siteIds;
            const site = serviceSite(this.plan, access, requested, desktop && !bound, !desktop);
            if (bound && !bound.includes(site.id)) throw new BalloonError('该工作站无权管理这个考点', 403);
            this.siteId = this.plan ? site.id : '';
            this.siteName = this.plan ? site.name : '';
            this.manager = access.contest && !this.siteId;
            this.localDesk = !!this.siteId && !desktop && site.onsite;
            this.sites = (this.plan?.sites || []).filter(s => (access.contest || access.siteIds.includes(s.id))
                && s.sections.some(r => r.kind === 'onsite')).map(s => ({ id: s.id, name: s.name }));
            if (access.contest && this.plan) this.sites.unshift({ id: '', name: '全部考点' });
            if (!site.onsite && !read) throw new BalloonError('线上分区不配送气球', 403);
        }
    }

    class BalloonsHandler extends ManagerBase {
        async get() {
            await loadDoc(contestKey(this.tdoc));
            const base = `${contestBase(this.tdoc)}/balloons`;
            const suffix = this.siteId ? '?siteId=' + encodeURIComponent(this.siteId) : '';
            this.response.template = 'xcpcio_balloons.html';
            this.response.body = {
                tdoc: this.manager ? this.tdoc : { title: this.tdoc.title, docId: this.tdoc.docId, domainId: this.tdoc.domainId },
                codeBase, desk: false, local: !this.manager,
                runtimeJson: toScriptJson({ timeZone: timeZone(), mode: this.manager ? 'manager' : 'site',
                    siteId: this.siteId, sites: this.sites, siteName: this.siteName, base: base + suffix, dataUrl: `${base}/data${suffix}`,
                    contestUrl: contestBase(this.tdoc), printersUrl: '/manage/xcpcio-printers', title: this.tdoc.title }),
            };
        }

        @param('payload', Types.String)
        async postEnable(_domainId: string, input: string) {
            this.requireContest();
            await saveSettings(this.tdoc, { enabled: this.payload(input).enabled === true }, this.user._id);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postSettings(_domainId: string, input: string) {
            this.requireContest();
            const settings = this.payload(input).settings as Partial<BalloonSettings>;
            // Web controls the feature switch only. Do not overwrite dispatch changes
            // made by a Desktop while a browser has an older settings form open.
            const { tickets, ...other } = settings || {};
            const toggle = typeof tickets?.enabled === 'boolean' ? { tickets: { enabled: tickets.enabled } } : {};
            this.response.body = { settings: await saveSettings(this.tdoc, { ...other, ...toggle }, this.user._id) };
        }

        @param('payload', Types.String)
        async postDeliver(_domainId: string, input: string) {
            this.response.body = await deliver(this.tdoc, this.payload(input), this.user.uname, this.user._id, this.plan, this.siteId);
        }

        @param('payload', Types.String)
        async postReprint(_domainId: string, input: string) {
            if (!isDesk(this, this.tdoc, 'balloons')) throw new BalloonError('请在 HCB Desktop 补打', 403);
            this.response.body = await reprint(this.tdoc, this.payload(input), this.plan, this.siteId);
        }

        async postResetToken() {
            if (!this.localDesk) this.requireContest();
            const key = contestKey(this.tdoc);
            const doc = await loadDoc(key);
            const token = this.localDesk ? await siteDeskToken(key, doc, this.siteId, true) : await resetToken(key);
            this.response.body = { deskUrl: `${contestBase(this.tdoc)}/balloon-desk/${token}` };
        }
    }

    class TicketDispatch extends ManagerBase {
        private async dispatch() {
            if (!isDesk(this, this.tdoc, 'receipts')) throw new BalloonError('请使用获气球小票权限的 Desktop', 403);
            const key = contestKey(this.tdoc);
            const station = siteStationKey(key, this.siteId);
            const [doc, all] = await Promise.all([loadDoc(key), receiptPrinters(Date.now(), station)]);
            const current = settingsOf(doc, this.tdoc);
            const printers = all.filter(p => p.contests.includes(station)).map(({ server, serverName, printer, usable }) =>
                ({ server, serverName, printer, usable }));
            const tickets = ticketsForSite(current.tickets, doc.siteTickets, this.siteId);
            return { tickets, versions: revisions(this.siteId ? { siteId: this.siteId, tickets } : current), printers,
                problems: this.tdoc.pids.map((pid, i) => ({ pid, label: getAlphabeticId(i) })) };
        }
        async get() { this.response.body = await this.dispatch(); }
        async post() {
            const { printers, problems } = await this.dispatch();
            const { tickets, versions } = this.request.body;
            if (!versions || !Array.isArray(tickets?.rules) || tickets.rules.length > 30) throw new BalloonError('请先读取最新的分单设置');
            for (const rule of tickets.rules) {
                if (!Array.isArray(rule?.printers) || rule.printers.length > 20 || !rule.printers.every((p: { server: string; printer: string }) =>
                    printers.some(d => p?.server === d.server && p.printer === d.printer))) throw new BalloonError('请选择本场的小票机');
                if (!Array.isArray(rule.problems) || !rule.problems.every((pid: number) => problems.some(p => p.pid === pid))) throw new BalloonError('题目已变更，请刷新分单规则');
            }
            const result = this.plan ? await saveLocalTickets(this.tdoc, this.plan, this.siteId, tickets, this.user._id, versions)
                : await saveSettings(this.tdoc, { tickets }, this.user._id, versions, 'Desktop 小票分单');
            this.response.body = { tickets: result.tickets };
        }
    }

    class BalloonsDataHandler extends ManagerBase {
        notUsage = true;

        @param('rev', Types.Int, true)
        async get(_domainId: string, rev?: number) {
            const key = contestKey(this.tdoc);
            await sync(key).catch(() => false);
            const doc = await loadDoc(key);
            this.response.type = 'application/json';
            this.response.body = rev === doc.revision ? { revision: doc.revision, unchanged: true }
                : await view(this.tdoc, doc, this.manager, this.plan, this.siteId, this.localDesk);
        }
    }

    /** Volunteers: the link is the capability (no Hydro account); they see and mark balloons, nothing else. */
    abstract class DeskBase extends BalloonBase {
        noCheckPermView = true;
        doc!: SettingsDoc;

        @param('tid', Types.ObjectId)
        @param('token', Types.String)
        async prepare(_domainId: string, tid: ObjectId, token: string) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            const doc = tdoc?.rule === 'acm' ? await withSeed(await settingsColl.findOne({ _id: contestKey(tdoc) }) as SettingsDoc | null) : null;
            const given = Buffer.from(String(token));
            const matches = (value: string) => given.length === Buffer.byteLength(value) && timingSafeEqual(given, Buffer.from(value));
            const desk = doc?.siteDesks?.find(item => matches(item.token));
            if (!tdoc || !doc?.token || (!matches(doc.token) && !desk)) {
                throw new NotFoundError('气球配送链接无效或已作废');
            }
            this.plan = await readSitePlan(ctx, tdoc);
            if (desk && !this.plan?.sites.some(s => s.id === desk.siteId && s.sections.some(r => r.kind === 'onsite')))
                throw new NotFoundError('气球配送链接无效或已作废');
            this.siteId = desk?.siteId || '';
            if (!normalizeBalloonSettings(doc.settings || {}, tdoc.pids).enabled) throw new BalloonError('这场比赛的气球配送尚未开启', 403);
            this.tdoc = tdoc;
            this.doc = { ...doc, token };
        }
    }

    class BalloonDeskHandler extends DeskBase {
        async get() {
            const base = `${contestBase(this.tdoc)}/balloon-desk/${this.doc.token}`;
            this.response.template = 'xcpcio_balloons.html';
            this.response.body = {
                tdoc: { title: this.tdoc.title, docId: this.tdoc.docId, domainId: this.tdoc.domainId }, codeBase, desk: true,
                runtimeJson: toScriptJson({ timeZone: timeZone(), mode: 'desk', base, dataUrl: `${base}/data`, title: this.tdoc.title }),
            };
        }

        @param('payload', Types.String)
        async postDeliver(_domainId: string, input: string) {
            await this.limitRate('xcpcio_balloon_desk', 60, 240);
            const payload = this.payload(input);
            const by = String(payload.by || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 20) || '配送员';
            this.response.body = await deliver(this.tdoc, payload, `${by}（配送员链接）`, this.tdoc.owner, this.plan, this.siteId);
        }

    }

    class BalloonDeskDataHandler extends DeskBase {
        notUsage = true;

        @param('rev', Types.Int, true)
        async get(_domainId: string, rev?: number) {
            const key = contestKey(this.tdoc);
            await sync(key).catch(() => false);
            const doc = await loadDoc(key);
            this.response.type = 'application/json';
            this.response.body = rev === doc.revision ? { revision: doc.revision, unchanged: true }
                : await view(this.tdoc, doc, false, this.plan, this.siteId);
        }
    }

    ctx.Route('contest_xcpcio_balloons', '/contest/:tid/balloons', BalloonsHandler);
    ctx.Route('hcb_ticket_dispatch', '/contest/:tid/balloons/dispatch', TicketDispatch);
    ctx.Route('contest_xcpcio_balloons_data', '/contest/:tid/balloons/data', BalloonsDataHandler);
    ctx.Route('contest_xcpcio_balloon_desk', '/contest/:tid/balloon-desk/:token', BalloonDeskHandler);
    ctx.Route('contest_xcpcio_balloon_desk_data', '/contest/:tid/balloon-desk/:token/data', BalloonDeskDataHandler);
    ctx.i18n.load('zh', { contest_xcpcio_balloons: '气球配送与小票', contest_xcpcio_balloon_desk: '气球配送' });

    return {
        receipts,
        /** Balloon settings for 赛事中控. */
        control: {
            get: async (tdoc: Tdoc) => settingsOf(await loadDoc(contestKey(tdoc)), tdoc),
            async checkTickets(tdoc: Tdoc, now: number) {
                const key = contestKey(tdoc);
                const doc: SettingsDoc | null = await settingsColl.findOne({ _id: key }, { projection: { settings: 1, siteTickets: 1 } });
                const settings = settingsOf(doc, tdoc);
                if (!settings.enabled || !settings.tickets.enabled) return { enabled: false, delivery: settings.enabled, available: 0, blocked: 0 };
                const plan = await readSitePlan(ctx, tdoc, 0);
                if (plan) {
                    const sites = plan.sites.flatMap(site => {
                        const tickets = ticketsForSite(settings.tickets, doc?.siteTickets, site.id);
                        return tickets.enabled && site.sections.some(s => s.kind === 'onsite')
                            ? [{ key: siteStationKey(key, site.id), rules: tickets.rules }] : [];
                    });
                    const printers = (await receiptPrinters(now, sites.map(s => s.key))).filter(p => p.usable);
                    let blocked = 0;
                    for (const site of sites) {
                        const local = new Set(printers.filter(p => p.contests.includes(site.key)).map(p => p.server + '\n' + p.printer));
                        blocked += site.rules.filter(rule => !rule.printers.some(p => local.has(p.server + '\n' + p.printer))).length;
                    }
                    return { enabled: !!sites.length, delivery: true, available: printers.length, blocked };
                }
                const printers = (await receiptPrinters(now, key)).filter(p => p.usable);
                const available = new Set(printers.map(p => p.server + '\n' + p.printer));
                const blocked = settings.tickets.rules.filter(rule =>
                    !rule.printers.some(ref => available.has(ref.server + '\n' + ref.printer))).length;
                return { enabled: true, delivery: true, available: available.size, blocked };
            },
            save: saveSettings,
        },
        /** The 气球配送图 screen shows these when the contest uses 气球配送 (else Hydro's balloon records). */
        async screen(tdoc: Tdoc): Promise<BalloonScreenData | null> {
            const key = contestKey(tdoc);
            const doc = await settingsColl.findOne({ _id: key }) as SettingsDoc | null;
            const settings = settingsOf(doc, tdoc);
            if (!settings.enabled) return null;
            if (dispatchStopped(settings.afterFreeze, tdoc) || settings.teamColors || settings.first.style !== 'problem') return { pending: [], colors: [], withheld: true };
            await sync(key).catch(() => false);
            const index = new Map(tdoc.pids.map((pid, position) => [pid, String(position)]));
            const plan = await readSitePlan(ctx, tdoc);
            const waiting = await balloons.find({ contest: key, state: 'active', held: false, delivered: null,
                ...serviceFilters(plan).receipts }).project({ uid: 1, pid: 1, rid: 1 }).toArray() as BalloonDoc[];
            return {
                pending: waiting.flatMap((balloon) => (index.has(balloon.pid) ? [{ teamId: String(balloon.uid), problemId: index.get(balloon.pid)!, submissionId: balloon.rid }] : [])),
                colors: problemColors(settings, tdoc.pids, tdoc.balloon as Record<string, unknown> | undefined).map((color) => color?.hex || ''),
            };
        },
        /** 题目列表: the colours 气球配送 hands out, or `perTeam` when each team has its own. */
        async screenColors(tdoc: Tdoc): Promise<{ colors: string[]; perTeam: boolean } | null> {
            const settings = settingsOf(await settingsColl.findOne({ _id: contestKey(tdoc) }) as SettingsDoc | null, tdoc);
            if (!settings.enabled) return null;
            if (settings.teamColors) return { colors: [], perTeam: true };
            return { colors: problemColors(settings, tdoc.pids, tdoc.balloon as Record<string, unknown> | undefined).map((color) => color?.hex || ''), perTeam: false };
        },
    };
}
