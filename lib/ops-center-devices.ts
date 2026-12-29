import type { Collections, Context, Tdoc } from 'hydrooj';
import { hasCC } from './cc-site';
import { contestClock, currentEpoch, entryOf, sameEntry } from './contest-entry';
import { enabled } from './contest-features';
import { siteVenueKey } from './contest-sites';
import { currentApproval, labSite } from './lab-site';
import { deviceState, type LabDevice } from './lab-state';
import type { CaptureEntry } from './live/capture-coverage';
import type { ObservationScope } from './presence-scope';
import type { Probe } from './ops-center-media';
import type { StationSignal, TeamMode } from './ops-center-checks';
import type { CenterLab } from './ops-center-types';

interface Station {
    signal: StationSignal;
    machineId?: string;
    seat: string;
    account: number;
    entered: boolean;
}

const byDevice = (site: string, id: string) => site + '/' + id;

// Do not materialize IP addresses, grants, inventory secrets, tickets or
// terminal credentials. The trusted station mapping is only for Desktop.
export async function centerDevices(ctx: Context, t: Tdoc, scope: ObservationScope, now: number,
    operator: number | null, probe: Probe) {
    const domain = t.domainId, tid = String(t.docId);
    const key = (site?: string) => siteVenueKey(domain, tid, site);
    const keys = scope.plan ? [...scope.sites.keys()].map(id => key(id)) : [key()];
    const useCC = hasCC(t, scope.plan), entry = entryOf(t);
    const watch = enabled(t, 'presence');
    const agentSites = new Set([...scope.sites.values()].filter(s => s.sections.some(r => r.policy === 'agent')).map(s => s.id));
    const labsEnabled = watch && (scope.plan ? agentSites.size > 0 : entry.mode === 'web');
    const [machines, grants, venues, labBeats, webBeats, receipts] = await Promise.all([
        useCC || watch ? probe('机位绑定', () => ctx.db.collection('hcb.machines').find({ key: { $in: keys }, ...currentEpoch(t) },
            { projection: { key: 1, revision: 1, uid: 1, team: 1, device: 1, siteVersion: 1, epoch: 1, agentSeen: 1 } }).toArray()) : [],
        useCC ? probe('CC 在线状态', () => ctx.db.collection('hcb.cc.grants').find({
            domain, tid, version: entry.revision, machine: { $exists: true }, expires: { $gt: new Date(now) },
        }, { projection: { team: 1, uid: 1, version: 1, expires: 1, siteId: 1, section: 1, siteVersion: 1, lastSeen: 1,
            machine: 1, clockEcho: 1 } }).toArray()) : [],
        labsEnabled ? probe('机房配置', () => ctx.db.collection('hcb.venues').find({ _id: { $in: keys } }, {
            projection: { labPublished: 1, 'lab.settings': 1, 'lab.epoch': 1, 'lab.devices.id': 1, 'lab.devices.seat': 1,
                'lab.devices.team': 1, 'lab.devices.uid': 1, 'lab.devices.status': 1, 'lab.devices.siteVersion': 1,
                'lab.devices.override': 1, 'lab.devices.opened': 1, 'lab.devices.session': 1, 'lab.devices.pairArea': 1,
                ...(operator ? { 'lab.devices.enrollment.machineId': 1 } : {}) },
        }).toArray()) : [],
        labsEnabled ? probe('Agent 心跳', () => ctx.db.collection('hcb.lab.presence').find({ domain, tid }, {
            projection: { siteId: 1, id: 1, lastSeen: 1, launch: 1, guard: 1 },
        }).toArray()) : [],
        watch ? probe('网页在线状态', () => ctx.db.collection('xcpcio.presence').find({ contest: key() }, {
            projection: { siteId: 1, siteVersion: 1, uid: 1, lastSeen: 1, member: 1 },
        }).toArray()) : [],
        useCC ? probe('CC 提交回执', () => ctx.db.collection('hcb.cc.receipts').aggregate<{
            _id: number; pending: number; received: number;
        }>([
            { $match: { domain, tid, state: { $in: ['pending', 'received'] } } },
            { $group: { _id: '$team', pending: { $sum: { $cond: [{ $eq: ['$state', 'pending'] }, 1, 0] } },
                received: { $sum: { $cond: [{ $eq: ['$state', 'received'] }, 1, 0] } } } },
        ]).toArray()) : [],
    ]);
    const counted = receipts && new Map(receipts.map(row => [row._id, row]));
    const desks = new Map(venues?.map(v => [v._id, v]));
    const active = new Map<number, Collections['hcb.machines']>();
    for (const m of machines || []) {
        const row = scope.teams.get(m.team);
        if (!sameEntry(t, m) || scope.plan && !row || m.key !== key(row?.siteId) || m.siteVersion !== row?.version) continue;
        active.set(m.team, m);
    }
    const grantsById = new Map(grants?.map(g => [g._id, g]));
    const pages = new Map(webBeats?.map(r => [r.uid, r]));
    const presence = new Map(labBeats?.filter(r => !!scope.plan === (r.siteId != null))
        .map(r => [byDevice(r.siteId || '', r.id), r]));
    const stations = new Map<number, Station>();
    const labs: CenterLab[] = [];
    const clock = { now, beginAt: +t.beginAt, endAt: +t.endAt };
    for (const siteId of !labsEnabled ? [] : scope.plan ? agentSites : ['']) {
        const venue = desks.get(key(siteId));
        const lab = venue?.lab;
        if (!lab || !sameEntry(t, lab)) continue;
        const site = labSite(scope.plan, scope.sites.get(siteId) || null);
        const linked: CenterLab['devices'] = [];
        for (const d of lab.devices) {
            if (!eligible(d)) continue;
            const stage = deviceState(d, lab.settings, clock);
            const machineId = operator && d.enrollment?.machineId || undefined;
            if (machineId) linked.push({ id: d.id, machineId, state: stage });
            if (!d.team || !d.seat || !d.uid || !venue.labPublished) continue;
            const seen = presence.get(byDevice(siteId, d.id));
            stations.set(d.team, { account: d.uid, seat: d.seat, machineId, entered: d.opened, signal: {
                stage, paired: true, lastSeen: seen?.lastSeen ? +seen.lastSeen : null,
                launchFailed: stage === 'released' && !!seen?.launch && seen.launch.session === d.session && seen.launch.stage === 'failed',
                kioskMissing: !!lab.settings.kiosk && !!seen && !seen.guard && !d.opened,
            } });
        }
        function eligible(d: LabDevice) {
            return site ? currentApproval(site, d) : d.status === 'approved' && d.siteVersion == null;
        }
        if (operator && site && labBeats) labs.push({ operator, siteId, siteRevision: site.revision, permissions: { pair: true }, devices: linked });
    }

    function signal(e: CaptureEntry, mode: TeamMode, seat: string) {
        const uid = e.uid;
        const member = (user?: number) => uid === user || !!(user && t.allowTeam && e.members?.includes(user));
        const assignment = scope.teams.get(uid);
        const machine = active.get(uid);
        const current = machine && member(machine.uid) ? machine : undefined;
        const legacyLab = !scope.plan && !!desks.get(key())?.labPublished && entry.mode === 'web';
        const siteWeb = mode !== 'cc' && mode !== 'pending';
        const spot = stations.get(uid);
        const station = spot && member(spot.account) && spot.seat === seat ? spot : undefined;
        const page = pages.get(uid);
        const cc = mode === 'cc';
        const grant = cc && current?.device ? grantsById.get(current.device) : undefined;
        const activeGrant = grant && current && grant.machine === current.revision && grant.team === uid && grant.uid === current.uid
            && grant.siteId === assignment?.siteId && grant.siteVersion === assignment?.version && grant.section === assignment?.section
            && grant.version === entry.revision && +grant.expires > now ? grant : undefined;
        const login = cc ? activeGrant?.lastSeen : siteWeb && page && member(page.member)
            && page.siteId === assignment?.siteId && page.siteVersion === assignment?.version ? page.lastSeen : undefined;
        const agent = mode === 'agent' || legacyLab;
        let device: StationSignal | null = { lastSeen: null, paired: false };
        if (cc) {
            device = machines && grants ? { lastSeen: login ? +login : null, paired: !!current?.device, pendingConfirmation: current?.device === '',
                clockSynced: activeGrant?.clockEcho === contestClock(t) } : null;
        } else if (agent) {
            device = labsEnabled && venues && labBeats ? station?.signal || device : null;
        }
        const count = counted?.get(uid);
        return {
            device, legacyLab, machineId: agent ? station?.machineId : undefined, login: login ? +login : null,
            loginKnown: cc ? !!(grants && machines) : !!webBeats,
            entered: !!assignment?.entered || !!station?.entered || !scope.plan && !!e.startAt && +e.startAt <= now,
            received: cc && counted ? count?.received || 0 : null, pending: cc && counted ? count?.pending || 0 : null,
        };
    }
    return { signal, labs, machines, grants, watch };
}
