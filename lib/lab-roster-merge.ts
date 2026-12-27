import type { LabRosterAppliedRow, LabRosterPreviewRow } from './lab-roster';
import { areaSeats, LabSeatingError, labSeat, validateDraft, type LabDraft, type LabTeam } from './lab-seating';

const usernameKey = (name: string) => name.trim().toLowerCase();
const positiveUid = (uid: number | undefined): uid is number => typeof uid === 'number' && Number.isSafeInteger(uid) && uid > 0;
const enrolled = (team: number | undefined): team is number => typeof team === 'number' && Number.isSafeInteger(team) && team !== 0;
const maxTeams = 5000;

function indexDraft(draft: LabDraft, lockedSeats: string[]) {
    const base = validateDraft(draft);
    const byTeam = new Map<number, LabTeam>();
    const byUid = new Map<number, LabTeam>();
    const byName = new Map<string, LabTeam>();
    const byId = new Map<string, LabTeam>();
    const occupied = new Map<string, LabTeam>();
    for (const team of base.teams) {
        byId.set(team.id, team);
        if (enrolled(team.team)) byTeam.set(team.team, team);
        if (positiveUid(team.uid)) byUid.set(team.uid, team);
        if (team.username) byName.set(usernameKey(team.username), team);
        if (team.seat) occupied.set(team.seat, team);
    }
    const areas = new Set(base.areas.map(area => area.code));
    const seats = new Set(base.areas.flatMap(areaSeats));
    const unavailable = new Set(base.areas.flatMap(area => [...area.reserved, ...area.disabled]));
    const locked = new Set(lockedSeats.map(labSeat));
    return { base, byTeam, byUid, byName, byId, occupied, areas, seats, unavailable, locked };
}

type DraftIndex = ReturnType<typeof indexDraft>;
type Identity = Pick<LabTeam, 'username'> & Partial<Pick<LabTeam, 'uid' | 'team' | 'id'>>;

function findTeam(index: DraftIndex, input: Identity, allowMemberAlias = false) {
    const byTeam = enrolled(input.team) ? index.byTeam.get(input.team) : undefined;
    const byUid = positiveUid(input.uid) ? index.byUid.get(input.uid) : undefined;
    const byName = input.username && index.byName.get(usernameKey(input.username));
    const id = input.id || (enrolled(input.team) ? String(input.team) : '');
    const byId = id && index.byId.get(id);
    const previous = byTeam || byUid || byName || undefined;
    if ((byUid && previous !== byUid) || (byName && previous !== byName) || (byId && previous !== byId))
        throw new LabSeatingError('参赛账号或队伍编号已关联到草稿中的另一支队伍', 409);
    if (!previous) return undefined;
    if ((enrolled(previous.team) && previous.team !== input.team)
        || (positiveUid(previous.uid) && previous.uid !== input.uid && !(allowMemberAlias && byTeam === previous)))
        throw new LabSeatingError('本场参赛身份已关联其他登录账号或队伍，请核对名单', 409);
    if (index.locked.has(previous.seat) && (!positiveUid(previous.uid) || !enrolled(previous.team)))
        throw new LabSeatingError(`座位 ${previous.seat} 已配机，请先核对原参赛身份`, 409);
    return previous;
}

function placement(index: DraftIndex, requested: { area: string; seat: string }, previous?: LabTeam) {
    const seat = requested.seat ? labSeat(requested.seat) : '';
    const prefix = seat.slice(0, seat.indexOf('-'));
    const area = requested.area.trim().toUpperCase() || prefix;
    if (area && (!/^[A-Za-z0-9]+$/.test(requested.area.trim() || prefix) || !index.areas.has(area)))
        throw new LabSeatingError(`区域 ${area} 不存在`);
    if (seat && area !== prefix) throw new LabSeatingError(`座位 ${seat} 与所属区域 ${area} 不符`);
    if (seat && !index.seats.has(seat)) throw new LabSeatingError(`座位 ${seat} 不存在`);
    if (index.unavailable.has(seat)) throw new LabSeatingError(`座位 ${seat} 为备用或停用座位`);
    if (index.locked.has(seat) && seat !== previous?.seat) throw new LabSeatingError(`座位 ${seat} 已配机`, 409);
    const occupant = index.occupied.get(seat);
    if (occupant && occupant !== previous) throw new LabSeatingError(`座位 ${seat} 已由队伍 ${occupant.name || occupant.id} 使用`, 409,
        { seat, teamId: occupant.id });
    if (previous?.seat && ((seat && seat !== previous.seat) || (area && area !== previous.area)))
        throw new LabSeatingError(`队伍已安排座位 ${previous.seat}，请在排座页面改派`, 409);
    return { area, seat };
}

export function checkRosterSeats(draft: LabDraft, rows: LabRosterPreviewRow[], lockedSeats: string[]): LabRosterPreviewRow[] {
    const index = indexDraft(draft, lockedSeats);
    const seen = new Map<string, number[]>();
    const additions = new Set<number>();
    const checked = rows.map((item, position) => {
        if (item.action === 'conflict') return item;
        try {
            const hasIdentity = item.uid !== undefined || item.team !== undefined || item.action !== 'create';
            if (hasIdentity && (!positiveUid(item.uid) || !enrolled(item.team) || (item.team > 0 && item.team !== item.uid)))
                throw new LabSeatingError('请核对本场参赛身份和有效登录账号');
            const previous = findTeam(index, { ...item, username: item.row.username });
            const { seat } = placement(index, item.row, previous);
            if (!previous) additions.add(position);
            const name = usernameKey(item.row.username);
            const keys = [previous && `existing:${previous.id}`, enrolled(item.team) && `team:${item.team}`,
                positiveUid(item.uid) && `uid:${item.uid}`, name && `username:${name}`, seat && `seat:${seat}`];
            for (const key of keys) {
                if (!key) continue;
                const positions = seen.get(key) || [];
                positions.push(position);
                seen.set(key, positions);
            }
            return item;
        } catch (error) {
            if (!(error instanceof LabSeatingError)) throw error;
            return { ...item, action: 'conflict' as const, message: error.message };
        }
    });
    for (const [key, positions] of seen) {
        if (positions.length < 2) continue;
        const label = key.startsWith('seat:') ? `座位 ${key.slice('seat:'.length)}` : '参赛身份';
        const lines = positions.map(position => checked[position].line).join('、');
        for (const position of positions) {
            const item = checked[position];
            if (item.action !== 'conflict') checked[position] = { ...item, action: 'conflict', message: `${label}重复，涉及第 ${lines} 行` };
        }
    }
    let remaining = maxTeams - index.base.teams.length;
    return checked.map((item, position) => {
        if (item.action === 'conflict' || !additions.has(position) || remaining-- > 0) return item;
        return { ...item, action: 'conflict', message: `单场最多维护 ${maxTeams} 支队伍` };
    });
}

/** Sync fills missing profiles. Passing committed import rows applies the explicitly entered profile fields. */
export function mergeLabTeams(draft: LabDraft, teams: LabTeam[], lockedSeats: string[], appliedRows?: LabRosterAppliedRow[]): LabDraft {
    const index = indexDraft(draft, lockedSeats);
    const overrides = new Map(appliedRows?.filter(entry => entry.status === 'applied' && enrolled(entry.team)).map(entry => [entry.team, entry]));
    const replacements = new Map<string, LabTeam>();
    const additions: LabTeam[] = [];
    for (const team of teams) {
        if (!positiveUid(team.uid) || !enrolled(team.team) || (team.team > 0 && team.uid !== team.team) || !usernameKey(team.username))
            throw new LabSeatingError(`队伍 ${team.id} 缺少有效的本场报名和登录账号`);
        const result = overrides.get(team.team);
        if (appliedRows && result?.uid !== team.uid) throw new LabSeatingError(`队伍 ${team.id} 尚未通过名单导入`, 409);
        const explicit = result?.row;
        const previous = findTeam(index, team, !appliedRows);
        if (previous && replacements.has(previous.id)) throw new LabSeatingError(`队伍 ${previous.id} 的参赛身份重复`, 409);
        const requested = placement(index, explicit || (previous?.area ? previous : team), previous);
        const seat = previous?.seat || requested.seat;
        const hasOwnSeat = !!previous?.seat;
        const keepLogin = previous && positiveUid(previous.uid) && previous.uid !== team.uid;
        const school = explicit?.school || previous?.school || team.school;
        const next: LabTeam = {
            id: previous?.id || team.id,
            uid: keepLogin ? previous.uid : team.uid,
            team: team.team,
            username: keepLogin ? previous.username : team.username,
            name: explicit?.name || previous?.name || team.name,
            english: explicit?.english || previous?.english || team.english,
            school, emblem: previous?.school === school ? previous.emblem : undefined,
            members: explicit?.members.length ? explicit.members : previous?.members || team.members,
            coach: explicit?.coach || previous?.coach || team.coach,
            area: hasOwnSeat ? previous.area : requested.area || previous?.area || '',
            seat,
            fixed: hasOwnSeat ? previous.fixed : !!seat && (!!explicit?.seat || team.fixed),
        };
        if (previous) replacements.set(previous.id, next);
        else additions.push(next);
    }
    return validateDraft({ areas: index.base.areas, teams: [...index.base.teams.map(team => replacements.get(team.id) || team), ...additions] });
}
