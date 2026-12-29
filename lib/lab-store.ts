import type { Context, Tdoc } from 'hydrooj';
import { entryOf } from './contest-entry';
import { enabled } from './contest-features';
import { desktopSecret } from './desktop-access';
import { deployBatches, issueDeploy, revokeDeploy } from './deploy-enrollment';
import { buildLabPublication } from './lab-publication';
import { type createLabRoster, LabRosterError, type LabRosterPreviewRow } from './lab-roster';
import { checkRosterSeats, mergeLabTeams } from './lab-roster-merge';
import { LabSeatingError, type LabDraft } from './lab-seating';
import {
    checkBindings, deviceState, editLab, labLocks, mayChangeLab, newLab, withDraft, type LabAccess, type LabState,
} from './lab-state';
import { labEmblems, previewEmblem, updateEmblem } from './lab-emblems';
import { emptyVenue, type Venue } from './workstations';
import { siteVenueKey } from './contest-sites';
import { checkSiteDraft, labSiteFields, needsRepublish, restrictLab, sitePublication, siteTeams, type LabSite } from './lab-site';

export interface LabSession {
    _id: string;
    siteId?: string;
    siteVersion?: number;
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
    siteId?: string;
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
export const labActive = (t: Tdoc, site?: LabSite) => (site ? !!site.agentAreas.length : entryOf(t).mode === 'web') && enabled(t, 'presence');
export const labClock = (t: Tdoc) => ({ beginAt: +t.beginAt, endAt: +t.endAt, now: Date.now() });
export const labConflict = () => new LabSeatingError('机房设置或设备已变化，请刷新后重新核对', 409);
export const labKey = (t: Tdoc, siteId?: string) => siteVenueKey(t.domainId, String(t.docId), siteId);

export function currentLab(t: Tdoc, venue: Venue): LabState {
    const epoch = entryOf(t).epoch || 0;
    if (!venue.lab) return newLab(t.title, epoch);
    if (venue.lab.epoch === epoch) return venue.lab;
    // A whole-contest handover retires all old device secrets. A change to the
    // public start time does not cause a handover and must not reset a session.
    const next = { ...venue.lab, epoch, pairingUntil: 0, devices: [], replacements: [] };
    delete next.deploy;
    return next;
}

function readable(draft: LabDraft, manage: boolean) {
    if (manage) return draft;
    // Operational staff only need labels, never Hydro login identifiers.
    return { areas: draft.areas, teams: draft.teams.filter(t => t.seat).map(t => ({
        uid: 0, team: 0, username: '', id: t.seat, seat: t.seat, area: t.area,
        name: t.name, english: t.english, school: t.school, fixed: t.fixed,
    })) };
}

export async function labView(ctx: Context, t: Tdoc, venue: Venue, permissions: LabAccess, operator: number, site?: LabSite) {
    const mode = site?.sections.size ? 'web' : site ? 'cc' : entryOf(t).mode;
    const lab = mode === 'cc' ? newLab(t.title) : site ? restrictLab(site, currentLab(t, venue)) : currentLab(t, venue);
    let stale = false;
    if (site && lab.published) {
        const visible = sitePublication(site, lab.published);
        stale = needsRepublish(site, lab.published, visible);
        lab.published = visible;
    }
    const showDevices = permissions.manage || permissions.pair || permissions.release;
    const showAssets = permissions.manage || permissions.terminal || permissions.command || permissions.distribute || permissions.collect;
    const published = showDevices && lab.published ? readable(lab.published, permissions.manage) : null;
    const draft = permissions.manage ? lab.draft : published || { areas: [], teams: [] };
    const clock = labClock(t);
    const seen = showDevices && lab.devices.length ? await ctx.db.collection('hcb.lab.presence')
        .find({ domain: t.domainId, tid: String(t.docId), siteId: site?.id ?? { $exists: false } }).toArray() : [];
    const byId = new Map(seen.map(row => [row.id, row]));
    const devices = showDevices ? lab.devices.map(d => {
        const live = byId.get(d.id);
        const lastSeen = live ? +live.lastSeen : 0;
        const state = deviceState(d, lab.settings, clock);
        const launch = state === 'released' && live?.launch && live.launch.session === d.session ? live.launch.stage : undefined;
        return {
            id: d.id, host: d.host, os: d.os, ip: live?.ip || '', seat: d.seat, lastSeen, pairArea: d.pairArea || '',
            ...(permissions.pair && d.status === 'approved' && d.enrollment ? { machineId: d.enrollment.machineId } : {}),
            state, launch, online: lastSeen > clock.now - 30000,
            guard: live?.guard || '', needsKiosk: !!lab.settings.kiosk && !live?.guard && !d.opened,
            override: d.override, manual: d.manual, loggedIn: d.opened,
        };
    }) : [];
    const { logos, publishedLogos } = await labEmblems(ctx, lab, permissions.manage, showDevices);
    return {
        revision: venue.revision, operator, enabled: labActive(t, site), permissions, draft, published, ...clock, ...labSiteFields(site),
        ...(stale ? { needsRepublish: true } : {}),
        ...(permissions.pair && site ? { deployBatches: deployBatches(lab, clock, site) } : {}),
        recoverySeats: showDevices ? (lab.replacements || []).map(row => row.seat) : [],
        mode, canUndo: permissions.manage && !!lab.undo, settings: lab.settings, logos, publishedLogos, devices,
        publishedVersion: lab.publishedVersion, pairingUntil: lab.pairingUntil, assets: showAssets ? lab.assets : [],
        previousSeats: permissions.manage && !lab.published && mode === 'web' ? venue.seats.length : 0,
        legacyLabels: permissions.manage && !lab.published && mode === 'web' ? venue.seats.map(({ seat, room, zone }) => ({ seat, room, zone })) : [],
    };
}

export async function readLab(ctx: Context, t: Tdoc, remote = false, siteId?: string) {
    const options = remote ? { projection: { staff: 1, labPublished: 1, 'lab.assets': 1, 'lab.publishedVersion': 1 } } : {};
    return await ctx.db.collection('hcb.venues').findOne({ _id: labKey(t, siteId) }, options) || emptyVenue(t.domainId, String(t.docId), siteId);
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
    roster: LabRoster, invalidateSeats: InvalidateSeats, site?: LabSite,
) {
    const { action, operation } = input;
    if (site ? !site.sections.size : entryOf(t).mode === 'cc') throw new LabSeatingError('线上比赛不使用机房管理', 403);
    if (!mayChangeLab(access, action, operation, (!!site && action === 'publish') || labActive(t, site)))
        throw new LabSeatingError('当前岗位或参赛方式不能执行这项机房操作', 403);
    if (site && !site.canImport && (action === 'roster-preview' || action === 'roster-apply'))
        throw new LabSeatingError('请同步本考点已报名的队伍，导入新报名需由比赛管理员完成', 403);
    if (site && action === 'devices' && input.pairArea && !site.agentAreas.includes(String(input.pairArea).trim().toUpperCase()))
        throw new LabSeatingError('请选择本考点使用 Agent 的分区', 403);
    if (site && (action === 'join' || action === 'random-all'))
        throw new LabSeatingError('请使用区内随机排座。如需调区，请在考点中修改', 409);
    if (input.revision !== venue.revision || input.siteRevision !== undefined && input.siteRevision !== site?.revision) throw labConflict();
    const original = currentLab(t, venue);
    const lab = site ? restrictLab(site, original) : original;
    const locked = labLocks(lab);
    const allowCreate = access.create;
    const collection = ctx.db.collection('hcb.venues');
    const match = { _id: venue._id, revision: venue.revision };
    const clock = labClock(t);
    const free = { $or: [{ labImport: { $exists: false } }, { 'labImport.until': { $lt: new Date() } }] };
    if (action === 'logo' || action === 'logo-search') return previewEmblem(ctx, site && lab.published
        ? { ...lab, published: sitePublication(site, lab.published) } : lab, access, input);
    if (action === 'roster-preview' || action === 'roster-apply' || action === 'sync') {
        if (!lab.draft.areas.length) throw new LabSeatingError('请先建立机房区域，再添加参赛队伍');
    }
    function checked(rows: LabRosterPreviewRow[]) {
        if (!site) return checkRosterSeats(lab.draft, rows, locked);
        return checkRosterSeats(lab.draft, rows.map(item => {
            if (item.action === 'conflict') return item;
            const area = item.team && site.placements.get(item.team)?.section;
            if (item.row.area && item.row.area !== area) return { ...item, action: 'conflict' as const,
                message: '指定座位与考点分区不符。新增报名请留空区域和座位号，分区后再排座' };
            return area ? { ...item, row: { ...item.row, area } } : { ...item, message: '仅导入报名，分区后请同步本考点名单' };
        }), locked);
    }
    if (action === 'roster-preview') {
        const preview = await roster.preview(t, input.teams, { allowCreate, site });
        return { revision: preview.revision, rows: checked(preview.rows) };
    }
    const metadata = { updatedAt: new Date(), updatedBy: operator };
    if (action === 'deploy-issue' || action === 'deploy-revoke') {
        if (!site || input.siteId !== site.id) throw new LabSeatingError('请明确选择使用 Agent 的考点', 403);
        if (action === 'deploy-issue' && lab.published && needsRepublish(site, lab.published, sitePublication(site, lab.published)))
            throw new LabSeatingError('考点分区或队伍已变化，请重新发布座位表', 409);
        const { deploy, delivery } = action === 'deploy-issue'
            ? issueDeploy(original, venue._id, input, operator, clock, site)
            : { deploy: revokeDeploy(original, input.batchId), delivery: undefined };
        const result = await collection.updateOne({ ...match, ...free, 'lab.epoch': original.epoch,
            ...(delivery ? { labPublished: true, 'lab.pairingUntil': { $gt: Date.now() } } : {}) }, {
            $set: { 'lab.deploy': deploy, ...metadata }, $inc: { revision: 1 },
        }).catch((error: { code?: number }) => {
            if (error.code === 10334 || error.code === 17419) throw new LabSeatingError('本场机房数据过大，请减少本批设备数量');
            throw error;
        });
        if (!result.matchedCount) throw labConflict();
        return { ok: true, revision: venue.revision + 1, ...delivery };
    }
    // Reserve the venue before touching another collection. Heartbeats can
    // continue, so commits under this lease only write the draft and undo.
    async function claimDraft() {
        const labImport = { id: desktopSecret(), until: new Date(Date.now() + 600000) };
        const acquired = await collection.updateOne({ ...match, ...free }, {
            $set: { labImport }, ...(venue.revision === 0 ? {
                $setOnInsert: { domain: venue.domain, tid: venue.tid, staff: [], seats: [], policy: 'manual' as const,
                    ...(site ? { siteId: site.id } : {}), lab },
            } : {}),
        }, { upsert: venue.revision === 0 }).catch((error: { code?: number }) => {
            if (error.code === 11000) throw labConflict();
            throw error;
        });
        if (!acquired.matchedCount && !acquired.upsertedCount) throw labConflict();
        return { _id: venue._id, 'labImport.id': labImport.id };
    }
    if (action === 'roster-apply') {
        if (typeof input.previewRevision !== 'string') throw new LabRosterError('请重新预览名单', 409);
        const own = await claimDraft();
        try {
            const applied = await roster.apply(t, input.teams, {
                allowCreate, revision: input.previewRevision, validateRows: checked, site,
            });
            const local = site ? siteTeams(site, applied.teams) : applied.teams;
            const assigned = new Map(local.map(team => [team.team, team.area]));
            if (site) for (const item of applied.rows) {
                if (item.status !== 'applied' || !item.team) continue;
                const area = assigned.get(item.team);
                if (area) item.row.area = area;
                else item.message ||= '已导入报名，分区后请同步本考点名单';
            }
            const draft = mergeLabTeams(lab.draft, local, locked, applied.rows);
            if (site) checkSiteDraft(site, draft);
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
        const teams = await roster.sync(t, site);
        next = withDraft(lab, mergeLabTeams(lab.draft, site ? siteTeams(site, teams) : teams, locked));
    } else if (action === 'publish') {
        checkBindings(lab, lab.draft);
        const publication = buildLabPublication(lab.draft, venue, locked);
        if (site) for (const seat of publication.seats) seat.siteVersion = site.placements.get(seat.team!)?.version;
        await roster.validateParticipants(t, lab.draft.teams.filter(team => team.seat), site?.id);
        if (!lab.published && venue.seats.length && input.confirmLegacy !== true)
            throw new LabSeatingError('本场已有旧机位表，请预览并明确确认切换到座位号配机', 409);
        const previous = lab.previous || {
            seats: venue.seats, policy: venue.policy, layout: venue.layout || [], hasLoginOverrides: !!venue.hasLoginOverrides,
        };
        const published = site ? { ...lab.draft, teams: lab.draft.teams.map(team =>
            ({ ...team, siteVersion: site.placements.get(team.team)?.version })) } : lab.draft;
        const seats = new Map(published.teams.map(team => [team.seat, team]));
        const replacements = (lab.replacements || []).filter(row => {
            const team = seats.get(row.seat);
            return team && team.uid === row.uid && team.team === row.team && team.siteVersion === row.siteVersion;
        });
        next = { ...lab, previous, published, replacements, publishedVersion: lab.publishedVersion + 1 };
        delete next.deploy;
        Object.assign(fields, publication, { labPublished: true });
    } else if (action === 'unpublish') {
        if (!lab.published || locked.length) throw new LabSeatingError('请先解绑已配机的座位，再撤下座位表', 409);
        next = { ...lab, published: null, pairingUntil: 0, replacements: [], publishedVersion: lab.publishedVersion + 1 };
        delete next.deploy;
        delete next.previous;
        Object.assign(fields, lab.previous || { seats: [], layout: [], policy: 'manual', hasLoginOverrides: false }, { labPublished: false });
    } else {
        next = editLab(lab, input, clock);
    }
    if (site) checkSiteDraft(site, next.draft);
    if (site && (action === 'areas' || action === 'undo')) {
        if (input.siteRevision !== site.revision) throw labConflict();
        const own = await claimDraft();
        try {
            await site.saveDesks(ctx, venue, next.draft.areas);
            const committed = await collection.updateOne(own, {
                $set: { 'lab.draft': next.draft, ...metadata, ...(next.undo ? { 'lab.undo': next.undo } : {}) },
                $unset: { labImport: '', ...(!next.undo ? { 'lab.undo': '' as const } : {}) }, $inc: { revision: 1 },
            });
            if (!committed.matchedCount) throw labConflict();
            return { ok: true, revision: venue.revision + 1 };
        } catch (error) {
            await collection.updateOne(own, { $unset: { labImport: '' } });
            throw error;
        }
    }
    const value = { ...fields, ...metadata, lab: next, domain: venue.domain, tid: venue.tid, ...(site ? { siteId: site.id } : {}) };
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
    await purgeRetired(ctx, venue, original, next);
    return { ok: true, revision: venue.revision + 1 };
}
