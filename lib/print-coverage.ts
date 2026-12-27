import type { ContestSite } from './contest-sites';
import { ONLINE_MS, PrintError, stationPreference, type PrintCoverage, type PrinterPreference, type PrintServerInput } from './print';
import { siteStationKey } from './print-sites';

type Host = Pick<PrintServerInput, 'name' | 'contests' | 'seatPrefixes' | 'enabled'> & {
    _id: unknown;
    jobs?: string[];
    reportedAt?: Date | number;
    lastSeen?: Date | number | null;
    paused?: boolean;
    preferences?: Record<string, PrinterPreference>;
    printers: { name: string; status: string; queue?: number; virtual?: boolean }[];
    client?: { capabilities?: string[] } | null;
};

export function checkPrintRooms(site: ContestSite | undefined, sections?: string[]) {
    if (sections?.some(code => !site?.sections.some(room => room.kind === 'onsite' && room.code === code)))
        throw new PrintError('请选择本考点的线下机房');
}

export function hostPrintRooms(prefixes: string[]) {
    return prefixes.includes('*') ? [] : prefixes.map(p => p.toUpperCase().replace(/-$/, ''));
}

export function documentReady(status: string) {
    return !['missing', 'offline', 'error', 'paused'].includes(status);
}

/** Missing queues retain their saved reservation. A newly detected Desktop
 * device has no purpose until the operator explicitly configures it. */
function destinations(host: Host, now: number) {
    if (host.jobs && !host.jobs.includes('documents')) return [];
    const devices = new Map((host.printers || []).map(p => [p.name, p]));
    const names = new Set([...Object.keys(host.preferences || {}), ...devices.keys()]);
    const report = host.reportedAt ?? (host.client?.capabilities?.includes('guard-v1') ? undefined : host.lastSeen);
    const online = host.enabled && !host.paused && Number(report) > now - ONLINE_MS;
    const inherited = hostPrintRooms(host.seatPrefixes || []);
    return [...names].flatMap(name => {
        const device = devices.get(name);
        const pref = stationPreference(host, device ?? { name });
        if (pref.kind !== 'document' || (!Object.hasOwn(host.preferences || {}, name) && !pref.enabled)) return [];
        return [{
            host: String(host._id), label: host.name + ' / ' + name, name, sections: pref.sections ?? inherited,
            ready: !!(online && device && documentReady(device.status) && pref.enabled),
            queue: device?.queue || 0, weight: pref.weight,
        }];
    });
}

/** First select the owner(s) of a room, then check readiness. Offline
 * reservations cannot be silently taken over by a site-wide printer. */
export function sitePrintRoutes(hosts: Host[], station: string, now: number) {
    const all = hosts.filter(h => h.contests?.includes(station)).flatMap(h => destinations(h, now));
    const shared = all.filter(p => !p.sections.length);
    const specific = new Map<string, typeof all>();
    for (const printer of all) for (const section of printer.sections) {
        if (!specific.has(section)) specific.set(section, []);
        specific.get(section)!.push(printer);
    }
    return {
        room(section: string) {
            const reserved = specific.get(section);
            const targets = reserved ?? shared;
            return {
                dedicated: !!reserved,
                offline: (reserved || []).filter(p => !p.ready).map(p => p.label),
                ready: targets.filter(p => p.ready),
            };
        },
        // A manual transfer deliberately overrides the room but never the site.
        pick(host: string, section: string, manual = false) {
            const eligible = manual ? all : specific.get(section) ?? shared;
            const target = eligible.filter(p => p.host === host && p.ready)
                .sort((a, b) => (a.queue + 1) / a.weight - (b.queue + 1) / b.weight)[0];
            if (target) target.queue++;
            return target?.name;
        },
    };
}

export function printCoverage(key: string, sites: ContestSite[] | undefined, hosts: Host[], now: number): PrintCoverage {
    if (!sites) {
        const available = hosts.filter(h => (!h.contests?.length || h.contests.includes(key)) && destinations(h, now).some(p => p.ready));
        return { available: available.length, rooms: [] };
    }
    const serving = new Set<string>();
    const rooms = sites.flatMap(site => {
        const routes = sitePrintRoutes(hosts, siteStationKey(key, site.id), now);
        return site.sections.filter(room => room.kind === 'onsite').map(room => {
            const { ready, dedicated, offline } = routes.room(room.code);
            const enabled = site.printEnabled !== false;
            if (enabled) for (const printer of ready) serving.add(printer.host);
            return { siteId: site.id, siteName: site.name, section: room.code, sectionName: room.name, enabled, dedicated,
                available: new Set(ready.map(p => p.host)).size, offline };
        });
    });
    return { available: serving.size, rooms };
}
