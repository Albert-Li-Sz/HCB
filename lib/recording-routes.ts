import { captureAtSite } from './live/capture-policy';
import { supportedRule, type SiteEntry } from './contest-sites';
import { readSitePlan, siteEntry } from './site-store';
import { captureLocation, hasRearCamera, readObservation, sameCaptureLocation, webSite, type ObservationScope } from './presence-scope';
import { enabled as featureEnabled } from './contest-features';
import { estimateVenue } from './venue-capacity';
import { recordingIntegrity } from './recording-integrity';
import { SubmitError } from './submit';
import { currentMachine } from './venue-routes';
import { isDesk } from './workstations';
import { createHash } from 'node:crypto';
import { Context, ContestModel, Handler, ObjectId, param, PRIV, RecordModel, Tdoc, Types } from 'hydrooj';
import { recordingTransfer, relayEnabled, uploadGrant } from './live/video-relay';
import { CAPTURE_ONLINE_MS, captureSecretMatches, deviceRecording, isCaptureOnline, normalizeCaptureSettings, type CaptureDevice, type CaptureSettings } from './live/capture';
import type { CaptureHelpers } from './live/capture-routes';
import {
    clipPriority, clipWindow, encoderSettings, inScope, normalizeRecording, presets, uploadedRecordingQuality, RecordingError,
    teamStorageLimit, type Measured, type SourceName, type StreamName,
} from './recording';
import { RecordingStore, sameRecordingOrigin, serveRecordingMedia, type Clip, type Segment, type RecordingOrigin } from './recording-store';
import { probeRecordingStorage, recordingTests, testRoute } from './recording-tests';

interface Hooks extends CaptureHelpers {
    cc: import('./cc-camera').CCCamera;
    devices: any;
    teamSeats(tdoc: Tdoc): Promise<Map<number, string>>;
    loadSettings(contestKey: string): Promise<CaptureSettings>;
    contestantContext(handler: Handler, tid: ObjectId): Promise<{ tdoc: Tdoc; teamUid: number }>;
    participantDevice(tdoc: Tdoc, teamUid: number): Promise<CaptureDevice>;
    send(device: string, message: Record<string, unknown>): void;
}
const id24 = /^[a-f\d]{24}$/i;
const epoch = (at: Date | number) => +new Date(at);
const dateObjectId = (at: Date) => ObjectId.createFromTime(Math.floor(+at / 1000));
const warn = (error: unknown) => console.warn('[xcpcio recording]', error);
const bounded = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const stream = (s: unknown): s is StreamName => s === 'screen' || s === 'webcam';
const exclude = <T extends object, K extends keyof T>(o: T, k: K) => { const { [k]: _, ...fields } = o; return fields; };
export function applyRecording(ctx: Context, hooks: Hooks) {
    const store = new RecordingStore(ctx);
    const tests = recordingTests(ctx, store, hooks.send);
    const seatCache = new Map<string, { expires: number; value: Promise<Map<number, string>> }>();
    function currentSeats(tdoc: Tdoc) {
        const key = hooks.key(tdoc);
        const now = Date.now();
        for (const [k, entry] of seatCache) if (entry.expires <= now) seatCache.delete(k);
        let entry = seatCache.get(key);
        if (!entry) {
            const value = hooks.teamSeats(tdoc);
            entry = { expires: now + 5000, value };
            value.catch(() => { if (seatCache.get(key)?.value === value) seatCache.delete(key); });
            seatCache.set(key, entry);
        }
        return entry.value;
    }
    async function teamFor(tdoc: Tdoc, doc: CaptureDevice, freshSeats = false) {
        if (doc.teamUid !== null) return doc.teamUid;
        if (!doc.seat) return null;
        const seat = doc.seat.trim().toLowerCase();
        const seats = await (freshSeats ? hooks.teamSeats(tdoc) : currentSeats(tdoc));
        const matched = [...seats].filter(([, s]) => s.trim().toLowerCase() === seat);
        if (matched.length !== 1) return null;
        // A manual binding supersedes the seat even when the manually bound computer is offline.
        if (await hooks.devices.findOne({ contestKey: hooks.key(tdoc), teamUid: matched[0][0] }, { projection: { _id: 1 } })) return null;
        return matched[0][0];
    }
    async function finish(clip: Clip, reason: string) {
        await store.finishClip(clip, reason);
        ctx.broadcast('xcpcio/recording-clip', clip.contestKey, clip.rid);
    }
    function request(clip: Clip, device: string) {
        hooks.send(device, { type: 'clip-request', rid: clip.rid, windowStartMs: clip.windowStart, windowEndMs: clip.windowEnd, priority: clip.priority, streams: Object.keys(clip.streams) });
    }
    async function judged(r: any) {
        if (!r?.contest || r.rejudged || !r.domainId || !id24.test(String(r._id)) || !((r.status >= 1 && r.status <= 11) || (r.status >= 30 && r.status <= 33))) return;
        const judgedAt = Date.now();
        const contestKey = `${r.domainId}/${r.contest}`;
        const base = await hooks.loadSettings(contestKey);
        if (!base.enabled || !base.recording.clips.enabled) return;
        const tdoc = await ContestModel.get(r.domainId, r.contest);
        const submittedAt = parseInt(String(r._id).slice(0, 8), 16) * 1000;
        if (!tdoc || !supportedRule(tdoc.rule) || !tdoc.pids.includes(r.pid) || submittedAt < +tdoc.beginAt || submittedAt >= +tdoc.endAt) return;
        const uid = (tdoc as any).allowTeam ? (await ContestModel.getMultiStatus(r.domainId, { docId: tdoc.docId, members: r.uid }).project({ uid: 1 }).limit(1).toArray())[0]?.uid ?? r.uid : r.uid;
        const site = await siteEntry(ctx, tdoc, uid);
        if (site === null) return;
        const settings = captureAtSite(base, site?.recording);
        if (!settings.recording.clips.enabled) return;
        const first = tdoc.rule === 'acm' && r.status === 1 && !await RecordModel.coll.findOne({ domainId: r.domainId, contest: r.contest, pid: r.pid, status: 1, _id: { $gte: dateObjectId(tdoc.beginAt), $lt: r._id } }, { projection: { _id: 1 } });
        const priority = clipPriority(r.status, first);
        if (!inScope(settings.recording.clips.scope, priority)) return;
        let device = await hooks.devices.findOne({ contestKey, teamUid: uid });
        if (!device) {
            const seat = (await currentSeats(tdoc)).get(uid);
            if (seat) device = await hooks.devices.findOne({ contestKey, teamUid: null, seat: new RegExp('^' + seat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') });
        }
        const online = device && sameCaptureLocation(site, device) && isCaptureOnline(device, judgedAt);
        const rid = String(r._id);
        const clip: Clip = {
            _id: `${contestKey}/${rid}`, contestKey, rid, pid: r.pid, status: r.status, firstSolve: first, priority, teamUid: uid,
            ...captureLocation(site), device: device?._id || null,
            submittedAt, judgedAt, ...clipWindow(submittedAt, judgedAt, r.status === 1, settings.recording.clips), requestedAt: judgedAt,
            streams: { screen: { segments: [], missing: [] }, ...(settings.webcam && settings.recording.clips.webcam ? { webcam: { segments: [], missing: [] } } : {}) },
            state: online ? 'requested' : 'missing', ...(!online ? { reason: 'offline' } : {}),
        };
        const result = await store.clips.updateOne({ _id: clip._id }, { $setOnInsert: clip }, { upsert: true });
        if (result.upsertedCount && online) request(clip, device._id);
        if (first) await store.clips.updateMany({ contestKey, pid: r.pid, rid: { $gt: rid }, firstSolve: true }, { $set: { firstSolve: false, priority: 1 } });
    }
    ctx.on('record/judge', (r) => judged(r).catch(warn));
    async function resume(tdoc: Tdoc, doc: CaptureDevice & RecordingOrigin, uid: number, settings: CaptureSettings, site?: SiteEntry) {
        const contestKey = hooks.key(tdoc), now = Date.now();
        const origin = captureLocation(site);
        if (settings.recording.clips.enabled) {
            const pending = store.clips.find({ contestKey, teamUid: uid, ...sameRecordingOrigin(origin),
                windowEnd: { $gt: now - 600000 }, state: { $ne: 'ready' }, reason: { $nin: ['deleted', 'evicted'] } }).sort({ priority: 1 });
            for await (const clip of pending as AsyncIterable<Clip>) {
                if (!inScope(settings.recording.clips.scope, clip.priority)) continue;
                await store.clips.updateOne({ _id: clip._id }, { $set: { device: doc._id, state: 'requested' } });
                request(clip, doc._id);
            }
        }
        const previous = doc as CaptureDevice & { offlineAt?: number; offlineTeam?: number; offlineReason?: string };
        const offline = previous.offlineAt || (doc.lastSeen && !isCaptureOnline(doc, now) ? epoch(doc.lastSeen) : 0);
        if (offline && (previous.offlineTeam ?? uid) === uid && settings.recording.archive.enabled && sameCaptureLocation(site, doc)) {
            const from = Math.max(offline, +tdoc.beginAt), to = Math.min(now, +tdoc.endAt);
            if (to > from) for (const s of ['screen', ...(settings.webcam && settings.recording.archive.webcam ? ['webcam'] : [])]) {
                await store.gaps.updateOne({ _id: `${contestKey}/${doc._id}/${s}/${from}` }, { $set: { contestKey, teamUid: uid, ...origin, stream: s, from, to, reason: previous.offlineReason || 'offline' } }, { upsert: true });
            }
        }
        await hooks.devices.updateOne({ _id: doc._id, contestKey }, { $unset: { offlineAt: '', offlineReason: '', offlineTeam: '' } });
    }
    async function disconnect(tdoc: Tdoc, device: string, teamUid: number, reason: string, site?: SiteEntry) {
        await store.clips.updateMany({ contestKey: hooks.key(tdoc), device, teamUid, ...sameRecordingOrigin(captureLocation(site)),
            state: { $in: ['requested', 'uploading'] } }, { $set: { reason } });
    }
    async function online(contestKey: string) {
        const list = await hooks.devices.find({ contestKey, connection: { $ne: null }, lastSeen: { $gt: new Date(Date.now() - 45000) } }).project({ _id: 1 }).toArray();
        return list.map((x: { _id: string }) => x._id);
    }
    async function message(tdoc: Tdoc, doc: CaptureDevice, socketUid: number | null, msg: Record<string, any>, site?: SiteEntry) {
        const uid = socketUid, contestKey = hooks.key(tdoc);
        const settings = captureAtSite(await hooks.loadSettings(contestKey), site?.recording);
        if (!settings.enabled) return;
        if (msg.type === 'test-request') {
            if (settings.monitorOnly || site?.recording === 'off') throw new RecordingError('仅监考模式不允许录像自检', 403);
            // Prevent a contestant retaining unlimited reports by repeatedly starting self-tests.
            if (await store.tests.findOne({ contestKey, initiator: doc._id, startedAt: { $gt: Date.now() - 60000 } })) throw new RecordingError('请稍后再试');
            await tests.start(contestKey, { kind: 'device', deviceIds: [doc._id] }, deviceRecording(settings), [doc._id], doc._id);
        } else if (msg.type === 'test-report') {
            if (typeof msg.testId === 'string') await tests.report(contestKey, doc._id, msg);
        } else if ((msg.rid || msg.gap) && (uid === null || uid !== await teamFor(tdoc, doc))) return;
        else if (msg.rid && typeof msg.rid === 'string' && id24.test(msg.rid) && msg.done) {
            const clip = await store.clips.findOne({ contestKey, rid: msg.rid, teamUid: uid, device: doc._id, ...sameRecordingOrigin(captureLocation(site)) });
            if (clip && clip.reason !== 'deleted') await finish(clip, ['evicted', 'closed', 'failed'].includes(msg.reason) ? msg.reason : 'evicted');
        } else if (msg.gap && stream(msg.gap.stream) && settings.recording.archive.enabled) {
            const { from, to, reason } = msg.gap;
            if (bounded(from, +tdoc.beginAt - 1800000, Date.now()) && bounded(to, from + 1, Date.now() + 10000) && ['evicted', 'failed', 'closed', 'offline'].includes(reason)) {
                await store.gaps.updateOne({ _id: `${contestKey}/${doc._id}/${msg.gap.stream}/${from}` }, { $set: { contestKey, teamUid: uid, ...captureLocation(site), from, to, reason, stream: msg.gap.stream } }, { upsert: true });
            }
        } else {
            const { backlogBytes, backlogSeconds, failures } = msg;
            if (bounded(backlogBytes, 0, 1e13) && bounded(backlogSeconds, 0, 86400) && bounded(failures, 0, 1e9)) {
                const recordingError = typeof msg.recordingError === 'string' ? msg.recordingError.slice(0, 180) : '';
                await hooks.devices.updateOne({ _id: doc._id, contestKey }, { $set: { recordingStatus: { backlogBytes, backlogSeconds, failures, recordingError, at: Date.now() } } });
            }
        }
    }
    class RecordingHandler extends Handler {
        async onerror(err: Parameters<Handler['onerror']>[0] | RecordingError) {
            if (err instanceof RecordingError || err instanceof SubmitError || err.name === 'CaptureError') {
                this.response.status = (err as RecordingError).status || 400;
                this.response.body = { error: err.message };
                return;
            }
            return super.onerror(err as Parameters<Handler['onerror']>[0]);
        }
    }
    class Upload extends RecordingHandler {
        noCheckPermView = true;
        notUsage = true;
        async upload(tdoc: Tdoc, device: CaptureDevice & RecordingOrigin, teamUid: number | null) {
            const a = this.args, base = await hooks.loadSettings(hooks.key(tdoc));
            // An unassigned desk may write to its own active test only. It cannot create team footage.
            const matchesTeam = teamUid === null ? a.kind === 'test' && (a.teamUid == null || a.teamUid === '') : Number(a.teamUid) === teamUid;
            if (!matchesTeam || a.deviceId !== device._id || !base.enabled) throw new RecordingError('设备的参赛队伍或采集状态已改变', 403);
            const site = teamUid === null ? undefined : await siteEntry(ctx, tdoc, teamUid);
            if (site === null || !sameCaptureLocation(site, device))
                throw new RecordingError('参赛分区已变化，请重新确认采集', 403);
            const settings = captureAtSite(base, site?.recording);
            await this.limitRate('xcpcio_recording_device_upload', 60, 180, device._id);
            const s = a.stream, kind = a.kind, startAt = Number(a.startMs), endAt = Number(a.endMs), now = Date.now(), contestKey = hooks.key(tdoc);
            if (!stream(s) || !['clip', 'archive', 'test'].includes(kind) || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt) || startAt >= endAt || endAt > now + 60000 || endAt - startAt > 180000) throw new RecordingError('录像类型、轨道或时间无效');
            let clip: Clip | null = null;
            const extra: { testId?: string; sourceKind?: string } = {};
            if (kind === 'clip') {
                if (!settings.recording.clips.enabled || !id24.test(String(a.rid))) throw new RecordingError('片段请求无效', 403);
                clip = await store.clips.findOne({ contestKey, rid: a.rid, device: device._id, teamUid, ...sameRecordingOrigin(captureLocation(site)),
                    windowEnd: { $gt: startAt }, windowStart: { $lt: endAt }, reason: { $ne: 'deleted' } });
                if (!clip?.streams[s] || !inScope(settings.recording.clips.scope, clip.priority)) throw new RecordingError('该录像段不属于本队收到的请求', 403);
            } else if (kind === 'archive') {
                if (!settings.recording.archive.enabled || (s === 'webcam' && !(settings.webcam && settings.recording.archive.webcam))) throw new RecordingError('本场未开启该路留档', 403);
                if (endAt < +tdoc.beginAt || startAt >= +tdoc.endAt) throw new RecordingError('留档不在比赛时间内');
            } else {
                if (typeof a.testId !== 'string' || !['clip', 'archive'].includes(a.sourceKind)) throw new RecordingError('测试参数无效');
                if (site?.recording && !(a.sourceKind === 'clip' ? settings.recording.clips.enabled : settings.recording.archive.enabled))
                    throw new RecordingError('本考点未开启该录像测试', 403);
                const t = await store.tests.findOne({ _id: a.testId, contestKey, targets: device._id, endedAt: null, deadline: { $gte: now } });
                if (!t || startAt < t.startedAt - 15000) throw new RecordingError('测试未启动或已结束', 410);
                extra.testId = a.testId; extra.sourceKind = a.sourceKind;
            }
            if (settings.monitorOnly) throw new RecordingError('仅监考模式不允许上传录像', 403);
            if (!relayEnabled()) throw new RecordingError('请先接入 HCB Relay，Hydro 不接收录像文件', 409);
            if (!['begin', 'commit'].includes(a.relayStage)) throw new RecordingError('请刷新采集页，改由视频中转保存录像', 409);
            const transfer = recordingTransfer(
                [contestKey, device._id, teamUid, kind, s, startAt, endAt, clip?.rid || '', extra.testId || '', extra.sourceKind || '',
                    ...(site ? [site.siteId, site.entry.revision] : [])],
                Number(a.bytes), String(a.mime), a.relayStage === 'commit' ? a.ticket ?? '' : undefined, settings.relayId,
            );
            if (a.relayStage === 'begin') { this.response.body = uploadGrant(transfer); return; }
            const { bytes, mime } = transfer;
            const limit = kind === 'test' ? undefined : teamStorageLimit(settings.recording, (+tdoc.endAt - +tdoc.beginAt) / 1000, settings.webcam);
            const quality = uploadedRecordingQuality(a.quality);
            const begin = performance.now();
            const result = await store.save({ contestKey, device: device._id, teamUid: teamUid ?? 0, kind, stream: s, startAt, endAt, bytes, mime,
                ...captureLocation(site), ...extra, ...(quality ? { quality } : {}) }, transfer, limit);
            if (clip) await store.clips.updateOne({ _id: clip._id, state: { $in: ['requested', 'missing'] } }, { $set: { state: 'uploading' } });
            if (kind === 'test' && result.created) {
                const at = Math.floor(now / 1000), testId = extra.testId!;
                await store.counters.updateOne({ _id: `${testId}/${at}` }, { $setOnInsert: { contestKey, testId, at }, $inc: { bytes, writeMs: Math.max(1, performance.now() - begin) } }, { upsert: true });
                if (!await store.tests.findOne({ _id: testId, endedAt: null })) {
                    await store.removeSegments({ _id: result.doc._id, kind: 'test' }, false);
                    await store.counters.deleteMany({ testId });
                }
            }
            this.response.body = { id: result.doc._id };
        }
    }
    class SecretUpload extends Upload {
        @param('tid', Types.ObjectId)
        @param('device', Types.String)
        @param('secret', Types.String)
        async post(domainId: string, tid: ObjectId, id: string, secret: string) {
            const tdoc = await ContestModel.get(domainId, tid);
            const doc = tdoc && supportedRule(tdoc.rule) && id24.test(id) ? await hooks.devices.findOne({ contestKey: hooks.key(tdoc), _id: id }) : null;
            if (!doc || doc.ccRearTeam != null || !captureSecretMatches(secret, doc.secret)) throw new RecordingError('采集链接无效', 404);
            const team = await teamFor(tdoc!,doc,true);
            if (team !== null && await webSite(ctx, tdoc!, team) === null) throw new RecordingError('此入口不能上传本队录像', 403);
            if (team !== null && await currentMachine(ctx,tdoc!,team)) throw new RecordingError('请使用当前参赛电脑上传',403);
            await this.upload(tdoc!, doc, team);
        }
    }
    class CCUpload extends Upload {
        @param('tid', Types.ObjectId)
        @param('channel', Types.String)
        async post(_domainId: string, tid: ObjectId, channel: string) {
            const t = await ContestModel.get(this.domain._id, tid);
            if (!t) throw new RecordingError('比赛不存在', 404);
            const { doc, team } = await hooks.cc.resolve(t, channel, {
                kind: this.args.kind, start: Number(this.args.startMs), end: Number(this.args.endMs),
            });
            if (await teamFor(t, doc, true) !== team) throw new RecordingError('本镜头未获录像授权', 403);
            await this.upload(t, doc, team);
        }
    }
    ctx.Route('hcb_cc_camera_upload', '/contest/:tid/cc-camera/:channel/segments', CCUpload);
    class OwnUpload extends Upload {
        @param('tid', Types.ObjectId)
        async post(_domainId: string, tid: ObjectId) {
            const { tdoc, teamUid } = await hooks.contestantContext(this, tid);
            const doc = await hooks.participantDevice(tdoc, teamUid);
            if (await teamFor(tdoc, doc, true) !== teamUid) throw new RecordingError('设备已绑定其他队伍', 403);
            await this.upload(tdoc, doc, teamUid);
        }
    }
    class Admin extends RecordingHandler {
        tdoc!: Tdoc;
        scope!: ObservationScope;
        @param('tid', Types.ObjectId)
        async prepare(_domainId: string, tid: ObjectId) {
            this.tdoc = await hooks.checkAdmin(this, tid);
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.scope = await readObservation(ctx, this.tdoc, this);
            if (this.scope.limited && (!isDesk(this, this.tdoc, 'replay') || !(this instanceof Media ||
                this instanceof Data && (this.args.view === 'replay' || this.args.view === 'integrity'))))
                throw new RecordingError('请在本考点的录像回放中查看选手录像', 403);
        }
        // A team's current assignment cannot establish ownership of an old
        // recording. Only the unfiltered contest view can show untagged media.
        recordingFilter() {
            if (!this.scope?.uids) return {};
            return { teamUid: { $in: this.scope.uids }, siteId: { $in: [...this.scope.sites.keys()] } };
        }
        input(): Record<string, any> {
            try {
                const text = this.args.payload || '{}';
                if (typeof text !== 'string' || text.length > 100000) throw new Error();
                const result = JSON.parse(text);
                if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
                return result;
            } catch { throw new RecordingError('请求内容无效'); }
        }
        page(hash: string) { this.response.redirect = `${hooks.contestBase(this.tdoc)}/live/capture#${hash}`; }
    }
    async function plan(tdoc: Tdoc, capture: CaptureSettings, input?: unknown) {
        const contestKey = hooks.key(tdoc), now = Date.now();
        const recording = input ? normalizeRecording(input, capture.recording, capture) : capture.recording;
        const filter = { domainId: tdoc.domainId, contest: tdoc.docId, _id: { $gte: dateObjectId(tdoc.beginAt), $lt: dateObjectId(tdoc.endAt) } };
        const seconds = Math.max(1, (+tdoc.endAt - +tdoc.beginAt) / 1000), elapsed = Math.max(0, Math.min(seconds, (now - +tdoc.beginAt) / 1000));
        const [teams, submissions, accepted, reports] = await Promise.all([
            ContestModel.countStatus(tdoc.domainId, { docId: tdoc.docId, attend: { $gt: 0 } }),
            elapsed ? RecordModel.coll.countDocuments(filter) : 0,
            elapsed ? RecordModel.coll.countDocuments({ ...filter, status: 1 }) : 0,
            // Switching back to a recovered node also starts a new measurement period.
            testRoute(ctx, contestKey).then(({ relayId, since }) => store.tests.find({
                contestKey, relayId, kind: { $in: ['venue', 'device'] }, startedAt: { $gte: since }, endedAt: { $ne: null },
            }, { projection: { devices: 1, settings: 1, kind: 1, summary: 1 } }).sort({ startedAt: -1 }).limit(10).toArray()),
        ]);
        const stats = { teams, seconds, submissions, accepted, elapsed, problems: tdoc.pids.length };
        const measured: Measured = {};
        let measuredPeak: number | null = null;
        for (const report of reports) {
            const settings = report.settings;
            if (!settings?.clips || !settings?.archive) continue;
            for (const source of Object.keys(presets) as SourceName[]) {
                if (measured[source]) continue;
                const kind = source.startsWith('clip') ? 'clips' : 'archive', s = source.endsWith('Screen') ? 'screen' : 'webcam';
                if (JSON.stringify(settings[kind][s]) !== JSON.stringify(recording[kind][s])) continue;
                const values = Object.values(report.devices as Record<string, { bitrates?: Measured }>).map((d) => d.bitrates?.[source]).filter((x): x is number => !!x && Number.isFinite(x));
                if (values.length) measured[source] = values.reduce((sum, n) => sum + n, 0) / values.length;
            }
            if (!measuredPeak && report.kind === 'venue' && report.summary?.peakFactor >= 1 && JSON.stringify(encoderSettings(settings)) === JSON.stringify(encoderSettings(recording))) measuredPeak = report.summary.peakFactor;
        }
        const effective = measuredPeak ? { ...recording, planning: { ...recording.planning, peakFactor: measuredPeak } } : recording;
        const sitePlan = await readSitePlan(ctx, tdoc, 0);
        const forecast = estimateVenue(effective, stats, {
            webcam: capture.webcam, audio: capture.webcamAudio, rear: hasRearCamera(tdoc, sitePlan),
            enabled: capture.enabled && featureEnabled(tdoc, 'capture'), relay: relayEnabled(),
        }, measured);
        return { stats, measured, measuredPeak, estimate: forecast.recording, venue: forecast.venue };
    }

    // A capacity estimate never grants a preview, start, storage or playback capability.
    async function capacity(tdoc: Tdoc, body: { recording?: unknown; profile?: Partial<CaptureSettings> }) {
        const capture = await hooks.loadSettings(hooks.key(tdoc));
        const p = body.profile || {};
        const draft = normalizeCaptureSettings({ webcam: p.webcam, webcamAudio: p.webcamAudio, enabled: p.enabled,
            screenHeight: p.screenHeight, webcamHeight: p.webcamHeight, monitorOnly: p.monitorOnly ?? capture.monitorOnly,
            recording: body.recording }, capture);
        if (!featureEnabled(tdoc, 'recording')) draft.recording.archive.enabled = false;
        if (!featureEnabled(tdoc, 'reactions')) draft.recording.clips.enabled = false;
        const [result, freeBytes] = await Promise.all([plan(tdoc, draft), store.freeBytes(capture.relayId)]);
        return { ...result, freeBytes, presets };
    }
    async function usage(contestKey: string) {
        const summary = (collection: any, match: Record<string, unknown>, kind: unknown) => collection.aggregate([
            { $match: { contestKey, ...match } },
            { $group: { _id: { teamUid: '$teamUid', kind }, count: { $sum: 1 }, bytes: { $sum: '$bytes' } } },
            { $project: { _id: 0, teamUid: '$_id.teamUid', kind: '$_id.kind', count: 1, bytes: 1 } },
        ]).toArray();
        const [recorded, outputs] = await Promise.all([summary(store.segments, { kind: { $ne: 'test' } }, '$kind'), summary(store.videos, { path: { $type: 'string' } }, { $literal: 'reaction' })]);
        return [...recorded, ...outputs];
    }
    class Data extends Admin {
        async get() {
            const key = hooks.key(this.tdoc), base = hooks.contestBase(this.tdoc);
            const capture = await hooks.loadSettings(key);
            const report = this.args.view === 'integrity';
            const now = Date.now(), archive = capture.recording.archive;
            if (report && now < +this.tdoc.endAt) throw new RecordingError('赛后才能导出完整性报告', 409);
            // Existing clients and the capacity view still use the full response.
            // Paging a recording never needs contest-wide submission counts or trial runs.
            const replay = this.args.view === 'replay';
            const forecast = !report && !replay && this.args.view !== 'archive';
            const planning = Promise.all([
                forecast ? plan(this.tdoc, capture) : null,
                report || replay ? null : store.freeBytes(capture.relayId),
            ]);
            if (this.args.view === 'settings') {
                const [p, freeBytes] = await planning;
                this.response.body = { ...p, freeBytes, presets };
                return;
            }
            const owned = this.recordingFilter();
            const teamIdsAtSite = this.scope?.uids ? { $in: this.scope.uids } : null;
            const [used, extraTeams, gapTeams, roster, estimates, disconnectedRows, replayTeams] = await Promise.all([
                report || replay ? [] : usage(key),
                report ? store.segments.distinct('teamUid', { contestKey: key, kind: 'archive', ...owned }) : store.clips.distinct('teamUid', { contestKey: key, ...owned }),
                store.gaps.distinct('teamUid', { contestKey: key, ...owned }),
                archive.enabled ? ContestModel.getMultiStatus(this.tdoc.domainId, { docId: this.tdoc.docId, attend: { $gt: 0 },
                    ...(teamIdsAtSite ? { uid: teamIdsAtSite } : {}) })
                    .project<{ uid: number }>({ uid: 1 }).toArray() : [],
                planning,
                hooks.devices.find({ contestKey: key, ...(owned.siteId ? { siteId: owned.siteId } : {}), $or: [
                    { offlineAt: { $type: 'number' }, offlineTeam: teamIdsAtSite || { $type: 'number' } },
                    { connection: { $ne: null }, lastSeen: { $lt: new Date(Date.now() - 45000) }, recordingTeam: teamIdsAtSite || { $type: 'number' } },
                ] }).project({ offlineAt: 1, offlineTeam: 1, offlineReason: 1, lastSeen: 1, recordingTeam: 1 }).toArray(),
                replay ? store.segments.distinct('teamUid', { contestKey: key, kind: { $ne: 'test' }, ...owned }) : [],
            ]);
            const offlineDocs = disconnectedRows.map((d: any) => ({ offlineAt: d.offlineAt || +new Date(d.lastSeen), offlineTeam: d.offlineTeam ?? d.recordingTeam, offlineReason: d.offlineReason || 'offline' }));
            const teamIds = [...new Set<number>([...used.map((v: { teamUid: number }) => v.teamUid), ...extraTeams, ...replayTeams,
                ...gapTeams, ...roster.map(r => r.uid), ...offlineDocs.map((v: any) => v.offlineTeam)])]
                .filter(uid => !teamIdsAtSite || this.scope.teams.has(uid)).sort((a,b) => a-b);
            const teamLimit = report ? 40 : Math.min(40, Math.max(1, Math.trunc(Number(this.args.teamLimit) || 12)));
            const teamPages = Math.max(1, Math.ceil(teamIds.length / teamLimit));
            const teamPage = Math.min(teamPages, Math.max(1, Math.trunc(Number(this.args.teamPage) || 1)));
            const after = Number(this.args.after || 0);
            if (report && !Number.isSafeInteger(after)) throw new RecordingError('无效的报告起点');
            const remaining = report ? teamIds.filter(uid => this.args.after === undefined || uid > after) : [];
            const teamUids = report ? remaining.slice(0, teamLimit) : this.args.teamUid !== undefined && this.args.teamUid !== '' ? [Number(this.args.teamUid)] : teamIds.slice((teamPage - 1) * teamLimit, teamPage * teamLimit);
            if (teamUids.some((id) => !Number.isSafeInteger(id) || id === 0)) throw new RecordingError('队伍编号无效');
            if (teamIdsAtSite && teamUids.some(uid => !this.scope.teams.has(uid))) throw new RecordingError('无权查看此队伍的录像', 403);
            const filter = { contestKey: key, ...owned, teamUid: { $in: teamUids } };
            const [clips, segments, gaps] = await Promise.all([
                report ? [] : store.clips.find(filter, { projection: { _id: 0, contestKey: 0 } }).sort({ submittedAt: -1 }).toArray(),
                store.segments.find({ ...filter, kind: report ? 'archive' : { $ne: 'test' } }, { projection: {
                    kind: 1, teamUid: 1, startAt: 1, endAt: 1, bytes: 1, stream: 1, createdAt: 1, ...(report ? { _id: 0 } : { quality: 1 }),
                } }).toArray(),
                store.gaps.find(filter, { projection: { _id: 0, contestKey: 0 } }).toArray(),
            ]);
            const disconnected = offlineDocs.filter((d: any) => teamUids.includes(d.offlineTeam));
            for (const doc of disconnected) if (capture.recording.archive.enabled) {
                const from = Math.max(doc.offlineAt, +this.tdoc.beginAt), to = Math.min(Date.now(), +this.tdoc.endAt);
                if (to > from) for (const s of ['screen', ...(capture.webcam && capture.recording.archive.webcam ? ['webcam'] : [])]) gaps.push({ teamUid: doc.offlineTeam, stream: s, from, to, reason: doc.offlineReason || 'offline' });
            }
            const summary = recordingIntegrity(teamUids, segments, gaps, {
                from: +this.tdoc.beginAt, to: +this.tdoc.endAt, now, segmentSeconds: archive.segmentSeconds,
                expected: !archive.enabled ? [] : capture.webcam && archive.webcam ? ['screen', 'webcam'] : ['screen'],
            });
            if (report) {
                this.response.body = { ...summary, next: remaining.length > teamLimit ? teamUids.at(-1) : null };
                return;
            }
            const [p, freeBytes] = estimates;
            segments.sort((a: Segment, b: Segment) => a.startAt - b.startAt);
            this.response.body = { ...p, canClean: !isDesk(this, this.tdoc) && this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) && Date.now() >= +this.tdoc.endAt, ...(forecast ? { presets } : {}), teamPage, teamLimit, teamPages, teamUids, clips, ...summary, freeBytes, usage: used, segments: segments.map((s: Segment) => ({ ...exclude(s, '_id'), id: s._id, url: isDesk(this, this.tdoc, 'replay') ? `${base}/live/capture/recordings/media/${s._id}` : undefined })) };
        }
    }
    class Media extends Admin {
        @param('id', Types.String)
        async get(_domainId: string, id: string) {
            if (!isDesk(this, this.tdoc, 'replay')) throw new RecordingError('请在获授权的 HCB Desktop 中回放', 403);
            const item = await store.segments.findOne({ contestKey: hooks.key(this.tdoc), _id: id, kind: { $ne: 'test' }, ...this.recordingFilter() });
            if (!item) throw new RecordingError('找不到录像段', 404);
            await serveRecordingMedia(ctx, this, item, this.args.download === '1' ? item.path.split('/').pop() : undefined);
        }
    }
    async function selection(contestKey: string, data: Record<string, any>) {
        const kind = data.kind, hasUid = data.teamUid !== undefined;
        if (kind !== undefined && !['archive', 'clip', 'reaction'].includes(kind)) throw new RecordingError('清理类型无效');
        if (hasUid && (!Number.isSafeInteger(data.teamUid) || !data.teamUid)) throw new RecordingError('队伍编号无效');
        const from = data.from, to = data.to;
        if ((from !== undefined && !Number.isSafeInteger(from)) || (to !== undefined && !Number.isSafeInteger(to)) || (from != null && to != null && from >= to)) throw new RecordingError('清理时间范围无效');
        if (!kind && !hasUid && from === undefined && to === undefined && data.all !== true) throw new RecordingError('请明确清理范围');
        if (data.all && (kind || hasUid || from !== undefined || to !== undefined)) throw new RecordingError('清理范围冲突');
        const range = { ...(from !== undefined ? { $gte: from } : {}), ...(to !== undefined ? { $lt: to } : {}) };
        const filtered = from !== undefined || to !== undefined;
        const common = { contestKey, ...(hasUid ? { teamUid: data.teamUid } : {}) };
        const projection = { _id: 1, bytes: 1, path: 1 };
        const [segments, products] = await Promise.all([
            kind === 'reaction' ? [] : store.segments.find({ ...common, kind: kind || { $in: ['archive', 'clip'] }, ...(filtered ? { startAt: range } : {}) }).project(projection).sort({ _id: 1 }).toArray(),
            kind && kind !== 'reaction' ? [] : store.videos.find({ ...common, path: { $type: 'string' }, ...(filtered ? { readyAt: range } : {}) }).project(projection).sort({ _id: 1 }).toArray(),
        ]);
        const rows = [...segments, ...products];
        const digest = createHash('sha256').update(contestKey);
        for (const row of rows) digest.update(JSON.stringify([row._id, row.path, row.bytes]));
        return { segments, products, result: { count: rows.length, bytes: rows.reduce((n, s) => n + s.bytes, 0), confirmation: digest.digest('hex') } };
    }
    class RecordingManageHandler extends Admin {
        async get() { this.page('recordings'); }
        async postEstimate() {
            const capture = await hooks.loadSettings(hooks.key(this.tdoc));
            const { recording, profile } = this.input();
            // A draft may change camera availability and capture height together
            // with the recording quality. Never persist anything during estimation.
            const draft = profile ? normalizeCaptureSettings({ webcam: profile.webcam, enabled: profile.enabled,
                webcamAudio: profile.webcamAudio, screenHeight: profile.screenHeight,
                webcamHeight: profile.webcamHeight, monitorOnly: false, recording }, capture) : capture;
            const [result, freeBytes] = await Promise.all([plan(this.tdoc, draft, profile ? undefined : recording),
                isDesk(this, this.tdoc) ? store.freeBytes(capture.relayId) : undefined]);
            this.response.body = { ...result, freeBytes };
        }
        checkCleanup() {
            if (isDesk(this, this.tdoc) || !this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) throw new RecordingError('仅系统管理员可清理录像', 403);
            if (!(+this.tdoc.endAt <= Date.now())) throw new RecordingError('比赛结束后才能清理录像', 409);
        }
        async postPreviewDelete() { this.checkCleanup(); this.response.body = (await selection(hooks.key(this.tdoc), this.input())).result; }
        async postDelete() {
            this.checkCleanup();
            const key = hooks.key(this.tdoc), data = this.input();
            if (data.all && data.title !== this.tdoc.title) throw new RecordingError('比赛名称不匹配');
            const { result, segments, products } = await selection(key, data);
            if (data.confirmation !== result.confirmation) throw new RecordingError('文件清单已改变，请重新预览', 409);
            let deleted = 0, bytes = 0, failed = 0;
            for (let i = 0; i < segments.length; i += 250) {
                const confirmed = segments.slice(i, i + 250).map((s: Segment) => ({ _id: s._id, path: s.path, bytes: s.bytes }));
                const batch = await store.removeSegments({ contestKey: key, $or: confirmed }, true, true);
                failed += batch.failed;
                deleted += batch.deleted;
                bytes += batch.bytes;
            }
            for (const v of products) {
                const match = { _id: v._id, contestKey: key, path: v.path, bytes: v.bytes };
                if (!await store.videos.findOne(match, { projection: { _id: 1 } })) continue;
                try { await store.deleteFiles(v.path); }
                catch { failed++; continue; }
                const changed = await store.videos.updateOne(match, {
                    $set: { state: 'removed', error: '成品已被管理员清理', hidden: { at: Date.now(), by: this.user._id } },
                    $unset: { path: '', bytes: '', readyAt: '', durationMs: '' }, $inc: { generation: 1 },
                });
                if (changed.modifiedCount) { deleted++; bytes += v.bytes; }
            }
            this.response.body = { deleted, bytes, failed, skipped: result.count - deleted - failed };
        }
    }
    class TestPage extends Admin {
        async get() {
            if (isDesk(this, this.tdoc)) {
                const contestKey = hooks.key(this.tdoc);
                const [targets, recent, route] = await Promise.all([
                    hooks.devices.find({ contestKey, connection: { $ne: null }, lastSeen: { $gt: new Date(Date.now() - CAPTURE_ONLINE_MS) } })
                        .project({ name: 1, seat: 1 }).sort({ seat: 1, name: 1 }).toArray(),
                    store.tests.find({ contestKey, kind: { $in: ['device', 'venue'] } })
                        .project({ kind: 1, relayId: 1, startedAt: 1, endedAt: 1, durationSeconds: 1, targets: 1, summary: 1 })
                        .sort({ startedAt: -1 }).limit(10).toArray(),
                    testRoute(ctx, contestKey),
                ]);
                this.response.body = {
                    devices: targets.map((d: CaptureDevice) => ({ id: d._id, name: d.name, seat: d.seat })),
                    tests: recent.map((t: Record<string, any>) => ({ id: t._id, kind: t.kind, startedAt: t.startedAt, endedAt: t.endedAt,
                        currentRoute: t.relayId === route.relayId && t.startedAt >= route.since,
                        count: t.targets.length, durationSeconds: t.durationSeconds, passed: t.summary?.passed,
                        failed: t.summary?.failedDevices?.length, peakMbps: t.summary?.peakMbps })),
                };
                return;
            }
            if (!this.request.json) { this.page('tests'); return; }
            this.response.body = { tests: await tests.rows(hooks.key(this.tdoc)) };
        }
        async postStart() {
            const key = hooks.key(this.tdoc), capture = await hooks.loadSettings(key);
            if (!capture.enabled) throw new RecordingError('请先启用画面采集');
            if (capture.monitorOnly) throw new RecordingError('仅监考模式不允许录像自检', 403);
            const input = this.input();
            if (isDesk(this, this.tdoc) && (!Array.isArray(input.deviceIds) || !input.deviceIds.length
                || (input.kind === 'device' && input.deviceIds.length !== 1))) throw new RecordingError('请先选择在线试录设备');
            this.response.body = await tests.start(key, input, deviceRecording(capture), await online(key));
        }
        async postStorage() {
            await this.limitRate('xcpcio_recording_storage_probe', 60, 3);
            const key = hooks.key(this.tdoc), startedAt = Date.now();
            const { relayId } = await testRoute(ctx, key);
            const expected = this.input().relayId;
            if (expected !== undefined && relayId !== expected) throw new RecordingError('中转节点已切换，请刷新后检查', 409);
            const entry = { _id: String(new ObjectId()), contestKey: key, relayId, kind: 'storage', startedAt, devices: {}, targets: [], series: [] };
            const storage = await probeRecordingStorage(relayId).catch(async (error) => {
                await store.tests.insertOne({ ...entry, endedAt: Date.now(), storageError: '本次中转存储读写未通过' });
                throw error;
            });
            await store.tests.insertOne({ ...entry, endedAt: Date.now(), storage });
            this.response.body = { relayId, storage };
        }
    }
    const base = '/contest/:tid/live/capture';
    ctx.Route('contest_xcpcio_recording_own_upload', '/contest/:tid/live-capture/me/segments', OwnUpload);
    ctx.Route('contest_xcpcio_recording_device_upload', '/contest/:tid/live-capture/:device/:secret/segments', SecretUpload);
    ctx.Route('contest_xcpcio_recordings', base + '/recordings', RecordingManageHandler);
    ctx.Route('contest_xcpcio_recordings_data', base + '/recordings/data', Data);
    ctx.Route('contest_xcpcio_recording_media', base + '/recordings/media/:id', Media);
    ctx.Route('contest_xcpcio_recording_tests', base + '/tests', TestPage);
    ctx.on('app/started', async () => {
        await store.ensureIndexes().catch(warn);
        await store.recoverAllocations().catch(warn);
        ctx.interval(() => { void store.recoverAllocations().catch(warn); }, 60000);
        ctx.interval(() => { void (async () => {
            await tests.tick();
            for await (const c of store.clips.find({ refreshToken: { $exists: true } }).limit(200)) await finish(c, 'deleted');
            const pending = store.clips.find({ state: { $in: ['requested', 'uploading'] }, windowEnd: { $lt: Date.now() - 600000 } }).limit(1000);
            for await (const c of pending) await finish(c, c.reason || 'failed');
        })().catch(warn); }, 10000);
        if (!process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0') ctx.interval(() => { void store.auditOrphans().catch(warn); }, 86400000);
    });
    ctx.on('contest/del', (domain: string, tid: ObjectId) => store.deleteContest(`${domain}/${tid}`));
    ctx.on('domain/delete', (domain: string) => store.deleteContest(new RegExp('^' + domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/')));
    return { teamFor, resume, disconnect, message, capacity };
}
