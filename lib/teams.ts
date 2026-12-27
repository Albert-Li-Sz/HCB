import type { Context } from 'hydrooj';
import { profileValues } from './roster';
import type { Seat, Venue } from './workstations';

/**
 * Hydro team contests (Hydro 5.1, `tdoc.allowTeam`): a team is a virtual user whose contest status
 * carries `displayName` and the member user ids in `members`. A participant who attends alone has
 * no members and stays a one-person team, as in every contest before.
 */

export interface TeamEntry {
    uid: number;
    displayName?: string;
    members?: number[];
}

export interface TeamUser {
    _id: number;
    uname: string;
    displayName?: string;
    school?: string;
}

export function isTeamEntry(entry: TeamEntry): entry is TeamEntry & { members: number[] } {
    return Array.isArray(entry.members) && entry.members.length > 0;
}

/** Member ids to load with the participants (only team contests have any). */
export function memberIds(tdoc: object, entries: TeamEntry[]) {
    // `allowTeam` exists from Hydro 5.1 on; older versions have no team contests.
    if (!(tdoc as { allowTeam?: unknown }).allowTeam) return [];
    return [...new Set(entries.flatMap((entry) => (isTeamEntry(entry) ? entry.members : [])))];
}

type ContestRef = { domainId: string; docId: unknown };
type SeatVenue = { labPublished?: Venue['labPublished']; seats: Pick<Seat, 'uid' | 'team' | 'seat'>[] };
export type SeatLookup = Map<number, string> & { labPublished?: true };

function loadSeatVenue(db: Context['db'], contest: ContestRef) {
    return db.collection('hcb.venues').findOne({ _id: contest.domainId + '/' + contest.docId },
        { projection: { labPublished: 1, 'seats.uid': 1, 'seats.team': 1, 'seats.seat': 1 } });
}

/** A managed publication supplies both the login account and its Hydro team alias. */
export async function loadSeats(
    db: Context['db'], uids: number[], contest?: ContestRef, venueRead?: Promise<SeatVenue | null>,
): Promise<SeatLookup> {
    const distinct = new Set(uids);
    const result: SeatLookup = new Map();
    const configured = venueRead ? await venueRead : contest ? await loadSeatVenue(db, contest) : null;
    if (configured?.labPublished === true) result.labPublished = true;
    for (const row of configured?.seats || []) {
        if (distinct.delete(row.uid)) result.set(row.uid, row.seat);
        if (result.labPublished && row.team && distinct.delete(row.team)) result.set(row.team, row.seat);
    }
    if (result.labPublished || !distinct.size) return result;
    const read = (name: 'user' | 'vuser', ids: number[]) => ids.length
        ? db.collection(name).find({ _id: { $in: ids }, seat: { $exists: true } } as never)
            .project<{ _id: number; seat?: unknown }>({ _id: 1, seat: 1 }).toArray()
        : [];
    const missing = [...distinct];
    const legacy = await Promise.all([read('user', missing.filter(uid => uid > 0)), read('vuser', missing.filter(uid => uid < 0))]);
    for (const group of legacy) {
        for (const { _id, seat } of group) {
            if (distinct.has(_id) && (typeof seat === 'string' || typeof seat === 'number')) result.set(_id, String(seat));
        }
    }
    return result;
}

/** Staff print headers and the issuing team's receipt use the same published
 * names as the waiting screen. Keep draft and private roster fields out. */
export async function loadPrintSeats(db: Context['db'], uids: number[], contest: ContestRef) {
    const venue = await db.collection('hcb.venues').findOne({ _id: contest.domainId + '/' + contest.docId }, {
        projection: { labPublished: 1, 'seats.uid': 1, 'seats.team': 1, 'seats.seat': 1,
            'lab.published.teams.uid': 1, 'lab.published.teams.team': 1, 'lab.published.teams.seat': 1,
            'lab.published.teams.name': 1, 'lab.published.teams.school': 1 },
    });
    const seats = await loadSeats(db, uids, contest, Promise.resolve(venue));
    const labels = new Map<number, { name: string; school: string }>();
    if (venue?.labPublished) for (const row of venue.lab?.published?.teams ?? []) {
        if (!row.seat) continue;
        for (const id of [row.uid, row.team]) {
            if (seats.get(id) === row.seat) labels.set(id, { name: row.name, school: row.school });
        }
    }
    return { seats, labels };
}

/** Read the account's identity fields and use published locations for a managed contest. */
export async function loadBoardProfiles(db: Context['db'], uids: number[], contest?: ContestRef) {
    const ids = [...new Set(uids)];
    type Profile = { _id: number; coach?: unknown; coaches?: unknown; girl?: unknown; isGirl?: unknown; 女队?: unknown; seat?: unknown };
    const read = (name: 'user' | 'vuser', subset: number[]) => subset.length
        ? db.collection(name).find({ _id: { $in: subset } } as never)
            .project<Profile>({ _id: 1, coach: 1, coaches: 1, girl: 1, isGirl: 1, 女队: 1, seat: 1 }).toArray() : [];
    const venueRead = contest ? loadSeatVenue(db, contest) : Promise.resolve(null);
    const [users, teams, venue] = await Promise.all([
        read('user', ids.filter((id) => id > 0)), read('vuser', ids.filter((id) => id < 0)), venueRead,
    ]);
    const published = venue?.labPublished === true ? await loadSeats(db, ids, contest, venueRead) : null;
    return new Map([...users, ...teams].map((account) => {
        const coaches = [...new Set([...profileValues(account.coach), ...profileValues(account.coaches)])];
        const seat = published ? published.get(account._id)
            : typeof account.seat === 'string' || typeof account.seat === 'number' ? String(account.seat).trim() : '';
        const girl = [account.girl, account.isGirl, account.女队].some((v) => /^(?:true|1|yes|y|是|女|女队)$/i.test(String(v ?? '').trim()));
        return [account._id, { ...(girl ? { girl: true as const } : {}), ...(coaches.length ? { coaches } : {}), ...(seat ? { location: seat } : {}) }];
    }));
}

export async function loadCoaches(db: Context['db'], uids: number[]) {
    const profiles = await loadBoardProfiles(db, uids);
    return Object.fromEntries([...profiles].flatMap(([uid, profile]) => profile.coaches ? [[String(uid), profile.coaches] as const] : []));
}

/**
 * A participant's name: the display name set in Hydro, shown to every viewer (the account name
 * only when there is none). The school stays private unless identity may be shown.
 */
const personName = (user: TeamUser) => user.displayName?.trim() || user.uname;

/** The school most members share; ties go to the earlier member. */
function teamSchool(members: TeamUser[]) {
    const counts = new Map<string, number>();
    for (const member of members) {
        const school = (member.school || '').trim();
        if (school) counts.set(school, (counts.get(school) || 0) + 1);
    }
    let best = '';
    for (const [school, count] of counts) if (count > (counts.get(best) || 0)) best = school;
    return best;
}

export function describeTeam(entry: TeamEntry, users: Record<number, TeamUser | undefined>, identity: boolean) {
    const user = users[entry.uid];
    if (!user) return null;
    if (!isTeamEntry(entry)) {
        return { name: personName(user), school: identity ? user.school : undefined, members: undefined };
    }
    const members = entry.members.map((uid) => users[uid]).filter((member): member is TeamUser => !!member && !!member._id);
    return {
        // Team names are public in Hydro (its board shows them to everyone); the virtual user's
        // generated login name is only a fallback.
        name: user.displayName || entry.displayName || user.uname,
        school: identity ? teamSchool(members) : undefined,
        members: members.map(personName),
    };
}
