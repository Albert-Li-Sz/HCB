import { PassThrough } from 'node:stream';
import type { AccessContext } from './access';
import { endpointProperties } from './access';
import type { CcsStore } from './store';
import type { View } from './model';
import { eventLine, feedToken, parseFeedToken, tokenPrefix } from './events';

export async function openFeed(options: {
    store: CcsStore; key: string; view: View; access: AccessContext; since?: unknown;
    replayLimit?: number; ageMs?: number; idleMs?: number;
    contestKey?: string; current?: () => Promise<boolean>;
    authorized: () => Promise<boolean>; pollMs?: number; keepaliveMs?: number; recheckMs?: number;
}) {
    const { store, key, view, access } = options;
    const prefix = tokenPrefix(key, view, access.identity);
    const props = endpointProperties(access);
    let cursor = options.since === undefined ? 0 : parseFeedToken(options.since, prefix, await store.lastSeq(key, view));
    const stream = new PassThrough();
    let stopped = false;
    let wake: (() => void) | undefined;
    const isPublic = view === 'public';
    let remaining = isPublic ? (options.replayLimit ?? 10_000) : Infinity;
    const stop = () => { stopped = true; wake?.(); stream.destroy(); };
    const age = isPublic ? setTimeout(stop, options.ageMs ?? 30 * 60_000) : undefined;
    const idle = isPublic ? setTimeout(stop, options.idleMs ?? 5 * 60_000) : undefined;
    age?.unref();
    idle?.unref();
    stream.once('close', () => {
        clearTimeout(age);
        clearTimeout(idle);
        stopped = true;
        wake?.();
    });
    const write = async (text: string) => {
        if (stopped) return false;
        if (stream.write(text)) return true;
        await new Promise<void>(resolve => {
            const done = () => { stream.off('drain', done); stream.off('close', done); resolve(); };
            stream.once('drain', done); stream.once('close', done);
        });
        // A slow reader can hold a batch open across a DQ or access change.
        // Revalidate before sending the next event, even within the same batch.
        return !stopped && await options.authorized() && (!options.current || await options.current());
    };
    const pump = async () => {
        let lastWrite = Date.now();
        let checkedAt = 0;
        while (!stopped) {
            // Permissions and the contest switch are rechecked now and then, not on every poll.
            if (Date.now() - checkedAt >= (options.recheckMs ?? 15_000)) {
                if (!await options.authorized()) break;
                if (view.startsWith('team-')) await store.registerTeamView(options.contestKey ?? key, view.slice(5)).catch(() => null);
                checkedAt = Date.now();
            }
            if (stopped) break;
            const events = await store.eventsAfter(key, view, cursor, Math.min(500, remaining));
            if (stopped) break;
            if (options.current && !await options.current()) break;
            for (const event of events) {
                if (stopped) break;
                cursor = event.seq;
                const line = eventLine(event, props, access.identity);
                if (!line) continue;
                if (!await write(`${JSON.stringify({ ...line, token: feedToken(prefix, event.seq) })}\n`)) {
                    stopped = true;
                    break;
                }
                idle?.refresh();
                lastWrite = Date.now();
                if (event.type === 'state' && (event.data as any)?.end_of_updates) { stopped = true; break; }
            }
            // Bound scanned rows too, including rows hidden by role or identity rules.
            remaining -= events.length;
            if (stopped || remaining <= 0) break;
            if (events.length === 500) continue;
            const [domainId, ...rest] = key.split('/');
            const tid = rest.join('/');
            const doc = await store.contest(domainId, tid);
            if (stopped) break;
            if (doc.ended?.[view] && cursor >= await store.lastSeq(key, view) && cursor > 0) break;
            if (Date.now() - lastWrite >= (options.keepaliveMs ?? 60_000)) {
                if (!await write('\n')) break;
                lastWrite = Date.now();
            }
            if (stopped) break;
            await new Promise<void>(resolve => {
                const timer = setTimeout(done, options.pollMs ?? 1000);
                timer.unref?.();
                function done() { clearTimeout(timer); wake = undefined; resolve(); }
                wake = done;
            });
        }
        stream.end();
    };
    // Start after the handler has handed the stream to the HTTP server.
    setImmediate(() => { pump().catch(error => { stream.destroy(error); }); });
    return stream;
}
