import { createHash, randomBytes } from 'node:crypto';
import { Context, ContestModel, Handler, ObjectId, PRIV, UserModel } from 'hydrooj';
import { RecordingStore, type Segment } from '../recording-store';
import { primaryRelay, relayAvailable } from './video-relay';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const valid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function nodePath(node: string) {
    if (node === primaryRelay) return /^relay\/[a-f0-9]{32}(?:\/|$)/;
    if (!/^[a-f0-9]{24}$/.test(node)) throw Error('未知节点');
    return new RegExp('^relay/' + node + '/');
}

async function contest(key: string) {
    const match = /^([^/]+)\/([a-f0-9]{24})$/.exec(key);
    const doc = match && await ContestModel.get(match[1], new ObjectId(match[2]));
    return { key, title: doc?.title || key, ended: !!doc && +doc.endAt <= Date.now() };
}

// Bounded memory even for a long contest. Only a hash per batch is stored in
// the preview. On confirmation re-read each batch and claim the exact files.
export async function relayCleanup(store: RecordingStore, key: string, node: string, approved?: string[]) {
    const scope = { contestKey: key, path: nodePath(node) };
    const hashes: string[] = [];
    let bytes = 0, count = 0, deleted = 0, failed = 0;
    let after = '';
    for (;;) {
        const rows: Segment[] = await store.segments.find({ ...scope, _id: { $gt: after } })
            .project({ _id: 1, path: 1, bytes: 1 }).sort({ _id: 1 }).limit(250).toArray();
        if (!rows.length) break;
        const exact = rows.map(({ _id, path, bytes }) => ({ _id, path, bytes }));
        const digest = hash(JSON.stringify(exact));
        if (approved && approved[hashes.length] !== digest) return { changed: true, deleted, failed };
        hashes.push(digest);
        for (const row of rows) bytes += row.bytes;
        count += rows.length;
        if (approved) {
            if (!(await contest(key)).ended) return { changed: true, deleted, failed };
            const removed = await store.removeSegments({ contestKey: key, $or: exact }, true, true);
            deleted += removed.deleted;
            failed += rows.length - removed.deleted;
        }
        if (rows.length < 250) break;
        after = rows[rows.length - 1]._id;
    }
    return { count, bytes, hashes, deleted, failed, changed: !!approved && hashes.length !== approved.length };
}

export function installRelaySessions(ctx: Context) {
    const grants: any = ctx.db.collection('hcb.relay.sessions' as never);
    const store = new RecordingStore(ctx);
    ctx.on('app/started', async () => {
        await grants.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    });
    class RelaySession extends Handler {
        noCheckPermView = true;
        notUsage = true;
        fail(error: string, status = 403) {
            this.response.status = status;
            this.response.body = { error };
        }
        async post() {
            this.response.addHeader('Cache-Control', 'no-store');
            const raw = this.request.headers['x-hcb-relay-grant'];
            if (this.request.headers.origin || !valid(raw)) return this.fail('请重新登录');
            const _id = hash(raw);
            const session = await grants.findOne({ _id, expires: { $gt: new Date() } });
            if (!session || !relayAvailable(session.node) ||
                !(await UserModel.getById(session.domain, session.uid))?.hasPriv(PRIV.PRIV_EDIT_SYSTEM)) return this.fail('需要系统管理员授权');
            const { action, key, confirmation, cursor } = this.request.body;
            const node = session.node, path = nodePath(node);
            if (action === 'verify' || action === 'logout') {
                if (action === 'logout') await grants.deleteOne({ _id });
                this.response.body = { ok: true };
                return;
            }
            if (action === 'recordings') {
                const groups = await store.segments.aggregate([
                    { $match: { path } },
                    { $group: { _id: '$contestKey', bytes: { $sum: '$bytes' }, count: { $sum: 1 }, last: { $max: '$endAt' } } },
                    { $sort: { last: -1 } },
                ]).toArray();
                const contests = [];
                for (let i = 0; i < groups.length; i += 8) {
                    const batch = groups.slice(i, i + 8).map(async (row: { _id: string; bytes: number; count: number }) =>
                        ({ ...await contest(row._id), bytes: row.bytes, count: row.count }));
                    contests.push(...await Promise.all(batch));
                }
                this.response.body = { contests };
                return;
            }
            if (typeof key !== 'string' || key.length > 200) return this.fail('比赛编号无效', 400);
            if (action === 'files') {
                const rows = await store.segments.find({ path, contestKey: key, _id: { $gt: typeof cursor === 'string' ? cursor : '' } })
                    .project({ _id: 1, startAt: 1, endAt: 1, teamUid: 1, bytes: 1, kind: 1, stream: 1 }).sort({ _id: 1 }).limit(51).toArray();
                this.response.body = { files: rows.slice(0, 50), cursor: rows.length > 50 ? rows[49]._id : '' };
                return;
            }
            const info = await contest(key);
            if (!info.ended) return this.fail('仅可清理已经结束的比赛', 409);
            if (action === 'preview') {
                const { hashes, count, bytes } = await relayCleanup(store, key, node);
                const token = nonce();
                await grants.updateOne({ _id }, { $set: { preview: { key, hashes, token: hash(token), until: Date.now() + 120000 } } });
                this.response.body = { ...info, confirmation: token, count, bytes };
                return;
            }
            if (action !== 'cleanup' || !valid(confirmation)) return this.fail('请先预览清理范围', 400);
            const claim = await grants.updateOne({ _id, 'preview.key': key, 'preview.token': hash(confirmation),
                'preview.until': { $gt: Date.now() } }, { $unset: { preview: '' } });
            if (!claim.matchedCount || session.preview?.token !== hash(confirmation)) return this.fail('预览已过期，请重新预览', 409);
            const { deleted, failed, changed } = await relayCleanup(store, key, node, session.preview.hashes);
            this.response.body = { deleted, failed, changed };
        }
    }
    ctx.Route('hcb_relay_session', '/hcb-relay/session', RelaySession);
    return {
        issue: (grant: string, node: string, uid: number, domain: string) =>
            grants.insertOne({ _id: hash(grant), node, uid, domain, expires: new Date(Date.now() + 15 * 60_000) }),
    };
}
