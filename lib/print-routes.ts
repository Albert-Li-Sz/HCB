import { enabled as moduleEnabled } from './contest-features';
import { readSitePlan, siteScope } from './site-store';
import type { SitePlan } from './contest-sites';
import { checkPrintRooms, documentReady, hostPrintRooms, printCoverage, sitePrintRoutes } from './print-coverage';
import { serviceFilters, serviceSite, siteStationKey, stationContest } from './print-sites';
import { deskGrant, permissions, venueKey, type Job } from './workstations';
import fs from 'node:fs';
import path from 'node:path';
import {
    ConnectionHandler, ContestModel, Context, Handler, ObjectId, param, PRIV, SystemModel, type Tdoc, Types, UserModel,
} from 'hydrooj';
import {
    CLAIM_TIMEOUT_MS, connectionCode, desktopPairCode, hashToken, headerFields, languageOfFile, lineCount, MAX_ATTEMPTS, MAX_PRINT_BYTES,
    newPrintToken, normalizePrinterPreference, normalizePrintSettings, normalizeServerInput, ONLINE_MS, PAIR_LIFETIME_MS, REVIEW_AFTER_MS, PrintError,
    type PrinterPreference, type PrintServerInput, type PrintSettings, seatOf, serverTakes, stationPreference as preferenceFor, tokenMatches,
    desktopPrintBase, printInventory, TYPE_CONTEST_PRINT,
} from './print';
import { desktopClaims, notStarted } from './desktop-print';
import type { ReceiptQueue } from './balloon-routes';
import type { ReceiptJob } from './escpos';
import { printJob, type PrintSheet } from './print-render';
import { resolverCodeBase } from './resolver-data';
import { toScriptJson } from './settings';
import { describeTeam, isTeamEntry, loadPrintSeats, memberIds, type TeamEntry } from './teams';

const TYPE_CONTEST = 30;

interface ClientPrinter {
    name: string;
    /** As the operating system reports it: idle, printing, paused, error, offline. */
    status: string;
    queue: number;
    message: string;
    isDefault: boolean;
    /** PDF, XPS, fax: files rather than paper, so not used until enabled here. */
    virtual: boolean;
}

interface ServerDoc extends PrintServerInput {
    _id: ObjectId;
    desktopGrant?: string;
    revision?: number;
    paused?: boolean;
    jobs?: Job[];
    tokenHash: string;
    pairing?: { hash: string; until: Date };
    createdAt: Date;
    createdBy: number;
    lastSeen: Date | null;
    reportedAt?: Date;
    client: { version: string; host: string; os: string; ip: string; capabilities?: string[] } | null;
    printers: ClientPrinter[];
    preferences: Record<string, PrinterPreference>;
    stats: { printed: number; failed: number };
    /** Test pages (or test tickets, for a receipt printer) waiting for the PC, each for one printer or any. */
    tests: { id: string; printer: string; claimedAt?: Date }[];
    lastTest: { at: Date; printer: string; status: string; message: string } | null;
}

interface PrintTask {
    _id: ObjectId;
    domainId: string;
    docId: ObjectId;
    parentId: ObjectId;
    owner: number;
    title?: string;
    content?: string;
    status: string;
    xcpcioManualServer?: string;
    xcpcioServer?: string;
    xcpcioClaim?: string;
    xcpcioReport?: { server: string; status: string };
    xcpcioPrinter?: string;
    xcpcioAttempts?: number;
    xcpcioError?: string;
}

const clientPlatforms: Record<string, string> = {
    'windows-amd64.exe': 'Windows（x64）', 'windows-arm64.exe': 'Windows（ARM64）', 'darwin-arm64': 'macOS（Apple 芯片）',
    'darwin-amd64': 'macOS（Intel）', 'linux-amd64': 'Linux（x64）', 'linux-arm64': 'Linux（ARM64）',
};
const CLIENT_PREFIX = 'hydro-print-client-';
/** A poll looks at up to SCAN_PAGES × SCAN_PAGE waiting requests for ones this PC may take. */
const SCAN_PAGE = 200;
const SCAN_PAGES = 10;
const printsDocuments = (doc: ServerDoc) => doc.printers?.some(printer => {
    const pref = preferenceFor(doc, printer);
    return pref.enabled && pref.kind === 'document' && documentReady(printer.status);
});
/** Early clients without the receipt capability know no receipt printers: theirs must stay out of their rotation. */
const printsReceipts = (doc: { client: { capabilities?: string[] } | null }) => !!doc.client?.capabilities?.includes('receipt');

/**
 * Print servers for system administrators (/manage): each is a PC running the print client, which
 * takes Hydro's print requests for the contests and seats it is bound to and prints them on its
 * printers, balancing between them. The PC reports its printers, so they show here per server.
 */
export function applyPrintServers(ctx: Context, dependencies: { receipts?: ReceiptQueue } = {}) {
    const { receipts } = dependencies;
    const root = path.join(__dirname, '..');
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
    const raw = (name: string): any => ctx.db.collection(name as never);
    const servers = raw('xcpcio.print.servers');
    const config = raw('xcpcio.print.config');
    const guards = desktopClaims(raw);
    const documents = raw('document');
    ctx.on('app/started', async () => {
        for (const coll of [documents, raw('xcpcio.balloons')]) {
            await coll.createIndex({ 'xcpcioGuard.at': 1 }, { sparse: true }).catch(() => null);
        }
        await servers.createIndex({ desktopGrant: 1, contests: 1 }, {
            unique: true, partialFilterExpression: { desktopGrant: { $exists: true } },
        });
        await documents.createIndex({ docType: 1, status: 1, _id: 1 }, { partialFilterExpression: { docType: TYPE_CONTEST_PRINT } }).catch(() => null);
    });

    async function loadSettings(): Promise<PrintSettings> {
        const doc = await config.findOne({ _id: 'global' });
        return normalizePrintSettings(doc?.settings || {});
    }

    let clientFilesCache: { expires: number; value: Promise<{ name: string; url: string; label: string; size: number }[]> } | null = null;
    function clientFiles() {
        const now = Date.now();
        if (clientFilesCache && clientFilesCache.expires > now) return clientFilesCache.value;
        const dir = path.join(root, 'public/hydro-print-client');
        const value = (async () => {
            let names: string[] = [];
            try { names = await fs.promises.readdir(dir); } catch { return []; }
            const entries = await Promise.all(names.filter((name) => name.startsWith(CLIENT_PREFIX)).map(async (name) => {
                const platform = name.slice(CLIENT_PREFIX.length);
                const info = await fs.promises.stat(path.join(dir, name)).catch(() => null);
                return info ? { name, url: `/hydro-print-client/${name}`, label: clientPlatforms[platform] || platform, size: info.size } : null;
            }));
            return entries.filter((item): item is NonNullable<typeof item> => !!item).sort((a, b) => a.name.localeCompare(b.name));
        })();
        clientFilesCache = { expires: now + 60_000, value };
        value.catch(() => { if (clientFilesCache?.value === value) clientFilesCache = null; });
        return value;
    }

    const serverUrl = (origin: unknown) => {
        const configured = SystemModel.get('server.url');
        if (typeof configured === 'string' && /^https?:\/\//.test(configured) && !/\/\/(localhost|127\.0\.0\.1)[:/]/.test(configured)) return configured;
        if (typeof origin === 'string' && /^https?:\/\/[^\s/]+$/.test(origin)) return origin;
        return typeof configured === 'string' ? configured : '';
    };

    /** Team names, schools, members and seats of a contest's participants (staff see identity), cached briefly across polls. */
    const contestInfoCache = new Map<string, { expires: number; revision?: number; value: Promise<Awaited<ReturnType<typeof loadContestInfo>>> }>();
    ctx.on('hcb/seats-changed', (key) => { contestInfoCache.delete(stationContest(key)); });
    async function loadContestInfo(tdoc: Tdoc, plan: SitePlan | null) {
        const { domainId, docId: tid } = tdoc;
        const cursor = ContestModel.getMultiStatus(domainId, { docId: tid }) as unknown as {
            project?: (spec: object) => { toArray: () => Promise<(TeamEntry & { unrank?: boolean })[]> };
            toArray: () => Promise<(TeamEntry & { unrank?: boolean })[]>;
        };
        const entries = await (typeof cursor.project === 'function'
            ? cursor.project({ uid: 1, members: 1, displayName: 1, unrank: 1 })
            : cursor).toArray();
        const uids = [...entries.map((entry) => entry.uid), ...memberIds(tdoc, entries)];
        const [users, { seats, labels }] = await Promise.all([UserModel.getList(domainId, uids), loadPrintSeats(ctx.db, uids, tdoc, plan)]);
        const byUid = new Map<number, { name: string; school: string; members: string[]; uname: string; seat: string; unofficial: boolean }>();
        for (const entry of entries) {
            const location = seats.locations?.get(entry.uid);
            if (seats.locations && location?.team !== entry.uid) continue;
            const team = describeTeam(entry, users, true);
            if (!team) continue;
            const uname = users[entry.uid]?.uname || String(entry.uid);
            const label = labels.get(entry.uid);
            const info = { name: label?.name || team.name, school: label?.school || team.school || '', members: team.members || [], uname, unofficial: !!entry.unrank,
                seat: seatOf(seats, entry.uid, isTeamEntry(entry) ? entry.members : [])
                    || (location ? location.siteName + ' · ' + location.section + ' 区（未排座）' : '') };
            byUid.set(entry.uid, info);
            // Members send print requests for their team.
            if (isTeamEntry(entry)) for (const member of entry.members) {
                if (!byUid.has(member) && (!location || seats.locations?.get(member) === location)) byUid.set(member, info);
            }
        }
        const who = (uid: number) => byUid.get(uid) ?? {
            name: users[uid]?.displayName || users[uid]?.uname || `UID ${uid}`, school: '', members: [], uname: users[uid]?.uname || String(uid),
            unofficial: false, seat: seatOf(seats, uid),
        };
        return { tdoc, who, labPublished: seats.labPublished, locations: seats.locations };
    }

    async function contestInfo(domainId: string, tid: ObjectId) {
        const key = `${domainId}/${tid}`;
        const tdoc = await ContestModel.get(domainId, tid);
        if (!tdoc) return null;
        const plan = await readSitePlan(ctx, tdoc);
        const now = Date.now();
        for (const [k, entry] of contestInfoCache) if (entry.expires <= now) contestInfoCache.delete(k);
        let entry = contestInfoCache.get(key);
        if (!entry || entry.revision !== plan?.revision) {
            const value = loadContestInfo(tdoc, plan);
            entry = { expires: now + 5000, revision: plan?.revision, value };
            value.catch(() => { if (contestInfoCache.get(key)?.value === value) contestInfoCache.delete(key); });
            contestInfoCache.set(key, entry);
        }
        return entry.value;
    }

    function sheetOf(task: PrintTask, who: ReturnType<NonNullable<Awaited<ReturnType<typeof contestInfo>>>['who']>): PrintSheet {
        const content = task.content || '';
        return {
            id: String(task.docId), team: who.name, school: who.school, members: who.members, account: who.uname, seat: who.seat, unofficial: who.unofficial,
            problem: task.title || '', language: languageOfFile(task.title || ''), time: new ObjectId(String(task.docId)).getTimestamp(),
            lines: lineCount(content), code: Buffer.byteLength(content) > MAX_PRINT_BYTES ? null : content,
        };
    }

    /** Requests a PC claimed and never reported (closed, crashed) go back to the queue. */
    async function releaseStale(now: number) {
        await documents.updateMany(
            { docType: TYPE_CONTEST_PRINT, status: 'printing', ...notStarted, xcpcioClaimedAt: { $lt: new Date(now - CLAIM_TIMEOUT_MS) } },
            { $set: { status: 'pending' }, $unset: { xcpcioServer: '', xcpcioClaimedAt: '' } },
        );
    }

    // ---------------------------------------------------------------- Live updates

    // The management page listens on a socket and reloads when the queue or a print server
    // changes; Hydro's broadcast reaches the sockets in every process (PM2 cluster included).
    const sockets = new Set<PrintersSocketHandler>();
    const changed = () => ctx.broadcast('xcpcio/print-changed');
    ctx.on('xcpcio/print-changed', () => {
        for (const socket of sockets) socket.send({ type: 'changed' });
    });
    // A contestant's print request (Hydro's own handler, model/contest.ts addPrintTask).
    ctx.on('handler/after', (handler) => {
        if (handler.constructor?.name === 'ContestPrintHandler' && handler.request.method.toLowerCase() === 'post') changed();
    });

    class PrintersSocketHandler extends ConnectionHandler {
        async prepare() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            sockets.add(this);
        }

        async cleanup() {
            sockets.delete(this);
        }
    }

    // ---------------------------------------------------------------- Administration

    abstract class AdminBase extends Handler {
        async prepare() {
            this.response.addHeader('Cache-Control', 'no-store');
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            if (this.request.method.toUpperCase() !== 'GET') throw new PrintError('请在 HCB Desktop 管理打印设备', 403);
        }

        payload(input: string) {
            if (input.length > 400000) throw new PrintError('请求内容过大');
            try { return JSON.parse(input); } catch { throw new PrintError('请求格式无效'); }
        }

        async verifyAdmin(password: unknown) {
            await this.limitRate('xcpcio_manage_verify', 300, 20);
            if (typeof password !== 'string' || !password) throw new PrintError('请输入管理员密码', 403);
            try {
                await (this.user as unknown as { checkPassword: (value: string) => Promise<void> }).checkPassword(password);
            } catch { throw new PrintError('管理员密码错误', 403); }
        }

        async server(id: unknown): Promise<ServerDoc> {
            if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) throw new PrintError('打印服务器编号无效');
            const doc = await servers.findOne({ _id: new ObjectId(id) });
            if (!doc) throw new PrintError('打印服务器不存在', 404);
            if (doc.desktopGrant) throw new PrintError('该主机由 HCB Desktop 管理，请在比赛的打印机管理中操作', 403);
            return doc;
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | PrintError) {
            if (error instanceof PrintError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }

        /** Every management action changes a print server or the queue (failed ones never get here). */
        async after() {
            if (this.request.method.toLowerCase() === 'post') changed();
        }
    }

    class PrintersHandler extends AdminBase {
        async get() {
            this.response.template = 'xcpcio_manage_printers.html';
            this.response.body = {
                codeBase,
                runtimeJson: toScriptJson({ base: this.request.path, dataUrl: `${this.request.path}/data`, socket: `${this.request.path}/ws`, headerFields }),
            };
        }

        @param('payload', Types.String)
        async postCreate(_domainId: string, input: string) {
            const body = this.payload(input);
            const server = normalizeServerInput(body);
            const token = newPrintToken();
            const doc: ServerDoc = {
                _id: new ObjectId(), ...server, tokenHash: hashToken(token), createdAt: new Date(), createdBy: this.user._id, lastSeen: null, client: null,
                printers: [], preferences: {}, stats: { printed: 0, failed: 0 }, tests: [], lastTest: null,
            };
            await servers.insertOne(doc);
            this.response.body = { id: String(doc._id), code: connectionCode(serverUrl(body.origin), String(doc._id), token) };
        }

        @param('payload', Types.String)
        async postUpdate(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            const server = normalizeServerInput(body.server, doc);
            await servers.updateOne({ _id: doc._id }, {
                $set: { name: server.name, note: server.note, enabled: server.enabled, contests: server.contests, seatPrefixes: server.seatPrefixes },
                ...server.enabled ? {} : { $unset: { pairing: '' } },
            });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postPair(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            if (!doc.enabled) throw new PrintError('请先启用这台工作站');
            const token = newPrintToken();
            const until = new Date(Date.now() + PAIR_LIFETIME_MS);
            const code = desktopPairCode(serverUrl(body.origin), String(doc._id), token);
            await servers.updateOne({ _id: doc._id }, { $set: { pairing: { hash: hashToken(token), until } } });
            this.response.body = { code, until };
        }

        @param('payload', Types.String)
        async postResolve(_domainId: string, input: string) {
            const body = this.payload(input);
            this.response.body = await guards.resolve(String(body.id), String(body.decision), String(body.reason || ''), this.user._id);
        }

        /** A new secret: the PC's current connection stops working until it is given the new code. */
        @param('payload', Types.String)
        async postRegenerate(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            const token = newPrintToken();
            await servers.updateOne({ _id: doc._id }, { $set: { tokenHash: hashToken(token) }, $unset: { pairing: '' } });
            this.response.body = { code: connectionCode(serverUrl(body.origin), String(doc._id), token) };
        }

        @param('payload', Types.String)
        async postDelete(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            await this.verifyAdmin(body.password);
            await servers.deleteOne({ _id: doc._id });
            // What it held goes back to the queue for the other print servers.
            await documents.updateMany({ docType: TYPE_CONTEST_PRINT, status: 'printing', ...notStarted, xcpcioServer: String(doc._id) },
                { $set: { status: 'pending' }, $unset: { xcpcioServer: '', xcpcioClaimedAt: '' } });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postPrinter(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            const name = String(body.printer || '');
            if (!doc.printers.some((printer) => printer.name === name) && !doc.preferences?.[name]) throw new PrintError('打印机不存在');
            const preferences = { ...doc.preferences, [name]: normalizePrinterPreference(body.preference) };
            await servers.updateOne({ _id: doc._id }, { $set: { preferences } });
            this.response.body = { preference: preferences[name] };
        }

        /** A test page for one printer (or the PC's choice), printed on its next poll. */
        @param('payload', Types.String)
        async postTest(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await this.server(body.id);
            const test = { id: `test-${new ObjectId()}`, printer: String(body.printer || '') };
            await servers.updateOne({ _id: doc._id }, { $push: { tests: { $each: [test], $slice: -10 } } });
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postSettings(_domainId: string, input: string) {
            const settings = normalizePrintSettings(this.payload(input).settings, await loadSettings());
            await config.updateOne({ _id: 'global' }, { $set: { settings, updatedAt: new Date(), updatedBy: this.user._id } }, { upsert: true });
            this.response.body = { settings };
        }

        @param('payload', Types.String)
        async postRequeue(_domainId: string, input: string) {
            const ids = (this.payload(input).tasks || []).map(String).filter((id: string) => /^[a-f\d]{24}$/i.test(id)).map((id: string) => new ObjectId(id));
            if (!ids.length) throw new PrintError('请选择打印请求');
            // Only finished requests: one a PC is printing now would come out twice.
            const result = await documents.updateMany({ docType: TYPE_CONTEST_PRINT, docId: { $in: ids }, status: { $in: ['printed', 'failed'] } },
                { $set: { status: 'pending', xcpcioAttempts: 0 }, $unset: { xcpcioServer: '', xcpcioClaimedAt: '', xcpcioError: '' } });
            this.response.body = { updated: result.modifiedCount, skipped: ids.length - result.modifiedCount };
        }
    }

    class PrintersDataHandler extends AdminBase {
        notUsage = true;

        async get() {
            const now = Date.now();
            await releaseStale(now);
            if (this.request.query?.view === 'inventory') {
                const [stations, pending] = await Promise.all([
                    servers.find({ enabled: true, reportedAt: { $gt: new Date(now - ONLINE_MS) } })
                        .project({ name: 1, enabled: 1, paused: 1, seatPrefixes: 1, reportedAt: 1, printers: 1, preferences: 1,
                            'client.capabilities': 1 }).sort({ createdAt: 1 }).toArray() as Promise<ServerDoc[]>,
                    documents.countDocuments({ docType: TYPE_CONTEST_PRINT, status: 'pending' }),
                ]);
                this.response.body = printInventory(stations, pending);
                return;
            }
            const settings = await loadSettings();
            const [list, contests, counts, perPrinter, recent] = await Promise.all([
                servers.find({}).sort({ createdAt: 1 }).toArray() as Promise<ServerDoc[]>,
                documents.find({ docType: TYPE_CONTEST }).project({ domainId: 1, docId: 1, title: 1, beginAt: 1, endAt: 1, allowPrint: 1, rule: 1 }).sort({ beginAt: -1 }).limit(300).toArray(),
                documents.aggregate([{ $match: { docType: TYPE_CONTEST_PRINT } }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
                documents.aggregate([{ $match: { docType: TYPE_CONTEST_PRINT, status: 'printed', xcpcioServer: { $exists: true } } },
                    { $group: { _id: { server: '$xcpcioServer', printer: '$xcpcioPrinter' }, n: { $sum: 1 } } }]).toArray(),
                documents.find({ docType: TYPE_CONTEST_PRINT }).project({ content: 0 }).sort({ _id: -1 }).limit(50).toArray() as Promise<PrintTask[]>,
            ]);
            // Bound contests stay listed even when they are older than the 300 most recent.
            const listed = new Set(contests.map((tdoc: { domainId: string; docId: ObjectId }) => `${tdoc.domainId}/${tdoc.docId}`));
            const missing = [...new Set(list.flatMap((doc) => (doc.contests || []).map(stationContest)))].filter((key) => !listed.has(key));
            if (missing.length) {
                contests.push(...await documents.find({ docType: TYPE_CONTEST, $or: missing.map((key) => ({ domainId: key.split('/')[0], docId: new ObjectId(key.split('/')[1]) })) })
                    .project({ domainId: 1, docId: 1, title: 1, beginAt: 1, endAt: 1, allowPrint: 1, rule: 1 }).toArray());
            }
            const printed = new Map<string, number>(perPrinter.map((row: { _id: { server: string; printer: string }; n: number }) => [`${row._id.server}\n${row._id.printer}`, row.n]));
            // Balloon tickets each receipt printer printed (lib/balloon-routes.ts).
            const tickets = new Map<string, number>((await raw('xcpcio.balloons').aggregate([
                { $match: { 'ticket.prints': { $gt: 0 }, 'ticket.server': { $exists: true } } },
                { $group: { _id: { server: '$ticket.server', printer: '$ticket.printer' }, n: { $sum: '$ticket.prints' } } },
            ]).toArray()).map((row: { _id: { server: string; printer: string }; n: number }) => [`${row._id.server}\n${row._id.printer}`, row.n]));
            const names = new Map(list.map((doc) => [String(doc._id), doc.name]));
            const infos = new Map<string, Awaited<ReturnType<typeof contestInfo>>>();
            for (const task of recent) {
                const key = `${task.domainId}/${task.parentId}`;
                if (!infos.has(key)) infos.set(key, await contestInfo(task.domainId, task.parentId));
            }
            this.response.body = {
                settings, clients: await clientFiles(), reviews: await guards.pending(),
                queue: Object.fromEntries(counts.map((row: { _id: string; n: number }) => [row._id, row.n])),
                contests: contests.map((tdoc: { domainId: string; docId: ObjectId; title: string; beginAt: Date; endAt: Date; allowPrint?: boolean; rule?: string }) => ({
                    key: `${tdoc.domainId}/${tdoc.docId}`, domainId: tdoc.domainId, title: tdoc.title, beginAt: tdoc.beginAt, endAt: tdoc.endAt,
                    allowPrint: !!tdoc.allowPrint, rule: tdoc.rule || '',
                })),
                servers: list.map((doc) => {
                    const online = !!doc.lastSeen && now - new Date(doc.lastSeen).getTime() < ONLINE_MS;
                    return {
                        id: String(doc._id), name: doc.name, note: doc.note, enabled: doc.enabled, contests: doc.contests, seatPrefixes: doc.seatPrefixes,
                        online, lastSeen: doc.lastSeen, client: doc.client, stats: doc.stats, lastTest: doc.lastTest, testsWaiting: doc.tests?.length || 0,
                        receipts: printsReceipts(doc),
                        printers: doc.printers.map((printer) => ({
                            ...printer, status: online ? printer.status : 'offline',
                            preference: preferenceFor(doc, printer),
                            printed: printed.get(`${doc._id}\n${printer.name}`) || 0,
                            tickets: tickets.get(`${doc._id}\n${printer.name}`) || 0,
                        })),
                    };
                }),
                recent: recent.map((task) => {
                    const info = infos.get(`${task.domainId}/${task.parentId}`);
                    const who = info?.who(task.owner);
                    return {
                        id: String(task.docId), contest: info?.tdoc.title || String(task.parentId), title: task.title || '', status: task.status,
                        team: who?.name || `UID ${task.owner}`, seat: who?.seat || '', time: new ObjectId(String(task.docId)).getTimestamp(),
                        server: task.xcpcioServer ? names.get(task.xcpcioServer) || '已删除的打印服务器' : '', printer: task.xcpcioPrinter || '',
                        attempts: task.xcpcioAttempts || 0, error: task.xcpcioError || '',
                    };
                }),
            };
        }
    }

    async function printHosts(keys: string[], legacy = false) {
        const filter = legacy ? { $or: [{ contests: keys[0] }, { contests: { $size: 0 } }] } : { contests: { $in: keys } };
        return servers.find(filter).project({
            name: 1, enabled: 1, paused: 1, lastSeen: 1, reportedAt: 1, seatPrefixes: 1,
            contests: 1, printers: 1, preferences: 1, client: 1, jobs: 1,
        }).toArray() as Promise<ServerDoc[]>;
    }

    class StationHandler extends AdminBase {
        private key = '';
        private stationKey = '';
        private plan: SitePlan | null = null;
        private site = { id: 'main', name: '', onsite: true };
        private sites: { id: string; name: string }[] = [];
        private owner!: { desktopGrant: string; createdBy: number; contests: string };
        private scope!: { documents: Record<string, unknown>; receipts: Record<string, unknown> };
        private roles: Job[] = [];
        private activeRoles: Job[] = [];
        private manager = false;
        async prepare() {
            const grant = deskGrant(this);
            const tid = String(this.request.params.tid);
            const contest = /^[a-f\d]{24}$/i.test(tid) && await ContestModel.get(this.domain._id, new ObjectId(tid));
            if (!contest || (grant && grant.tid !== tid)) throw new PrintError('比赛不存在或未授权', 403);
            const plan = await readSitePlan(ctx, contest);
            this.plan = plan;
            const access = await siteScope(ctx, contest, this.user, plan);
            const read = this.request.method.toUpperCase() === 'GET';
            const requested = read ? this.request.query?.siteId : this.request.body?.siteId;
            this.site = serviceSite(plan, access, requested, !!grant && !grant.siteIds);
            this.sites = (plan?.sites || []).filter(s => (access.contest || access.siteIds.includes(s.id)
                || (grant && !grant.siteIds && !access.siteIds.length && s.id === 'main'))
                && (!grant?.siteIds || grant.siteIds.includes(s.id)) && s.sections.some(r => r.kind === 'onsite'))
                .map(({ id, name }) => ({ id, name }));
            if (grant?.siteIds && !grant.siteIds.includes(this.site.id)) throw new PrintError('该工作站无权管理这个考点', 403);
            if (!read && !this.site.onsite) throw new PrintError('线上分区不使用现场打印服务', 403);
            this.manager = access.contest || access.siteIds.includes(this.site.id);
            // Staff can prepare printers before the contest opens either queue.
            this.roles = grant ? grant.roles.filter(k => k === 'documents' || k === 'receipts') : ['documents'];
            if (!this.roles.length) throw new PrintError('请先为本场账号分配文档打印或气球小票岗位', 403);
            this.activeRoles = this.roles.filter(k => this.site.onsite && (k === 'documents'
                ? moduleEnabled(contest, 'print') : contest.rule === 'acm' && moduleEnabled(contest, 'balloons')));
            this.key = venueKey(this.domain._id, tid);
            this.stationKey = siteStationKey(this.key, this.site.id);
            this.owner = { desktopGrant: grant?.grant || '', createdBy: this.user._id, contests: this.stationKey };
            const filters = serviceFilters(plan, this.site.id);
            this.scope = {
                documents: { docType: TYPE_CONTEST_PRINT, domainId: this.domain._id, parentId: new ObjectId(tid), ...filters.documents },
                receipts: { contest: this.key, ...filters.receipts },
            };
            this.response.addHeader('Cache-Control', 'private, no-store');
        }
        async get() {
            const doc: ServerDoc | null = this.owner.desktopGrant ? await servers.findOne(this.owner) : null;
            const waiting: any[] = [];
            const review: any[] = [];
            for (const kind of this.activeRoles) {
                const tickets = kind === 'receipts';
                const target = tickets ? raw('xcpcio.balloons') : documents;
                const scope = tickets ? this.scope.receipts : this.scope.documents;
                const pending = tickets ? { 'ticket.status': 'pending', state: 'active', held: false, delivered: null } : { status: 'pending' };
                const items = await target.find({ ...scope, ...pending, ...notStarted }).project({ owner: 1, uid: 1, seq: 1, xcpcioManualServer: 1, 'ticket.manualServer': 1 }).sort({ _id: 1 }).limit(100).toArray();
                for (const item of items) waiting.push({ kind, id: String(item._id), uid: tickets ? item.uid : item.owner, seq: item.seq,
                    target: (tickets ? item.ticket?.manualServer : item.xcpcioManualServer) || '' });
                const stale = await target.find({ ...scope, ...(!this.manager ? { 'xcpcioGuard.server': String(doc?._id || '') } : {}), 'xcpcioGuard.at': { $lte: new Date(Date.now() - REVIEW_AFTER_MS) } })
                    .project({ xcpcioGuard: 1 }).limit(100).toArray();
                for (const item of stale) review.push({ kind, ...item.xcpcioGuard });
            }
            if (this.site.name && waiting.length) {
                const seats = await loadPrintSeats(ctx.db, waiting.map(item => item.uid), {
                    domainId: this.domain._id, docId: this.request.params.tid,
                }, this.plan);
                for (const item of waiting) {
                    const location = seats.seats.locations?.get(item.uid);
                    item.seat = seats.seats.get(item.uid) || this.site.name + (location ? ' · ' + location.section + ' 区（未排座）' : '');
                }
            }
            const hosts: ServerDoc[] = this.manager ? await servers.find({
                contests: [this.stationKey], desktopGrant: { $exists: true },
            }).sort({ createdAt: 1 }).toArray() : doc ? [doc] : [];
            const describe = (host: ServerDoc) => ({
                id: String(host._id), name: host.name, prefixes: host.seatPrefixes, revision: host.revision || 0,
                mine: host.desktopGrant === this.owner.desktopGrant, enabled: host.enabled, paused: !!host.paused,
                host: host.client?.host || '', online: !!host.enabled && !!host.lastSeen && Date.now() - +host.lastSeen < ONLINE_MS,
                jobs: host.jobs || [], lastSeen: host.lastSeen, lastTest: host.lastTest,
                tests: host.tests.map(({ id, printer, claimedAt }) => ({
                    id, printer, state: !claimedAt ? 'queued' : Date.now() - +claimedAt >= REVIEW_AFTER_MS ? 'review' : 'printing',
                })),
                printers: [
                    ...host.printers.map(printer => ({
                        name: printer.name, status: printer.status, queue: printer.queue, ...preferenceFor(host, printer),
                    })),
                    ...Object.keys(host.preferences || {}).filter(name => !host.printers.some(p => p.name === name)).map(name => ({
                        name, status: 'missing', queue: 0, ...preferenceFor(host, { name }),
                    })),
                ],
            });
            const current = this.plan?.sites.find(s => s.id === this.site.id);
            const rooms = current ? printCoverage(this.key, [current], await printHosts([this.stationKey]), Date.now()).rooms : [];
            this.response.body = { waiting, review, roles: this.roles, activeRoles: this.activeRoles,
                rooms, sites: this.sites, revision: this.plan?.revision ?? 0, printEnabled: this.site.onsite && current?.printEnabled !== false,
                ...(this.site.name ? { siteId: this.site.id, siteName: this.site.name } : {}),
                manager: this.manager, hosts: hosts.map(describe), station: doc?.enabled ? describe(doc) : null };
        }
        private checkPrefixes(prefixes: string[]) {
            if (this.plan) checkPrintRooms(this.plan.sites.find(s => s.id === this.site.id), hostPrintRooms(prefixes));
        }
        private preference(host: ServerDoc, name: string, input: unknown) {
            const pref = normalizePrinterPreference(input);
            if (pref.kind === 'document') {
                // Older Desktop builds update weight/enabled without knowing about room assignments.
                const previous = host.preferences?.[name]?.sections;
                if (previous && (input as { sections?: unknown } | undefined)?.sections === undefined) pref.sections = previous;
                checkPrintRooms(this.plan?.sites.find(s => s.id === this.site.id), pref.sections);
            }
            return pref;
        }
        private async manage(b: Record<string, any>) {
            if (typeof b.id !== 'string' || !/^[a-f\d]{24}$/.test(b.id) || !Number.isSafeInteger(b.revision) || b.revision < 0)
                throw new PrintError('请刷新主机列表', 409);
            const scope = { _id: new ObjectId(b.id), contests: [this.stationKey],
                desktopGrant: this.manager ? { $exists: true } : this.owner.desktopGrant,
                ...(!this.manager ? { createdBy: this.user._id } : {}) };
            const host: ServerDoc | null = await servers.findOne(scope);
            if (!this.owner.desktopGrant && (!host?.jobs?.includes('documents')
                || (b.action === 'printer' && host.preferences?.[b.printer]?.kind === 'receipt')))
                throw new PrintError('请在 Desktop 管理小票设备', 403);
            if (!host) throw new PrintError('主机不存在或无权管理', 403);
            const changedError = () => new PrintError('主机配置已变化，请刷新后重新确认', 409);
            if ((host.revision || 0) !== b.revision) throw changedError();
            const filter = { ...scope, revision: host.revision ?? { $exists: false }, tokenHash: host.tokenHash };
            if (b.action === 'remove') {
                // The poller and deletion use the same document as their exclusion point.
                // Completed jobs keep their audit history. Never release a print that might be on paper.
                const lease = String(new ObjectId());
                const locked = await servers.updateOne({ ...filter, $or: [
                    { dispatchUntil: { $exists: false } }, { dispatchUntil: { $lte: new Date() } },
                ] }, { $set: { dispatchLease: lease, dispatchUntil: new Date(Date.now() + 60000) } });
                if (!locked.matchedCount) throw new PrintError('主机正在领取任务或已变化，请稍后重试', 409);
                try {
                    const guarded = { 'xcpcioGuard.server': b.id };
                    const [paper, receipt] = await Promise.all([
                        documents.findOne({ ...this.scope.documents, $or: [guarded,
                            { status: 'printing', xcpcioServer: b.id }, { status: 'pending', xcpcioManualServer: b.id }] }, { projection: { _id: 1 } }),
                        raw('xcpcio.balloons').findOne({ ...this.scope.receipts, $or: [guarded,
                            { 'ticket.status': 'printing', 'ticket.server': b.id },
                            { 'ticket.status': 'pending', 'ticket.manualServer': b.id, state: 'active', delivered: null }] }, { projection: { _id: 1 } }),
                    ]);
                    if (paper || receipt || host.tests?.length || host.printers.some(p => p.queue > 0 || p.status === 'printing'))
                        throw new PrintError('主机仍有任务，请先完成打印、核对出纸或手动转交待印任务', 409);
                    if (!(await servers.deleteOne({
                        ...filter, dispatchLease: lease,
                        'tests.0': { $exists: false },
                        printers: { $not: { $elemMatch: { $or: [{ queue: { $gt: 0 } }, { status: 'printing' }] } } },
                    })).deletedCount) throw changedError();
                } finally {
                    await servers.updateOne({ _id: host._id, dispatchLease: lease }, { $unset: { dispatchLease: '', dispatchUntil: '' } });
                }
            } else {
                const update: Record<string, any> = { $inc: { revision: 1 } };
                if (b.action === 'cancelTest' || b.action === 'settleTest') {
                    const task = host.tests.find(test => test.id === b.task);
                    if (!task) throw changedError();
                    const settle = b.action === 'settleTest';
                    const claimedAt = settle ? { $lte: new Date(Date.now() - REVIEW_AFTER_MS) } : { $exists: false };
                    Object.assign(filter, { tests: { $elemMatch: { id: task.id, claimedAt } } });
                    update.$pull = { tests: { id: task.id } };
                    if (settle) update.$set = { lastTest: {
                        at: new Date(), printer: task.printer, status: 'reviewed', message: '已现场核对', operator: this.user._id,
                    } };
                } else if (b.action === 'forget') {
                    const name = b.printer;
                    if (typeof name !== 'string' || !Object.hasOwn(host.preferences || {}, name) || host.printers.some(p => p.name === name))
                        throw new PrintError('设备列表已变化，请刷新后重试', 409);
                    const role = host.preferences[name].kind === 'receipt' ? 'receipts' : 'documents';
                    if (!this.roles.includes(role)) throw new PrintError('无权移除此设备', 403);
                    if (host.tests?.some(t => t.printer === name)) throw new PrintError('请先完成试打', 409);
                    const preferences = { ...host.preferences };
                    delete preferences[name];
                    Object.assign(filter, { 'printers.name': { $ne: name } });
                    update.$set = { preferences };
                } else if (b.action === 'configure') {
                    const { name, seatPrefixes } = normalizeServerInput({ name: b.name, seatPrefixes: b.prefixes }, host);
                    if (b.prefixes !== undefined) this.checkPrefixes(seatPrefixes);
                    update.$set = { name, seatPrefixes, paused: typeof b.paused === 'boolean' ? b.paused : !!host.paused };
                } else {
                    const printer = host.printers.find(p => p.name === b.printer);
                    if (!printer || !host.enabled) throw new PrintError('找不到已接入的打印机');
                    const pref = b.action === 'test' ? preferenceFor(host, printer) : this.preference(host, printer.name, b.preference);
                    const role = pref.kind === 'receipt' ? 'receipts' : 'documents';
                    if (!host.jobs?.includes(role) || !this.roles.includes(role)) throw new PrintError('该主机没有对应用途的岗位', 403);
                    if (b.action === 'test') {
                        if (!pref.enabled || host.paused || !host.lastSeen || Date.now() - +host.lastSeen >= ONLINE_MS ||
                            !this.activeRoles.includes(role) || ['error','paused','offline'].includes(printer.status))
                            throw new PrintError('请确认主机在线、打印机就绪且比赛已开启对应用途');
                        if (host.tests.length >= 10) throw new PrintError('试打队列已满');
                        update.$push = { tests: { id: 'test-' + new ObjectId(), printer: printer.name } };
                    } else {
                        if (host.tests.some(test => test.printer === printer.name))
                            throw new PrintError('请先取消待领取的试打，或等待试打结束', 409);
                        update.$set = { preferences: { ...host.preferences, [printer.name]: pref } };
                    }
                }
                if (!(await servers.updateOne(filter, update)).matchedCount) throw changedError();
            }
            changed();
            this.response.body = { ok: true };
        }
        async post() {
            const b = this.request.body;
            if (b.action === 'printEnabled') {
                if (!this.manager || !this.roles.includes('documents') || !this.plan || b.siteId !== this.site.id)
                    throw new PrintError('无权管理此考点的文档打印', 403);
                if (typeof b.printEnabled !== 'boolean') throw new PrintError('请确认打印开关');
                if (b.revision !== this.plan.revision || !(await ctx.db.collection('hcb.sites').updateOne({
                    _id: this.key, revision: this.plan.revision, 'sites.id': this.site.id,
                }, { $set: { 'sites.$.printEnabled': b.printEnabled }, $inc: { revision: 1 } })).matchedCount)
                    throw new PrintError('考点配置已变化，请刷新后重试', 409);
                this.response.body = { ok: true, revision: this.plan.revision + 1 };
                return;
            }
            if (!this.owner.desktopGrant && !['configure', 'printer', 'test'].includes(b.action))
                throw new PrintError('请使用已授权的 Desktop', 403);
            if (['configure', 'remove', 'test', 'cancelTest', 'settleTest', 'forget'].includes(b.action) || (b.action === 'printer' && b.id !== undefined)) return this.manage(b);
            if (!this.owner.desktopGrant) throw new PrintError('请使用已授权的 Desktop', 403);
            const doc: ServerDoc | null = await servers.findOne(this.owner);
            if (b.action === 'connect') {
                const input = normalizeServerInput({ name: b.name, contests: [this.key], seatPrefixes: b.prefixes });
                this.checkPrefixes(input.seatPrefixes);
                const token = newPrintToken(), until = new Date(Date.now() + PAIR_LIFETIME_MS);
                const id = doc?._id || new ObjectId();
                const base = desktopPrintBase(this.domain._id, this.request.host, this.request.headers.referer, SystemModel.get('server.url'));
                const code = desktopPairCode(base, String(id), token);
                const settings = { ...input, contests: [this.stationKey], jobs: this.roles, tokenHash: '', pairing: { hash: hashToken(token), until } };
                // A confirmed switch ends the previous binding on this PC only.
                await servers.updateMany({ desktopGrant: this.owner.desktopGrant, _id: { $ne: id } },
                    { $set: { enabled: false, tokenHash: '' }, $unset: { pairing: '' } });
                if (doc) await servers.updateOne(this.owner, { $set: { ...settings, preferences: {}, printers: [], paused: false, lastSeen: null }, $unset: { reportedAt: '' }, $inc: { revision: 1 } });
                else await servers.insertOne({ ...this.owner, ...settings, _id: id, createdAt: new Date(), lastSeen: null, client: null,
                    printers: [], preferences: {}, stats: { printed: 0, failed: 0 }, tests: [], lastTest: null });
                this.response.body = { code };
                return;
            }
            if (b.action === 'resolve') {
                const k = String(b.id).startsWith('balloon-') ? 'receipts' : 'documents';
                if (!this.activeRoles.includes(k)) throw new PrintError('本场未开启此类任务或岗位权限已撤销', 403);
                await guards.resolve(String(b.id), String(b.decision), String(b.reason || ''), this.user._id, {
                    ...this.scope[k], ...(!this.manager ? { 'xcpcioGuard.server': String(doc?._id || '') } : {}),
                });
                this.response.body = { ok: true };
                return;
            }
            if (!doc?.enabled) throw new PrintError('请先接入本场打印服务', 409);
            const filter = { ...this.owner, enabled: true, _id: doc._id, tokenHash: doc.tokenHash, revision: doc.revision ?? { $exists: false } };
            const save = async (updates: Record<string, unknown>) => {
                if (!(await servers.updateOne(filter, { ...updates, $inc: { revision: 1 } })).matchedCount)
                    throw new PrintError('主机配置已变化，请刷新后重新确认', 409);
            };
            if (b.action === 'area') {
                const { seatPrefixes } = normalizeServerInput({ seatPrefixes: b.prefixes }, doc);
                this.checkPrefixes(seatPrefixes);
                await save({ $set: { seatPrefixes } });
            } else if (b.action === 'printer') {
                const name = String(b.printer || ''), pref = this.preference(doc, name, b.preference);
                const job = pref.kind === 'receipt' ? 'receipts' : 'documents';
                if (!this.roles.includes(job)) throw new PrintError('未获该设备的操作权限', 403);
                if (!doc.printers.some(p => p.name === name)) throw new PrintError('找不到本机设备');
                if (doc.tests.some(test => test.printer === name)) throw new PrintError('请先完成试打', 409);
                await save({ $set: { jobs: this.roles, preferences: { ...doc.preferences, [name]: pref } } });
            } else if (b.action === 'release') {
                await save({ $set: { enabled: false, tokenHash: '', seatPrefixes: [] }, $unset: { pairing: '' } });
            } else if (b.action === 'take') {
                const k = b.kind;
                if ((k !== 'documents' && k !== 'receipts') || !this.activeRoles.includes(k) || !doc.jobs?.includes(k)
                    || !/^[a-f\d]{24}$/.test(b.id) || (b.target && !/^[a-f\d]{24}$/.test(b.target))) throw new PrintError('请核对任务和接管权限', 403);
                if (doc.paused) throw new PrintError('本机已暂停，请先恢复接单', 409);
                const ticket = k === 'receipts';
                if (!doc.printers.some(p => {
                    const pref = preferenceFor(doc, p);
                    return pref.enabled && pref.kind === (ticket ? 'receipt' : 'document') && !['offline','error','paused'].includes(p.status);
                })) throw new PrintError('请先启用对应的本机设备');
                const field = ticket ? 'ticket.manualServer' : 'xcpcioManualServer';
                const pending = ticket ? { 'ticket.status': 'pending', state: 'active', held: false, delivered: null } : { status: 'pending' };
                const lease = String(new ObjectId());
                const locked = await servers.updateOne({ ...filter, paused: { $ne: true }, $or: [
                    { dispatchUntil: { $exists: false } }, { dispatchUntil: { $lte: new Date() } },
                ] }, { $set: { dispatchLease: lease, dispatchUntil: new Date(Date.now() + 60000) } });
                if (!locked.matchedCount) throw new PrintError('主机忙或已变化，请刷新后重试', 409);
                try {
                    const result = await (ticket ? raw('xcpcio.balloons') : documents).updateOne({
                        ...this.scope[k as 'receipts' | 'documents'], _id: new ObjectId(b.id), ...pending, ...notStarted, [field]: b.target || null,
                    }, {
                        $set: { [field]: String(doc._id) },
                        $push: { xcpcioTransfers: { at: new Date(), operator: this.user._id, server: String(doc._id) } },
                    });
                    if (!result.modifiedCount) throw new PrintError('任务已被处理，请刷新', 409);
                } finally {
                    await servers.updateOne({ _id: doc._id, dispatchLease: lease }, { $unset: { dispatchLease: '', dispatchUntil: '' } });
                }
            } else throw new PrintError('未知操作');
            this.response.body = { ok: true };
        }
    }
    ctx.Route('hcb_station', '/contest/:tid/station', StationHandler);


    // ---------------------------------------------------------------- Print client protocol

    /** The PC proves itself with its print server's secret (`Authorization: Bearer …`); no Hydro login. */
    abstract class ClientBase extends Handler {
        noCheckPermView = true;
        notUsage = true;
        doc!: ServerDoc;
        exchanging = false;

        @param('sid', Types.String)
        async prepare(_domainId: string, sid: string) {
            this.response.addHeader('Cache-Control', 'no-store');
            const header = String(this.request.headers.authorization || '');
            const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1] || '';
            const doc: ServerDoc | null = /^[a-f\d]{24}$/i.test(sid) ? await servers.findOne({ _id: new ObjectId(sid) }) : null;
            const hash = this.exchanging ? doc?.pairing?.hash : doc?.tokenHash;
            if (!doc || !token || !hash || !tokenMatches(token, hash)) throw new PrintError('连接信息无效或已更换，请在 HCB Desktop 重新接入本机', 401);
            if (doc.desktopGrant) {
                const [domain, tid, , siteId = 'main'] = doc.contests[0].split('/');
                const [actor, venue, contest] = await Promise.all([UserModel.getById(domain, doc.createdBy),
                    ctx.db.collection('hcb.venues').findOne({ _id: venueKey(domain, tid) }, { projection: { staff: 1 } }), ContestModel.get(domain,new ObjectId(tid))]);
                let current: Job[] = [];
                if (contest && actor?.hasPriv(PRIV.PRIV_USER_PROFILE)) {
                    const plan = await readSitePlan(ctx, contest, 0);
                    const scope = await siteScope(ctx, contest, actor, plan);
                    const active = plan ? plan.sites.some(s => s.id === siteId && s.sections.some(r => r.kind === 'onsite'))
                        : siteId === 'main';
                    if (active && (scope.contest || scope.siteIds.includes(siteId))) current = ['documents', 'receipts'];
                    else if (active && siteId === 'main' && !scope.siteIds.length) current = permissions(venue, actor._id, actor.role);
                }
                if (!contest || !doc.enabled || !doc.jobs?.length || !doc.jobs.every((job:Job) => current.includes(job))) {
                    await servers.updateOne({ _id: doc._id, tokenHash: doc.tokenHash }, { $set: { enabled: false, tokenHash: '' }, $unset: { pairing: '' } });
                    throw new PrintError('打印岗位已撤销，请重新登录工作站', 403);
                }
                // Module switches suspend dispatch without destroying device preferences.
                doc.jobs = doc.paused ? [] : doc.jobs.filter(job => job === 'documents'
                    ? moduleEnabled(contest, 'print') : contest.rule === 'acm' && moduleEnabled(contest, 'balloons'));
            }
            this.doc = doc;
        }

        body(): Record<string, any> {
            const value = this.request.body as unknown;
            return value && typeof value === 'object' ? value as Record<string, any> : {};
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | PrintError) {
            if (error instanceof PrintError) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    const text = (value: unknown, max: number) => String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

    class HcbPrintPairHandler extends ClientBase {
        exchanging = true;
        async post() {
            const token = newPrintToken();
            const result = await servers.updateOne({
                _id: this.doc._id, enabled: true, 'pairing.hash': this.doc.pairing!.hash,
                'pairing.until': { $gt: new Date() },
            }, { $set: { tokenHash: hashToken(token), lastSeen: null }, $unset: { pairing: '', reportedAt: '' } });
            if (!result.modifiedCount) throw new PrintError('配对码已过期、使用或撤销', 401);
            this.response.body = { token };
            changed();
        }
    }

    class StartHandler extends ClientBase {
        async post() {
            const body = this.body();
            const id = String(body.id || ''), printer = text(body.printer, 200);
            const target = this.doc.printers.find(p => p.name === printer);
            const pref = target && preferenceFor(this.doc, target);
            if (!this.doc.enabled || (this.doc.jobs && !this.doc.jobs.includes(id.startsWith('balloon-') ? 'receipts' : 'documents')) || !target || !pref?.enabled || (pref.kind === 'receipt') !== id.startsWith('balloon-')
                || ['error', 'offline', 'paused'].includes(target.status)) throw new PrintError('设备不可用或用途不符', 409);
            const [domain, tid, , siteId = 'main'] = (this.doc.contests[0] || '').split('/');
            const contest = this.doc.desktopGrant && await ContestModel.get(domain, new ObjectId(tid));
            if (this.doc.desktopGrant && !contest) throw new PrintError('打印服务所属比赛已变更', 409);
            const plan = contest ? await readSitePlan(ctx, contest) : null;
            const filter = serviceFilters(plan, siteId);
            this.response.body = await guards.start(id, String(this.doc._id), printer,
                id.startsWith('balloon-') ? filter.receipts : { ...filter.documents, xcpcioDestination: { $in: [null, printer] } },
                plan ? siteId : undefined);
        }
    }

    class CheckHandler extends ClientBase {
        async post() {
            this.response.body = await guards.check(String(this.body().id || ''), String(this.doc._id));
        }
    }

    class HeartbeatHandler extends ClientBase {
        async post() {
            const body = this.body();
            const printers: ClientPrinter[] = (Array.isArray(body.printers) ? body.printers : []).slice(0, 50).map((printer: Record<string, unknown>) => ({
                name: text(printer.name, 200), status: text(printer.status, 20) || 'idle', queue: Math.max(0, Math.min(9999, Number(printer.queue) || 0)),
                message: text(printer.message, 200), isDefault: printer.isDefault === true, virtual: printer.virtual === true,
            })).filter((printer: ClientPrinter) => printer.name);
            const capabilities = (Array.isArray(body.capabilities) ? body.capabilities : []).map((value: unknown) => text(value, 20)).filter(Boolean).slice(0, 10);
            const client = { version: text(body.version, 40), host: text(body.host, 100), os: text(body.os, 60), ip: String(this.request.ip || ''), capabilities };
            const reportedAt = new Date();
            const updated = await servers.updateOne({ _id: this.doc._id, tokenHash: this.doc.tokenHash },
                { $set: { reportedAt, lastSeen: reportedAt, client, printers } });
            if (!updated.matchedCount) throw new PrintError('连接已变更，请重新接入本机', 401);
            // Heartbeats come every few seconds: only coming back online or a printer change is news.
            const wasOnline = !!this.doc.reportedAt && +reportedAt - +this.doc.reportedAt < ONLINE_MS;
            if (!wasOnline || JSON.stringify(printers) !== JSON.stringify(this.doc.printers)
                || JSON.stringify(capabilities) !== JSON.stringify(this.doc.client?.capabilities || [])) changed();
            const receiptsKnown = capabilities.includes('receipt');
            this.response.body = {
                name: this.doc.name, enabled: this.doc.enabled && (!this.doc.jobs || this.doc.jobs.length > 0), pollMs: 3000, guardVersion: 1,
                contests: this.doc.contests || [], seatPrefixes: this.doc.seatPrefixes || [],
                preferences: Object.fromEntries(printers.map((printer) => {
                    const preference = preferenceFor({ client, preferences: this.doc.preferences }, printer);
                    // Send the effective state to the worker, without overwriting saved settings.
                    const ticket = preference.kind === 'receipt';
                    const held = (ticket && !receiptsKnown) || (this.doc.jobs && !this.doc.jobs.includes(ticket ? 'receipts' : 'documents'));
                    return [printer.name, held ? { ...preference, enabled: false } : preference];
                })),
            };
        }
    }

    class NextHandler extends ClientBase {
        async post() {
            const now = Date.now();
            const lease = String(new ObjectId());
            const poll = await servers.findOneAndUpdate({ _id: this.doc._id, tokenHash: this.doc.tokenHash, enabled: true, revision: this.doc.revision ?? { $exists: false },
                paused: { $ne: true }, $or: [{ dispatchUntil: { $exists: false } }, { dispatchUntil: { $lte: new Date(now) } }],
            }, { $set: { lastSeen: new Date(now), dispatchLease: lease, dispatchUntil: new Date(now + 120000) } },
                { projection: { scanAfter: 1, scanUntil: 1 }, returnDocument: 'after' });
            if (!poll) { this.response.body = { jobs: [] }; return; }
            try {
                await this.dispatch(now, poll, lease);
            } finally {
                await servers.updateOne({ _id: this.doc._id, dispatchLease: lease }, { $unset: { dispatchLease: '', dispatchUntil: '' } });
            }
        }
        private async dispatch(now: number, poll: { scanAfter?: ObjectId; scanUntil?: ObjectId }, lease: string) {
            if (!this.doc.enabled || this.doc.jobs?.length === 0) { this.response.body = { jobs: [] }; return; }
            const settings = await loadSettings();
            const jobs: (ReturnType<typeof printJob> | ReceiptJob)[] = [];
            // A client that prints tickets polls also when none of its printers takes printouts (slots 0).
            const receiptsAsked = this.body().receipts === true;
            const requested = Number(this.body().slots);
            const slots = (this.doc.jobs && !this.doc.jobs.includes('documents')) || !printsDocuments(this.doc) || (receiptsAsked && requested === 0) ? 0 : Math.max(1, Math.min(10, requested || 1));
            const testSlots = Math.max(slots, receiptsAsked ? 3 : 1);
            // Desktop may be printing before its next heartbeat. Keep its test in the
            // same queue until the PC acknowledges it, and never dispatch a claimed test twice.
            if (this.doc.desktopGrant && this.doc.tests.length) {
                const selected = new Set<string>();
                for (const test of this.doc.tests) {
                    if (test.claimedAt || selected.has(test.printer)) continue;
                    const printer = this.doc.printers.find(p => p.name === test.printer);
                    if (!printer || ['offline', 'error', 'paused'].includes(printer.status)) continue;
                    const pref = preferenceFor(this.doc, printer);
                    if (!pref.enabled) continue;
                    if (pref.kind === 'receipt') {
                        if (!receipts || !receiptsAsked || !printsReceipts(this.doc) || !this.doc.jobs?.includes('receipts')) continue;
                        jobs.push(receipts.testJob(test.id, this.doc.name, printer.name, pref.receipt));
                    } else {
                        if (jobs.length >= slots) continue;
                        jobs.push({ ...testJob(test.id, this.doc.name, settings), printer: printer.name });
                    }
                    selected.add(printer.name);
                    if (jobs.length >= testSlots) break;
                }
                if (jobs.length) {
                    const result = await servers.updateOne({
                        _id: this.doc._id, dispatchLease: lease, tokenHash: this.doc.tokenHash, enabled: true,
                        revision: this.doc.revision ?? { $exists: false },
                    }, { $set: { 'tests.$[task].claimedAt': new Date(now) } }, {
                        arrayFilters: [{ 'task.id': { $in: jobs.map(job => job.id) }, 'task.claimedAt': { $exists: false } }],
                    });
                    if (!result.modifiedCount) { this.response.body = { jobs: [] }; return; }
                }
            } else if (this.doc.tests?.length) {
                const taken = await servers.findOneAndUpdate({ _id: this.doc._id, 'tests.0': { $exists: true } }, { $set: { tests: [] } }, { returnDocument: 'before' }) as ServerDoc | null;
                const tests = taken?.tests || [];
                if (tests.length > testSlots) await servers.updateOne({ _id: this.doc._id }, { $push: { tests: { $each: tests.slice(testSlots), $position: 0 } } });
                for (const test of tests.slice(0, testSlots)) {
                    let printer = this.doc.printers.find((candidate) => candidate.name === test.printer);
                    let preference = printer ? preferenceFor(this.doc, printer) : null;
                    // A server-level test has no printer yet. On a receipt-only station it must be a
                    // receipt ticket; a document job would be released and the test lost.
                    if (!test.printer && !printsDocuments(this.doc) && receipts && printsReceipts(this.doc)) {
                        printer = this.doc.printers.find((candidate) => preferenceFor(this.doc, candidate).kind === 'receipt');
                        preference = printer ? preferenceFor(this.doc, printer) : null;
                    }
                    // A receipt printer gets a test ticket (if its client prints them; else nothing that could jam it).
                    if (preference?.kind === 'receipt') {
                        if (receipts && printsReceipts(this.doc)) jobs.push(receipts.testJob(test.id, this.doc.name, printer?.name || test.printer, preference.receipt));
                        continue;
                    }
                    jobs.push({ ...testJob(test.id, this.doc.name, settings), printer: test.printer });
                }
            }
            await releaseStale(now);
            const me = { id: String(this.doc._id), contests: this.doc.contests || [], seatPrefixes: this.doc.seatPrefixes || [] };
            // Only unassigned document stations need to check which seats are reserved.
            // The configured purpose survives a missing or offline printer. A staff role alone
            // must never make a receipt-only PC reserve all document jobs.
            const configured = slots > jobs.length && !me.seatPrefixes.length
                ? await servers.find({ 'seatPrefixes.0': { $exists: true } })
                    .project({ contests: 1, seatPrefixes: 1, jobs: 1, printers: 1, preferences: 1, client: 1 }).toArray() as ServerDoc[]
                : [];
            const others = configured.filter(doc => {
                if (doc.jobs && !doc.jobs.includes('documents')) return false;
                if (Object.values(doc.preferences || {}).some(pref => pref && (!pref.kind || pref.kind === 'document'))) return true;
                return !doc.jobs && (doc.printers || []).some(p => preferenceFor(doc, p).kind === 'document');
            }).map(doc => ({ id: String(doc._id), contests: doc.contests || [], seatPrefixes: doc.seatPrefixes }));
            const filter: Record<string, unknown> = { docType: TYPE_CONTEST_PRINT, parentType: TYPE_CONTEST, status: 'pending' };
            if (me.contests.length) {
                filter.$or = me.contests.map((key) => {
                    const [domainId, tid] = key.split('/');
                    return { domainId, parentId: new ObjectId(tid) };
                });
            }
            const infos = new Map<string, Awaited<ReturnType<typeof contestInfo>>>();
            const routes = new Map<string, ReturnType<typeof sitePrintRoutes>>();
            // Page through the queue: the oldest requests may all belong to other PCs' seats.
            // Bound each pass by its original tail so a stream of new tasks cannot starve requeued work.
            let after: ObjectId | null = poll?.scanAfter ?? null;
            const until: ObjectId | undefined = poll?.scanUntil;
            let exhausted = false;
            for (let page = 0; page < SCAN_PAGES && jobs.length < slots; page++) {
                const candidates = await documents.find(after ? { ...filter, _id: { $gt: after, ...(until ? { $lte: until } : {}) } } : filter)
                    .project({ _id: 1, domainId: 1, parentId: 1, owner: 1, xcpcioManualServer: 1 }).sort({ _id: 1 }).limit(SCAN_PAGE).toArray() as PrintTask[];
                if (!candidates.length) { exhausted = true; break; }
                for (const candidate of candidates) {
                    if (jobs.length >= slots) break;
                    after = candidate._id;
                    const key = `${candidate.domainId}/${candidate.parentId}`;
                    if (!infos.has(key)) infos.set(key, await contestInfo(candidate.domainId, candidate.parentId));
                    const info = infos.get(key);
                    if (!info) continue;
                    const location = info.locations?.get(candidate.owner);
                    if (info.locations && !location) continue; // remote, unassigned or awaiting admission
                    const station = location ? siteStationKey(key, location.siteId) : key;
                    // Manual transfers can override prefixes, never the station's site.
                    if (location && !me.contests.includes(station)) continue;
                    const who = info.who(candidate.owner);
                    const manual = candidate.xcpcioManualServer;
                    if (manual && manual !== me.id) continue;
                    let destination = '';
                    if (location) {
                        if (!routes.has(station)) routes.set(station, sitePrintRoutes(await printHosts([station]), station, now));
                        destination = routes.get(station)!.pick(me.id, location.section, !!manual) || '';
                        if (!destination) continue;
                    } else if (!manual && !serverTakes(me, { contest: station, seat: who.seat,
                        labPublished: info.labPublished }, others)) continue;
                    const task = await documents.findOneAndUpdate(
                        { _id: candidate._id, status: 'pending', ...notStarted, xcpcioManualServer: manual ?? null },
                        { $set: { status: 'printing', xcpcioServer: me.id, xcpcioDestination: destination || null, xcpcioClaimedAt: new Date(), xcpcioClaim: String(new ObjectId()) },
                            $unset: { xcpcioReport: '' } },
                        { returnDocument: 'after' },
                    ) as PrintTask | null;
                    if (!task) continue; // another PC took it
                    // Existing clients echo the wire id unchanged. Keep the human-readable number on paper.
                    const job = printJob(sheetOf(task, who), settings, info.tdoc.title);
                    jobs.push({ ...job, ...(destination ? { printer: destination } : {}), id: `${job.id}.${task.xcpcioClaim}` });
                }
                if (candidates.length < SCAN_PAGE) { exhausted = true; break; }
            }
            if (after && slots > 0 && (poll?.scanAfter || (!exhausted && jobs.length < slots))) {
                const tail = exhausted ? null : until ?? (await documents.findOne(filter, { sort: { _id: -1 }, projection: { _id: 1 } }))?._id;
                await servers.updateOne({ _id: this.doc._id, scanAfter: poll?.scanAfter ?? { $exists: false } },
                    tail && String(after) < String(tail) ? { $set: { scanAfter: after, scanUntil: tail } } : { $unset: { scanAfter: '', scanUntil: '' } });
            }
            // Balloon tickets for this PC's receipt printers, from clients that print them.
            if (receipts && receiptsAsked && printsReceipts(this.doc) && (!this.doc.jobs || this.doc.jobs.includes('receipts'))) jobs.push(...await receipts.claim(String(this.doc._id), now));
            this.response.body = { jobs };
            if (jobs.length) changed();
        }
    }

    class ReportHandler extends ClientBase {
        /** A printed or failed result (also of a test page) changes what the management page shows. */
        async after() {
            changed();
        }

        async post() {
            const body = this.body();
            const id = String(body.id || '');
            const printer = text(body.printer, 200);
            const message = text(body.message, 300);
            // `released`: the PC had no printer free for it; back to the queue without using up an attempt.
            const status = body.status === 'printed' ? 'printed' : body.status === 'released' ? 'released' : 'failed';
            if (id.startsWith('balloon-')) {
                const result = await receipts?.report(id, String(this.doc._id), status, printer, message);
                if (!result) throw new PrintError('气球小票不存在或已由其他任务领取', 404);
                if (result === 'duplicate') { this.response.body = { ok: true }; return; }
                await servers.updateOne({ _id: this.doc._id }, status === 'released' ? { $set: { lastSeen: new Date() } }
                    : { $set: { lastSeen: new Date() }, $inc: { [status === 'printed' ? 'stats.printed' : 'stats.failed']: 1 } });
                this.response.body = { ok: true };
                return;
            }
            if (id.startsWith('test-')) {
                const scope = this.doc.desktopGrant ? { tests: { $elemMatch: { id, claimedAt: { $exists: true } } } } : {};
                await servers.updateOne({ _id: this.doc._id, ...scope }, {
                    $pull: { tests: { id } },
                    $set: { lastTest: { at: new Date(), printer, status, message }, lastSeen: new Date() },
                });
                this.response.body = { ok: true };
                return;
            }
            const match = /^([a-f\d]{24})(?:\.([a-f\d]{24}))?$/i.exec(id);
            if (!match) throw new PrintError('打印请求编号无效');
            // Only accept a bare id for jobs claimed before this upgrade.
            const claim = match[2] ?? { $exists: false };
            const serverId = String(this.doc._id);
            const task = await documents.findOne({ docType: TYPE_CONTEST_PRINT, docId: new ObjectId(match[1]), xcpcioClaim: claim }) as PrintTask | null;
            if (match[2] && task?.xcpcioReport?.server === serverId && task.xcpcioReport.status === status) {
                this.response.body = { ok: true }; return;
            }
            if (!task || task.status !== 'printing' || task.xcpcioServer !== serverId) throw new PrintError('打印请求不存在或领取已过期', 404);
            const claimFilter = {
                _id: task._id, status: 'printing', xcpcioServer: serverId, xcpcioClaim: claim,
                ...(status === 'printed' ? { $or: [notStarted, { 'xcpcioGuard.printer': printer }] } : notStarted),
            };
            const xcpcioReport = { server: serverId, status };
            if (status === 'released') {
                const updated = await documents.updateOne(claimFilter, { $set: { xcpcioReport, status: 'pending' }, $unset: { xcpcioServer: '', xcpcioClaimedAt: '' } });
                if (!updated.modifiedCount) throw new PrintError('打印请求不存在或已交给其他打印服务器', 404);
            } else if (status === 'printed') {
                const updated = await documents.updateOne(claimFilter, {
                    $set: { xcpcioReport, status: 'printed', xcpcioPrinter: printer, xcpcioPrintedAt: new Date() }, $unset: { xcpcioClaimedAt: '', xcpcioError: '', xcpcioGuard: '' },
                });
                if (!updated.modifiedCount) throw new PrintError('打印请求不存在或已交给其他打印服务器', 404);
                await servers.updateOne({ _id: this.doc._id }, { $inc: { 'stats.printed': 1 } });
            } else {
                const attempts = (task.xcpcioAttempts || 0) + 1;
                // Back to the queue (perhaps for another PC) until it has failed a few times.
                const updated = await documents.updateOne(claimFilter, attempts < MAX_ATTEMPTS
                    ? { $set: { xcpcioReport, status: 'pending', xcpcioAttempts: attempts, xcpcioError: message, xcpcioPrinter: printer }, $unset: { xcpcioServer: '', xcpcioClaimedAt: '' } }
                    : { $set: { xcpcioReport, status: 'failed', xcpcioAttempts: attempts, xcpcioError: message, xcpcioPrinter: printer }, $unset: { xcpcioClaimedAt: '' } });
                if (!updated.modifiedCount) throw new PrintError('打印请求不存在或已交给其他打印服务器', 404);
                await servers.updateOne({ _id: this.doc._id }, { $inc: { 'stats.failed': 1 } });
            }
            this.response.body = { ok: true };
        }
    }

    function testJob(id: string, serverName: string, settings: PrintSettings) {
        const code = '#include <cstdio>\n\n// 打印测试页：确认中文、加粗与斜体显示正常\nint main() {\n    printf("Hello, %s!\\n", "打印服务器");\n    for (int i = 1; i <= 3; i++) printf("%d\\n", i);\n    return 0;\n}\n';
        return printJob({
            id, team: `测试页 · ${serverName}`, school: '', members: [], account: '', seat: 'A-01', problem: 'test.cpp', language: 'cpp',
            time: new Date(), lines: lineCount(code), code,
        }, settings, 'Hydro 打印服务器');
    }

    ctx.Route('manage_xcpcio_printers', '/manage/xcpcio-printers', PrintersHandler);
    ctx.Route('manage_xcpcio_printers_data', '/manage/xcpcio-printers/data', PrintersDataHandler);
    ctx.Route('xcpcio_print_pair', '/xcpcio-print/:sid/pair', HcbPrintPairHandler);
    ctx.Route('xcpcio_print_start', '/xcpcio-print/:sid/start', StartHandler);
    ctx.Route('xcpcio_print_check', '/xcpcio-print/:sid/check', CheckHandler);
    ctx.Route('xcpcio_print_heartbeat', '/xcpcio-print/:sid/heartbeat', HeartbeatHandler);
    ctx.Route('xcpcio_print_next', '/xcpcio-print/:sid/next', NextHandler);
    ctx.Route('xcpcio_print_report', '/xcpcio-print/:sid/report', ReportHandler);
    ctx.Connection('manage_xcpcio_printers_ws', '/manage/xcpcio-printers/ws', PrintersSocketHandler);
    // Right below 评测机控制.
    ctx.injectUI('ControlPanel', 'manage_xcpcio_printers', { after: 'manage_xcpcio_judges' }, PRIV.PRIV_EDIT_SYSTEM);
    ctx.i18n.load('zh', { manage_xcpcio_printers: '打印设备与队列' });
    ctx.i18n.load('en', { manage_xcpcio_printers: 'Print Servers' });
    return async (key: string, now: number) => {
        const plan = await ctx.db.collection('hcb.sites').findOne({ _id: key }, { projection: { sites: 1 } });
        const keys = plan ? plan.sites.map(s => siteStationKey(key, s.id)) : [key];
        const hosts = await printHosts(keys, !plan);
        return printCoverage(key, plan?.sites, hosts, now);
    };
}
