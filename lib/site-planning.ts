import { type ContestSite, type SiteAction, SiteError, type SiteKind,
    type SitePlan, type SiteScope, type SiteSection } from './contest-sites';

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

function readSection(value: unknown): SiteSection {
    const input = object(value);
    const code = siteText(input.code, '分区编号', 64).toUpperCase();
    if (!/^[A-Z0-9]+$/.test(code)) return fail('分区编号只能包含字母和数字，例如 A');
    const { kind, policy, capacity, rear } = input;
    if (kind !== 'onsite' && kind !== 'online') return fail('请为分区选择线上或线下');
    if (!['web', 'cc', 'agent'].includes(String(policy)) || typeof policy !== 'string') return fail('参赛方式无效');
    if (kind === 'online' && policy !== 'cc') return fail('线上分区统一使用 CC');
    if (!Number.isSafeInteger(capacity) || Number(capacity) < 1 || Number(capacity) > 5000) return fail('每个分区的容量应为 1 至 5000 队');
    if (rear !== undefined && typeof rear !== 'boolean' || rear && policy !== 'cc') return fail('请核对 CC 后置机位设置');
    return { code, name: siteText(input.name, '分区名称'), kind, policy: policy as SiteSection['policy'],
        capacity: Number(capacity), ...(rear ? { rear: true } : {}),
        ...(kind === 'onsite' && input.desks !== undefined ? { desks: readDesks(input.desks) } : {}) };
}

function readSite(value: unknown): ContestSite {
    const input = object(value);
    const id = siteText(input.id, '考点编号', 32);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(id)) return fail('考点编号无效');
    const sections = list(input.sections, '分区编号', 500, readSection, s => s.code);
    if (!sections.length) return fail('请至少保留一个分区');
    const physical = sections.filter(s => s.kind === 'onsite');
    if (physical.reduce((n, s) => n + s.capacity, 0) > 5000 || physical.reduce((n, s) => n + (s.desks?.count ?? s.capacity), 0) > 5000)
        return fail('每个考点最多配置 5000 个实体座位');
    if (physical.some(s => s.name.includes(','))) return fail('机房名称请使用中文逗号，避免与机位表分隔符冲突');
    return { id, name: siteText(input.name, '考点名称'), admins: admins(input.admins ?? []),
        groups: groups(input.groups ?? []), sections };
}

/** Each member must qualify for the same modality. There is no client-supplied choice of modality. */
export function siteAvailability(plan: SitePlan, memberships: string[][], uids: number[] = []) {
    if (!memberships.length) return { sites: [], message: '请先核对报名队员。' };
    const kinds = new Set(plan.sites.flatMap(s => s.sections.map(row => row.kind)));
    const matched = memberships.map((names, index) => !!plan.onlineUids?.includes(uids[index])
        || names.some(name => plan.onlineGroups.includes(name)));
    if (kinds.size > 1 && matched.some(Boolean) && !matched.every(Boolean))
        return { sites: [], message: '队员的线上、线下资格不一致，请联系比赛管理员核对名单。' };
    const kind: SiteKind = kinds.size === 1 ? (kinds.has('online') ? 'online' : 'onsite') : matched[0] ? 'online' : 'onsite';
    const taken = new Map<string, number>();
    for (const row of plan.assignments) if (row.kind === kind) taken.set(row.siteId, (taken.get(row.siteId) || 0) + 1);
    let qualified = false;
    const sites = plan.sites.flatMap(site => {
        if (site.groups.length && !memberships.every(names => names.some(name => site.groups.includes(name)))) return [];
        const sections = site.sections.filter(s => s.kind === kind);
        if (sections.length) qualified = true;
        const capacity = sections.reduce((sum, s) => sum + s.capacity, 0);
        const remaining = capacity - (taken.get(site.id) || 0);
        return remaining > 0 ? [{ id: site.id, name: site.name, remaining, kind,
            section: sections.length === 1 ? sections[0].code : '' }] : [];
    });
    const message = qualified ? '符合报名条件的考点已满，请联系比赛管理员。' : '暂无符合报名条件的考点，请联系比赛管理员核对资格。';
    return { sites, message: sites.length ? '' : message };
}

function checkCapacity(plan: SitePlan) {
    const left = new Map<string, number>();
    const keys = new Map<string, SiteSection>();
    for (const site of plan.sites) for (const section of site.sections) {
        const kind = site.id + ':' + section.kind;
        left.set(kind, (left.get(kind) || 0) + section.capacity);
        const key = site.id + '/' + section.code;
        left.set(key, section.capacity);
        keys.set(key, section);
    }
    for (const row of plan.assignments) {
        const kind = row.siteId + ':' + row.kind;
        const key = row.siteId + '/' + row.section;
        if (!left.has(kind) || row.section && keys.get(key)?.kind !== row.kind)
            return fail('已有队伍报名，请先在名单中安排好受影响队伍，再调整考点或分区');
        for (const k of row.section ? [kind, key] : [kind]) {
            const available = left.get(k)!;
            if (available <= 0) return fail('考点或分区名额不足，请增加容量或调整名单');
            left.set(k, available - 1);
        }
    }
}

function saveConfiguration(previous: SitePlan, scope: SiteScope, input: Extract<SiteAction, {action:'save'}>) {
    const changes = list(input.sites, '考点', 500, readSite, s => s.id);
    if (!changes.length) return fail('请至少保留一个考点');
    const changed = new Map(changes.map(site => [site.id, site]));
    let sites = changes;
    if (!scope.contest) {
        for (const site of changes) {
            const old = previous.sites.find(s => s.id === site.id);
            if (!scope.siteIds.includes(site.id) || !old || site.admins.join(',') !== old.admins.join(',')) return forbidden();
        }
        if (input.admins?.length || input.onlineGroups?.length || input.onlineUids?.length) return forbidden();
        sites = previous.sites.map(site => changed.get(site.id) || site);
    }
    if (new Set(sites.map(s => s.name.toLowerCase())).size !== sites.length) return fail('考点名称不能重复');
    const assignments = previous.assignments.map(row => {
        if (!row.section) return row;
        const find = (all: ContestSite[]) => all.find(s => s.id === row.siteId)?.sections.find(s => s.code === row.section);
        const orig = find(previous.sites);
        const section = find(sites);
        if (!section || section.kind !== row.kind) return fail('该分区已有队伍，请先安排受影响的队伍');
        if (section.policy === orig?.policy && !!section.rear === !!orig?.rear) return row;
        if (row.entered || row.lease) return fail('该分区已有队伍入场或正在报名，暂时不能更改参赛方式');
        return { ...row, version: previous.revision + 1 };
    });
    return { ...previous, sites, assignments,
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
    for (const uid of selected) {
        const current = rows.get(uid);
        if (!scope.contest && current?.siteId !== site.id) return forbidden();
        if (current?.lease || current?.entered) return fail('队伍正在报名或已经入场，无法直接调区');
        if (!roster.has(uid)) return fail('报名名单已有变动，请刷新后再试');
        if ((!target && current?.siteId !== site.id) || current && target && current.kind !== target.kind)
            return fail('只能在原参赛类别内调整分区');
        if (current && site.id === current.siteId && current.section === input.section) continue;
        const members = roster.get(uid)!;
        rows.set(uid, { uid, siteId: site.id, section: input.section, kind: target?.kind ?? current!.kind,
            ...(members.length ? { members } : {}), version: previous.revision + 1 });
    }
    return { ...previous, assignments: [...rows.values()] };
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
        const target = sites.get(row.siteId)?.sections.filter(s => s.kind === row.kind && get(s) < s.capacity)
            .sort((a, b) => get(a) / a.capacity - get(b) / b.capacity)[0];
        if (!target) return fail('没有可用分区，请先增加该考点的名额');
        used.set(row.siteId + '/' + target.code, get(target) + 1);
        return { ...row, section: target.code, version: previous.revision + 1 };
    });
    return { ...previous, assignments };
}

/** Validate the entire candidate before committing anything, including scoped bulk updates. */
export function editSitePlan(previous: SitePlan, scope: SiteScope, input: SiteAction, roster: ReadonlyMap<number, number[]> = new Map()): SitePlan {
    if (!scope.contest && !scope.siteIds.length) return forbidden();
    if (input.revision !== previous.revision) throw new SiteError('名单或配置已变化，请刷新核对后再保存', 409);
    let next: SitePlan;
    switch (input.action) {
        case 'save': next = saveConfiguration(previous, scope, input); break;
        case 'assign': next = manual(previous, scope, input, roster); break;
        case 'auto': next = distribute(previous, scope, input.siteId); break;
        default: return fail('不支持的考点操作');
    }
    checkCapacity(next);
    return { ...next, revision: previous.revision + 1 };
}
