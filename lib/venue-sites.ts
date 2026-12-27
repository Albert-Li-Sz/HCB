import type { ContestSite, SitePlan, SiteSection } from './contest-sites';
import { labSite } from './lab-site';
import type { Seat, Venue } from './workstations';

type Account = { team: number; section: SiteSection; version: number };
export type VenueAccounts = ReadonlyMap<number, Account>;

/** Staff edit physical seats by login UID. A Hydro team's allocation belongs to
 * its virtual account, but each eligible member may be the machine operator. */
export function venueAccounts(plan: SitePlan | null, site: ContestSite | null): VenueAccounts | undefined {
    const scope = labSite(plan, site);
    if (!scope) return;
    const result = new Map<number, Account>();
    const ambiguous = new Set<number>();
    for (const [team, row] of scope.placements) {
        const section = scope.sections.get(row.section)!;
        for (const uid of team < 0 ? row.members || [] : [team]) {
            if (result.has(uid)) ambiguous.add(uid);
            if (uid > 1 && !scope.managers.has(uid)) result.set(uid, { team, section, version: row.version });
        }
    }
    for (const uid of ambiguous) result.delete(uid);
    return result;
}

/** A stale publication must never disclose another site's IPs and accounts.
 * Keep the physical layout so that a vacated desk can still be reassigned. */
export function visibleSeats(venue: Venue, accounts?: VenueAccounts) {
    if (!accounts) return venue;
    const seats = venue.seats.filter(seat => {
        const row = accounts.get(seat.uid);
        return row && (seat.team == null || seat.team === row.team)
            && (seat.siteVersion == null || seat.siteVersion === row.version);
    });
    return { ...venue, seats };
}

/** Server validation shared by individual edits, previews and bulk imports.
 * The seat label never grants access to a section or changes an assignment. */
export function assignedSeats(venue: Pick<Venue, 'seats'>, accounts?: VenueAccounts) {
    if (!accounts) return venue.seats;
    const occupied = new Set<string>();
    const teams = new Set<number>();
    return venue.seats.map((seat): Seat => {
        const row = accounts.get(seat.uid);
        if (!row) throw Error('UID ' + seat.uid + ' 未分配至本考点的线下分区，请先核对报名与分区');
        const { section, version, team } = row;
        if (teams.has(team)) throw Error('同一支队伍只能分配一个机位，请核对 UID ' + seat.uid);
        const prefix = /^([A-Z0-9]+)-\d+$/i.exec(seat.seat)?.[1].toUpperCase();
        if ((seat.zone && seat.zone.toUpperCase() !== section.code && seat.zone !== section.name)
            || (prefix && prefix !== section.code))
            throw Error('UID ' + seat.uid + ' 已分配至 ' + section.code + ' 区，请核对座区和座位号');
        if (section.policy === 'cc' && seat.login && seat.login !== 'manual')
            throw Error('现场 CC 仅使用手动登录，请将 UID ' + seat.uid + ' 的登录方式设为手动');
        const label = section.code + '/' + seat.seat.toUpperCase();
        if (occupied.has(label)) throw Error('本分区重复座位号 ' + seat.seat);
        occupied.add(label);
        teams.add(team);
        return { ...seat, team, zone: section.code, siteVersion: version,
            ...(section.policy === 'cc' ? { login: 'manual' } : {}) };
    });
}
