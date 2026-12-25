import { pipeline, Readable, Transform } from 'node:stream';
import type { Handler } from 'hydrooj';
import { ReactionError } from './reactions';
import { readRange } from './recording';
import { deskGrant } from './workstations';

// The route has already checked the workstation. A slow object store or
// paused client can keep the same Range request alive across a shift change.
export function mediaBody(handler: object, source: Readable, started: number) {
    const grant = deskGrant(handler);
    if (!grant) return source;
    let nextCheck = started + 5000;
    const guarded = new Transform({
        transform(bytes, _encoding, done) {
            if (performance.now() < nextCheck) return done(null, bytes);
            const deny = () => done(new ReactionError('工作站授权已结束', 403));
            void grant.valid().then(allowed => {
                if (!allowed) return deny();
                nextCheck = performance.now() + 5000;
                done(null, bytes);
            }, deny);
        },
    });
    // Pipeline couples cancellation in both directions. The response stream
    // surfaces any error to Hydro without forwarding storage URLs.
    pipeline(source, guarded, () => {});
    return guarded;
}

/** Stream authorized media through Hydro so changing access also takes effect on subsequent Range requests. */
export async function proxyReactionMedia(
    handler: Pick<Handler, 'request' | 'response'>,
    bytes: number,
    signed: () => Promise<string>,
    name?: string,
    mime = 'video/mp4',
) {
    const started = performance.now();
    handler.response.addHeader('Cache-Control', 'private, no-store');
    handler.response.addHeader('Referrer-Policy', 'no-referrer');
    handler.response.addHeader('Accept-Ranges', 'bytes');
    handler.response.addHeader('X-Content-Type-Options', 'nosniff');
    let range;
    try {
        range = readRange(handler.request.headers.range, bytes);
    } catch {
        handler.response.status = 416;
        handler.response.addHeader('Content-Range', `bytes */${bytes}`);
        handler.response.body = '';
        return;
    }
    const response = await fetch(await signed(), {
        redirect: 'error',
        headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
    });
    const expectedRange = range ? `bytes ${range.start}-${range.end}/${bytes}` : null;
    if (!response.body || response.status !== (range ? 206 : 200) || (range && response.headers.get('content-range') !== expectedRange)) {
        await response.body?.cancel();
        throw new ReactionError('成品存储读取失败', response.status === 404 ? 404 : 502);
    }
    handler.response.status = response.status;
    if (expectedRange) handler.response.addHeader('Content-Range', expectedRange);
    handler.response.addHeader('Content-Length', String(range ? range.end - range.start + 1 : bytes));
    handler.response.type = mime;
    if (name) handler.response.disposition = `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
    handler.response.body = mediaBody(handler, Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), started);
}
