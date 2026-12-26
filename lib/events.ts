/**
 * Events this plugin broadcasts between Hydro processes (PM2 cluster). Hydro's `EventMap` is augmented here so
 * `ctx.on` and `ctx.broadcast` are checked at every call site instead of being cast to a loose signature.
 * `xcpcio/live-sync` stays declared next to its transport in lib/live/routes.ts.
 */
// The augmentation only merges when this file references the module it patches.
import type {} from 'hydrooj';
import type { CaptureEnvelope } from './live/capture';
import type { VerdictChange } from './verdict-event';

declare module 'hydrooj' {
    interface EventMap {
        'xcpcio/features': (contestKey: string) => unknown;
        /** A contest's board settings were saved in this or another Hydro process. */
        'xcpcio/ccs-touch': (contestKey: string) => unknown;
        /** A CCS write changed a contest's records; drop its cached CCS source. */
        'xcpcio/ccs-invalidated': (contestKey: string) => unknown;
        /** A seat edit affects both print routing and balloon delivery. */
        'hcb/seats-changed': (contestKey: string) => unknown;
        /** The print queue or a print server changed. */
        'xcpcio/print-changed': () => unknown;
        /** A reaction clip for a contest finished or was removed. */
        'xcpcio/recording-clip': (contestKey: string, rid: string) => unknown;
        /** A verdict set by hand, not a judge finishing (see lib/verdict-event.ts). */
        'xcpcio/verdict-changed': (change: VerdictChange) => unknown;
        /** The judge rule list changed. */
        'xcpcio/judge-rules': () => unknown;
        /** A capture envelope for a device or viewer connected through this process. */
        'xcpcio/live-capture': (envelope: CaptureEnvelope) => unknown;
        /** Re-read the contest schedule for connected capture devices. */
        'xcpcio/capture-schedule': (contestKey: string) => unknown;
    }
}
