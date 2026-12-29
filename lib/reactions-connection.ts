import { createHash } from 'node:crypto';
import { hashToken, newPrintToken, tokenMatches } from './print';
import { ReactionError } from './reactions';

export function workerName(value: unknown) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new ReactionError('请填写 1 至 80 字的渲染工作站名称');
    return value.trim();
}

export function workerApiPath(contestReactionsPath: string, id: string) {
    return `${contestReactionsPath}-api/workers/${id}`;
}

/** Prefer the public browser origin for reverse-proxied Hydro. Only use an origin for this site. */
export function workerOrigin(browserOrigin: unknown, configuredUrl: unknown, host: string, protocol: string) {
    function parse(value: unknown) {
        if (typeof value !== 'string') return null;
        try {
            const url = new URL(value);
            return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
        } catch {
            return null;
        }
    }
    const configured = parse(configuredUrl);
    const supplied = parse(browserOrigin);
    if (supplied && supplied.origin === browserOrigin && (supplied.host === host || supplied.origin === configured?.origin))
        return supplied.origin;
    const origin = configured?.origin || parse(`${protocol}://${host}`)?.origin;
    if (!origin) throw new ReactionError('无法确定 Hydro 对外地址');
    return origin;
}

export function issueWorkerCode(origin: string, base: string, id: string) {
    const token = newPrintToken();
    const body = { v: 1, url: origin + workerApiPath(base, id), id, token };
    return { code: 'hydro-reactions:' + Buffer.from(JSON.stringify(body)).toString('base64url'), tokenHash: hashToken(token) };
}

export function workerAuthorized(authorization: unknown, hash: string) {
    if (typeof authorization !== 'string') return false;
    const token = /^Bearer ([A-Za-z0-9_-]{32})$/i.exec(authorization)?.[1];
    return !!token && tokenMatches(token, hash);
}

export const workerLeaseMs = 60_000;

export function claimableVideos(now: number) {
    return {
        $or: [
            { state: { $in: ['waiting', 'stale', 'failed'] as const } },
            { state: 'rendering' as const, leaseAt: { $lt: now - workerLeaseMs } },
        ],
    };
}

export function workerScope(siteId: unknown = '', partition: unknown = '0/1') {
    if (typeof siteId !== 'string' || !/^[\w-]{0,64}$/.test(siteId)) throw new ReactionError('考点编号无效');
    if (typeof partition !== 'string' || !/^\d{1,9}\/[1-9]\d{0,8}$/.test(partition)) throw new ReactionError('渲染分区无效');
    const [index, count] = partition.split('/').map(Number);
    if (index >= count) throw new ReactionError('渲染分区无效');
    return { siteId, index, count };
}

export function workerPage(query: Record<string, unknown>) {
    const { siteId, partition, limit = '8', cursor } = query;
    // Old clients need the whole feed. They do not understand a continuation.
    if (query.limit === undefined && partition === undefined && siteId === undefined && cursor === undefined) return null;
    if (typeof limit !== 'string' || !/^[1-9]\d{0,8}$/.test(limit)) throw new ReactionError('渲染批量无效');
    const match = typeof cursor === 'string' && /^(-?\d{1,16})\.(\d{1,16})\.([a-f0-9]{24})\.([\w-]{1,48})$/.exec(cursor);
    if (cursor !== undefined && (!match || !Number.isSafeInteger(+match[1]) || !Number.isSafeInteger(+match[2])))
        throw new ReactionError('渲染队列游标无效');
    const after = match ? { priority: +match[1], createdAt: +match[2], rid: match[3], layoutId: match[4] } : null;
    return { ...workerScope(siteId, partition), limit: Math.min(32, +limit), after };
}

// Match hydro_worker.partition, including for non-power-of-two worker counts.
export function workerPartition(rid: string, count: number) {
    if (count === 1) return 0;
    const digest = createHash('sha256').update(rid).digest('hex');
    return Number(BigInt('0x' + digest) % BigInt(count));
}

export function workerLeaseHash(value: unknown) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(value))
        throw new ReactionError('缺少有效的任务租约，请更新渲染工作站后重新领取任务', 409);
    return hashToken(value);
}
