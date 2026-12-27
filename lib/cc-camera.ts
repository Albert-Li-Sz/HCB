import { normalizeIp } from './onsite';
import { ContestModel, Handler, ObjectId, OpcountExceededError, param, Types, type Context, type Tdoc } from 'hydrooj';
import { desktopId, desktopSecret, isSecret } from './desktop-access';
import { currentMachine } from './venue-routes';
import { ccStatus, limitCCConnection } from './cc-guard';
import { ccUploadAllowed, ccUploadGraceMs, entryOf, entryStage, type CCRecordingWindow } from './contest-entry';
import { supportedRule, type SiteEntry } from './contest-sites';
import { hasCC, sameCCBinding } from './cc-site';
import { readSitePlan, siteEntry } from './site-store';
import { enabled } from './contest-features';
import { SubmitError } from './submit';
import { toScriptJson } from './settings';
import { captureProfile, isCaptureOnline, type CaptureDevice, type CaptureSettings } from './live/capture';
import { relayEnabled, assertRecordingRelay } from './live/video-relay';

type Slot = 'main' | 'rear';
interface Health { ack?: { ms: number; kbps: number }; screen: string; webcam: string; backlog: number; recording: boolean; recordIssue: boolean }
interface Camera {
    health?: Health; audioOn?: boolean; recording?: boolean; finished?: boolean;
    _id: string; contest: string; grant: string; slot: Slot; team: number; expires: Date;
    ticket?: string; channel?: string; readyAt?: Date; streams?: string[]; device?: string; consent: string;
}
declare module 'hydrooj' {
    interface Collections { 'hcb.cc.cameras': Camera }
}
interface Helpers {
    key(t: Tdoc): string;
    contestBase(t: Tdoc): string;
    codeBase: string;
    loadSettings(key: string, t: Tdoc): Promise<CaptureSettings & { relayMissing?: boolean }>;
    lookup(id: string): Promise<CaptureDevice | null>;
    device(t: Tdoc, team: number, slot: Slot): Promise<CaptureDevice>;
    kick(key: string, device: string): void;
}
export type CCCamera = ReturnType<typeof ccCamera>;
const deny = (reason = '配对已失效，请回到 HCB CC 重新开启共享'): never => { throw new SubmitError(reason, 403); };
const connected = (c: Camera) => c.readyAt && +c.readyAt > Date.now() - 30000;
export function ccCamera(ctx: Context, hooks: Helpers) {
    const cameras = ctx.db.collection('hcb.cc.cameras'), grants = ctx.db.collection('hcb.cc.grants');
    ctx.on('app/started', async () => {
        await Promise.all([
            cameras.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
            cameras.createIndex({ grant: 1 }), cameras.createIndex({ contest: 1 }), cameras.createIndex({ channel: 1 }, { sparse: true }),
            cameras.createIndex({ ticket: 1 }, { sparse: true }),
        ]);
    });
    async function close(grant: string, slot?: Slot, endedAt?: number) {
        const filter = { grant, ...(slot ? { slot } : {}) };
        for (const old of await cameras.find(filter).toArray()) {
            if (endedAt && old.recording && old.device && old.channel && old.readyAt
                && +old.readyAt >= endedAt - 30_000 && Date.now() < endedAt + ccUploadGraceMs) {
                if (!old.finished) {
                    const finished = await cameras.updateOne({ _id: old._id, channel: old.channel },
                        { $set: { finished: true }, $min: { expires: new Date(endedAt + ccUploadGraceMs) } });
                    if (finished.matchedCount) hooks.kick(old.contest, old.device);
                }
                continue;
            }
            const removed = await cameras.deleteOne({ _id: old._id, ...(old.channel ? { channel: old.channel } : { ticket: old.ticket }) });
            if (removed.deletedCount && old.device) hooks.kick(old.contest, old.device);
        }
    }
    function policy(t: Tdoc, settings: CaptureSettings & { relayMissing?: boolean }, site?: SiteEntry) {
        if (!enabled(t, 'capture') || (!settings.enabled && !settings.relayMissing)) return null;
        const recording = !settings.monitorOnly && (settings.recording.archive.enabled || settings.recording.clips.enabled);
        return {
            rear: (site?.entry ?? entryOf(t)).rear === true, webcam: settings.webcam, audio: settings.webcam && settings.webcamAudio,
            archive: recording && settings.recording.archive.enabled, clips: recording && settings.recording.clips.enabled,
            recording, broadcast: !settings.monitorOnly && settings.allowBroadcast !== false,
            relay: relayEnabled(), blocked: !!settings.relayMissing || (recording && !relayEnabled()),
        };
    }
    const signature = (p: ReturnType<typeof policy>) => desktopId(JSON.stringify(p));
    async function inspect(t: Tdoc, grant: string, active: boolean, site?: SiteEntry) {
        if (!enabled(t, 'capture')) return null;
        const settings = await hooks.loadSettings(hooks.key(t), t);
        const rules = policy(t, settings, site);
        if (!rules) return null;
        const policyId = signature(rules);
        const ids = [grant + '/main'];
        if (rules.rear && active) ids.push(grant + '/rear');
        const sources = await cameras.find({ _id: { $in: ids }, contest: hooks.key(t), grant, consent: policyId,
            expires: { $gt: new Date() }, finished: { $ne: true } }).toArray();
        const row = sources.find(item => item.slot === 'main');
        const rear = sources.find(item => item.slot === 'rear');
        const local = row && connected(row) ? row.streams || [] : [];
        const [device, paired] = await Promise.all([
            active && local.length && row?.device ? hooks.lookup(row.device) : null,
            rear?.device && connected(rear) && rear.streams?.includes('webcam') ? hooks.lookup(rear.device) : null,
        ]);
        const online = device && isCaptureOnline(device, Date.now()) ? device.streams : [];
        const has = (kind: 'screen' | 'webcam') => local.includes(kind) && (!active || online.includes(kind));
        const screenOn = has('screen'), webcamOn = rules.webcam && has('webcam');
        const audioOn = rules.audio && webcamOn && !!row?.audioOn;
        const ready = !rules.blocked && screenOn && (!rules.webcam || webcamOn) && (!rules.audio || audioOn);
        const health = active && local.length ? row?.health : undefined;
        let rearState = '';
        if (rules.rear && active) {
            rearState = !rear ? 'idle' : rear.ticket ? 'pairing'
                : paired && isCaptureOnline(paired, Date.now()) && paired.streams.includes('webcam') && rear.health?.webcam !== 'stalled'
                    ? 'online' : connected(rear) && !rear.device ? 'preview' : 'offline';
        }
        return { ...rules, policyId, health, ready, screenOn, webcamOn, audioOn, rearState };
    }
    async function issue(t: Tdoc, grant: string, team: number, slot: Slot, active: boolean, policyId?: string, site?: SiteEntry) {
        const contest = hooks.key(t);
        const settings = await hooks.loadSettings(contest, t), rules = policy(t, settings, site);
        if (!rules || rules.blocked) return deny('本场未开放这一路采集，或视频中转未就绪');
        if (slot === 'rear' && (!active || !rules.rear || !policyId)) return deny('请先在本场 CC 正式入场并确认后置监考');
        // Keep old clients compatible. New clients bind consent to the exact notice displayed.
        const consent = signature(rules);
        if (policyId !== undefined && policyId !== consent) return deny('共享要求已更新，请刷新后重新确认');
        if (rules.recording) await assertRecordingRelay(settings.relayId);
        const ticket = desktopSecret(), expires = new Date(Math.min(Date.now() + 120000, +t.endAt));
        const _id = grant + '/' + slot;
        const old = await cameras.findOneAndReplace({ _id }, {
            grant, team, slot, contest, expires, ticket: desktopId(ticket), consent,
        }, { upsert: true, returnDocument: 'before', includeResultMetadata: false });
        if (old?.device) hooks.kick(contest, old.device);
        if (!active) await grants.updateOne({ _id: grant, machine: { $exists: false } }, { $set: { expires: new Date(Math.min(+t.endAt, Date.now() + 600000)) } });
        return { ticket, expires: +expires };
    }
    async function verify(t: Tdoc, camera: Camera, requireActive: boolean, part?: CCRecordingWindow) {
        const g = await grants.findOne({ _id: camera.grant, domain: t.domainId, tid: String(t.docId), team: camera.team,
            version: entryOf(t).revision, expires: { $gt: new Date() } });
        if (!g || !supportedRule(t.rule) || !g.uid || !g.lastSeen || +g.lastSeen < Date.now() - 75000) return deny();
        if (requireActive && !g.machine) return deny();
        const [status, machine, settings, plan] = await Promise.all([
            ccStatus(t, camera.team),
            g.machine ? currentMachine(ctx, t, camera.team) : undefined,
            hooks.loadSettings(hooks.key(t), t),
            readSitePlan(ctx, t, camera.team),
        ]);
        const site = await siteEntry(ctx, t, camera.team, plan);
        if (site === null || (site?.entry ?? entryOf(t)).mode !== 'cc' || !sameCCBinding(site, g)) return deny();
        if (t.owner === g.uid || t.maintainer?.includes(g.uid) || plan?.sites.some(s => s.admins.includes(g.uid!))) return deny();
        if (!status?.attend || (g.uid !== camera.team && (!t.allowTeam || !status.members?.includes(g.uid)))) return deny();
        const clock = entryStage(t.beginAt, t.endAt, status, t.duration);
        if (clock.stage === 'ended' || camera.finished) {
            if (clock.stage !== 'ended' || !part || !camera.device || !camera.recording || !camera.readyAt
                || !ccUploadAllowed(clock, part, +camera.readyAt)) return deny();
        }
        if (g.machine && (machine?.device !== camera.grant || machine.revision !== g.machine || machine.uid !== g.uid)) return deny();
        const rules = policy(t, settings, site);
        if (!rules || rules.blocked || camera.consent !== signature(rules)) return deny('采集权限已更新，请回到 CC 核对');
        if (camera.slot === 'rear') {
            if (part || !rules.rear || !g.machine) return deny();
            return { active: true, settings, clock,
                rules: { ...rules, rearOnly: true, webcam: true, audio: false, recording: false, archive: false, clips: false, broadcast: false } };
        }
        return { active: !!g.machine, settings, rules, clock };
    }
    async function resolve(t: Tdoc, token: string, part?: CCRecordingWindow) {
        if (!isSecret(token)) return deny();
        const camera = await cameras.findOne({ contest: hooks.key(t), channel: desktopId(token), expires: { $gt: new Date() } });
        if (!camera || (!connected(camera) && !part)) return deny();
        const { clock } = await verify(t, camera, true, part);
        if (part && !ccUploadAllowed(clock, part, +(camera.readyAt || 0))) return deny();
        if (clock.stage === 'ended') {
            const doc = camera.device && await hooks.lookup(camera.device);
            if (!doc || doc.contestKey !== camera.contest) return deny();
            return { doc, team: camera.team };
        }
        const doc = await hooks.device(t, camera.team, camera.slot);
        const claimed = await cameras.updateOne({ _id: camera._id, channel: camera.channel }, { $set: { device: doc._id } });
        if (!claimed.matchedCount) return deny();
        return { doc, team: camera.team };
    }
    class CameraPage extends Handler {
        notUsage = true;
        private paired?: Camera | null;
        async prepare() {
            const token = this.request.body?.token;
            // Only valid, unexpired camera channels get a dedicated heartbeat bucket.
            if (isSecret(token) && this.request.body?.redeem !== true) {
                this.paired = await cameras.findOne({ channel: desktopId(token), expires: { $gt: new Date() } });
            }
            if (this.paired) await this.limitRate('hcb_cc_camera_beat', 60, 60, this.paired._id);
            else await limitCCConnection(this, 'hcb_cc_camera_pair');
        }
        noCheckPermView = true;
        @param('tid', Types.ObjectId)
        async get(_domainId: string, tid: ObjectId) {
            const t = await ContestModel.get(this.domain._id, tid);
            if (!t || !supportedRule(t.rule) || !hasCC(t, await readSitePlan(ctx, t, 0))) return deny();
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.addHeader('Referrer-Policy', 'no-referrer');
            this.response.template = 'xcpcio_live_capture_device.html';
            this.response.body = { codeBase: hooks.codeBase, title: 'HCB CC · 画面共享',
                runtimeJson: toScriptJson({ cc: true, ws: hooks.contestBase(t) + '/cc-camera', name: 'HCB CC', contest: t.title }) };
        }
        @param('tid', Types.ObjectId)
        async post(_domainId: string, tid: ObjectId) {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.response.type = 'application/json';
            const body = this.request.body;
            if (!isSecret(body?.token)) return deny();
            const t = await ContestModel.get(this.domain._id, tid);
            if (!t) return deny();
            const contest = hooks.key(t), now = new Date(), hash = desktopId(body.token);
            if (body.redeem === true) {
                const camera = await cameras.findOne({ contest, ticket: hash, expires: { $gt: now } });
                if (!camera) return deny();
                if (camera.slot === 'main' && !(await grants.findOne({ _id: camera.grant, ip: normalizeIp(this.request.ip) }))) return deny('请在答题电脑上开启共享');
                const { settings, rules, clock } = await verify(t, camera, false);
                const channel = desktopSecret();
                const linked = await cameras.updateOne({ _id: camera._id, ticket: hash, expires: { $gt: now } },
                    { $unset: { ticket: '' }, $set: { channel: desktopId(channel), recording: rules.recording,
                        expires: new Date(clock.end + (rules.recording ? ccUploadGraceMs : 0)), readyAt: now } });
                if (!linked.matchedCount) return deny();
                const { screen, webcam } = captureProfile(camera.slot === 'rear' ? { ...settings, webcam: true, webcamAudio: false } : settings);
                this.response.body = { channel, rules, screen, webcam,
                    ...(camera.slot === 'rear' ? { team: '队伍编号 ' + camera.team } : {}) };
                return;
            }
            // Reuse only this request's lookup. Recheck the contest and keep a conditional
            // write below so an intervening rotation or revocation cannot renew a channel.
            const camera = this.paired;
            if (!camera || camera.contest !== contest || camera.channel !== hash || +camera.expires <= +now) return deny();
            if (body.stop === true) {
                const r = await cameras.deleteOne({ _id: camera._id, channel: hash });
                if (r.deletedCount && camera.device) hooks.kick(contest, camera.device);
                this.response.body = { stopped: true };
                return;
            }
            const { active, rules, clock } = await verify(t, camera, false);
            const allowed = camera.slot === 'rear' ? ['webcam'] : rules.webcam ? ['screen', 'webcam'] : ['screen'];
            const streams = allowed.filter(k => Array.isArray(body.streams) && body.streams.includes(k));
            const flow = (k: string) => active && streams.includes(k) && typeof body.flow?.[k] === 'string'
                && ['checking', 'sending', 'stalled'].includes(body.flow[k]) ? String(body.flow[k]) : '';
            const audioOn = rules.audio && streams.includes('webcam') && body.audioOn === true;
            const ack = body.ack;
            const confirmed = active && rules.recording && Number.isSafeInteger(ack?.ms) && ack.ms > 0 && ack.ms <= 3600000
                && Number.isSafeInteger(ack?.kbps) && ack.kbps >= 0 && ack.kbps <= 100000000;
            const health = { ...(confirmed ? { ack: { ms: Number(ack.ms), kbps: Number(ack.kbps) } } : {}), recording: active && rules.recording && body.recording === true && streams.length > 0, screen: flow('screen'), webcam: flow('webcam'),
                backlog: active && rules.recording && Number.isSafeInteger(body.backlog) ? Math.max(0, Math.min(body.backlog, 86400)) : 0,
                recordIssue: !!active && rules.recording && body.recordIssue === true };
            const updated = await cameras.updateOne({ _id: camera._id, channel: hash, expires: { $gt: now }, finished: { $ne: true } },
                { $set: { streams, audioOn, health, readyAt: now, expires: new Date(clock.end + (rules.recording ? ccUploadGraceMs : 0)) } });
            if (!updated.matchedCount) return deny();
            this.response.body = { active, begin: clock.begin, end: clock.end, now: clock.now };
        }
        async onerror(e: unknown) {
            if (e instanceof OpcountExceededError) {
                this.response.status = 429;
                this.response.type = 'application/json';
                this.response.addHeader('Cache-Control', 'private, no-store');
                this.response.body = { error: '共享请求过于频繁，请稍后重试。若多台机位同时遇到，请联系工作人员检查限流设置。' };
                return;
            }
            this.response.status = e instanceof SubmitError ? 403 : 503;
            this.response.type = 'application/json';
            this.response.body = { error: e instanceof SubmitError ? e.message : '共享服务暂不可用' };
        }
    }
    ctx.Route('hcb_cc_camera', '/contest/:tid/cc-camera', CameraPage);
    async function reconcile(t: Tdoc, settings: CaptureSettings) {
        const plan = await readSitePlan(ctx, t);
        const expected = signature(policy(t, settings));
        for (const c of await cameras.find({ contest: hooks.key(t), ...(plan ? {} : { consent: { $ne: expected } }) }).toArray()) {
            // A settings edit in one room must not revoke an unrelated room
            // with different rear-camera requirements.
            const site = plan && await siteEntry(ctx, t, c.team, plan);
            if (site?.entry.mode === 'cc' && c.consent === signature(policy(t, settings, site))) continue;
            const removed = await cameras.deleteOne({ _id: c._id, consent: c.consent });
            if (removed.deletedCount && c.device) hooks.kick(c.contest, c.device);
        }
    }
    return { issue, inspect, close, resolve, reconcile };
}
