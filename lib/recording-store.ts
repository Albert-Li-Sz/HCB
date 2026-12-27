import { mediaBody, proxyReactionMedia } from './reaction-media';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Context, Handler } from 'hydrooj';
import { deleteRelayFiles, mediaLink, relayEnabled, relayRequest, sealRecording, type Transfer } from './live/video-relay';
import { missingIntervals, readRange, RecordingError, type StreamName } from './recording';

export interface RecordingOrigin {
    siteId?: string;
    siteVersion?: number;
}
// Old footage belongs to the original, unpartitioned contest. Its absence of
// site metadata must never match a recording made after assigning sites.
export const sameRecordingOrigin = ({ siteId, siteVersion }: RecordingOrigin) => ({
    siteId: siteId ?? { $exists: false }, siteVersion: siteVersion ?? { $exists: false },
});
export interface Segment extends RecordingOrigin {
    _id: string; contestKey: string; teamUid: number; device: string; kind: 'archive' | 'clip' | 'test'; stream: StreamName;
    startAt: number; endAt: number; bytes: number; mime: string; path: string; createdAt: number; testId?: string;
    sourceKind?: string; quality?: unknown;
}
export interface Clip extends RecordingOrigin {
    _id: string; contestKey: string; teamUid: number; rid: string; pid: number; status: number; firstSolve: boolean; priority: number;
    state: 'requested' | 'uploading' | 'ready' | 'partial' | 'missing'; windowStart: number; windowEnd: number;
    submittedAt: number; judgedAt: number; device: string | null; requestedAt: number; readyAt?: number; refreshToken?: string;
    streams: Partial<Record<StreamName, { segments: string[]; missing: { from: number; to: number }[] }>>; reason?: string;
}
export async function serveRecordingMedia(ctx: Context, handler: Handler, item: Pick<Segment, 'path' | 'bytes' | 'mime'>, downloadName?: string) {
    const started = performance.now();
    if (item.path.startsWith('relay/')) {
        return proxyReactionMedia(handler, item.bytes, async () => mediaLink(item, !!downloadName), downloadName, item.mime);
    }
    const service = ctx.storage;
    const info = await service.status();
    if (!('dir' in info) || typeof info.dir !== 'string') {
        return proxyReactionMedia(handler, item.bytes, () => service.signDownloadLink(item.path, downloadName || '', false, 'user'), downloadName, item.mime);
    }
    const root = resolve(info.dir);
    handler.response.addHeader('Cache-Control', 'private, no-store');
    handler.response.addHeader('Referrer-Policy', 'no-referrer');
    handler.response.addHeader('X-Content-Type-Options', 'nosniff');
    const path = resolve(root, item.path);
    if (!path.startsWith(root + sep)) throw new RecordingError('文件路径无效', 404);
    const file = await stat(path).catch(() => null);
    if (!file?.isFile()) throw new RecordingError('录像文件不存在', 404);
    handler.response.addHeader('Accept-Ranges', 'bytes');
    let range;
    try { range = readRange(handler.request.headers.range, file.size); }
    catch {
        handler.response.status = 416;
        handler.response.addHeader('Content-Range', `bytes */${file.size}`);
        handler.response.body = '';
        return;
    }
    handler.response.type = item.mime;
    if (downloadName) handler.response.disposition = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
    if (range) {
        handler.response.status = 206;
        handler.response.addHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
    }
    handler.response.addHeader('Content-Length', String(range ? range.end - range.start + 1 : file.size));
    handler.response.body = mediaBody(handler, createReadStream(path, range || {}), started);
}

export async function inspectSegment(path: string, claimed: string) {
    const file = await open(path, 'r');
    try {
        const { size } = await file.stat();
        if (!size || size > 20 * 1024 * 1024) throw new RecordingError('录像段必须小于等于 20 MB', 413);
        const header = Buffer.alloc(12);
        await file.read(header, 0, header.length, 0);
        const mime = claimed.split(';')[0].toLowerCase().trim();
        const mp4 = mime === 'video/mp4' && header.toString('ascii', 4, 8) === 'ftyp';
        const webm = mime === 'video/webm' && header.readUInt32BE(0) === 0x1a45dfa3;
        if (!mp4 && !webm) throw new RecordingError('录像必须是独立的 MP4 或 WebM 文件', 415);
        return { bytes: size, mime, extension: mp4 ? 'mp4' : 'webm' };
    } finally { await file.close(); }
}
export const segmentId = (s: RecordingOrigin & Pick<Segment, 'contestKey' | 'device' | 'teamUid' | 'kind' | 'stream' | 'startAt' | 'testId' | 'sourceKind'>) =>
    createHash('sha256').update(JSON.stringify([s.contestKey, s.teamUid, s.device, s.kind, s.stream, s.startAt, s.testId || '', s.sourceKind || '',
        ...(s.siteId ? [s.siteId, s.siteVersion] : [])])).digest('hex');

interface Reservation { key: string; ticket: string; bytes: number }
interface Owner { scope: string; pid: number; started: string }
interface HeldCapacity { bytes: number; owner: Owner | null }

async function processStart(pid: number) {
    const status = await readFile(`/proc/${pid}/stat`, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
        throw error;
    });
    // The process name can contain whitespace and parentheses. Field 22 is its start time.
    return status ? status.slice(status.lastIndexOf(') ') + 2).split(' ')[19] : null;
}
const currentOwner: Promise<Owner | null> = process.platform === 'linux' ? Promise.all([
    readFile('/proc/sys/kernel/random/boot_id', 'utf8'), readlink('/proc/self/ns/pid'), processStart(process.pid),
]).then(([boot, namespace, started]) => started ? { scope: `${boot.trim()}/${namespace}`, pid: process.pid, started } : null).catch(() => null) : Promise.resolve(null);

export function relayFreeBytes(status: unknown) {
    const { free, reserve } = (status || {}) as { free?: number; reserve?: number };
    return typeof free === 'number' && typeof reserve === 'number' && Number.isFinite(free)
        && Number.isFinite(reserve) && free >= 0 && reserve >= 0 ? Math.max(0, free - reserve) : null;
}
export async function recordingFreeBytes(_ctx: Context, node?: string): Promise<number | null> {
    if (!relayEnabled()) return null;
    const status = await relayRequest<{ free: number; reserve: number }>('status', {}, 2000, node).catch(() => null);
    return relayFreeBytes(status);
}

export class RecordingStore {
    readonly segments;
    readonly clips;
    readonly gaps;
    readonly tests;
    readonly counters;
    readonly videos;
    private readonly allocations;
    private readonly pendingReleases = new Map<string, Reservation>();
    constructor(private ctx: Context) {
        const coll = (name: string): any => ctx.db.collection(name as never);
        this.segments = coll('xcpcio.recording.segments');
        this.clips = coll('xcpcio.recording.clips');
        this.gaps = coll('xcpcio.recording.gaps');
        this.tests = coll('xcpcio.recording.tests');
        this.counters = coll('xcpcio.recording.test-seconds');
        this.videos = coll('xcpcio.reactions.videos');
        this.allocations = coll('xcpcio.recording.allocations');
    }
    async ensureIndexes() {
        await Promise.all([
            this.segments.createIndex({ contestKey: 1, teamUid: 1, kind: 1, startAt: 1 }), this.segments.createIndex({ contestKey: 1, kind: 1, createdAt: -1 }),
            this.segments.createIndex({ testId: 1 }), this.segments.createIndex({ path: 1 }), this.segments.createIndex({ contestKey: 1, _id: 1 }),
            this.clips.createIndex({ refreshToken: 1 }, { sparse: true }), this.clips.createIndex({ contestKey: 1, state: 1, priority: 1 }), this.clips.createIndex({ contestKey: 1, teamUid: 1, windowEnd: 1 }),
            this.clips.createIndex({ state: 1, windowEnd: 1 }), this.clips.createIndex({ contestKey: 1, pid: 1, firstSolve: 1 }),
            this.gaps.createIndex({ contestKey: 1, teamUid: 1, from: 1 }), this.tests.createIndex({ contestKey: 1, startedAt: -1 }),
            this.tests.createIndex({ contestKey: 1, relayId: 1, kind: 1, startedAt: -1 }, { partialFilterExpression: { relayId: { $exists: true } } }),
            this.tests.createIndex({ contestKey: 1, targets: 1 }, { unique: true, partialFilterExpression: { endedAt: null, targets: { $type: 'array' } } }),
            this.counters.createIndex({ testId: 1, at: 1 }), this.tests.createIndex({ endedAt: 1, deadline: 1 }), this.tests.createIndex({ cleanupPending: 1 }),
            this.allocations.createIndex({ held: 1 }, { partialFilterExpression: { held: { $gt: 0 } } }),
        ]);
    }
    freeBytes(node?: string) { return recordingFreeBytes(this.ctx, node); }
    // Read the revision before measuring capacity. A concurrent reservation or release invalidates
    // the measurement. A released writer has already registered its segment in Mongo.
    private async reserve(key: string, bytes: number, available: () => Promise<number>, full: RecordingError) {
        const ticket = randomUUID();
        const entry = 'tickets.' + ticket;
        const reservation = { key, ticket, bytes };
        const owner = await currentOwner;
        for (let attempt = 0; attempt < 32; attempt++) {
            const snapshot = await this.allocations.findOne({ _id: key }, { projection: { held: 1, revision: 1 }, readPreference: 'primary' });
            const revision = snapshot?.revision ?? 0;
            const held = snapshot?.held ?? 0;
            if (held + bytes > await available()) {
                // An in-flight segment may already be visible in measured usage. Retry after settlement.
                if (held) throw new RecordingError('录像存储繁忙，请稍后重试', 503);
                throw full;
            }
            const update = { $inc: { held: bytes, revision: 1 }, $set: { [entry]: { bytes, owner } } };
            try {
                const saved = await this.allocations.updateOne({ _id: key, revision }, update, { upsert: !snapshot });
                if (saved.matchedCount || saved.upsertedCount) return reservation;
            } catch (err) {
                if (!snapshot && (err as { code?: number }).code === 11000) continue;
                // The write can have succeeded even when its acknowledgement was lost.
                this.pendingReleases.set(ticket, reservation);
                throw err;
            }
        }
        throw new RecordingError('录像存储繁忙，请稍后重试', 503);
    }
    private async release({ key, ticket, bytes }: Reservation) {
        const entry = 'tickets.' + ticket;
        await this.allocations.updateOne({ _id: key, [entry + '.bytes']: bytes }, {
            $inc: { held: -bytes, revision: 1 }, $unset: { [entry]: '' },
        });
    }
    async recoverAllocations() {
        for (const reservation of this.pendingReleases.values()) {
            await this.release(reservation);
            this.pendingReleases.delete(reservation.ticket);
        }
        const self = await currentOwner;
        if (!self) return;
        // Release only after confirming the writer has exited in our own PID namespace.
        // A timeout alone could let a slow writer continue after giving its capacity away.
        const writers = new Map<number, string | null>();
        const held = this.allocations.find({ held: { $gt: 0 } }, { projection: { tickets: 1 }, readPreference: 'primary' });
        for await (const row of held) {
            for (const [ticket, { bytes, owner }] of Object.entries(row.tickets as Record<string, HeldCapacity>)) {
                if (!owner || owner.scope !== self.scope) continue;
                if (!writers.has(owner.pid)) writers.set(owner.pid, await processStart(owner.pid));
                if (writers.get(owner.pid) !== owner.started) await this.release({ key: row._id, ticket, bytes });
            }
        }
    }
    async save(segment: Omit<Segment, '_id' | 'path' | 'createdAt'>, file: Transfer, teamLimit?: number) {
        if (!file?.ticket) throw new RecordingError('录像须通过 HCB Relay 上传', 409);
        const _id = segmentId(segment);
        const savedSegment = async () => {
            const previous = await this.segments.findOne({ _id }, { readPreference: 'primary' });
            if (previous?.deleting) throw new RecordingError('录像正在清理，请稍后重试', 409);
            return previous ? { doc: previous as Segment, created: false } : null;
        };
        const previous = await savedSegment();
        if (previous) return previous;
        const path = `relay/${file.id}`;
        const doc: Segment = { _id, ...segment, path, createdAt: Date.now() };
        const reservations: Reservation[] = [];
        try {
            if (segment.kind !== 'test') {
                if (teamLimit === undefined || !Number.isSafeInteger(teamLimit) || teamLimit <= 0) throw new RecordingError('缺少队伍存储配额', 500);
                const filter = { contestKey: segment.contestKey, teamUid: segment.teamUid, kind: { $in: ['clip', 'archive'] } };
                reservations.push(await this.reserve('team/' + segment.contestKey + '/' + segment.teamUid, segment.bytes, async () => {
                    const [used] = await this.segments.aggregate([{ $match: filter }, { $group: { _id: null, bytes: { $sum: '$bytes' } } }], { readPreference: 'primary' }).toArray();
                    return teamLimit - (used?.bytes ?? 0);
                }, new RecordingError('本队录像已超过本场录制设置预计用量的 3 倍', 413)));
            }
            const existing = await savedSegment();
            if (existing) return existing;
            doc.path = await sealRecording(file);
            try { await this.segments.insertOne(doc); }
            catch (e) {
                if ((e as { code?: number }).code !== 11000) throw e; // An ambiguous DB outcome is reconciled by the orphan audit.
                const winner = await savedSegment();
                if (winner?.doc.path !== doc.path) await this.deleteFiles(doc.path);
                if (!winner) throw new RecordingError('录像正在清理，请稍后重试', 409);
                return winner;
            }
            return { doc, created: true };
        } catch (error) {
            if (error instanceof RecordingError && [413, 503, 507].includes(error.status)) {
                const existing = await savedSegment();
                if (existing) return existing;
            }
            throw error;
        } finally {
            await Promise.all(reservations.map(reservation => this.release(reservation).catch((error) => {
                this.pendingReleases.set(reservation.ticket, reservation);
                console.warn('[xcpcio recording] 录像存储预留清理将重试', error);
            })));
        }
    }
    async finishClip(clip: Clip, reason: string) {
        const docs: Segment[] = await this.segments.find({ contestKey: clip.contestKey, kind: 'clip', teamUid: clip.teamUid, ...sameRecordingOrigin(clip), deleting: { $ne: true },
            startAt: { $lt: clip.windowEnd }, endAt: { $gt: clip.windowStart } }).sort({ startAt: 1 }).toArray();
        const streams: Clip['streams'] = {};
        let complete = true, any = false;
        for (const key of Object.keys(clip.streams) as StreamName[]) {
            const found = docs.filter((s) => s.stream === key);
            const missing = missingIntervals(clip.windowStart, clip.windowEnd, found);
            streams[key] = { segments: found.map((s) => s._id), missing };
            if (!found.length || missing.length) complete = false;
            if (found.length) any = true;
        }
        const state = complete && any ? 'ready' : any ? 'partial' : 'missing';
        await this.clips.updateOne({
            _id: clip._id,
            refreshToken: clip.refreshToken || { $exists: false },
            ...(!clip.refreshToken ? { state: { $in: ['requested', 'uploading', 'missing'] } } : {}),
        }, { $set: { state, streams, readyAt: Date.now(), reason: complete ? null : reason }, $unset: { refreshToken: '' } });
    }
    async deleteFiles(paths: string | string[]) {
        const list = Array.isArray(paths) ? paths : [paths];
        const remote = list.filter(p => p.startsWith('relay/'));
        if (remote.length) {
            await deleteRelayFiles(remote);
            paths = list.filter(p => !p.startsWith('relay/'));
            if (!paths.length) return;
        }
        const result = await this.ctx.storage.del(paths);
        // A successful HTTP response can still contain individual S3 failures.
        if (result && 'Errors' in result && result.Errors?.length) throw new RecordingError('部分录像文件删除失败，请重试', 503);
    }
    async removeSegments(filter: Record<string, unknown>, refresh = true, continueOnFailure = false) {
        let batch: Segment[] = [];
        let deleted = 0, bytes = 0, failed = 0;
        const remove = async (candidates: Segment[]) => {
            const token = randomUUID();
            // Only claim the exact objects we read. A re-upload can reuse an id but never its path.
            const exact = candidates.map(({ _id, contestKey, path, bytes }) => ({ _id, contestKey, path, bytes }));
            const ids = candidates.map(row => row._id);
            const claim = { _id: { $in: ids }, deleteToken: token };
            await this.segments.updateMany({
                $and: [{ $or: exact }, { $or: [{ deleteStarted: { $exists: false } }, { deleteStarted: { $lt: Date.now() - 300_000 } }] }],
            }, { $set: { deleting: true, deleteToken: token, deleteStarted: Date.now() } });
            const rows: Segment[] = await this.segments.find(claim).toArray();
            if (!rows.length) return;
            const paths = rows.map((row) => row.path);
            try {
                await this.deleteFiles(paths);
            } catch (error) {
                // Keep uncertain files out of clips and allow the next cleanup to retry the same paths.
                await this.segments.updateMany(claim, { $unset: { deleteToken: '', deleteStarted: '' } });
                if (!continueOnFailure) throw error;
                failed += rows.length;
                return;
            }
            const clipSegments = refresh ? rows.filter((row) => row.kind === 'clip') : [];
            if (clipSegments.length) {
                const ids = clipSegments.map((s) => s._id);
                await this.clips.updateMany({ contestKey: { $in: [...new Set(clipSegments.map((s) => s.contestKey))] },
                    $or: [{ 'streams.screen.segments': { $in: ids } }, { 'streams.webcam.segments': { $in: ids } }] }, { $set: { refreshToken: token } });
            }
            // A competing upload may recreate a previously deleted segment ID with a new object path.
            const removed = await this.segments.deleteMany({ ...claim, path: { $in: paths } });
            if (removed.deletedCount !== rows.length) throw new RecordingError('清理期间文件已改变，请重新预览', 409);
            deleted += rows.length;
            bytes += rows.reduce((sum, row) => sum + row.bytes, 0);
            if (clipSegments.length) for await (const clip of this.clips.find({ refreshToken: token })) await this.finishClip(clip, 'deleted');
        };
        for await (const row of this.segments.find(filter) as AsyncIterable<Segment>) {
            batch.push(row);
            if (batch.length === 100) { await remove(batch); batch = []; }
        }
        if (batch.length) await remove(batch);
        return { deleted, bytes, failed };
    }
    async deleteContest(contestKey: string | RegExp) {
        await this.removeSegments({ contestKey }, false);
        for (const coll of [this.clips, this.gaps, this.tests, this.counters]) await coll.deleteMany({ contestKey });
    }
    /** Reports unreferenced objects, skipping fresh uploads that may still be waiting for Mongo. */
    async auditOrphans() {
        const storage = this.ctx.storage;
        const cutoff = Date.now() - 86400000;
        const assets = this.ctx.db.collection('xcpcio.reactions.assets');
        const prefixes = ['xcpcio/recordings/', 'xcpcio/reactions/'];
        const visit = async (path: string, time: number) => {
            if (time >= cutoff) return;
            const collections = path.startsWith(prefixes[0]) ? [this.segments] : [this.videos, assets];
            for (const collection of collections) if (await collection.findOne({ path }, { projection: { _id: 1 } })) return;
            console.warn('[xcpcio recording] 未登记的媒体文件', path);
        };
        const info = await storage.status();
        if ('dir' in info && typeof info.dir === 'string') {
            const root = info.dir;
            async function walk(prefix: string) {
                for (const entry of await readdir(resolve(root, prefix), { withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; })) {
                    const key = prefix + entry.name;
                    if (entry.isDirectory()) await walk(key + '/');
                    else if (entry.isFile()) await visit(key, (await stat(resolve(root, key))).mtimeMs);
                }
            }
            for (const prefix of prefixes) await walk(prefix);
        } else if ('bucket' in storage && storage.client) {
            // Resolve the SDK bundled with Hydro's S3 provider, including under pnpm's isolated layout.
            const { createRequire } = await import('node:module');
            const { ListObjectsV2Command } = createRequire(require.resolve('hydrooj/package.json'))('@aws-sdk/client-s3');
            for (const prefix of prefixes) {
                let token: string | undefined;
                do {
                    const page: any = await storage.client.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: prefix, ContinuationToken: token }));
                    for (const item of page.Contents || []) if (item.Key && item.LastModified) await visit(item.Key, item.LastModified.getTime());
                    token = page.NextContinuationToken;
                } while (token);
            }
        }
    }
}
