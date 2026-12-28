import { ContestModel, type Collections, type Context, type Tdoc } from 'hydrooj';
import { currentEpoch, entryOf, entryStage, sameEntry } from '../contest-entry';
import { enabled } from '../contest-features';
import { siteVenueKey } from '../contest-sites';
import { hasCC } from '../cc-site';
import { observationScope, observedTeam, type ObservationScope, type ObservedDevice } from '../presence-scope';
import { readSitePlan } from '../site-store';
import type { TeamEntry } from '../teams';
import { isCaptureOnline, readCaptureSettings, type CaptureDevice, type CaptureSettings, type CaptureStream } from './capture';
import { CAMERA_GRANT_MS, CAMERA_HEARTBEAT_MS, effective, cameraPolicy, captureAtSite, signature } from './capture-policy';
import { relayAvailable, relayTransport } from './video-relay';

export type RequiredFeed = CaptureStream | 'rear';
export interface CaptureEntry extends TeamEntry { attend?: number; startAt?: Date; endAt?: Date }
interface TeamCoverage {
    uid: number; name: string; seat: string; siteId: string; siteName: string; sectionName: string;
    required: RequiredFeed[]; missing: RequiredFeed[]; connected: boolean;
}
export interface CaptureCoverage { total: number; online: number; teams: TeamCoverage[]; missing: TeamCoverage[] }
type Device = Pick<CaptureDevice, '_id' | 'connection' | 'lastSeen' | 'streams'> & ObservedDevice;
interface Snapshot {
    scope: ObservationScope;
    entries: CaptureEntry[];
    seats?: Map<number, string>;
    teamName?(uid: number): string;
    /** Out-of-page alerts must never be triggered just by opening a preview. */
    formalOnly?: boolean;
    settings?: CaptureSettings;
    devices?: Device[];
    machines?: Collections['hcb.machines'][];
    grants?: Collections['hcb.cc.grants'][];
}

/** Read-only. Never gate a contestant action on the availability of monitoring.
 * A staff page passes the roster and scope it already authorized. Only the
 * contest-wide health probe omits them. */
export async function readCaptureCoverage(ctx: Context, t: Tdoc, now: number, snapshot?: Snapshot): Promise<CaptureCoverage> {
    const empty: CaptureCoverage = { total: 0, online: 0, teams: [], missing: [] };
    if (!enabled(t, 'capture') || now < +t.beginAt || now >= +t.endAt) return empty;
    const domain = t.domainId, tid = String(t.docId), contestKey = siteVenueKey(domain, tid);
    const raw = (name: string): any => ctx.db.collection(name as never);
    const config = snapshot?.settings ? null : await raw('xcpcio.live.capture.config').findOne({ _id: contestKey });
    const settings = snapshot?.settings ?? effective(readCaptureSettings(config?.settings), t);
    if (!settings.enabled) return empty;
    const blocked = relayTransport(config?.relayRequired) === 'missing' || !!(config?.relayId && !relayAvailable(config.relayId));
    const scope = snapshot?.scope ?? observationScope(await readSitePlan(ctx, t), { contest: true, siteIds: [] }, false, undefined, undefined);
    const entry = entryOf(t), useCC = hasCC(t, scope.plan);
    const siteKey = (id?: string) => siteVenueKey(domain, tid, id);
    const keys = scope.plan ? [...scope.sites.keys()].map(siteKey) : [contestKey];
    const byTeam = scope.uids ? { team: { $in: scope.uids } } : {};
    const [entries, machines, grants, cameras, devices] = await Promise.all([
        snapshot?.entries ?? ContestModel.getMultiStatus(domain, { docId: t.docId, attend: 1 })
            .project<CaptureEntry>({ uid: 1, members: 1, displayName: 1, attend: 1, startAt: 1, endAt: 1 }).toArray(),
        snapshot?.machines ?? ctx.db.collection('hcb.machines').find({ key: { $in: keys }, ...currentEpoch(t) },
            { projection: { key: 1, device: 1, revision: 1, team: 1, uid: 1, siteVersion: 1, epoch: 1 } }).toArray(),
        snapshot?.grants ?? (useCC ? ctx.db.collection('hcb.cc.grants').find({ domain, tid, ...byTeam, version: entry.revision,
            expires: { $gt: new Date(now) }, machine: { $exists: true } }, { projection: {
                team: 1, uid: 1, machine: 1, version: 1, expires: 1, siteId: 1, section: 1, siteVersion: 1, lastSeen: 1,
            } }).toArray() : []),
        useCC ? ctx.db.collection('hcb.cc.cameras').find({ contest: contestKey, ...byTeam, finished: { $ne: true },
            expires: { $gt: new Date(now) }, readyAt: { $gt: new Date(now - CAMERA_HEARTBEAT_MS) }, channel: { $exists: true } },
        { projection: { team: 1, slot: 1, grant: 1, consent: 1, device: 1, streams: 1, health: 1 } }).toArray() : [],
        snapshot?.devices ?? (raw('xcpcio.live.capture').find({ contestKey, connection: { $ne: null },
            ...(scope.uids ? { siteId: { $in: [...scope.sites.keys()] } } : {}) },
        { projection: { ccRearTeam: 1, teamUid: 1, recordingTeam: 1, siteId: 1, siteVersion: 1, connection: 1, lastSeen: 1, streams: 1 } })
            .toArray() as Promise<Device[]>),
    ]);
    const current = new Map(machines.filter(m => {
        const row = scope.teams.get(m.team);
        return m.device && m.revision && sameEntry(t, m) && (!scope.plan || row)
            && m.key === siteKey(row?.siteId) && m.siteVersion === row?.version;
    }).map(m => [m.team, m]));
    const staff = new Set([t.owner, ...t.maintainer || [], ...scope.plan?.sites.flatMap(s => s.admins) || []]);
    const authorized = new Map(grants.filter(g => {
        if (!g.team || !g.uid || staff.has(g.uid) || !g.machine || g.version !== entry.revision || +g.expires <= now || !g.lastSeen || now - +g.lastSeen > CAMERA_GRANT_MS) return false;
        const row = scope.teams.get(g.team), m = current.get(g.team);
        return m?.device === g._id && m.revision === g.machine && m.uid === g.uid
            && g.siteId === row?.siteId && g.section === row?.section && g.siteVersion === row?.version;
    }).map(g => [g.team, g]));
    const paired = new Map(cameras.map(c => [c._id, c]));
    const policies = new Map(scope.plan?.sites.map(s => [s.id, s.recording]));
    const consents = new Map<string, string>();
    function consent(siteId: string, rear: boolean) {
        const mode = policies.get(siteId);
        const key = String(mode) + '/' + rear;
        if (!consents.has(key)) consents.set(key, signature(cameraPolicy(t, captureAtSite(settings, mode), rear)));
        return consents.get(key);
    }
    const sources = new Map<number, Device[]>();
    for (const d of devices) {
        if (blocked || !isCaptureOnline(d, now)) continue;
        const uid = scope.plan ? observedTeam(scope, d)?.uid : d.ccRearTeam ?? d.recordingTeam ?? d.teamUid;
        if (uid == null || !scope.plan && (d.siteId != null || d.siteVersion != null || d.teamUid != null && d.teamUid !== uid)) continue;
        const list = sources.get(uid) ?? [];
        list.push(d);
        sources.set(uid, list);
    }
    const teams = new Map<number, TeamCoverage>();
    for (const e of entries) {
        const { uid } = e, row = scope.teams.get(uid);
        if (!e.attend || scope.plan && !row || entryStage(t.beginAt, t.endAt, e, t.duration, now).stage !== 'running') continue;
        const cc = row?.cc ?? (entry.mode === 'cc'), rear = cc && !!(row ? row.rear : entry.rear);
        const member = (id?: number) => id === uid || !!(id && t.allowTeam && e.members?.includes(id));
        const machine = current.get(uid), grant = authorized.get(uid);
        const active = sources.get(uid) || [];
        // Formal admission survives a lost heartbeat. A preview ticket,
        // an imported seat or an unrelated team's entry never admits a team.
        const admitted = row?.entered || (machine && member(machine.uid)) || (!snapshot?.formalOnly && !cc && (active.length || !scope.plan && e.startAt));
        if (!admitted) continue;
        const required: RequiredFeed[] = ['screen'];
        if (settings.webcam) required.push('webcam');
        if (rear) required.push('rear');
        const received = new Set<RequiredFeed>();
        let connected = false;
        for (const d of active) {
            const back = d.ccRearTeam != null;
            if (back && !rear) continue;
            const slot = back ? 'rear' : 'main';
            const c = cc && grant && member(grant.uid) ? paired.get(grant._id + '/' + slot) : undefined;
            if (cc && (!c || c.team !== uid || c.grant !== grant?._id || c.slot !== slot || c.device !== d._id
                || c.consent !== consent(row?.siteId || '', rear))) continue;
            if (!back) connected = true;
            for (const kind of d.streams || []) {
                if (c && (!c.streams?.includes(kind) || c.health?.[kind] === 'stalled')) continue;
                if (!back) received.add(kind);
                else if (kind === 'webcam') received.add('rear');
            }
        }
        teams.set(uid, { uid, name: snapshot?.teamName?.(uid) || e.displayName || 'UID ' + uid, seat: snapshot?.seats?.get(uid) || '',
            siteId: row?.siteId ?? 'main', siteName: row?.siteName ?? '', sectionName: row?.sectionName ?? '',
            required, missing: required.filter(k => !received.has(k)), connected });
    }
    const list = [...teams.values()].sort((a, b) => a.uid - b.uid);
    const missing = list.filter(team => team.missing.length);
    return { total: list.length, online: list.length - missing.length, teams: list, missing };
}
