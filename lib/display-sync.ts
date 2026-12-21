import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { Context, Handler } from 'hydrooj';
import { Admission, admissionSource, type Release } from './admission';

declare module 'hydrooj' {
    interface EventMap {
        'xcpcio/display': (origin: string, topic: string) => unknown;
    }
}

export const playbackTopic = (key: string, id: string) => key + '/playback/' + id;
export const deviceTopic = (key: string, id: string) => key + '/device/' + id;
export const screenTopics = (key: string, session?: string, device?: string) =>
    [key, ...(session ? [playbackTopic(key, session)] : []), ...(device ? [deviceTopic(key, device)] : [])];

// Emit invalidations only. Each client must still fetch the current snapshot
// through the authorized route, even on reconnect or after missing a revision.
export class DisplayHub {
    private listeners = new Map<string, Set<PassThrough>>();
    constructor(private forward?: (topic: string) => void) {}

    deliver(topic: string) {
        for (const stream of this.listeners.get(topic) || []) {
            if (!stream.writableEnded && !stream.write('!')) stream.destroy();
        }
    }
    publish(topic: string) {
        this.deliver(topic);
        this.forward?.(topic);
    }
    open(topics: string[]) {
        const stream = new PassThrough({ highWaterMark: 128 });
        for (const topic of topics) {
            if (!this.listeners.has(topic)) this.listeners.set(topic, new Set());
            this.listeners.get(topic)!.add(stream);
        }
        const pulse = setInterval(() => {
            if (!stream.writableEnded && !stream.write('.')) stream.destroy();
        }, 12000).unref();
        // Bound the time to recheck permissions even on otherwise idle screens.
        const expiry = setTimeout(() => stream.end(), 90000 + Math.random() * 15000).unref();
        stream.once('close', () => {
            clearInterval(pulse);
            clearTimeout(expiry);
            for (const topic of topics) {
                const set = this.listeners.get(topic);
                set?.delete(stream);
                if (!set?.size) this.listeners.delete(topic);
            }
        });
        stream.write('!');
        return stream;
    }
}

const hubs = new WeakMap<Context, ReturnType<typeof createSync>>();
export function displaySync(ctx: Context) {
    if (!hubs.has(ctx)) hubs.set(ctx, createSync(ctx));
    return hubs.get(ctx)!;
}

function createSync(ctx: Context) {
    const origin = randomUUID();
    const admission = new Admission(ctx.db);
    const hub = new DisplayHub(topic => ctx.broadcast('xcpcio/display', origin, topic));
    ctx.on('xcpcio/display', (from, topic) => { if (from !== origin) hub.deliver(topic); });
    async function watch(handler: Handler, key: string, topics: string[]) {
        const res = handler.context.res;
        let stream: PassThrough | undefined, release: Release | null = null;
        let closed = false;
        const close = () => {
            closed = true;
            res.off('close', close);
            stream?.destroy();
            if (stream && !stream.readableEnded && !res.writableEnded && !res.destroyed) res.destroy();
            void release?.();
            release = null;
        };
        res.once('close', close);
        try {
            const source = admissionSource(handler.request.ip);
            release = await admission.hold([['display-peer', 80, source], ['display-contest', 128, key], ['display-global', 512]], close);
            if (closed || res.destroyed || !release) {
                close();
                handler.response.status = 429;
                handler.response.body = { error: '同步连接已满，继续定时刷新' };
                return;
            }
            stream = hub.open(topics);
            stream.once('close', close);
            (handler.context as any).compress = false;
            handler.response.addHeader('Cache-Control', 'private, no-store');
            handler.response.addHeader('X-Accel-Buffering', 'no');
            handler.response.type = 'application/octet-stream';
            handler.response.body = stream;
        } catch (error) { close(); throw error; }
    }
    return { publish: (topic: string) => hub.publish(topic), watch };
}
