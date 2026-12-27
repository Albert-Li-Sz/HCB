import { ContestModel, type Context, Handler, ObjectId, PRIV, ForbiddenError, ValidationError } from 'hydrooj';
import { managesContest } from './contest-manager';
import { auditDetail, auditFilter, auditScopes, type AuditDetail, type AuditResult } from './operation-audit';
import { supportedRule } from './contest-sites';
import { desktopId } from './desktop-access';
import { deskGrant } from './workstations';
import type { BundleAccess } from './contest-bundle';

// Attach the server-authorized scope to the request only. Never include the
// preview id, the query string, archive contents or operator-entered text.
const bundleScopes = new WeakMap<object, string>();
export function auditBundleScope(handler: object, access: BundleAccess) {
    const names = [access.code && '提交代码', access.dq && 'DQ 原因', access.recordings && '录像索引'].filter(Boolean);
    bundleScopes.set(handler, names.length ? names.join('、') : '仅成绩与榜单文件');
}

interface AuditEntry extends AuditDetail {
    _id: ObjectId;
    domain: string;
    tid: string;
    at: Date;
    uid: number;
    device: string;
    outcome: AuditResult;
    status: number;
}
declare module 'hydrooj' {
    interface Collections {
        'hcb.audit': AuditEntry;
    }
}

export async function appendAudit(ctx: Context, row: Omit<AuditEntry, '_id' | 'at'>) {
    try {
        await ctx.db.collection('hcb.audit').insertOne({ ...row, _id: new ObjectId(), at: new Date() });
    } catch {
        ctx.logger('hcb').error('操作审计未能写入 %s/%s %s', row.domain, row.tid, row.scope);
    }
}

const earlyFailures = new WeakSet<object>();
export async function auditDeskDenial(
    ctx: Context,
    h: Pick<Handler, 'request'>,
    domain: string,
    tid: string,
    path: string,
    uid: number,
    grant: string,
) {
    earlyFailures.add(h);
    const detail = auditDetail(path, h.request.method.toUpperCase(), h.request.body || {});
    if (detail)
        await appendAudit(ctx, {
            ...detail,
            domain,
            tid,
            uid,
            device: 'Desktop ' + desktopId(grant).slice(0, 12),
            status: 403,
            outcome: 'denied',
        });
}

export function applyAudit(ctx: Context) {
    const records = ctx.db.collection('hcb.audit');
    ctx.on('app/started', async () => {
        await records.createIndex({ domain: 1, tid: 1, _id: -1 });
        await records.createIndex({ domain: 1, tid: 1, scope: 1, _id: -1 });
    });
    ctx.on('domain/delete', async (domain) => {
        await records.deleteMany({ domain });
    });
    ctx.on('contest/del', async (domain, tid) => {
        await records.deleteMany({ domain, tid: String(tid) });
    });
    async function collect(h: Handler, failure?: Error) {
        // Audit failures must not turn an already committed operation into a retry.
        try {
            if (earlyFailures.has(h) || !h.user?._id || !h.domain?._id || !h.request?.path) return;
            const route = /^\/(?:d\/[^/]+\/)?contest\/([0-9a-f]{24})\/([^?]+)$/.exec(h.request.path);
            if (!route) return;
            const [, tid, path] = route;
            const detail = auditDetail(
                path,
                h.request.method.toUpperCase(),
                h.request.body || {},
                h.response?.body as Record<string, unknown>,
            );
            if (!detail) return;
            const desk = deskGrant(h);
            const device = desk
                ? 'Desktop ' + desktopId(desk.grant).slice(0, 12)
                : 'Web ' +
                  desktopId(
                      [
                          h.domain._id,
                          h.user._id,
                          (h.session as { _id?: string } | undefined)?._id || h.request.ip,
                          h.request.headers['user-agent'],
                      ].join('/'),
                  ).slice(0, 12);
            const error = failure as { code?: number; status?: number } | undefined;
            const code = Number(failure ? error?.status || error?.code || 500 : h.response.status || 200);
            const status = Number.isInteger(code) && code >= 100 && code < 600 ? code : 500;
            const outcome = [401, 403].includes(status) ? 'denied' : failure || status >= 400 ? 'failed' : 'ok';
            if (path === 'results/export/bundle' && outcome === 'ok') detail.target = bundleScopes.get(h);
            const row = { ...detail, domain: h.domain._id, tid, uid: h.user._id, device, outcome, status } as const;
            await appendAudit(ctx, row);
            if (path === 'control/copy' && outcome === 'ok' && row.target && row.target !== tid)
                await appendAudit(ctx, { ...row, tid: row.target, action: '从其他比赛复制配置', target: tid });
        } catch {
            ctx.logger('hcb').warn('未能记录操作审计');
        }
    }
    ctx.on('handler/finish', async (h: Handler) => {
        await collect(h);
    });
    ctx.on('handler/error', async (h, error) => {
        if ('response' in h) await collect(h as Handler, error);
    });
    class AuditHandler extends Handler {
        notUsage = true;
        async get() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const domain = this.domain._id,
                tid = String(this.request.params.tid);
            if (!/^[a-f0-9]{24}$/.test(tid)) throw new ValidationError('tid');
            const t = await ContestModel.get(domain, new ObjectId(tid));
            if (!t || !supportedRule(t.rule) || !managesContest(this.user, t))
                throw new ForbiddenError('仅本场比赛管理员可以查阅操作审计');
            const query = this.request.query;
            const before = query.before;
            if (before && (typeof before !== 'string' || !/^[a-f0-9]{24}$/.test(before))) throw new ValidationError('before');
            let filter;
            try {
                filter = auditFilter(query);
            } catch (e) {
                throw new ValidationError('filter', (e as Error).message);
            }
            const list = await records
                .find({ domain, tid, ...filter, ...(before ? { _id: { $lt: new ObjectId(String(before)) } } : {}) })
                .sort({ _id: -1 })
                .limit(51)
                .toArray();
            const entries = list.slice(0, 50).map(({ _id, at, uid, device, scope, action, target, status, outcome }) => ({
                id: String(_id),
                at,
                uid,
                device,
                scope,
                action,
                target,
                status,
                outcome,
            }));
            this.response.body = { entries, scopes: auditScopes, next: list.length > 50 ? entries[49].id : '' };
        }
    }
    ctx.Route('hcb_audit', '/contest/:tid/control/audit', AuditHandler);
}
