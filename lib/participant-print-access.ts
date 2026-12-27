import type { Tdoc } from 'hydrooj';
import { enabled } from './contest-features';
import type { SiteEntry } from './contest-sites';

// undefined is a legacy contest. null means a managed team has no usable allocation.
export function participantPrintStatus(t: Tdoc, site?: SiteEntry | null) {
    return !!t.allowPrint && enabled(t, 'print') && (site === undefined || site?.kind === 'onsite');
}

export function participantPrintEnabled(t: Tdoc, site?: SiteEntry | null) {
    return participantPrintStatus(t, site) && site?.printEnabled !== false;
}
