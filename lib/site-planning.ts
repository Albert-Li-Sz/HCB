import { type ContestSite, type SiteAction, type SiteCCOptions, siteCCOptions, SiteError, type SiteKind,
    type SitePlan, type SiteScope, type SiteSection } from './contest-sites';
import { openReservations, sameMembers } from './site-reservations';

const fail = (message: string): never => { throw new SiteError(message); };
const forbidden = (): never => { throw new SiteError('只能管理获授权的考点', 403); };

function list<T>(value: unknown, label: string, limit: number, read: (v: unknown) => T, key: (v: T) => unknown = v => v): T[] {
    if (!Array.isArray(value) || value.length > limit) return fail(`请核对${label}，最多 ${limit} 项`);
    const result = value.map(read);
    if (new Set(result.map(key)).size !== result.length) return fail(label + '有重复项');
    return result;
}

function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('请核对考点配置');
    return value as Record<string, unknown>;
}

export function siteText(value: unknown, label: string, max = 80) {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) return fail('请填写有效的' + label);
    return value.trim();
}

const admins = (ids: unknown) => list(ids, '管理员 UID', 500, id => {
    if (!Number.isSafeInteger(id) || Number(id) < 1) return fail('管理员 UID 应为正整数');
    return Number(id);
});
const groups = (names: unknown) => list(names, '用户组', 500, name => siteText(name, '用户组名称', 160));
const onlineUids = (ids: unknown) => list(ids, '线上选手 UID', 50000, id => {
    if (!Number.isSafeInteger(id) || Number(id) < 2) return fail('请填写线上选手本人的 Hydro UID');
    return Number(id);
});

function readDesks(value: unknown) {
    const raw = object(value);
    const start = Number(raw.start), count = Number(raw.count);
    if (!Number.isSafeInteger(raw.start) || start < 1 || !Number.isSafeInteger(raw.count) || count < 1 || count > 5000
        || !Number.isSafeInteger(start + (count - 1))) return fail('请核对座位模板的起始序号与数量');
    const seen = new Set<number>();
    const positions = (items: unknown) => list(items, '模板座位', count, id => {
        if (!Number.isSafeInteger(id) || Number(id) < start || Number(id) - start >= count || seen.has(Number(id)))
            return fail('模板中的备用和停用座位须在本区范围内且不能重复');
        seen.add(Number(id));
        return Number(id);
    });
    return { start, count, reserved: positions(raw.reserved), disabled: positions(raw.disabled) };
}

export function ordinaryDesks(desks: NonNullable<SiteSection['desks']>) {
    return desks.count - desks.reserved.length - desks.disabled.length;
}

export function sectionCapacity(section: SiteSection): number {
    const { desks, capacity } = section;
    if (!desks || section.kind === 'online') return capacity;
    return Math.max(0, Math.min(capacity, ordinaryDesks(desks)));
}

/** The editable quota can be smaller than the stored limit on a legacy layout. */
export function visibleSection(section: SiteSection) {
    const { capacityLimit, ...visible } = section;
    return { ...visible, capacity: sectionCapacity(section) };
}

/** Older layouts only stored the configured capacity. A value distinct
 * from the ordinary desk count also covers already overbooked legacy rooms. */
export function manualLimit(section: SiteSection) {
    if (section.capacityLimit !== undefined) return section.capacityLimit;
    if (section.desks && section.capacity !== ordinaryDesks(section.desks)) return section.capacity;
}

function readCC(value: unknown): SiteCCOptions {
    const { warmup, retention } = object(value);
    if (warmup !== undefined && (!Number.isSafeInteger(warmup) || Number(warmup) < 1))
        return fail('请填写公开自测题的数字编号');
    return {
        ...(warmup !== undefined ? { warmup: Number(warmup) } : {}),
        ...(retention !== undefined ? { retention: siteText(retention, '录制保留期限（最多 160 字）', 160) } : {}),
    };
}

function readSection(value: unknown): SiteSection {
    const input = object(value);
    const code = siteText(input.code, '分区编号', 64).toUpperCase();
    if (!/^[A-Z0-9]+$/.test(code)) return fail('分区编号只能包含字母和数字，例如 A');
    const { kind, policy, capacity, rear } = input;
    if (kind !== 'onsite' && kind !== 'online') return fail('请为分区选择线上或线下');
    if (!['web', 'cc', 'agent'].includes(String(policy)) || typeof policy !== 'string') return fail('参赛方式无效');
    if (kind === 'online' && policy !== 'cc') return fail('线上分区统一使用 CC');
    const min = kind === 'onsite' && input.desks !== undefined ? 0 : 1;
    if (!Number.isSafeInteger(capacity) || Number(capacity) < min || Number(capacity) > 5000)
        return fail('每个分区的容量应为 ' + min + ' 至 5000 队');
    if (rear !== undefined && typeof rear !== 'boolean' || rear && policy !== 'cc') return fail('请核对 CC 后置机位设置');
    return { code, name: siteText(input.name, '分区名称'), kind, policy: policy as SiteSection['policy'],
        capacity: Number(capacity), ...(rear ? { rear: true } : {}),
        ...(kind === 'onsite' && input.desks !== undefined ? { desks: readDesks(input.desks) } : {}) };
}

function readSite(value: unknown, previous: Map<string, ContestSite>): ContestSite {
    const input = object(value);
    const id = siteText(input.id, '考点编号', 32);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) return fail('考点编号无效');
    const sections = list(input.sections, '分区编号', 500, readSection, s => s.code);
    if (!sections.length) return fail('请至少保留一个分区');
    const { kind, policy } = sections[0];
    if (sections.some(s => s.kind !== kind || s.policy !== policy))
        return fail('同一考点的所有机房须统一线上或线下类别和参赛方式，请先统一设置或拆分考点');
    const old = previous.get(id);
    const previousSections = new Map(old?.sections.map(s => [s.code, s]));
    for (const section of sections) {
        const orig = previousSections.get(section.code);
        // A settings round trip must not turn a temporarily clipped quota into
        // a new limit. Only the persisted section can supply this value.
        if (section.desks && orig && section.capacity === sectionCapacity(orig)) {
            const limit = manualLimit(orig);
            if (limit !== undefined && limit >= ordinaryDesks(section.desks)) section.capacityLimit = limit;
        }
        if (section.capacity <= sectionCapacity(section)) continue;
        if (!orig || orig.capacity !== section.capacity || sectionCapacity(orig) !== sectionCapacity(section))
            return fail('机房 ' + section.code + ' 的报名上限不能超过扣除备用和停用后的可用机位数');
    }
    if (input.printEnabled !== undefined && typeof input.printEnabled !== 'boolean') return fail('请核对考点打印设置');
    const recording = input.recording === undefined ? old?.recording : input.recording;
    if (recording !== undefined && recording !== 'off' && recording !== 'accepted' && recording !== 'archive'
        && recording !== 'both' && recording !== 'inherit') return fail('请核对考点录像范围');
    const printEnabled = input.printEnabled ?? old?.printEnabled;
    const cc = input.cc === undefined ? old?.cc : readCC(input.cc);
    const physical = sections.filter(s => s.kind === 'onsite');
    if (physical.reduce((n, s) => n + s.capacity, 0) > 5000 || physical.reduce((n, s) => n + (s.desks?.count ?? s.capacity), 0) > 5000)
        return fail('每个考点最多配置 5000 个实体座位');
    if (physical.some(s => s.name.includes(','))) return fail('机房名称请使用中文逗号，避免与机位表分隔符冲突');
    return { id, name: siteText(input.name, '考点名称'), admins: admins(input.admins ?? []),
        groups: groups(input.groups ?? []), sections,
        ...(recording && recording !== 'inherit' ? { recording } : {}),
        ...(kind === 'onsite' && printEnabled !== undefined ? { printEnabled } : {}),
        ...(policy === 'cc' && cc && Object.keys(cc).length ? { cc } : {}) };
}

/** Each member must qualify for the same modality. There is no client-supplied choice of modality. */
export function siteAvailability(plan: SitePlan, memberships: string[][], uids: number[] = [], uid?: number) {
    if (!memberships.length) return { sites: [], message: '请先核对报名队员。' };
    const now = Date.now();
    const holds = openReservations(plan, now);
    const own = plan.reservations?.find(row => row.expires > now && row.uid === uid);
    if (own && !sameMembers(own.members, uids))
        return { sites: [], message: '队员与预留名单不一致，请联系比赛管理员核对或取消预留。' };
    // Pending leases also protect their members. If a concurrent signup fails,
    // the original hold remains valid even though its assignment goes away.
    if (plan.reservations?.some(row => row.expires > now && row.uid !== uid && row.members.some(member => uids.includes(member))))
        return { sites: [], message: '有队员已获其他队伍的考点预留，请使用受邀队伍报名或联系管理员取消预留。' };
    const kinds = new Set(plan.sites.flatMap(s => s.sections.map(row => row.kind)));
    const matched = memberships.map((names, index) => !!plan.onlineUids?.includes(uids[index])
        || names.some(name => plan.onlineGroups.includes(name)));
    if (kinds.size > 1 && matched.some(Boolean) && !matched.every(Boolean))
        return { sites: [], message: '队员的线上、线下资格不一致，请联系比赛管理员核对名单。' };
    const kind: SiteKind = kinds.size === 1 ? (kinds.has('online') ? 'online' : 'onsite') : matched[0] ? 'online' : 'onsite';
    const taken = new Map<string, number>();
    for (const row of plan.assignments) if (row.kind === kind) taken.set(row.siteId, (taken.get(row.siteId) || 0) + 1);
    for (const row of holds) if (row !== own && row.kind === kind) taken.set(row.siteId, (taken.get(row.siteId) || 0) + 1);
    let qualified = false;
    const sites = plan.sites.flatMap(site => {
        if (own && (site.id !== own.siteId || own.kind !== kind)) return [];
        if (site.groups.length && !memberships.every(names => names.some(name => site.groups.includes(name)))) return [];
        const sections = site.sections.filter(s => s.kind === kind);
        if (sections.length) qualified = true;
        const capacity = sections.reduce((sum, s) => sum + sectionCapacity(s), 0);
        const remaining = capacity - (taken.get(site.id) || 0);
        return remaining > 0 ? [{ id: site.id, name: site.name, remaining, kind,
            section: sections.length === 1 ? sections[0].code : '' }] : [];
    });
    const message = qualified ? '符合报名条件的考点已满，请联系主办方。' : '暂无符合报名条件的考点，请联系比赛管理员核对资格。';
    return { sites, message: sites.length ? '' : message };
}

function capacityLimits(plan: SitePlan) {
    const limits = new Map<string, number>();
    const kinds = new Map<string, SiteKind>();
    for (const site of plan.sites) for (const section of site.sections) {
        const kind = site.id + ':' + section.kind;
        const key = site.id + '/' + section.code;
        const capacity = sectionCapacity(section);
        limits.set(kind, (limits.get(kind) || 0) + capacity);
        limits.set(key, capacity);
        kinds.set(key, section.kind);
    }
    return { limits, kinds };
}

export function checkCapacity(plan: SitePlan, previous: SitePlan) {
    // Existing overbooked layouts remain usable, but cannot grow their deficit.
    const before = new Map<string, number>();
    for (const row of previous.assignments) {
        for (const key of [row.siteId + ':' + row.kind, row.siteId + '/' + row.section])
            before.set(key, (before.get(key) || 0) + 1);
    }
    const { limits: oldCapacity } = capacityLimits(previous);
    const { limits: left, kinds } = capacityLimits(plan);
    for (const [key, capacity] of left) {
        if (capacity >= (oldCapacity.get(key) ?? Infinity)) left.set(key, Math.max(capacity, before.get(key) ?? 0));
    }
    for (const row of plan.assignments) {
        const kind = row.siteId + ':' + row.kind;
        const key = row.siteId + '/' + row.section;
        if (!left.has(kind) || row.section && kinds.get(key) !== row.kind)
            return fail('已有队伍报名，请先在名单中安排好受影响队伍，再调整考点或分区');
        for (const k of row.section ? [kind, key] : [kind]) {
            const available = left.get(k)!;
            if (available <= 0) return fail('考点或分区名额不足，请增加容量或调整名单');
            left.set(k, available - 1);
        }
    }
    for (const row of openReservations(plan)) {
        const key = row.siteId + ':' + row.kind;
        const remaining = left.get(key) ?? 0;
        if (remaining <= 0) return fail('该考点还有邀请预留名额，请先取消预留或增加容量');
        left.set(key, remaining - 1);
    }
}

function saveConfiguration(previous: SitePlan, scope: SiteScope, input: Extract<SiteAction, {action:'save'}>, base: SiteCCOptions) {
    const prior = new Map(previous.sites.map(site => [site.id, site]));
    const changes = list(input.sites, '考点', 500, value => readSite(value, prior), s => s.id);
    if (!changes.length) return fail('请至少保留一个考点');
    const changed = new Map(changes.map(site => [site.id, site]));
    let sites = changes;
    if (!scope.contest) {
        for (const site of changes) {
            const old = previous.sites.find(s => s.id === site.id);
            if (!scope.siteIds.includes(site.id) || !old || site.admins.join(',') !== old.admins.join(',')) return forbidden();
        }
        if (input.registrationDeadline !== undefined || input.invitedTeams !== undefined) return forbidden();
        if (input.ccDefaults !== undefined || input.admins?.length || input.onlineGroups?.length || input.onlineUids?.length) return forbidden();
        sites = previous.sites.map(site => changed.get(site.id) || site);
    }
    if (new Set(sites.map(s => s.name.toLowerCase())).size !== sites.length) return fail('考点名称不能重复');
    const { registrationDeadline } = input;
    if (registrationDeadline !== undefined && (!Number.isSafeInteger(registrationDeadline) || registrationDeadline < 0))
        return fail('报名截止时间无效');
    const invitedTeams = input.invitedTeams === undefined ? undefined : list(input.invitedTeams, '邀请队伍', 500, id => {
        if (!Number.isSafeInteger(id) || Number(id) >= 0) return fail('请填写 Hydro 队伍的负数 ID');
        return Number(id);
    });
    const ccDefaults = input.ccDefaults === undefined ? previous.ccDefaults : readCC(input.ccDefaults);
    for (const site of sites) {
        if (site.recording !== prior.get(site.id)?.recording && previous.assignments.some(row =>
            row.siteId === site.id && (row.entered || row.lease))) return fail('已有队伍入场或正在报名，不能更改该考点录像范围');
    }
    const ccChanged = new Set(sites.filter(site => {
        const old = prior.get(site.id);
        if (!old) return false;
        const before = siteCCOptions(previous, old, base);
        const after = siteCCOptions({ ccDefaults }, site, base);
        return before.warmup !== after.warmup || before.retention !== after.retention;
    }).map(site => site.id));
    const assignments = previous.assignments.map(row => {
        if (!row.section) {
            if (row.lease) {
                const old = prior.get(row.siteId);
                const next = changed.get(row.siteId);
                if (next && old?.sections.some(s => s.kind === row.kind && (s.policy !== next.sections[0].policy
                    || s.policy === 'cc' && ccChanged.has(row.siteId))))
                    return fail('该考点有队伍正在报名，暂时不能更改参赛方式');
            }
            return row;
        }
        const find = (all: ContestSite[]) => all.find(s => s.id === row.siteId)?.sections.find(s => s.code === row.section);
        const orig = find(previous.sites);
        const section = find(sites);
        if (!section || section.kind !== row.kind) return fail('该分区已有队伍，请先安排受影响的队伍');
        if (section.policy === orig?.policy && !!section.rear === !!orig?.rear
            && (section.policy !== 'cc' || !ccChanged.has(row.siteId))) return row;
        if (row.entered || row.lease) return fail('该分区已有队伍入场或正在报名，暂时不能更改参赛方式');
        return { ...row, version: previous.revision + 1 };
    });
    return { ...previous, sites, assignments, ...(ccDefaults !== undefined ? { ccDefaults } : {}),
        ...(registrationDeadline !== undefined ? { registrationDeadline } : {}),
        ...(invitedTeams !== undefined ? { invitedTeams } : {}),
        admins: scope.contest && input.admins !== undefined ? admins(input.admins) : previous.admins,
        ...(scope.contest && input.onlineUids !== undefined ? { onlineUids: onlineUids(input.onlineUids) } : {}),
        onlineGroups: scope.contest && input.onlineGroups !== undefined ? groups(input.onlineGroups) : previous.onlineGroups };
}

function manual(previous: SitePlan, scope: SiteScope, input: Extract<SiteAction, {action:'assign'}>, roster: ReadonlyMap<number, number[]>) {
    const site = previous.sites.find(s => s.id === input.siteId);
    if (!site || !scope.contest && !scope.siteIds.includes(site.id)) return forbidden();
    const target = site.sections.find(s => s.code === input.section);
    if (!target && input.section !== '') return fail('请选择本考点的分区');
    const selected = list(input.uids, '队伍', 5000, id => {
        if (!Number.isSafeInteger(id) || !id) return fail('队伍编号无效');
        return Number(id);
    });
    if (!selected.length) return fail('请先选择队伍');
    const rows = new Map(previous.assignments.map(row => [row.uid, row]));
    const holds = openReservations(previous);
    const held = new Map(holds.map(row => [row.uid, row]));
    const heldMembers = new Set(holds.flatMap(row => row.members));
    const consumed = new Set<string>();
    for (const uid of selected) {
        const current = rows.get(uid);
        if (!scope.contest && current?.siteId !== site.id) return forbidden();
        if (current?.lease || current?.entered) return fail('队伍正在报名或已经入场，无法直接调区');
        if (!roster.has(uid)) return fail('报名名单已有变动，请刷新后再试');
        if ((!target && current?.siteId !== site.id) || current && target && current.kind !== target.kind)
            return fail('只能在原参赛类别内调整分区');
        if (current && site.id === current.siteId && current.section === input.section) continue;
        const members = roster.get(uid)!;
        const hold = held.get(uid);
        if (hold) {
            // A native signup may have arrived after its lease was recovered.
            // Place it and redeem the matching hold in one revision.
            if (!scope.contest || site.id !== hold.siteId || target?.kind !== hold.kind || !sameMembers(hold.members, members))
                return fail('请核对预留队员并安排到预留考点，或先取消预留');
            consumed.add(hold.id);
        } else if (heldMembers.has(uid) || members.some(member => heldMembers.has(member))) {
            return fail('该队员有其他队伍的考点邀请预留，请先核对并取消预留');
        }
        rows.set(uid, { uid, siteId: site.id, section: input.section, kind: target?.kind ?? current!.kind,
            ...(members.length ? { members } : {}), version: previous.revision + 1 });
    }
    return { ...previous, assignments: [...rows.values()],
        ...(consumed.size ? { reservations: previous.reservations!.filter(row => !consumed.has(row.id)) } : {}) };
}

function distribute(previous: SitePlan, scope: SiteScope, siteId?: string) {
    if (siteId !== undefined && !previous.sites.some(s => s.id === siteId && (scope.contest || scope.siteIds.includes(s.id)))) return forbidden();
    const used = new Map<string, number>();
    for (const a of previous.assignments) {
        const key = a.siteId + '/' + a.section;
        used.set(key, (used.get(key) || 0) + 1);
    }
    const sites = new Map(previous.sites.map(s => [s.id, s]));
    const assignments = previous.assignments.map(row => {
        if (row.section || row.lease || (siteId && row.siteId !== siteId) || !scope.contest && !scope.siteIds.includes(row.siteId)) return row;
        const get = (s: SiteSection) => used.get(row.siteId + '/' + s.code) || 0;
        const target = sites.get(row.siteId)?.sections.filter(s => s.kind === row.kind && get(s) < sectionCapacity(s))
            .sort((a, b) => get(a) / sectionCapacity(a) - get(b) / sectionCapacity(b))[0];
        if (!target) return fail('没有可用分区，请先增加该考点的名额');
        used.set(row.siteId + '/' + target.code, get(target) + 1);
        return { ...row, section: target.code, version: previous.revision + 1 };
    });
    return { ...previous, assignments };
}

/** Validate the entire candidate before committing anything, including scoped bulk updates. */
export function editSitePlan(previous: SitePlan, scope: SiteScope, input: SiteAction, roster: ReadonlyMap<number, number[]> = new Map(),
    base: SiteCCOptions = {}): SitePlan {
    if (!scope.contest && !scope.siteIds.length) return forbidden();
    if (input.revision !== previous.revision) throw new SiteError('名单或配置已变化，请刷新核对后再保存', 409);
    let next: SitePlan;
    switch (input.action) {
        case 'save': next = saveConfiguration(previous, scope, input, base); break;
        case 'assign': next = manual(previous, scope, input, roster); break;
        case 'auto': next = distribute(previous, scope, input.siteId); break;
        default: return fail('不支持的考点操作');
    }
    checkCapacity(next, previous);
    return { ...next, revision: previous.revision + 1 };
}
