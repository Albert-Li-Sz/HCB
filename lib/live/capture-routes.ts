import { siteRecording, type encoderSettings } from '../recording';
import { captureAtSite, effective, needsRecording } from './capture-policy';
import { readCaptureCoverage, type CaptureEntry } from './capture-coverage';
import { CaptureHeartbeat } from './capture-heartbeat';
import { Admission, admissionSource, type Release, type Rule } from '../admission';
import { currentMachine, ownsMachine, isAgentWindow } from '../venue-routes';
import { deskGrant, isDesk } from '../workstations';
import { enabled as featureEnabled } from '../contest-features';
import { ccCamera } from '../cc-camera';
import { entryOf, sameEntry } from '../contest-entry';
import { supportedRule, type SiteEntry } from '../contest-sites';
import { readSitePlan, siteEntry } from '../site-store';
import { hasCC } from '../cc-site';
import { captureLocation, hasRearCamera, observedTeam, observationRetained, readObservation, sameCaptureLocation, webSite,
    type ObservationScope, type ObservedDevice } from '../presence-scope';
/**
 * 画面采集 in Hydro: the management page, the capture page each contestant computer opens, and
 * the websockets that carry the WebRTC handshake (lib/live/capture.ts) for devices and viewers.
 */
import { checkRevision, contestHistory, editReason, RevisionConflict, revisions } from '../contest-ops';
import { createHash, randomUUID } from 'node:crypto';
import {
    ConnectionHandler, ContestModel, Context, ForbiddenError, Handler, NotFoundError, ObjectId, param, PERM, Tdoc, Types, UserModel,
} from 'hydrooj';
import type { BoardData } from '../board';
import { applyRecording } from '../recording-routes';
import { presets as recordingPresets } from '../recording';
import { seatOf } from '../print';
import { toScriptJson } from '../settings';
import { isTeamEntry, loadSeats, memberIds, type TeamEntry } from '../teams';
import {
    CaptureError, type CaptureDevice, type CaptureEnvelope, captureMedias, captureProfile, CaptureRelay, captureSecretMatches, type CaptureSettings,
    type CaptureStream, CAPTURE_ONLINE_MS, captureStreams, defaultCaptureSettings, isCaptureOnline, newCaptureSecret, normalizeCaptureSettings, normalizeDeviceInput,
    participantDeviceId, readCaptureSettings, streamAllowed, boardSealed,
} from './capture';
import { assertRecordingRelay, onRelayChanged, primaryRelay, relayAvailable, relayEnabled, relayNodes, relayStatus, relayTransport } from './video-relay';
import { nextRelay, planOf, routeHealth, routeIssue, checkRelay, type RelayAssignment } from './relay-plan';
import { relaySchedule, relaySettingsGuard, superviseRelays } from './relay-supervisor';
import { startStunServer } from './stun';
import type { MediaType } from './types';

interface CaptureConfigDoc extends RelayAssignment {
    _id: string;
    settings: CaptureSettings;
    updatedAt: Date;
    updatedBy: number;
}

export interface CaptureHelpers {
    codeBase: string;
    key: (tdoc: Tdoc) => string;
    contestBase: (tdoc: Tdoc) => string;
    checkAdmin: (handler: Handler | ConnectionHandler, tid: ObjectId) => Promise<Tdoc>;
    /** The OBS overlay's token check (the overlay link's capability). */
    checkToken: (domainId: string, tid: ObjectId, token: string) => Promise<{ tdoc: Tdoc; doc: { token: string } }>;
    sameSecret: (given: string, stored: string) => boolean;
    /** The overlay token currently in force, to close viewers whose link was revoked. */
    currentToken: (contestKey: string) => Promise<string | null>;
    /** Hydro's own STUN server (UDP), 0 for none; pages use it on the host they were loaded from. */
    stunPort: number;
}

const MAX_DEVICES = 2500;
const CAPTURE_STATUS_INTERVAL = 15_000;

export function applyCapture(ctx: Context, helpers: CaptureHelpers) {
    const history = contestHistory(ctx);
    const raw = (name: string): any => ctx.db.collection(name as never);
    const devices = raw('xcpcio.live.capture');
    const configs = raw('xcpcio.live.capture.config');
    ctx.on('app/started', async () => {
        await Promise.all([
            devices.createIndex({ contestKey: 1, seat: 1 }),
            devices.createIndex({ contestKey: 1, teamUid: 1 }),
        ]).catch(() => null);
    });
    ctx.on('contest/del', (domainId: string, tid: ObjectId) => {
        const contestKey = `${domainId}/${tid}`;
        mediaCache.delete(contestKey);
        promptCache.delete(contestKey);
        void Promise.all([devices.deleteMany({ contestKey }), configs.deleteOne({ _id: contestKey })]).catch(() => null);
    });
    ctx.on('domain/delete', (domainId: string) => {
        const prefix = `${domainId}/`;
        for (const k of mediaCache.keys()) if (k.startsWith(prefix)) mediaCache.delete(k);
        for (const k of promptCache.keys()) if (k.startsWith(prefix)) promptCache.delete(k);
        const pattern = new RegExp(`^${domainId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`);
        void Promise.all([devices.deleteMany({ contestKey: pattern }), configs.deleteMany({ _id: pattern })]).catch(() => null);
    });
    const broadcast = (envelope: CaptureEnvelope) => ctx.broadcast('xcpcio/live-capture', envelope);
    const admission = new Admission(ctx.db);
    const relay = new CaptureRelay(broadcast, admission);
    ctx.effect(() => {
        const unsubscribe = onRelayChanged((changed) => {
            mediaCache.clear();
            promptCache.clear();
            relay.refreshConnection(changed);
        });
        return () => { unsubscribe(); relay.dispose(); };
    });
    if (helpers.stunPort) ctx.effect(() => startStunServer(helpers.stunPort, (message) => console.warn(`[xcpcio capture] ${message}`)));
    const stunPort = helpers.stunPort;
    ctx.on('xcpcio/live-capture', (envelope: CaptureEnvelope) => {
        if (envelope && typeof envelope === 'object' && typeof envelope.id === 'string') {
            if (envelope.message?.type === 'reroute') {
                mediaCache.delete(envelope.id);
                promptCache.delete(envelope.id);
            }
            relay.receive(envelope);
        }
    });

    function reroute(key: string, previous: string) {
        mediaCache.delete(key);
        promptCache.delete(key);
        relay.reroute(key,previous);
    }
    const checkRelays = superviseRelays(ctx,reroute);

    function savedSettings(doc: CaptureConfigDoc | null): CaptureSettings {
        try { return readCaptureSettings(doc?.settings); } catch { return defaultCaptureSettings(); }
    }

    const rawSettings = async (contestKey: string) => savedSettings(await configs.findOne({ _id: contestKey }));
    async function loadSettings(contestKey: string, contest?: Tdoc): Promise<CaptureSettings & { relayMissing?: boolean }> {
        const doc: CaptureConfigDoc | null = await configs.findOne({ _id: contestKey });
        const settings = { ...savedSettings(doc), ...(doc?.relayId ? { relayId: doc.relayId } : {}) };
        // Store transport outside editable settings and presets. Existing enabled
        // contests are pinned before the first relay connection or recording.
        const route = relayTransport(doc?.relayRequired);
        if (route === 'missing' || (doc?.relayId && !relayAvailable(doc.relayId))) return { ...settings, enabled: false, relayMissing: true };
        if (route === 'relay' && settings.enabled && doc && !doc.relayRequired) {
            const result = await configs.updateOne({ _id: contestKey }, { $set: { relayRequired: true } });
            if (!result.matchedCount) return defaultCaptureSettings();
        }
        const split = contestKey.lastIndexOf('/');
        const tdoc = contest ?? await ContestModel.get(contestKey.slice(0, split), new ObjectId(contestKey.slice(split + 1)));
        return tdoc ? effective(settings, tdoc) : defaultCaptureSettings();
    }

    // Reuse ICU collators, not one new numeric collation context per sort comparison.
    const compareSeat = new Intl.Collator('zh-CN', { numeric: true }).compare;
    const compareName = new Intl.Collator('zh-CN').compare;
    const byLocation = (a: { seat: string; name: string }, b: { seat: string; name: string }) =>
        compareSeat(a.seat, b.seat) || compareName(a.name, b.name);

    async function roster(tdoc: Tdoc, scope?: ObservationScope) {
        const entries = (await ContestModel.getMultiStatus(tdoc.domainId, {
            docId: tdoc.docId, ...(scope?.uids ? { uid: { $in: scope.uids } } : {}),
        }).project<CaptureEntry>({ _id: 0, uid: 1, members: 1, displayName: 1, attend: 1, startAt: 1, endAt: 1 }).toArray())
            .filter(e => !scope?.limited || scope.teams.has(e.uid));
        const uids = entries.map(entry => entry.uid);
        const missing = entries.filter(entry => !entry.displayName).map(entry => entry.uid);
        const [mapped, users] = await Promise.all([
            loadSeats(ctx.db, [...uids, ...memberIds(tdoc, entries)], tdoc, undefined, scope?.plan),
            UserModel.getList(tdoc.domainId, missing),
        ]);
        const seats = new Map(entries.map(e => [e.uid, seatOf(mapped, e.uid, isTeamEntry(e) ? e.members : [])]));
        const names = new Map(entries.map(e => [e.uid, e.displayName || users[e.uid]?.displayName || users[e.uid]?.uname]));
        return { entries, seats, teamName: (uid: number) => names.get(uid) || `UID ${uid}` };
    }

    /** A team without a seat uses its first seated member's assignment. */
    async function teamSeats(tdoc: Tdoc) {
        const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId })
            .project<TeamEntry>({ uid: 1, members: 1 }).toArray();
        const seats = await loadSeats(ctx.db, [...entries.map((entry) => entry.uid), ...memberIds(tdoc, entries)], tdoc);
        return new Map(entries.map((entry) => [entry.uid, seatOf(seats, entry.uid, isTeamEntry(entry) ? entry.members : [])]));
    }

    // The live backend asks for the medias every refresh (2 to 5 seconds); share a short window.
    const mediaCache = new Map<string, { expires: number; value: Promise<Record<string, Record<string, MediaType[]>>> }>();
    async function mediasFor(tdoc: Tdoc, data: BoardData) {
        const contestKey = helpers.key(tdoc);
        const now = Date.now();
        const cached = mediaCache.get(contestKey);
        if (cached && cached.expires > now) return cached.value;
        const value = (async () => {
            const settings = await loadSettings(contestKey);
            if (!settings.enabled || settings.monitorOnly || settings.allowBroadcast === false) return {};
            const list: CaptureDevice[] = await devices.find({ contestKey, ccRearTeam: { $exists: false } }).project({ _id: 1, seat: 1, teamUid: 1 }).toArray();
            if (!list.length) return {};
            const seats = await teamSeats(tdoc);
            const teams = data.teams.map((team) => ({ teamId: team.team_id, uid: Number(team.team_id), seat: seats.get(Number(team.team_id)) || '' }));
            return captureMedias(teams, list, streamAllowed('screen', 'overlay', settings, tdoc, now), settings.webcam);
        })();
        value.catch(() => mediaCache.delete(contestKey));
        mediaCache.set(contestKey, { expires: now + 3000, value });
        for (const [name, entry] of mediaCache) if (entry.expires <= now) mediaCache.delete(name);
        return value;
    }

    async function device(contestKey: string, id: unknown): Promise<CaptureDevice> {
        if (typeof id !== 'string' || !/^[a-f\d]{24}$/i.test(id)) throw new CaptureError('设备编号无效');
        const doc = await devices.findOne({ _id: id, contestKey });
        if (!doc) throw new CaptureError('设备不存在', 404);
        if (doc.ccRearTeam != null) throw new CaptureError('请在本队 CC 中重新配对后置机位', 403);
        return doc;
    }

    // Both configuration screens patch this document. Retry a racing update against the latest
    // stored fields, including pre-upgrade documents that have no revision or only partial settings.
    async function updateSettings(tdoc: Tdoc, sites: ObservationScope['plan'], input: unknown, uid: number, base?: unknown) {
        const contestKey = helpers.key(tdoc);
        for (let attempt = 0; attempt < 6; attempt++) {
            const doc: CaptureConfigDoc | null = await configs.findOne({ _id: contestKey });
            const previous = savedSettings(doc);
            if ((relayTransport(doc?.relayRequired) === 'missing' || (doc?.relayId && !relayAvailable(doc.relayId))) && (input as Partial<CaptureSettings>)?.enabled === true)
                throw new CaptureError('本场必须经过视频中转，请先恢复中转配置', 503);
            const edited = input && typeof input === 'object' ? Object.keys(input) : [];
            // Monitor-only revokes both kinds of recording and broadcast consent,
            // even when the submitted patch only toggles monitorOnly.
            if ((input as Partial<CaptureSettings>)?.monitorOnly === true)
                edited.push('recording', 'allowBroadcast', 'screenDuringContest');
            checkRevision(Object.fromEntries(Object.entries(previous).filter(([key]) => edited.includes(key))), base);
            const settings = normalizeCaptureSettings(input, previous);
            const newRecording = (settings.recording.archive.enabled && !previous.recording.archive.enabled)
                || (settings.recording.clips.enabled && !previous.recording.clips.enabled);
            const policy = relayEnabled() ? effective(settings, tdoc) : settings;
            if (needsRecording({ ...policy, enabled: policy.enabled || newRecording }, sites)) {
                try { await assertRecordingRelay(doc?.relayId); }
                catch (e) { throw new CaptureError((e as Error).message, 503); }
            }
            const fields = { settings, updatedAt: new Date(), updatedBy: uid,
                ...(relayEnabled() && settings.enabled ? { relayRequired: true } : {}) };
            if (doc) {
                const result = await configs.updateOne({ _id: contestKey, settings: doc.settings ?? null, relayId: doc.relayId ?? null }, { $set: fields });
                if (result.matchedCount) return { previous, settings };
            } else {
                try {
                    await configs.insertOne({ _id: contestKey, ...fields });
                    return { previous, settings };
                } catch (error) {
                    if ((error as { code?: number }).code !== 11000) throw error;
                }
            }
        }
        throw new CaptureError('其他管理员正在修改采集设置，请重新保存', 409);
    }

    async function saveSettings(tdoc: Tdoc, input: unknown, uid: number, base?: unknown, reason = '采集与录制设置') {
        const contestKey = helpers.key(tdoc);
        const sites = await readSitePlan(ctx, tdoc, 0);
        const update = await updateSettings(tdoc, sites, input, uid, base);
        await history.write(tdoc, uid, '直播与录制', reason, update.previous, update.settings);
        const previous = effective(update.previous, tdoc);
        const settings = effective(update.settings, tdoc);
        if (hasCC(tdoc, sites)) await cc.reconcile(tdoc, settings);
        const now = Date.now();
        if (!settings.enabled) {
            for (const doc of await devices.find({ contestKey }).project({ _id: 1 }).toArray()) relay.kickDevice(doc._id, '本场比赛已停用画面采集，重新启用后会自动连接', 4005, contestKey);
        } else {
            // Capture pages already open take the new quality settings at once.
            if (JSON.stringify(captureProfile(settings)) !== JSON.stringify(captureProfile(previous))) relay.configureDevices(contestKey, { ...captureProfile(settings), stunPort });
            if (settings.monitorOnly || settings.allowBroadcast === false) relay.endOverlay(contestKey);
            // Screens the overlay is showing stop when they are no longer allowed.
            if (streamAllowed('screen', 'overlay', previous, tdoc, now) && !streamAllowed('screen', 'overlay', settings, tdoc, now)) relay.endOverlayScreens(contestKey);
        }
        mediaCache.delete(contestKey);
        promptCache.delete(contestKey);
        return update.settings;
    }

    ctx.on('xcpcio/features', async contestKey => {
        mediaCache.delete(contestKey);
        promptCache.delete(contestKey);
        const settings = await loadSettings(contestKey);
        if (!settings.enabled) {
            for (const doc of await devices.find({ contestKey }).project({ _id: 1 }).toArray())
                relay.kickDevice(doc._id, '比赛功能已更新，请重新连接', 4005, contestKey);
            return;
        }
        relay.configureDevices(contestKey, { ...captureProfile(settings), stunPort });
        const split = contestKey.lastIndexOf('/');
        const current = await ContestModel.get(contestKey.slice(0, split), new ObjectId(contestKey.slice(split + 1)));
        if (!current || !featureEnabled(current, 'live') || settings.monitorOnly || settings.allowBroadcast === false) relay.endOverlay(contestKey);
        else if (!settings.screenDuringContest) relay.endOverlayScreens(contestKey);
    });

    const captureUrl = (tdoc: Tdoc, doc: Pick<CaptureDevice, '_id' | 'secret'>) => `${helpers.contestBase(tdoc)}/live-capture/${doc._id}/${doc.secret}`;

    /** Who may watch: the viewer's kind decides about screens; the device must be of this contest and online. */
    function allowFor(tdoc: Tdoc, viewer: 'staff' | 'overlay', staff?: { handler: ConnectionHandler; scope: ObservationScope }) {
        const contestKey = helpers.key(tdoc);
        return async (id: string, stream: CaptureStream): Promise<boolean | string> => {
            const [doc, settings, current] = await Promise.all([
                devices.findOne({ _id: id, contestKey }) as Promise<CaptureDevice | null>, loadSettings(contestKey), ContestModel.get(tdoc.domainId, tdoc.docId),
            ]);
            if (!doc || !current) return '设备不存在';
            // The feed catalogue is not an authorization. Check every requested
            // WebRTC offer against current grants, even for a known device ID.
            if (viewer === 'staff') {
                if (!staff || !await deskGrant(staff.handler)?.valid('watch')) return false;
                const device = doc as CaptureDevice & ObservedDevice;
                const scope = await readObservation(ctx, current, staff.handler, device.ccRearTeam ?? device.recordingTeam ?? device.teamUid ?? 0);
                if (scope.limited || staff.scope.limited) {
                    const row = observedTeam(scope, device);
                    if (!row || !staff.scope.sites.has(row.siteId)) return '设备不存在';
                    const old = staff.scope.teams.get(row.uid);
                    if (old && (old.siteId !== row.siteId || old.version !== row.version)) return false;
                    staff.scope.teams.set(row.uid, row);
                }
            }
            if (settings.relayMissing) return '本场必须经过视频中转，请联系管理员恢复配置';
            if (!settings.enabled) return '本场比赛未启用画面采集';
            if (viewer === 'overlay' && (!featureEnabled(current, 'live') || settings.monitorOnly || settings.allowBroadcast === false)) return '当前只允许监考';
            if (doc.ccRearTeam != null) {
                const site = await siteEntry(ctx, current, doc.ccRearTeam);
                if (viewer !== 'staff' || stream !== 'webcam' || site === null || !(site?.entry || entryOf(current)).rear)
                    return '后置机位仅供本场监考';
            }
            if (doc.ccRearTeam == null && !streamAllowed(stream, viewer, settings, current, Date.now())) return boardSealed(current) ? '解除封榜前不提供屏幕画面' : '比赛结束前不提供屏幕画面';
            if (!isCaptureOnline(doc, Date.now())) return '设备未在线';
            if (!doc.streams.includes(stream)) return stream === 'screen' ? '该设备没有在采集屏幕' : '该设备没有在采集摄像头';
            return true;
        };
    }

    // ---------------------------------------------------------------- Management page

    class CaptureAdminHandler extends Handler {
        tdoc!: Tdoc;
        scope!: ObservationScope;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            this.tdoc = await helpers.checkAdmin(this, tid);
            this.scope = await readObservation(ctx, this.tdoc, this);
            if (this.scope.limited && (!(this instanceof CaptureDataHandler) || !isDesk(this, this.tdoc, 'watch')
                || ![undefined, 'watch'].includes(this.request.query?.view)))
                throw new CaptureError('采集设置由比赛管理员统一管理', 403);
        }

        payload(input: string) {
            if (input.length > 200000) throw new CaptureError('请求内容过大');
            try { return JSON.parse(input); } catch { throw new CaptureError('请求格式无效'); }
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | CaptureError) {
            if (error instanceof CaptureError || error instanceof RevisionConflict) {
                this.response.status = error.status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
    }

    class CaptureManageHandler extends CaptureAdminHandler {
        async get() {
            const base = helpers.contestBase(this.tdoc);
            this.response.template = 'xcpcio_live_capture.html';
            this.response.body = {
                tdoc: this.tdoc, codeBase: helpers.codeBase,
                runtimeJson: toScriptJson({
                    base: `${base}/live/capture`, dataUrl: `${base}/live/capture/data`, contestUrl: base,
                    title: this.tdoc.title,
                }),
            };
        }

        async create(input: { seat: string; name: string; teamUid: number | null }[]) {
            const contestKey = helpers.key(this.tdoc);
            if (await devices.countDocuments({ contestKey }) + input.length > MAX_DEVICES) throw new CaptureError(`每场比赛最多 ${MAX_DEVICES} 台采集设备`);
            const docs: CaptureDevice[] = input.map((item) => ({
                _id: String(new ObjectId()), contestKey, ...item, secret: newCaptureSecret(), createdAt: new Date(),
                lastSeen: null, connection: null, streams: [], client: null,
            }));
            if (docs.length) await devices.insertMany(docs);
            return docs.length;
        }

        @param('payload', Types.String)
        async postCreate(_domainId: string, input: string) {
            const item = normalizeDeviceInput(this.payload(input));
            const contestKey = helpers.key(this.tdoc);
            if (item.seat && await devices.findOne({ contestKey, seat: new RegExp(`^${item.seat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })) {
                throw new CaptureError(`座位 ${item.seat} 已有采集设备`);
            }
            this.response.body = { created: await this.create([item]) };
        }

        /** One device for every seat a participant of the contest has and no device covers yet. */
        async postCreateFromSeats() {
            const contestKey = helpers.key(this.tdoc);
            const seats = [...new Set([...(await teamSeats(this.tdoc)).values()].filter(Boolean))];
            const existing = new Set((await devices.find({ contestKey }).project({ seat: 1 }).toArray()).map((doc: { seat: string }) => doc.seat.toLowerCase()));
            const missing = seats.filter((seat) => !existing.has(seat.toLowerCase())).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
            if (!seats.length) throw new CaptureError('参赛队伍还没有座位号，请先在考点排座，或逐台添加设备');
            this.response.body = { created: await this.create(missing.map((seat) => ({ seat, name: seat, teamUid: null }))), seats: seats.length };
        }

        @param('payload', Types.String)
        async postUpdate(_domainId: string, input: string) {
            const body = this.payload(input);
            const doc = await device(helpers.key(this.tdoc), body.id);
            const item = normalizeDeviceInput(body.device, doc);
            if (item.seat && item.seat.toLowerCase() !== doc.seat.toLowerCase()
                && await devices.findOne({ contestKey: doc.contestKey, seat: new RegExp(`^${item.seat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), _id: { $ne: doc._id } })) {
                throw new CaptureError(`座位 ${item.seat} 已有采集设备`);
            }
            await devices.updateOne({ _id: doc._id }, { $set: item });
            if (doc.teamUid !== item.teamUid || doc.seat !== item.seat) relay.kickDevice(doc._id, '机位绑定已更改，重新连接后生效', 4005, doc.contestKey);
            mediaCache.delete(doc.contestKey);
            this.response.body = { ok: true };
        }

        @param('payload', Types.String)
        async postDelete(_domainId: string, input: string) {
            const ids = (this.payload(input).ids || []).map(String).filter((id: string) => /^[a-f\d]{24}$/i.test(id));
            if (!ids.length) throw new CaptureError('请选择采集设备');
            const contestKey = helpers.key(this.tdoc);
            const owned = await devices.find({ contestKey, ccRearTeam: { $exists: false }, _id: { $in: ids } }).project({ _id: 1 }).toArray() as { _id: string }[];
            const ownedIds = owned.map((item) => item._id);
            const result = ownedIds.length ? await devices.deleteMany({ contestKey, ccRearTeam: { $exists: false }, _id: { $in: ownedIds } }) : { deletedCount: 0 };
            for (const id of ownedIds) relay.kickDevice(id, '采集设备已被删除', 4004, contestKey);
            mediaCache.delete(contestKey);
            this.response.body = { deleted: result.deletedCount };
        }

        /** A new link: the computer's current capture page stops until it opens the new one. */
        @param('payload', Types.String)
        async postRegenerate(_domainId: string, input: string) {
            const doc = await device(helpers.key(this.tdoc), this.payload(input).id);
            const secret = newCaptureSecret();
            await devices.updateOne({ _id: doc._id }, { $set: { secret, secretAt: new Date() } });
            relay.kickDevice(doc._id, '采集链接已重新生成', 4004, doc.contestKey);
            this.response.body = { url: captureUrl(this.tdoc, { _id: doc._id, secret }) };
        }

        @param('payload', Types.String)
        async postRelay(_domainId: string, input: string) {
            const change = this.payload(input);
            const { id } = change;
            const key = helpers.key(this.tdoc);
            const doc: CaptureConfigDoc | null = await configs.findOne({ _id: key });
            const before = doc?.relayId || primaryRelay;
            const previousPlan = planOf(doc);
            let plan;
            try { plan = nextRelay(doc,change); }
            catch (e) { throw new CaptureError((e as Error).message,409); }
            const now = new Date();
            const recordingRequired = needsRecording(effective(savedSettings(doc), this.tdoc), this.scope.plan);
            if (before !== id || !doc?.relayRequired || !change.plan) {
                const issue = routeIssue(await checkRelay(id), recordingRequired);
                if (issue) throw new CaptureError('节点' + issue + '，保留原线路',503);
            }
            if (plan.automatic && (!previousPlan.automatic || previousPlan.standby !== plan.standby)) {
                const issue = routeIssue(await checkRelay(plan.standby), recordingRequired);
                if (issue) throw new CaptureError('备用节点' + issue + '，无法开启自动接管',503);
            }
            if (+this.tdoc.endAt <= Date.now()) throw new CaptureError('比赛已结束');
            const fields = { relayRequired:true, relayId:id, relayPlan:plan, ...relaySchedule(this.tdoc),
                ...(before !== id ? {relaySwitchedAt:now,relayAutomatic:false}:{}), updatedAt:now, updatedBy:this.user._id };
            if (doc) {
                const update = await configs.updateOne({ _id:key, relayId:doc.relayId ?? null, ...relaySettingsGuard(doc.settings),
                    'relayPlan.revision': doc.relayPlan?.revision ?? { $exists:false } }, { $set:fields, $unset:{relayProbe:''} });
                if (!update.matchedCount) throw new CaptureError('其他管理员已切换节点，请刷新', 409);
            } else {
                try { await configs.insertOne({ _id: key, settings: defaultCaptureSettings(), ...fields }); }
                catch (error) {
                    if ((error as { code?: number }).code !== 11000) throw error;
                    throw new CaptureError('采集配置已更新，请刷新', 409);
                }
            }
            if (before !== id) {
                reroute(key, before);
                await history.write(this.tdoc, this.user._id, '直播与录制', '切换中转节点', { relayId: before }, { relayId: id });
            }
            this.response.body = { relayId:id, revision:plan.revision };
        }

        @param('payload', Types.String)
        async postCapacity(_domainId: string, input: string) {
            const payload = this.payload(input);
            try {
                if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new CaptureError('请核对估算参数');
                this.response.body = await recording.capacity(this.tdoc, payload);
            } catch (error) {
                if (error instanceof CaptureError) throw error;
                throw new CaptureError('暂时无法估算容量，请核对服务与采集参数');
            }
        }

        @param('payload', Types.String)
        async postSettings(_domainId: string, input: string) {
            const payload = this.payload(input);
            if (isDesk(this, this.tdoc)) {
                const patch = payload?.settings;
                const fields = defaultCaptureSettings();
                if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !payload.versions || Object.keys(patch).some(k => !Object.hasOwn(fields, k)
                    || k === 'iceServers' || typeof payload.versions[k] !== 'string')) throw new CaptureError('采集配置已变化，请重新读取', 409);
                if (patch.recording?.archive?.enabled && !featureEnabled(this.tdoc, 'recording'))
                    throw new CaptureError('请先在比赛配置中开启全程录制');
                if (patch.recording?.clips?.enabled && !featureEnabled(this.tdoc, 'reactions'))
                    throw new CaptureError('请先在比赛配置中开启 Reaction');
                if ((patch.allowBroadcast || patch.screenDuringContest) && !featureEnabled(this.tdoc, 'live'))
                    throw new CaptureError('请先在比赛配置中开启直播导播');
            }
            const settings = await saveSettings(this.tdoc, payload.settings, this.user._id, payload.versions, editReason(payload.reason, '采集与录制设置'));
            this.response.body = isDesk(this, this.tdoc) ? { ok: true } : { settings, versions: revisions(settings) };
        }
    }

    class CaptureDataHandler extends CaptureAdminHandler {
        notUsage = true;

        async get() {
            const contestKey = helpers.key(this.tdoc);
            const now = Date.now();
            const view = isDesk(this, this.tdoc) ? this.request.query?.view : undefined;
            if (view === 'settings') {
                // Use the saved values for editing. An unavailable node or disabled
                // feature must not make saving a different field erase a preference.
                const doc: CaptureConfigDoc | null = await configs.findOne({ _id: contestKey });
                const saved = savedSettings(doc);
                const { iceServers, ...settings } = saved;
                const selected = doc?.relayId || primaryRelay;
                const missing = relayTransport(doc?.relayRequired) === 'missing' || (doc?.relayId && !relayAvailable(selected));
                const info = missing ? { enabled: true, online: false } : await relayStatus(selected);
                this.response.body = {
                    settings, versions: revisions(settings), rear: hasRearCamera(this.tdoc, this.scope.plan), networkCount: iceServers.length, presets: recordingPresets,
                    relay: { selected, enabled: info.enabled, online: info.online, ended: now >= +this.tdoc.endAt,
                        plan: info.enabled ? await routeHealth(doc, info, needsRecording(effective(saved, this.tdoc), this.scope.plan)) : undefined,
                        nodes: relayNodes().filter(n => !n.disabled).map(({ id, name }) => ({ id, name })) },
                };
                return;
            }
            const watch = isDesk(this, this.tdoc, 'watch') && view !== 'relay';
            const config = loadSettings(contestKey, this.tdoc);
            const status = async () => {
                const settings = await config;
                const { relayId: selected = primaryRelay, relayMissing } = settings;
                const info = relayMissing ? { enabled: true, online: false, missing: true } : await relayStatus(selected);
                const assigned = info.enabled && await configs.findOne({ _id:contestKey },
                    { projection:{relayId:1,relayPlan:1,relayProbe:1,relaySwitchedAt:1,relayAutomatic:1,...(relayMissing ? {settings:1} : {})} });
                // loadSettings disables the device when the selected relay is
                // missing. The replacement still needs to handle this contest's recording policy.
                const policy = relayMissing ? effective(savedSettings(assigned), this.tdoc) : settings;
                const plan = info.enabled ? await routeHealth(assigned, info, needsRecording(policy, this.scope.plan)) : undefined;
                if (isDesk(this, this.tdoc)) return { ...info, nodeName: relayNodes().find(n => n.id === selected)?.name,
                    warning:plan?.warning || undefined };
                return { ...info, selected, ended: now >= +this.tdoc.endAt, plan,
                    nodes: relayNodes().filter(n => !n.disabled).map(({ id, name }) => ({ id, name })) };
            };
            if (view === 'relay') {
                this.response.body = { relay: await status() };
                return;
            }
            const permitted = this.scope.uids && { $in: this.scope.uids };
            const query = devices.find(watch
                ? { contestKey, connection: { $ne: null }, lastSeen: { $gt: new Date(now - CAPTURE_ONLINE_MS) },
                    ...(permitted ? { $or: [{ recordingTeam: permitted }, { teamUid: permitted }, { ccRearTeam: permitted }] } : {}) }
                : { contestKey });
            if (watch) query.project({ ccRearTeam: 1, name: 1, seat: 1, teamUid: 1, recordingTeam: 1, siteId: 1, siteVersion: 1,
                lastSeen: 1, connection: 1, streams: 1 });
            const [list, settings, { entries, seats, teamName }, relayInfo] = await Promise.all([
                query.toArray() as Promise<(CaptureDevice & ObservedDevice)[]>, config, roster(this.tdoc, this.scope), watch ? undefined : status(),
            ]);
            const coverage = await readCaptureCoverage(ctx, this.tdoc, now, {
                scope: this.scope, entries, seats, teamName, devices: list,
                settings: settings.relayMissing ? undefined : settings,
            });
            if (watch) {
                // Only unbound sources need seat lookups. Resolve duplicate seats
                // as in the sorted admin view, without sorting the whole roster.
                const names = new Map<string, { seat: string; name: string }>();
                if (list.some(doc => doc.teamUid === null && doc.ccRearTeam == null)) {
                    for (const [uid, seat] of seats) {
                        if (!seat) continue;
                        const key = seat.toLowerCase(), entry = { seat, name: teamName(uid) };
                        const current = names.get(key);
                        if (!current || byLocation(current, entry) <= 0) names.set(key, entry);
                    }
                }
                const feeds = list.filter(doc => isCaptureOnline(doc, now)).flatMap(doc => {
                    const row = observedTeam(this.scope, doc);
                    if (this.scope.limited && !row) return [];
                    const name = row ? teamName(row.uid) : doc.teamUid != null ? teamName(doc.teamUid) : names.get(doc.seat.toLowerCase())?.name || doc.name;
                    return [{
                        id: doc._id, online: true, streams: doc.streams,
                        seat: row ? seats.get(row.uid) || row.siteName + ' · ' + row.section : doc.seat,
                        name: doc.ccRearTeam != null ? '后置机位 · ' + teamName(doc.ccRearTeam) : name,
                    }];
                }).sort(byLocation);
                // A revision saves transfer and native WebView work, never an
                // authorization or liveness check. Older clients omit "since".
                const since = this.request.query?.since;
                if (view === 'watch' && typeof since === 'string') {
                    const revision = createHash('sha256')
                        .update(JSON.stringify([contestKey, deskGrant(this)?.grant, [...this.scope.sites.keys()], feeds, coverage])).digest('hex');
                    this.response.body = since === revision ? { revision, unchanged: true } : { revision, devices: feeds, coverage };
                } else this.response.body = { devices: feeds, coverage };
                return;
            }
            const teams = [...seats].map(([uid, seat]) => ({ uid, name: teamName(uid), seat })).sort(byLocation);
            const byUid = new Map(teams.map(team => [team.uid, team]));
            const bySeat = new Map(teams.filter((team) => team.seat).map((team) => [team.seat.toLowerCase(), team]));
            this.response.body = {
                relay: relayInfo, coverage,
                allowLive: featureEnabled(this.tdoc, 'live'),
                allowRecordings: featureEnabled(this.tdoc, 'recording') || featureEnabled(this.tdoc, 'reactions'),
                canManageFeatures: this.user.role === 'root' || this.user.own(this.tdoc) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST),
                allowClips: featureEnabled(this.tdoc, 'reactions'), allowArchive: featureEnabled(this.tdoc, 'recording'),
                rear: hasRearCamera(this.tdoc, this.scope.plan), settings, versions: revisions(settings), screenNow: streamAllowed('screen', 'overlay', settings, this.tdoc, now),
                contest: { beginAt: this.tdoc.beginAt, endAt: this.tdoc.endAt },
                teams,
                devices: list.sort(byLocation).map((doc) => {
                    const team = doc.ccRearTeam != null ? byUid.get(doc.ccRearTeam) : doc.teamUid !== null ? byUid.get(doc.teamUid) ?? { uid: doc.teamUid, name: teamName(doc.teamUid), seat: '' }
                        : bySeat.get(doc.seat.toLowerCase()) ?? null;
                    return {
                        id: doc._id, name: doc.name, seat: doc.seat, teamUid: doc.teamUid, team,
                        rear: doc.ccRearTeam != null, url: doc.ccRearTeam != null || this.request?.headers?.['x-hcb-desktop'] ? undefined : captureUrl(this.tdoc, doc),
                        online: isCaptureOnline(doc, now), streams: isCaptureOnline(doc, now) ? doc.streams : [], lastSeen: doc.lastSeen, client: doc.client, recordingStatus: doc.recordingStatus,
                    };
                }),
            };
        }
    }

    // ---------------------------------------------------------------- Capture page and device connection

    async function checkCaptureLink(tdoc: Tdoc, doc: CaptureDevice) {
        const team = await recording.teamFor(tdoc, doc, true);
        if (team === null) return;
        if (await webSite(ctx, tdoc, team) === null)
            throw new ForbiddenError('本队未分区或需使用 CC，请在比赛页确认参赛方式');
        if (await currentMachine(ctx, tdoc, team)) throw new ForbiddenError('本队已绑定参赛电脑，请使用登录账号的采集窗口');
    }

    class CapturePageHandler extends Handler {
        noCheckPermView = true;

        @param('tid', Types.ObjectId)
        @param('device', Types.String)
        @param('secret', Types.String)
        async get(_domainId: string, tid: ObjectId, id: string, secret: string) {
            this.response.addHeader('Cache-Control', 'no-store');
            const tdoc = await ContestModel.get(this.domain._id, tid);
            const doc = tdoc && /^[a-f\d]{24}$/i.test(id) ? await devices.findOne({ _id: id, contestKey: helpers.key(tdoc) }) as CaptureDevice | null : null;
            if (!tdoc || !doc || doc.ccRearTeam != null || !captureSecretMatches(secret, doc.secret)) throw new NotFoundError('采集链接无效或已重新生成');
            await checkCaptureLink(tdoc, doc);
            this.response.template = 'xcpcio_live_capture_device.html';
            this.response.body = {
                codeBase: helpers.codeBase, title: `${doc.name} · 画面采集`,
                runtimeJson: toScriptJson({ ws: `${captureUrl(tdoc, doc)}/ws`, name: doc.name, seat: doc.seat, contest: tdoc.title }),
            };
        }
    }

    const scheduleDevices = new Map<string, Set<DeviceConnectionHandler>>();
    type ScheduleRead = { tdoc: Tdoc; revision: number };
    const scheduleReads = new Map<string, Promise<ScheduleRead | null>>();
    let scheduleRevision = 0;
    function readDeviceSchedule(tdoc: Tdoc) {
        const key = helpers.key(tdoc);
        const pending = scheduleReads.get(key);
        if (pending) return pending;
        const revision = ++scheduleRevision;
        const read = ContestModel.get(tdoc.domainId, tdoc.docId).then(current => ({ tdoc: current, revision }), () => null)
            .finally(() => scheduleReads.delete(key));
        scheduleReads.set(key, read);
        return read;
    }
    ctx.on('contest/edit', (tdoc) => ctx.broadcast('xcpcio/capture-schedule', helpers.key(tdoc)));
    ctx.on('xcpcio/capture-schedule', async (key) => {
        // Do not reuse a read that may have started before this committed edit.
        await scheduleReads.get(key);
        const connected = scheduleDevices.get(key);
        if (!connected) return;
        const first = connected.values().next().value?.recordingContest;
        if (!first) return;
        const current = await readDeviceSchedule(first);
        if (current) for (const device of connected) device.updateSchedule(current);
    });

    /** A capture page's socket: by its link (secret) or by the signed-in contestant. */
    abstract class DeviceConnectionHandler extends ConnectionHandler {
        deviceId = '';
        rear = false;
        recordingContest?: Tdoc;
        recordingTeam: number | null = null;
        closingReason = 'offline';
        lastMetrics = 0;
        readonly heartbeat = new CaptureHeartbeat();
        closed = false;
        endpoint?: Parameters<CaptureRelay['attachDevice']>[1];
        recheck?: NodeJS.Timeout;
        statusTimer?: NodeJS.Timeout;
        scheduleRevision = 0;
        scheduleFromSocket = true;
        ccSource = false;
        location?: SiteEntry;
        /** Recheck the capture grant on the status interval. */
        abstract stillValid(doc: CaptureDevice | null): Promise<boolean>;

        async start(tdoc: Tdoc, doc: CaptureDevice, expectedTeam?: number) {
            const contestKey = helpers.key(tdoc);
            let settings = await loadSettings(contestKey);
            if (this.closed) return;
            // The capture page shows the reason (the socket closes with it) and tries again later.
            if (settings.relayMissing) throw new CaptureError('本场必须经过视频中转，请联系管理员恢复配置', 503);
            if (!settings.enabled) throw new CaptureError('本场比赛尚未启用画面采集，启用后会自动连接', 403);
            this.deviceId = doc._id;
            this.rear = doc.ccRearTeam != null;
            this.recordingContest = tdoc;
            this.recordingTeam = await recording.teamFor(tdoc, doc, true);
            const sourceTeam = doc.ccRearTeam ?? this.recordingTeam;
            if (sourceTeam !== null) {
                const source = await siteEntry(ctx, tdoc, sourceTeam);
                if (source === null || ((source?.entry || entryOf(tdoc)).mode === 'cc') !== this.ccSource)
                    throw new CaptureError('参赛分区已变更，请重新确认采集方式', 403);
                this.location = source;
            }
            settings = captureAtSite(settings, this.rear ? 'off' : this.location?.recording);
            if (settings.recording.archive.enabled || settings.recording.clips.enabled) {
                try { await assertRecordingRelay(settings.relayId); }
                catch (e) { throw new CaptureError((e as Error).message, 503); }
            }
            if (this.closed) return;
            const connection = `${relay.instance}/${randomUUID()}`;
            const agent = String(this.request.headers['user-agent'] || '').slice(0, 200);
            if (expectedTeam !== undefined && (doc.ccRearTeam ?? this.recordingTeam) !== expectedTeam || !await this.stillValid(doc)) {
                throw new CaptureError('采集设备已改绑，请刷新后重试', 403);
            }
            const claimed = await devices.updateOne({ _id: doc._id, contestKey, teamUid: doc.teamUid, seat: doc.seat, secret: doc.secret }, {
                $set: { connection, lastSeen: new Date(), recordingTeam: this.recordingTeam, ...captureLocation(this.location),
                    streams: [], client: { agent, ip: String(this.request.ip || ''), screen: '' } },
                ...(!this.location ? { $unset: { siteId: '', siteVersion: '' } } : {}),
            });
            if (!claimed.matchedCount) throw new CaptureError('采集设备已改绑，请刷新后重试', 403);
            this.endpoint = {
                contestKey, connection, relayId: settings.relayId,
                sourceInfo: { title: tdoc.title, label: [...new Set([doc.seat, doc.name].filter(Boolean))].join(' · ') },
                send: (message) => {
                    if (this.rear && ['test-start', 'clip-request', 'record-config'].includes(String(message.type))) return;
                    if (this.rear && message.type === 'config') return; // policy changes revoke this channel
                    if (this.location?.recording && message.recording) {
                        const limited = siteRecording(message.recording as ReturnType<typeof encoderSettings>, this.location.recording);
                        if (message.type === 'test-start' && !limited.clips.enabled && !limited.archive.enabled) return;
                        return this.send({ ...message, recording: limited });
                    }
                    this.send(message);
                },
                close: (code, reason) => this.close(code, reason),
            };
            if (this.closed) { await this.cleanup(); return; }
            relay.attachDevice(doc._id, this.endpoint);
            // A switch can race the asynchronous seat check and socket claim.
            if ((settings.relayId ?? primaryRelay) !== ((await configs.findOne({ _id: contestKey }, { projection: { relayId: 1 } }))?.relayId ?? primaryRelay)) {
                this.close(4012, '本场比赛已切换中转节点');
                await this.cleanup();
                return;
            }
            if (this.scheduleFromSocket) {
                const current = await readDeviceSchedule(tdoc);
                if (this.closed) { await this.cleanup(); return; }
                if (current) {
                    this.recordingContest = current.tdoc;
                    this.scheduleRevision = current.revision;
                }
                if (!scheduleDevices.has(contestKey)) scheduleDevices.set(contestKey, new Set());
                scheduleDevices.get(contestKey)!.add(this);
            }
            relay.devicesChanged(contestKey);
            const schedule = this.recordingContest ?? tdoc;
            this.send({ type: 'config', name: doc.name, seat: doc.seat, ...captureProfile(this.rear ? { ...settings, webcam: true, webcamAudio: false, monitorOnly: true,
                    recording: { ...settings.recording, clips: { ...settings.recording.clips, enabled: false },
                        archive: { ...settings.recording.archive, enabled: false } } } : settings),
                viaRelay: relayEnabled(), stunPort, serverTime: Date.now(), beginAt: +schedule.beginAt, endAt: +schedule.endAt,
                scheduleRevision: this.scheduleRevision, deviceId: doc._id, teamUid: this.recordingTeam });
            if (this.recordingTeam !== null) await recording.resume(schedule, doc, this.recordingTeam, settings, this.location);
            if (this.closed) { await this.cleanup(); return; }
            // An incoming socket event also works while the browser throttles background timers.
            this.statusTimer = setInterval(() => this.send({ type: 'requestStatus' }), CAPTURE_STATUS_INTERVAL);
            this.statusTimer.unref?.();
            // Also for deployments whose processes do not share Hydro's broadcast bus.
            this.recheck = setInterval(async () => {
                const [device, current] = await Promise.all([
                    devices.findOne({ _id: doc._id }).catch(() => null) as Promise<CaptureDevice | null>,
                    this.scheduleFromSocket ? readDeviceSchedule(tdoc) : null,
                ]);
                const { enabled } = await loadSettings(contestKey, current?.tdoc).catch(() => settings);
                if (!enabled) this.close(4005, '本场比赛已停用画面采集，重新启用后会自动连接');
                else if (!await this.stillValid(device).catch(() => false)) this.close(4004, '采集链接已失效');
                else if (current) this.updateSchedule(current);
            }, CAPTURE_STATUS_INTERVAL);
            this.recheck.unref?.();
        }

        updateSchedule({ tdoc: current, revision }: ScheduleRead) {
            const previous = this.recordingContest;
            if (this.closed || !previous || revision <= this.scheduleRevision) return;
            this.scheduleRevision = revision;
            this.recordingContest = current;
            if (+current.beginAt !== +previous.beginAt || +current.endAt !== +previous.endAt)
                this.send({ type: 'schedule', beginAt: +current.beginAt, endAt: +current.endAt, scheduleRevision: revision });
        }

        async message(input: unknown) {
            if (this.closed || !this.endpoint) return;
            const message = input as Record<string, unknown> | null;
            if (message?.type === 'clock') {
                this.send({ type: 'clock', clientTime: message.clientTime, serverTime: Date.now() });
                return;
            }
            if (['record-status', 'test-report', 'test-request'].includes(String(message?.type)) && message && this.recordingContest && this.endpoint) {
                if (this.rear) return;
                if (message.closed === true) this.closingReason = 'closed';
                if (message.type === 'record-status' && !message.rid && !message.gap && !message.closed && Date.now() - this.lastMetrics < 1000) return;
                this.lastMetrics = Date.now();
                const current = await devices.findOne({ _id: this.deviceId, connection: this.endpoint.connection });
                if (!current || !await this.stillValid(current)) return;
                try { await recording.message(this.recordingContest, current, this.recordingTeam, message, this.location); }
                catch (e) { this.send({ type: 'record-error', message: String((e as Error).message || e) }); }
                return;
            }
            if (message?.type === 'status') {
                const now = Date.now();
                const streams = (Array.isArray(message.streams) ? message.streams : []).filter((stream): stream is CaptureStream => this.rear ? stream === 'webcam' : captureStreams.includes(stream as CaptureStream));
                const screen = typeof message.screen === 'string' ? message.screen.slice(0, 40) : '';
                const current = [...new Set(streams)].sort();
                const key = `${current.join(',')}|${screen}`;
                const endpoint = this.endpoint;
                await this.heartbeat.report(key, now, async changed => {
                    if (this.closed || this.endpoint !== endpoint) return;
                    const fields = changed ? { lastSeen: new Date(now), streams: current, 'client.screen': screen } : { lastSeen: new Date(now) };
                    const updated = await devices.updateOne({ _id: this.deviceId, connection: endpoint.connection }, { $set: fields });
                    if (changed && updated.matchedCount && !this.closed) relay.devicesChanged(endpoint.contestKey);
                });
                return;
            }
            relay.fromDevice(this.deviceId, message);
        }

        async cleanup() {
            this.closed = true;
            if (this.recheck) { clearInterval(this.recheck); this.recheck = undefined; }
            if (this.statusTimer) { clearInterval(this.statusTimer); this.statusTimer = undefined; }
            if (!this.endpoint) return;
            const ep = this.endpoint;
            this.endpoint = undefined;
            const scheduled = scheduleDevices.get(ep.contestKey);
            scheduled?.delete(this);
            if (!scheduled?.size) scheduleDevices.delete(ep.contestKey);
            relay.detachDevice(this.deviceId, ep);
            const left = await devices.updateOne({ _id: this.deviceId, connection: ep.connection }, { $set: { connection: null, streams: [], offlineReason: this.closingReason, offlineAt: Date.now(), offlineTeam: this.recordingTeam } }).catch(() => null);
            if (left?.matchedCount && this.recordingContest && this.recordingTeam !== null)
                await recording.disconnect(this.recordingContest, this.deviceId, this.recordingTeam, this.closingReason, this.location);
            relay.devicesChanged(ep.contestKey);
        }
    }

    /** By the device's capture link (unattended computers, started with the browser flags). */
    class CaptureDeviceConnectionHandler extends DeviceConnectionHandler {
        noCheckPermView = true;
        secret = '';

        @param('tid', Types.ObjectId)
        @param('device', Types.String)
        @param('secret', Types.String)
        async prepare(_domainId: string, tid: ObjectId, id: string, secret: string) {
            const tdoc = await ContestModel.get(this.domain._id, tid);
            const doc = tdoc && /^[a-f\d]{24}$/i.test(id) ? await devices.findOne({ _id: id, contestKey: helpers.key(tdoc) }) as CaptureDevice | null : null;
            if (!tdoc || !doc || doc.ccRearTeam != null || !captureSecretMatches(secret, doc.secret)) throw new CaptureError('采集链接无效或已重新生成，请向管理员获取新的链接', 404);
            await checkCaptureLink(tdoc, doc);
            this.secret = secret;
            await this.start(tdoc, doc);
        }

        async stillValid(doc: CaptureDevice | null) {
            if (!doc || doc.secret !== this.secret) return false;
            if (!this.recordingContest) return false;
            const team = this.recordingTeam;
            if (await recording.teamFor(this.recordingContest, doc, true) !== team) return false;
            return team === null || (sameCaptureLocation(await webSite(ctx, this.recordingContest, team), captureLocation(this.location))
                && !(await currentMachine(ctx, this.recordingContest, team)));
        }
    }

    // ---------------------------------------------------------------- Contestants' own capture window

    /** The team a signed-in user takes part as (the team's uid in team contests), if they joined the contest. */
    async function participation(tdoc: Tdoc, uid: number) {
        if (!uid || uid <= 1) return null;
        const entries = await ContestModel.getMultiStatus(tdoc.domainId, { docId: tdoc.docId, $or: [{ uid }, { members: uid }] })
            .project<TeamEntry & { attend?: number }>({ uid: 1, members: 1, attend: 1 }).toArray();
        return entries.find(entry => !!entry.attend && (entry.uid === uid || !!entry.members?.includes(uid)))?.uid ?? null;
    }

    /** The device for a contestant's team: one covering its seat or bound to it, else one made for it. */
    async function participantDevice(tdoc: Tdoc, teamUid: number): Promise<CaptureDevice> {
        const contestKey = helpers.key(tdoc);
        const bound = await devices.findOne({ contestKey, teamUid }) as CaptureDevice | null;
        if (bound) return bound;
        // Load only this single team's seat instead of scanning every participant in the contest.
        const entry = await ContestModel.getStatus(tdoc.domainId, tdoc.docId, teamUid) as TeamEntry | null;
        const memberUids = entry && isTeamEntry(entry) ? entry.members : [];
        const seatMap = await loadSeats(ctx.db, [teamUid, ...memberUids], tdoc);
        const seat = seatOf(seatMap, teamUid, memberUids);
        if (seat) {
            const bySeat = await devices.findOne({ contestKey, teamUid: null, seat: new RegExp(`^${seat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }) as CaptureDevice | null;
            if (bySeat) {
                if (await recording.teamFor(tdoc, bySeat, true) !== teamUid) throw new CaptureError('机位绑定不明确，请联系比赛管理员', 403);
                return bySeat;
            }
        }
        const site = await siteEntry(ctx, tdoc, teamUid);
        if (site === null) throw new CaptureError('等待分区安排，请联系比赛管理员', 403);
        const _id = participantDeviceId(contestKey, teamUid);
        const users = await UserModel.getList(tdoc.domainId, [teamUid]);
        const doc: CaptureDevice = {
            _id, contestKey, seat, name: seat || users[teamUid]?.uname || `UID ${teamUid}`, teamUid: seat && !site ? null : teamUid,
            secret: newCaptureSecret(), createdAt: new Date(), lastSeen: null, connection: null, streams: [], client: null,
        };
        await devices.updateOne({ _id }, { $setOnInsert: doc }, { upsert: true });
        mediaCache.delete(contestKey);
        const selected: CaptureDevice | null = await devices.findOne({ _id, contestKey });
        if (!selected || await recording.teamFor(tdoc, selected, true) !== teamUid) throw new CaptureError('设备已绑定其他队伍，请联系比赛管理员', 403);
        return selected;
    }

    async function contestantContext(handler: Handler | ConnectionHandler, tid: ObjectId) {
        const tdoc = await ContestModel.get(handler.domain._id, tid);
        if (!tdoc || !supportedRule(tdoc.rule)) throw new CaptureError('比赛不存在', 404);
        const teamUid = await participation(tdoc, handler.user._id);
        if (teamUid === null) throw new CaptureError('只有本场比赛的参赛选手可以开启画面采集，请先登录并报名比赛', 403);
        const site = await siteEntry(ctx, tdoc, teamUid);
        if (site === null) throw new CaptureError('等待分区安排，请联系比赛管理员', 403);
        if ((site?.entry || entryOf(tdoc)).mode === 'cc') throw new CaptureError('请在 CC 客户端确认共享', 403);
        if (site && site.policy !== 'agent' && isAgentWindow(handler)) throw new CaptureError('本分区未启用 Agent', 403);
        if (!await ownsMachine(ctx,handler,tdoc,teamUid)) throw new CaptureError('参赛电脑已变更，请在比赛页重新确认',403);
        return { tdoc, teamUid, site };
    }

    /** The capture window a contestant opens from the contest's prompt (signed in, no link needed). */
    class CaptureOwnPageHandler extends Handler {
        noCheckPermView = true;

        @param('tid', Types.ObjectId)
        async get(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'no-store');
            if (!this.user._id || this.user._id <= 1) throw new CaptureError('请先登录参赛账号', 403);
            const { tdoc, teamUid } = await contestantContext(this, tid);
            const doc = await participantDevice(tdoc, teamUid);
            const base = helpers.contestBase(tdoc);
            this.response.template = 'xcpcio_live_capture_device.html';
            this.response.body = {
                codeBase: helpers.codeBase, title: `画面采集 · ${tdoc.title}`,
                runtimeJson: toScriptJson({
                    ws: `${base}/live-capture/me/ws`, name: doc.name, seat: doc.seat, contest: tdoc.title,
                    // Tells the contest pages (BroadcastChannel) that this window is capturing.
                    channel: `xcpcio-capture-${tdoc.docId}`, window: true, agent: isAgentWindow(this),
                }),
            };
        }

        async onerror(error: Parameters<Handler['onerror']>[0] | CaptureError) {
            if (error instanceof CaptureError) {
                this.response.status = error.status;
                this.response.type = 'text/plain';
                this.response.body = error.message;
                return;
            }
            return super.onerror(error);
        }
    }

    class CaptureOwnStatus extends Handler {
        @param('tid',Types.ObjectId)
        async get(_domain:string,tid:ObjectId) {
            const {tdoc,teamUid,site}=await contestantContext(this,tid);
            const device=await devices.findOne({ contestKey:helpers.key(tdoc),recordingTeam:teamUid,connection:{$ne:null},
                ...captureLocation(site) }) as CaptureDevice|null;
            this.response.addHeader('Cache-Control','private, no-store');
            this.response.body={ streams:device && isCaptureOnline(device,Date.now()) ? device.streams : [] };
        }
    }
    ctx.Route('hcb_agent_status','/contest/:tid/live-capture/me/status',CaptureOwnStatus);
    class CaptureOwnConnectionHandler extends DeviceConnectionHandler {
        noCheckPermView = true;
        teamUid = 0;
        tdoc!: Tdoc;

        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            const { tdoc, teamUid } = await contestantContext(this, tid);
            this.tdoc = tdoc;
            this.teamUid = teamUid;
            await this.start(tdoc, await participantDevice(tdoc, teamUid), teamUid);
        }

        async stillValid(doc: CaptureDevice | null) {
            const current = await ContestModel.get(this.tdoc.domainId, this.tdoc.docId);
            return !!doc && !!current && sameEntry(current, entryOf(this.tdoc))
                && sameCaptureLocation(await webSite(ctx, current, this.teamUid), captureLocation(this.location))
                && await ownsMachine(ctx, this, current, this.teamUid) && await participation(current, this.user._id) === this.teamUid
                && await recording.teamFor(current, doc, true) === this.teamUid;
        }
    }

    /** Contest pages of a contestant whose contest captures: the prompt that opens the capture window. */
    const promptCache = new Map<string, { expires: number; value: Promise<CaptureSettings> }>();
    ctx.on('handler/after', async (handler: Handler) => {
        const tdoc = (handler.response?.body as { tdoc?: Tdoc } | undefined)?.tdoc;
        // 选手视角 (lib/perspective.ts): a manager looking through a team's eyes is not that team.
        if ((handler as { xcpcioPerspective?: unknown }).xcpcioPerspective) return;
        if (!tdoc || !supportedRule(tdoc.rule) || !tdoc.docId || !featureEnabled(tdoc, 'capture') || !handler.user?._id || handler.user._id <= 1 || !handler.UiContext) return;
        if (handler.response.template === 'xcpcio_live_capture_device.html' || Date.now() >= new Date(tdoc.endAt).getTime()) return;
        // Contest staff manage capture; they are not asked to capture themselves.
        if (handler.user.own(tdoc) || handler.user.hasPerm(PERM.PERM_EDIT_CONTEST)) return;
        try {
            const contestKey = helpers.key(tdoc);
            const now = Date.now();
            for (const [k, entry] of promptCache) if (entry.expires <= now) promptCache.delete(k);
            let cached = promptCache.get(contestKey);
            if (!cached || cached.expires <= now) {
                const value = loadSettings(contestKey);
                value.catch(() => { if (promptCache.get(contestKey)?.value === value) promptCache.delete(contestKey); });
                promptCache.set(contestKey, cached = { expires: now + 5000, value });
            }
            const base = await cached.value;
            if (!base.enabled || !base.prompt) return;
            const team = await participation(tdoc, handler.user._id);
            if (team === null) return;
            const site = await webSite(ctx, tdoc, team);
            if (site === null) return;
            const settings = captureAtSite(base, site?.recording);
            const machine=await currentMachine(ctx,tdoc,team);
            const outside=machine?.agentSeen && +machine.agentSeen>Date.now()-45000;
            handler.UiContext.xcpcioCapture = {
                agent: !!outside,
                url: `${helpers.contestBase(tdoc)}/live-capture/me`, channel: `xcpcio-capture-${tdoc.docId}`, contest: tdoc.title,
                screenPublic: settings.allowBroadcast !== false && settings.screenDuringContest, webcam: settings.webcam, ...(settings.recording.clips.enabled || settings.recording.archive.enabled ? { recording: true } : {}),
            };
        } catch { /* the contest page works without the prompt */ }
    });

    const cc = ccCamera(ctx, {
        ...helpers, loadSettings, lookup: id => devices.findOne({ _id: id }),
        kick: (key, id) => relay.kickDevice(id, '本机共享授权已结束', 4004, key),
        async device(t, team, slot) {
            if (slot === 'main') return participantDevice(t, team);
            const contestKey = helpers.key(t);
            const _id = participantDeviceId(contestKey + '/cc-rear', team);
            const doc: CaptureDevice = { _id, contestKey, ccRearTeam: team, name: '后置机位 · ' + team,
                seat: '', teamUid: null, secret: newCaptureSecret(), createdAt: new Date(), lastSeen: null,
                connection: null, streams: [], client: null };
            await devices.updateOne({ _id, contestKey, ccRearTeam: team }, { $setOnInsert: doc }, { upsert: true });
            const current = await devices.findOne({ _id, contestKey, ccRearTeam: team });
            if (!current) throw new CaptureError('未找到本队后置机位', 403);
            return current;
        },
    });
    class CCConnection extends DeviceConnectionHandler {
        noCheckPermView = true;
        scheduleFromSocket = false;
        ccSource = true;
        token = '';
        @param('tid', Types.ObjectId)
        @param('channel', Types.String)
        async prepare(_domainId: string, tid: ObjectId, channel: string) {
            const t = await ContestModel.get(this.domain._id, tid);
            if (!t) throw new CaptureError('未找到比赛', 404);
            const { doc, team } = await cc.resolve(t, channel);
            this.token = channel;
            await this.start(t, doc, team);
        }
        async stillValid(doc: CaptureDevice | null) {
            if (!doc || !this.recordingContest) return false;
            const t = await ContestModel.get(this.recordingContest.domainId, this.recordingContest.docId);
            if (!t) return false;
            try { return (await cc.resolve(t, this.token)).doc._id === doc._id; }
            catch { return false; }
        }
    }
    ctx.Connection('hcb_cc_camera_connection', '/contest/:tid/cc-camera/:channel/ws', CCConnection);
    const recording = applyRecording(ctx, { ...helpers, loadSettings, devices, teamSeats, participantDevice, contestantContext, cc,
        send: (id, message) => relay.toDevice(id, message) });

    // ---------------------------------------------------------------- Viewers

    abstract class ViewerConnectionHandler extends ConnectionHandler {
        viewerId = '';
        viewerSlot?: Release;
        recheck?: NodeJS.Timeout;
        closed = false;

        async start(tdoc: Tdoc, viewer: 'staff' | 'overlay', token = '', scope?: ObservationScope) {
            const contest = helpers.key(tdoc);
            const rules: Rule[] = [['viewer-peer', 32, viewer, admissionSource(this.request.ip)], ['viewer-contest', 96, viewer, contest]];
            if (viewer === 'overlay') rules.unshift(['viewer-overlay', 24, contest, token]);
            const release = await admission.hold(rules, () => this.close(4013, '观看连接已过期'));
            if (!release) { this.closed = true; this.close(4013, '观看连接过多，请稍后重试'); return; }
            if (this.closed) { await release(); return; }
            this.viewerSlot = release;
            const settings = await loadSettings(contest).catch(async error => { await release(); throw error; });
            if (this.closed) return;
            this.viewerId = relay.attachViewer({
                contestKey: helpers.key(tdoc), allow: allowFor(tdoc, viewer, scope ? { handler: this, scope } : undefined), kind: viewer, token,
                send: (message) => this.send(message),
                close: (code, reason) => this.close(code, reason),
            });
            this.send({ type: 'config', iceServers: settings.iceServers, stunPort });
        }

        async message(input: unknown) {
            await relay.fromViewer(this.viewerId, input);
        }

        async cleanup() {
            this.closed = true;
            if (this.recheck) { clearInterval(this.recheck); this.recheck = undefined; }
            if (this.viewerId) { relay.detachViewer(this.viewerId); this.viewerId = ''; }
            await this.viewerSlot?.();
        }
    }

    /** The OBS overlay: the overlay link's token, no Hydro login. */
    class CaptureOverlayViewerHandler extends ViewerConnectionHandler {
        noCheckPermView = true;

        @param('tid', Types.ObjectId)
        @param('token', Types.String)
        async prepare(_domainId: string, tid: ObjectId, token: string) {
            const { tdoc } = await helpers.checkToken(this.domain._id, tid, token);
            if (this.closed) return;
            await this.start(tdoc, 'overlay', token);
            if (this.closed) { await this.cleanup(); return; }
            const contestKey = helpers.key(tdoc);
            this.recheck = setInterval(async () => {
                const current = await helpers.currentToken(contestKey).catch(() => null);
                if (!current || !helpers.sameSecret(token, current)) this.close(4004, '直播链接已作废');
            }, 60_000);
            this.recheck.unref?.();
        }
    }

    /** Contest staff: the director's preview and the management page. */
    class CaptureStaffViewerHandler extends ViewerConnectionHandler {
        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            const tdoc = await helpers.checkAdmin(this, tid);
            if (!isDesk(this, tdoc,'watch')) { this.close(4003, '请使用 HCB Desktop'); return; }
            const scope = await readObservation(ctx, tdoc, this, 0);
            if (this.closed) return;
            await this.start(tdoc, 'staff', '', scope);
            if (this.closed) { await this.cleanup(); return; }
            // The Desktop grant hook also rechecks the account's per-contest roles.
            this.recheck = setInterval(async () => {
                const current = await ContestModel.get(tdoc.domainId, tdoc.docId).catch(() => null);
                if (!current || !featureEnabled(current, 'capture')) { this.close(4003, '本场已关闭画面采集'); return; }
                const next = await readObservation(ctx, current, this).catch(() => null);
                if (!next || !observationRetained(scope, next)) this.close(4003, '考点权限或队伍已调整，请重新连接');
            }, 15000);
            this.recheck.unref?.();
        }
    }

    ctx.Route('contest_xcpcio_live_capture', '/contest/:tid/live/capture', CaptureManageHandler);
    ctx.Route('contest_xcpcio_live_capture_data', '/contest/:tid/live/capture/data', CaptureDataHandler);
    ctx.Route('contest_xcpcio_live_capture_page', '/contest/:tid/live-capture/:device/:secret', CapturePageHandler);
    ctx.Connection('contest_xcpcio_live_capture_device_ws', '/contest/:tid/live-capture/:device/:secret/ws', CaptureDeviceConnectionHandler);
    ctx.Route('contest_xcpcio_live_capture_own', '/contest/:tid/live-capture/me', CaptureOwnPageHandler);
    ctx.Connection('contest_xcpcio_live_capture_own_ws', '/contest/:tid/live-capture/me/ws', CaptureOwnConnectionHandler);
    ctx.Connection('contest_xcpcio_live_capture_overlay_ws', '/contest/:tid/live-overlay/:token/ws/capture', CaptureOverlayViewerHandler);
    ctx.Connection('contest_xcpcio_live_capture_staff_ws', '/contest/:tid/live/ws/capture', CaptureStaffViewerHandler);
    ctx.i18n.load('zh', { contest_xcpcio_live_capture: '采集设备与录像' });

    /** The director console's 画面采集 page: each device, the team it shows and whether it may go on air. */
    async function directorStatus(tdoc: Tdoc) {
        const contestKey = helpers.key(tdoc);
        const now = Date.now();
        const [settings, list, { seats, teamName }] = await Promise.all([
            loadSettings(contestKey, tdoc), devices.find({ contestKey }).toArray() as Promise<CaptureDevice[]>, roster(tdoc),
        ]);
        if (settings.monitorOnly || settings.allowBroadcast === false || !featureEnabled(tdoc, 'live')) return { available: false, enabled: false, devices: [] };
        const bySeat = new Map([...seats].filter(([, seat]) => seat).map(([uid, seat]) => [seat.toLowerCase(), uid]));
        return {
            available: true, enabled: settings.enabled, webcam: settings.webcam,
            screenOnAir: streamAllowed('screen', 'overlay', settings, tdoc, now),
            devices: list.filter(doc => doc.ccRearTeam == null).sort(byLocation).map((doc) => {
                const uid = doc.teamUid ?? bySeat.get(doc.seat.toLowerCase()) ?? null;
                const online = isCaptureOnline(doc, now);
                return {
                    id: doc._id, name: doc.name, seat: doc.seat, teamId: uid === null ? null : String(uid), teamName: uid === null ? '' : teamName(uid),
                    online, streams: online ? doc.streams : [],
                };
            }),
        };
    }

    return {
        cc, mediasFor, checkRelays,
        directorStatus,
        settings: { get: (tdoc: Tdoc) => rawSettings(helpers.key(tdoc)), save: saveSettings },
        /** The contest's capture links (lib/links.ts): one per device. */
        async linkStatus(tdoc: Tdoc) {
            const [row] = await devices.aggregate([
                { $match: { contestKey: helpers.key(tdoc) } },
                { $group: { _id: null, count: { $sum: 1 }, issuedAt: { $max: { $ifNull: ['$secretAt', '$createdAt'] } } } },
            ]).toArray();
            return { count: row?.count || 0, issuedAt: row?.issuedAt || null };
        },
        /** New links for every device of the contest; capture pages open with the old ones stop. */
        async revokeDevices(tdoc: Tdoc) {
            const contestKey = helpers.key(tdoc);
            const list: { _id: string }[] = await devices.find({ contestKey }).project({ _id: 1 }).toArray();
            for (const doc of list) {
                await devices.updateOne({ _id: doc._id }, { $set: { secret: newCaptureSecret(), secretAt: new Date() } });
                relay.kickDevice(doc._id, '采集链接已作废', 4004, contestKey);
            }
            return list.length;
        },
        /** The overlay token was reset: its capture viewers stop at once in this process. */
        revoke(contestKey: string, token: string) {
            relay.closeViewers(contestKey, 4004, '直播链接已作废', (endpoint) => endpoint.kind !== 'overlay' || helpers.sameSecret(endpoint.token, token));
        },
    };
}
