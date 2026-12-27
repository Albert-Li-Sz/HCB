import { isDesk } from './workstations';
import { enabled } from './contest-features';
import { currentEpoch, entryOf } from './contest-entry';
import { siteVenueKey, supportedRule, type SiteEntry } from './contest-sites';
import { observedTeam, readObservation, type ObservationScope, type ObservedDevice } from './presence-scope';
import { readSitePlan, siteEntry } from './site-store';
import { hasCC, sameCCBinding, type CCBinding } from './cc-site';
import fs from 'node:fs';
import path from 'node:path';
import { ContestModel, Context, ForbiddenError, Handler, NotFoundError, ObjectId, param, PERM, PRIV, Tdoc, Types, UserModel } from 'hydrooj';
import { type CaptureDevice, isCaptureOnline } from './live/capture';
import { applyBeat, BEAT_MS, type PresenceDoc, presenceSnapshot, type PresenceTeam } from './presence';
import { applyIpCollection } from './ip-collect-routes';
import type { ContestLinks } from './links';
import { ManageError } from './manage/users';
import { timeZone } from './time-zone';
import { seatOf } from './print';
import { resolverCodeBase } from './resolver-data';
import { toScriptJson } from './settings';
import { describeTeam, isTeamEntry, loadSeats, memberIds, type TeamEntry } from './teams';

declare module 'hydrooj' {
    interface Collections {
        'xcpcio.presence': PresenceDoc;
    }
}

const contestKey = (tdoc: Tdoc) => `${tdoc.domainId}/${tdoc.docId}`;
const contestBase = (tdoc: Tdoc) => `/d/${encodeURIComponent(tdoc.domainId)}/contest/${tdoc.docId}`;

function currentCC(scope: ObservationScope, grant: CCBinding & { team?: number }) {
    if (!scope.plan) return sameCCBinding(undefined, grant);
    const row = grant.team && scope.teams.get(grant.team);
    return !!row && row.cc && row.siteId === grant.siteId && row.section === grant.section && row.version === grant.siteVersion;
}

/**
 * 机位监控 for contest managers: every team's computer, online or not, from the reports of its
 * contest pages (frontend/presence.js) and from the pages it opens; with IP login (onsite-toolkit)
 * and 画面采集 compared against what is seen. Before the start it is the check-in list.
 */
export function applyPresence(ctx: Context, links: ContestLinks<Tdoc>) {
    const codeBase = resolverCodeBase(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version);
    const collection = applyIpCollection(ctx, links, codeBase);
    const records = ctx.db.collection('xcpcio.presence');
    const raw = (name: string): any => ctx.db.collection(name as never);

    ctx.on('app/started', async () => {
        await records.createIndex({ contest: 1 }).catch(() => null);
    });
    ctx.on('contest/del', (domainId: string, tid: ObjectId) => {
        void records.deleteMany({ contest: `${domainId}/${tid}` }).catch(() => null);
    });
    ctx.on('domain/delete', (domainId: string) => {
        void records.deleteMany({ contest: new RegExp(`^${domainId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`) }).catch(() => null);
    });

    /** The team a user plays for in the contest (their own uid outside team contests), cached a minute. */
    const teams = new Map<string, { expires: number; value: Promise<number | null> }>();
    function participation(tdoc: Tdoc, uid: number) {
        const name = `${contestKey(tdoc)}/${uid}`;
        const now = Date.now();
        const cached = teams.get(name);
        if (cached && cached.expires > now) return cached.value;
        if (cached) teams.delete(name);
        // Expiry order follows insertion order. Bound the map even for many concurrent contests.
        if (teams.size >= 5000) for (const [key, entry] of teams) {
            if (entry.expires > now && teams.size < 5000) break;
            teams.delete(key);
        }
        const value = (async () => {
            const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, $or: [{ uid }, { members: uid }] })
                .project<TeamEntry & { attend?: number }>({ uid: 1, members: 1, attend: 1 }).toArray();
            return entries.find((entry) => !!entry.attend && (entry.uid === uid || !!entry.members?.includes(uid)))?.uid ?? null;
        })();
        teams.set(name, { expires: now + 60_000, value });
        value.catch(() => { if (teams.get(name)?.value === value) teams.delete(name); });
        return value;
    }

    const isStaff = (handler: Handler, tdoc: Tdoc) => handler.user.own(tdoc) || handler.user.hasPerm(PERM.PERM_EDIT_CONTEST);
    // Writes from page views are spread out: one per team every few seconds is plenty.
    const lastWrite = new Map<string, number>();

    async function record(tdoc: Tdoc, team: number, member: number, ip: string, ua: string, site?: SiteEntry) {
        const key = `${contestKey(tdoc)}/${team}`;
        // Optimistic CAS retry preserves distinct IPs when two tabs or machines report concurrently.
        for (let attempt = 0; attempt < 4; attempt++) {
            const prev = await records.findOne({ _id: key });
            const next = applyBeat(prev, { contest: contestKey(tdoc), uid: team, member, ip, ua,
                siteId: site?.siteId, siteVersion: site?.entry.revision }, new Date());
            if (!next) break;
            if (!prev) {
                try {
                    await records.insertOne(next);
                    break;
                } catch (error) {
                    if ((error as { code?: number }).code === 11000) continue;
                    throw error;
                }
            }
            const { _id, ...fields } = next;
            const res = await records.updateOne({ _id, lastSeen: prev.lastSeen, ip: prev.ip },
                { $set: fields, ...(!site && prev.siteId ? { $unset: { siteId: '', siteVersion: '' } } : {}) });
            if (res.matchedCount) break;
        }
        lastWrite.set(key, Date.now());
    }

    async function webTeam(tdoc: Tdoc, uid: number) {
        const team = await participation(tdoc, uid);
        if (team === null) return;
        const plan = await readSitePlan(ctx, tdoc, team);
        // A cached Hydro membership can outlive a roster edit. Check the current
        // assignment before associating a member's IP with a new site.
        if (plan && (plan.sites.some(s => s.admins.includes(uid))
            || team !== uid && !plan.assignments.find(a => a.uid === team)?.members?.includes(uid))) return;
        const site = await siteEntry(ctx, tdoc, team, plan);
        if (site === null || (site?.entry || entryOf(tdoc)).mode !== 'web') return;
        return { team, site };
    }

    // Every contest page a participant opens counts as a report, and carries the reporting script.
    ctx.on('handler/after', async (handler: Handler) => {
        const tdoc = (handler.response?.body as { tdoc?: Tdoc } | undefined)?.tdoc;
        // 选手视角 (lib/perspective.ts): a manager looking through a team's eyes is not that team.
        if ((handler as { xcpcioPerspective?: unknown }).xcpcioPerspective) return;
        if (!tdoc || !supportedRule(tdoc.rule) || !enabled(tdoc, 'presence') || !tdoc.docId || !handler.user?._id || handler.user._id <= 1 || !handler.UiContext) return;
        if (Date.now() >= new Date(tdoc.endAt).getTime() || isStaff(handler, tdoc)) return;
        try {
            const current = await webTeam(tdoc, handler.user._id);
            if (!current) return;
            const { team, site } = current;
            handler.UiContext.xcpcioPresence = { url: `${contestBase(tdoc)}/presence/beat`, interval: BEAT_MS };
            const key = `${contestKey(tdoc)}/${team}`;
            // Not awaited: the page is not held up by the write.
            if (Date.now() - (lastWrite.get(key) || 0) > 5000) {
                if (lastWrite.size > 20000) lastWrite.clear();
                lastWrite.set(key, Date.now());
                record(tdoc, team, handler.user._id, handler.request.ip, String(handler.request.headers['user-agent'] || ''), site).catch(() => null);
            }
        } catch { /* the contest page works without it */ }
    });

    class BeatHandler extends Handler {
        noCheckPermView = true;
        notUsage = true;

        @param('tid', Types.ObjectId)
        async post(domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(domainId, tid);
            const now = Date.now();
            if (!tdoc || !supportedRule(tdoc.rule) || !enabled(tdoc, 'presence') || !this.user._id || this.user._id <= 1 || now >= new Date(tdoc.endAt).getTime() || isStaff(this, tdoc)) {
                this.response.body = { ok: false };
                return;
            }
            const current = await webTeam(tdoc, this.user._id);
            if (!current) { this.response.body = { ok: false }; return; }
            await this.limitRate('xcpcio_presence_beat', 60, 30, '{{user}}');
            await record(tdoc, current.team, this.user._id, this.request.ip, String(this.request.headers['user-agent'] || ''), current.site);
            this.response.body = { ok: true, interval: BEAT_MS };
        }
    }

    async function captureStatus(tdoc: Tdoc, seatOfTeam: Map<number, string>, now: number, scope: ObservationScope) {
        const config = await raw('xcpcio.live.capture.config').findOne({ _id: contestKey(tdoc) });
        if (!config?.settings?.enabled) return null;
        const devices: (Pick<CaptureDevice, 'teamUid' | 'seat' | 'connection' | 'lastSeen' | 'streams'> & ObservedDevice)[] = await raw('xcpcio.live.capture')
            .find({ contestKey: contestKey(tdoc), ccRearTeam: { $exists: false },
                ...(scope.uids ? { siteId: { $in: [...scope.sites.keys()] } } : {}) })
            .project({ teamUid: 1, recordingTeam: 1, siteId: 1, siteVersion: 1, seat: 1, connection: 1, lastSeen: 1, streams: 1 }).toArray();
        const bySeat = new Map([...seatOfTeam].filter(([, seat]) => seat).map(([uid, seat]) => [seat.toLowerCase(), uid]));
        const online = new Map<number, 'recording' | 'connected'>();
        for (const device of devices) {
            const uid = scope.plan ? observedTeam(scope, device)?.uid : device.teamUid ?? bySeat.get(String(device.seat || '').toLowerCase());
            if (uid === undefined || !isCaptureOnline(device, now) || online.get(uid) === 'recording') continue;
            online.set(uid, device.streams?.includes('screen') ? 'recording' : 'connected');
        }
        return online;
    }

    async function snapshot(tdoc: Tdoc, scope: ObservationScope) {
        const now = Date.now();
        const teamFilter = scope.uids ? { uid: { $in: scope.uids } } : {};
        const entries = (await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, ...teamFilter })
            .project<TeamEntry & { attend?: number }>({ uid: 1, members: 1, displayName: 1, attend: 1 }).toArray())
            .filter(entry => !!entry.attend && (!scope.limited || scope.teams.has(entry.uid)));
        const members = memberIds(tdoc, entries);
        const uids = [...entries.map((entry) => entry.uid), ...members];
        const key = (siteId?: string) => siteVenueKey(tdoc.domainId, String(tdoc.docId), siteId);
        const keys = scope.plan ? [...scope.sites.keys()].map(key) : [contestKey(tdoc)];
        const cc = entryOf(tdoc);
        const useCC = hasCC(tdoc, scope.plan);
        const ccTeam = (uid: number) => scope.plan ? !!scope.teams.get(uid)?.cc : useCC;
        const [users, seatMap, web, venues, machines, grants] = await Promise.all([
            UserModel.getList(tdoc.domainId, uids),
            loadSeats(ctx.db, uids, tdoc, undefined, scope.plan),
            records.find({ contest: contestKey(tdoc), ...teamFilter }).toArray(),
            ctx.db.collection('hcb.venues').find({ _id: { $in: keys } }, { projection: { labPublished: 1, seats: 1 } }).toArray(),
            ctx.db.collection('hcb.machines').find({ key: { $in: keys }, ...currentEpoch(tdoc) }).toArray(),
            useCC ? ctx.db.collection('hcb.cc.grants').find({
                domain: tdoc.domainId, tid: String(tdoc.docId), version: cc.revision,
                team: scope.uids ? { $in: scope.uids } : { $exists: true }, expires: { $gt: new Date() },
            }, { projection: { boardTicket: 0, code: 0 } }).sort({lastSeen: -1}).toArray() : [],
        ]);
        const desks = new Map(venues.map(venue => {
            const assigned = new Map(venue.seats.map(s => [s.uid, s]));
            if (venue.labPublished) for (const seat of venue.seats) if (seat.team) assigned.set(seat.team, seat);
            return [venue._id, { assigned, published: venue.labPublished }] as const;
        }));
        const active = new Map(machines.filter(m => {
            const row = scope.teams.get(m.team);
            return scope.plan ? row && m.key === key(row.siteId) && m.siteVersion === row.version : m.siteVersion == null;
        }).map(m => [m.team, m]));
        const latest = new Map<number, typeof grants[number]>();
        for (const grant of grants) {
            if (!grant.team || !grant.lastSeen || !currentCC(scope, grant)) continue;
            const machine = active.get(grant.team);
            if (grant.machine && (machine?.device !== grant._id || machine.revision !== grant.machine)) continue;
            const old = latest.get(grant.team);
            if (old && (old.machine || !grant.machine)) continue;
            latest.set(grant.team, grant);
        }
        const docs = web.filter(doc => {
            if (ccTeam(doc.uid)) return false;
            const row = scope.teams.get(doc.uid);
            return scope.plan ? row && doc.siteId === row.siteId && doc.siteVersion === row.version : !doc.siteId;
        });
        if (useCC) {
            for (const [uid, grant] of latest) {
                if (!grant.machine || !grant.lastSeen) continue;
                const doc = applyBeat(null, {contest: contestKey(tdoc), uid, member: grant.uid!, ip: grant.ip, ua:'HCB CC'}, grant.lastSeen);
                if (doc) docs.push(doc);
            }
        }
        const seatOfTeam = new Map(entries.map((entry) => [entry.uid, seatOf(seatMap, entry.uid, isTeamEntry(entry) ? entry.members : [])]));
        const capture = await captureStatus(tdoc, seatOfTeam, now, scope);
        const list: PresenceTeam[] = entries.flatMap((entry) => {
            const team = describeTeam(entry, users, false);
            if (!team) return [];
            const accounts = [entry.uid, ...isTeamEntry(entry) ? entry.members : []];
            const device = active.get(entry.uid);
            const row = scope.teams.get(entry.uid);
            const venue = scope.plan && row?.kind !== 'onsite' ? undefined : desks.get(key(row?.siteId));
            const candidate = venue?.published ? venue.assigned.get(entry.uid)
                : venue?.assigned.get(device?.uid || entry.uid) || accounts.map(uid => venue?.assigned.get(uid)).find(Boolean);
            const location = seatMap.locations?.get(entry.uid);
            const seat = !scope.plan || candidate && location?.team === entry.uid && location.seat === candidate.seat
                && seatMap.locations?.get(candidate.uid) === location && (candidate.siteVersion == null || candidate.siteVersion === row?.version)
                ? candidate : undefined;
            return [{
                ...(row ? { siteId: row.siteId, siteName: row.siteName, section: row.section, sectionName: row.sectionName, kind: row.kind } : {}),
                seatUid: seat?.uid, room: seat?.room, zone: seat?.zone, host: device?.host || seat?.host,
                pendingConfirmation: device?.device === '',
                agentOnline: !!device?.agentSeen && now - +device.agentSeen < 45000,
                uid: entry.uid, name: team.name, seat: (!scope.plan && seat?.seat) || seatOfTeam.get(entry.uid) || '', members: team.members || [],
                mapped: seat?.ip ? [seat.ip] : [],
                capture: capture && (!scope.plan || row) ? capture.get(entry.uid) ?? 'disconnected' : null,
            }];
        });
        const base = presenceSnapshot(list, docs, tdoc, now);
        const ccCount = list.filter(team => ccTeam(team.uid)).length;
        if (!useCC || scope.plan && !ccCount) return base;
        const reports = list.flatMap(team => {
            const g = latest.get(team.uid);
            if (!g?.ref) return [];
            const reviewAt = g.review?.at || 0;
            const help = !!g.help && g.help > reviewAt;
            const ticket = g.testPrint && g.testPrint > reviewAt;
            const change = g.replacement && g.replacement > reviewAt;
            const delayed = !!g.machine && !!g.lastSeen && now - +g.lastSeen > 45000 && base.phase !== 'ended';
            const status = [help && '紧急求助', delayed && '连接中断', g.signal, ticket && '测试打印待确认', change && '换机待核对',
                !g.machine && '入场前', g.trialResult && '自测评测 · ' + g.trialResult].filter(Boolean).join(' · ');
            const attention = !!(help || delayed || g.signal || ticket || change || (g.review && !g.review.done) || (g.check && g.check.replies < 3));
            return [{ uid: team.uid, name: team.name, seat: team.seat, ref: g.ref, check: g.check, review: g.review,
                status, attention, help, client: g.client, build: g.build, gaps: g.gaps, media: g.media, gap: g.gap, lastSeen: g.lastSeen, changed: g.changed, replacement:g.replacement, print:g.testPrint }];
        }).sort((a,b) => Number(b.help)-Number(a.help) || Number(b.attention)-Number(a.attention));
        const versions = new Set(reports.map(r => r.client + '/' + r.build));
        return { ...base, reports, buildCount: versions.size, unverified: ccCount - reports.length };

    }

    abstract class ManagerHandler extends Handler {
        tdoc!: Tdoc;
        scope!: ObservationScope;

        @param('tid', Types.ObjectId)
        async prepare(domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(domainId, tid);
            if (!tdoc) throw new NotFoundError('Contest not found');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!supportedRule(tdoc.rule)) throw new NotFoundError('机位监控支持 ACM、IOI 和严格 IOI 比赛');
            this.scope = await readObservation(ctx, tdoc, this);
            this.tdoc = tdoc;
        }
    }

    class PresenceHandler extends ManagerHandler {
        async get() {
            const base = contestBase(this.tdoc);
            const query = this.scope.siteId ? '?siteId=' + encodeURIComponent(this.scope.siteId) : '';
            this.response.template = 'xcpcio_presence.html';
            this.response.body = {
                tdoc: this.scope.restricted ? { domainId: this.tdoc.domainId, docId: this.tdoc.docId, title: this.tdoc.title } : this.tdoc,
                codeBase, siteView: this.scope.restricted, viewerSites: this.scope.available, selectedSite: this.scope.siteId,
                runtimeJson: toScriptJson({
                    dataUrl: `${base}/presence/data${query}`, settingsUrl: `${base}/presence`,
                    collect: this.scope.restricted ? undefined : await collection.summary(this.tdoc),
                    timeZone: timeZone(), contestUrl: base, title: this.tdoc.title,
                    // 座位与 IP (system administrators): where seats and IP login are fixed.
                    seatsUrl: this.scope.plan || this.user.role === 'root' || this.user.hasPerm(PERM.PERM_EDIT_CONTEST)
                        ? base + '/workstations' : null,
                    beginAt: this.tdoc.beginAt, endAt: this.tdoc.endAt, refreshMs: 5000,
                }),
            };
        }

        @param('enabled', [Types.Boolean[0], () => true])
        @param('networks', Types.String, true)
        async post(_domainId: string, enabled: boolean, networks = '') {
            if (this.scope.restricted) throw new ForbiddenError('全场机位 IP 收集由比赛管理员设置');
            try { this.response.body = await collection.save(this.tdoc, enabled, networks); }
            catch (error) {
                if (!(error instanceof ManageError)) throw error;
                this.response.status = error.status;
                this.response.body = { error: error.message };
            }
        }
    }

    const cache = new Map<string, { expires: number; value: ReturnType<typeof snapshot> }>();
    class PresenceDataHandler extends ManagerHandler {
        notUsage = true;
        async post() {
            const t = this.tdoc, entry = entryOf(t);
            const { ref, previous, action, text, done } = this.request.body;
            if (!isDesk(this, t, 'presence') || !hasCC(t, this.scope.plan) || action !== 'review' ||
                typeof ref !== 'string' || !/^[a-f0-9]{24}$/.test(ref) || !Number.isSafeInteger(previous) ||
                typeof text !== 'string' || !text.trim() || text.length > 240 || typeof done !== 'boolean')
                throw new ForbiddenError('请用本场机位岗位处理，填写 1 至 240 字');
            const grants = ctx.db.collection('hcb.cc.grants');
            const current = await grants.findOne({
                ref, domain: t.domainId, tid: String(t.docId), version: entry.revision,
                ...(this.scope.uids ? { team: { $in: this.scope.uids } } : {}),
            }, { projection: { team: 1, siteId: 1, section: 1, siteVersion: 1 } });
            if (!current || !currentCC(this.scope, current)) throw new ForbiddenError('没有此机位的处理权限');
            const result = await grants.updateOne({
                _id: current._id, ...(this.scope.plan ? { team: current.team, siteId: current.siteId, siteVersion: current.siteVersion, section: current.section } : {}),
                ref, domain: t.domainId, tid: String(t.docId), version: entry.revision,
                expires: { $gt: new Date() }, 'review.at': previous || { $exists: false },
            }, { $set: { review: { by: this.user._id, at: Math.max(Date.now(), previous + 1), text: text.trim(), done } } });
            for (const key of cache.keys()) if (key.startsWith(contestKey(t) + '/')) cache.delete(key);
            if (!result.matchedCount) {
                this.response.status = 409;
                this.response.body = { error: '机位或处理状态已变化，请刷新' };
            } else this.response.body = { ok: true };
        }

        async get() {
            const key = contestKey(this.tdoc) + '/' + JSON.stringify([
                this.scope.plan?.revision, this.scope.limited ? [...this.scope.sites.keys()] : null,
            ]);
            const now = Date.now();
            for (const [name, entry] of cache) if (entry.expires <= now) cache.delete(name);
            let entry = cache.get(key);
            if (!entry) {
                entry = { expires: now + 2000, value: snapshot(this.tdoc, this.scope) };
                entry.value.catch(() => cache.delete(key));
                cache.set(key, entry);
            }
            this.response.body = await entry.value;
        }
    }

    ctx.Route('contest_xcpcio_presence', '/contest/:tid/presence', PresenceHandler);
    ctx.Route('contest_xcpcio_presence_data', '/contest/:tid/presence/data', PresenceDataHandler);
    ctx.Route('contest_xcpcio_presence_beat', '/contest/:tid/presence/beat', BeatHandler);
    ctx.i18n.load('zh', { contest_xcpcio_presence: '机位监控' });
}
