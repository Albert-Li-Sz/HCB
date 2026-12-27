import type { Context, Tdoc } from 'hydrooj';
import { entryOf } from './contest-entry';
import { enabled } from './contest-features';
import { desktopSecret } from './desktop-access';
import { buildLabPublication } from './lab-publication';
import { type createLabRoster, LabRosterError } from './lab-roster';
import { checkRosterSeats, mergeLabTeams } from './lab-roster-merge';
import { LabSeatingError, type LabDraft } from './lab-seating';
import {
    checkBindings, deviceState, editLab, labLocks, mayChangeLab, newLab, withDraft, type LabAccess, type LabState,
} from './lab-state';
import { labEmblems, previewEmblem, updateEmblem } from './lab-emblems';
import { emptyVenue, venueKey, type Venue } from './workstations';

export interface LabSession {
    _id: string;
    guarded?: boolean;
    domain: string;
    tid: string;
    epoch?: number;
    id: string;
    binding: string;
    seat: string;
    team: number;
    uid: number;
    ip: string;
    manual: boolean;
    until?: Date;
    expires: Date;
    browser?: string;
    grant?: string;
}
export interface LabPresence {
    _id: string;
    domain: string;
    tid: string;
    id: string;
    ip: string;
    lastSeen: Date;
    expires: Date;
    launch?: { session: string; stage: 'browser' | 'desktop' | 'failed' } | null;
    guard?: 'windows' | 'ubuntu' | 'adapter' | '';
}

declare module 'hydrooj' {
    interface Collections {
        'hcb.lab.sessions': LabSession;
        'hcb.lab.presence': LabPresence;
    }
}

export type LabRoster = ReturnType<typeof createLabRoster>;
export type InvalidateSeats = (contest: Tdoc, previous: Venue, next: Venue) => Promise<void>;
export const labActive = (t: Tdoc) => entryOf(t).mode === 'web' && enabled(t, 'presence');
export const labClock = (t: Tdoc) => ({ beginAt: +t.beginAt, endAt: +t.endAt, now: Date.now() });
export const labConflict = () => new LabSeatingError('机房设置或设备已变化，请刷新后重新核对', 409);
export const labKey = (t: Tdoc) => venueKey(t.domainId, String(t.docId));

export function currentLab(t: Tdoc, venue: Venue): LabState {
    const epoch = entryOf(t).epoch || 0;
    if (!venue.lab) return newLab(t.title, epoch);
    if (venue.lab.epoch === epoch) return venue.lab;
    // A whole-contest handover retires all old device secrets. A change to the
    // public start time does not cause a handover and must not reset a session.
    return { ...venue.lab, epoch, pairingUntil: 0, devices: [] };
}

function readable(draft: LabDraft, manage: boolean) {
    if (manage) return draft;
    // Operational staff only need labels, never Hydro login identifiers.
    return { areas: draft.areas, teams: draft.teams.filter(t => t.seat).map(t => ({
        uid: 0, team: 0, username: '', id: t.seat, seat: t.seat, area: t.area,
        name: t.name, english: t.english, school: t.school, fixed: t.fixed,
    })) };
}

export async function labView(ctx: Context, t: Tdoc, venue: Venue, permissions: LabAccess, operator: number) {
    const lab = entryOf(t).mode === 'cc' ? newLab(t.title) : currentLab(t, venue);
    const showDevices = permissions.manage || permissions.pair || permissions.release;
    const showAssets = permissions.manage || permissions.terminal || permissions.command || permissions.distribute || permissions.collect;
    const published = showDevices && lab.published ? readable(lab.published, permissions.manage) : null;
    const draft = permissions.manage ? lab.draft : published || { areas: [], teams: [] };
    const clock = labClock(t);
    const seen = showDevices && lab.devices.length ? await ctx.db.collection('hcb.lab.presence')
        .find({ domain: t.domainId, tid: String(t.docId) }).toArray() : [];
    const byId = new Map(seen.map(row => [row.id, row]));
    const devices = showDevices ? lab.devices.map(d => {
        const live = byId.get(d.id);
        const lastSeen = live ? +live.lastSeen : 0;
        const state = deviceState(d, lab.settings, clock);
        const launch = state === 'released' && live?.launch && live.launch.session === d.session ? live.launch.stage : undefined;
        return {
            id: d.id, host: d.host, os: d.os, ip: live?.ip || '', seat: d.seat, lastSeen, pairArea: d.pairArea || '',
            state, launch, online: lastSeen > clock.now - 30000,
            guard: live?.guard || '', needsKiosk: !!lab.settings.kiosk && !live?.guard && !d.opened,
            override: d.override, manual: d.manual, loggedIn: d.opened,
        };
    }) : [];
    const { logos, publishedLogos } = await labEmblems(ctx, lab, permissions.manage, showDevices);
    return {
        revision: venue.revision, operator, enabled: labActive(t), permissions, draft, published, ...clock,
        mode: entryOf(t).mode, canUndo: permissions.manage && !!lab.undo, settings: lab.settings, logos, publishedLogos, devices,
        publishedVersion: lab.publishedVersion, pairingUntil: lab.pairingUntil, assets: showAssets ? lab.assets : [],
        previousSeats: permissions.manage && !lab.published && entryOf(t).mode === 'web' ? venue.seats.length : 0,
        legacyLabels: permissions.manage && !lab.published && entryOf(t).mode === 'web' ? venue.seats.map(({ seat, room, zone }) => ({ seat, room, zone })) : [],
    };
}

export async function readLab(ctx: Context, t: Tdoc, remote = false) {
    const options = remote ? { projection: { staff: 1, labPublished: 1, 'lab.assets': 1, 'lab.publishedVersion': 1 } } : {};
    return await ctx.db.collection('hcb.venues').findOne({ _id: labKey(t) }, options) || emptyVenue(t.domainId, String(t.docId));
}

async function purgeRetired(ctx: Context, venue: Venue, before: LabState, after: LabState) {
    const active = new Set(after.devices.map(device => device.session).filter(Boolean));
    const retired = before.devices.flatMap(d => d.session && !active.has(d.session) ? [d.session] : []);
    if (!retired.length) return;
    const { domain, tid } = venue;
    // Live checks also compare the current session against the committed venue.
    // A delayed cleanup must not touch a replacement on the same desk.
    await Promise.all([
        ctx.db.collection('hcb.lab.sessions').deleteMany({ domain, tid, _id: { $in: retired } }),
        ctx.db.collection('hcb.agents').deleteMany({ domain, tid, device: { $in: retired } }),
        ctx.db.collection('hcb.machines').updateMany({ key: venue._id, device: { $in: retired } }, {
            $inc: { revision: 1 }, $set: { device: '', updatedAt: new Date() }, $unset: { host: '', agentSeen: '' },
        }),
    ]);
}

export async function changeLab(
    ctx: Context, t: Tdoc, venue: Venue, access: LabAccess, operator: number, input: Record<string, unknown>,
    roster: LabRoster, invalidateSeats: InvalidateSeats,
) {
    const { action, operation } = input;
    if (entryOf(t).mode === 'cc') throw new LabSeatingError('CC 网络赛不使用机房管理', 403);
    if (!mayChangeLab(access, action, operation, labActive(t))) throw new LabSeatingError('当前岗位或参赛方式不能执行这项机房操作', 403);
    if (input.revision !== venue.revision) throw labConflict();
    const lab = currentLab(t, venue);
    const locked = labLocks(lab);
    const allowCreate = access.create;
    const collection = ctx.db.collection('hcb.venues');
    const match = { _id: venue._id, revision: venue.revision };
    const clock = labClock(t);
    const free = { $or: [{ labImport: { $exists: false } }, { 'labImport.until': { $lt: new Date() } }] };
    if (action === 'logo' || action === 'logo-search') return previewEmblem(ctx, lab, access, input);
    if (action === 'roster-preview' || action === 'roster-apply' || action === 'sync') {
        if (!lab.draft.areas.length) throw new LabSeatingError('请先建立机房区域，再添加参赛队伍');
    }
    if (action === 'roster-preview') {
        const preview = await roster.preview(t, input.teams, { allowCreate });
        return { revision: preview.revision, rows: checkRosterSeats(lab.draft, preview.rows, locked) };
    }
    const metadata = { updatedAt: new Date(), updatedBy: operator };
    if (action === 'roster-apply') {
        if (typeof input.previewRevision !== 'string') throw new LabRosterError('请重新预览名单', 409);
        // Claim the revision *before* any Hydro writes. Independent devices can
        // continue reporting status and checking in during a large import.
        const labImport = { id: desktopSecret(), until: new Date(Date.now() + 600000) };
        const acquired = await collection.updateOne({ ...match, ...free }, { $set: { labImport } });
        if (!acquired.matchedCount) throw labConflict();
        const own = { _id: venue._id, 'labImport.id': labImport.id };
        try {
            const applied = await roster.apply(t, input.teams, {
                allowCreate, revision: input.previewRevision, validateRows: rows => checkRosterSeats(lab.draft, rows, locked),
            });
            const draft = mergeLabTeams(lab.draft, applied.teams, locked, applied.rows);
            // Update only the draft. Do not overwrite a device that just reported
            // its login. Import never releases or changes an existing assignment.
            const committed = await collection.updateOne(own, {
                $set: { 'lab.draft': draft, ...metadata }, $unset: { labImport: '', 'lab.undo': '' }, $inc: { revision: 1 },
            });
            if (!committed.matchedCount) throw labConflict();
            return applied;
        } finally {
            await collection.updateOne(own, { $unset: { labImport: '' } });
        }
    }
    let next: LabState;
    const fields: Partial<Venue> = {};
    if (action === 'logo-set') {
        next = await updateEmblem(ctx, lab, access, input);
    } else if (action === 'sync') {
        next = withDraft(lab, mergeLabTeams(lab.draft, await roster.sync(t), locked));
    } else if (action === 'publish') {
        checkBindings(lab, lab.draft);
        const publication = buildLabPublication(lab.draft, venue, locked);
        await roster.validateParticipants(t, lab.draft.teams.filter(team => team.seat));
        if (!lab.published && venue.seats.length && input.confirmLegacy !== true)
            throw new LabSeatingError('本场已有旧机位表，请预览并明确确认切换到座位号配机', 409);
        const previous = lab.previous || {
            seats: venue.seats, policy: venue.policy, layout: venue.layout || [], hasLoginOverrides: !!venue.hasLoginOverrides,
        };
        next = { ...lab, previous, published: lab.draft, publishedVersion: lab.publishedVersion + 1 };
        Object.assign(fields, publication, { labPublished: true });
    } else if (action === 'unpublish') {
        if (!lab.published || locked.length) throw new LabSeatingError('请先解绑已配机的座位，再撤下座位表', 409);
        next = { ...lab, published: null, pairingUntil: 0, publishedVersion: lab.publishedVersion + 1 };
        delete next.previous;
        Object.assign(fields, lab.previous || { seats: [], layout: [], policy: 'manual', hasLoginOverrides: false }, { labPublished: false });
    } else {
        next = editLab(lab, input, clock);
    }
    const value = { ...fields, ...metadata, lab: next, domain: venue.domain, tid: venue.tid };
    const result = await collection.updateOne({ ...match, ...free }, {
        $set: value, $inc: { revision: 1 }, $setOnInsert: { staff: [], ...(!fields.seats ? { seats: [], policy: 'manual' as const } : {}) },
    }, { upsert: venue.revision === 0 }).catch((err: { code?: number }) => {
        if (err.code === 11000) throw labConflict();
        if (err.code === 10334 || err.code === 17419) throw new LabSeatingError('本场机房数据过大，请减少名单中的超长字段');
        throw err;
    });
    if (!result.matchedCount && !result.upsertedCount) throw labConflict();
    if (fields.seats) {
        ctx.broadcast('hcb/seats-changed', venue._id);
        await invalidateSeats(t, venue, { ...venue, ...value, revision: venue.revision + 1 });
    }
    await purgeRetired(ctx, venue, lab, next);
    return { ok: true, revision: venue.revision + 1 };
}
