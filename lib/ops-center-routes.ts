import { ContestModel, DocumentModel, ForbiddenError, Handler, PERM, PRIV, ValidationError, type Context, type Tdoc } from 'hydrooj';
import { managesContest } from './contest-manager';
import { supportedRule } from './contest-sites';
import { searchPattern } from './manage/users';
import { centerHost } from './ops-center';
import { timeZone } from './time-zone';

const rules = ['acm', 'ioi', 'strictioi'];
const phases = ['running', 'upcoming', 'ended'] as const;
type Phase = typeof phases[number];
const pageSize = 20;
type Listing = Pick<Tdoc, 'title' | 'docId' | 'rule' | 'beginAt' | 'endAt' | 'attend'> & { phase: Phase };
const base = (domain: string) => '/d/' + encodeURIComponent(domain);
const allContests = (u: Handler['user']) =>
    u.role === 'root' || u.hasPerm(PERM.PERM_EDIT_CONTEST) || u.hasPriv(PRIV.PRIV_EDIT_SYSTEM);
const scope = (u: Handler['user']) => ({ rule: { $in: rules },
    ...allContests(u) ? {} : { $or: [{ owner: u._id }, { maintainer: u._id }] } });

/** A title search, count and page must cover exactly the same authorized set.
 * Return only summary fields, with live contests first, nearest starts next. */
async function list(ctx: Context, h: Handler) {
    const domain = h.domain._id;
    const { phase = 'all', q = '', page = '1' } = h.request.query || {};
    if (typeof phase !== 'string' || phase !== 'all' && !phases.some(p => phase === p)
        || typeof page !== 'string' || !/^[1-9][0-9]{0,4}$/.test(page) || typeof q !== 'string' || q.length > 120)
        throw new ValidationError('筛选条件', null, '请检查比赛阶段、关键词和页码');
    const title = searchPattern(q);
    const now = new Date();
    const [result] = await ctx.db.collection('document').aggregate<{
        totals: { _id: Phase; count: number }[]; rows: Listing[];
    }>([
        { $match: { domainId: domain, docType: DocumentModel.TYPE_CONTEST, ...scope(h.user), ...title ? { title } : {} } },
        { $project: { docId: 1, title: 1, rule: 1, beginAt: 1, endAt: 1, attend: 1,
            phase: { $cond: [{ $lte: ['$endAt', now] }, 'ended', { $cond: [{ $gt: ['$beginAt', now] }, 'upcoming', 'running'] }] } } },
        { $facet: {
            totals: [{ $group: { _id: '$phase', count: { $sum: 1 } } }],
            rows: [
                { $match: phase === 'all' ? {} : { phase } },
                { $addFields: { order: { $indexOfArray: [[...phases], '$phase'] },
                    nearest: { $cond: [{ $eq: ['$phase', 'ended'] }, { $subtract: [now, '$endAt'] },
                        { $subtract: [{ $cond: [{ $eq: ['$phase', 'running'] }, '$endAt', '$beginAt'] }, now] }] } } },
                { $sort: { order: 1, nearest: 1, docId: 1 } }, { $skip: (Number(page) - 1) * pageSize }, { $limit: pageSize },
            ],
        } },
    ]).toArray();
    const counts = { all: 0, running: 0, upcoming: 0, ended: 0 };
    for (const total of result.totals) {
        counts.all += total.count;
        counts[total._id] = total.count;
    }
    const plans = await ctx.db.collection('hcb.sites').find({ domain, tid: { $in: result.rows.map(t => String(t.docId)) } },
        { projection: { tid: 1, 'sites.id': 1 } }).toArray();
    const sites = new Map(plans.map(p => [p.tid, p.sites?.length || 0]));
    const rows = result.rows.map(t => {
        const id = String(t.docId), root = base(domain) + '/contest/' + id;
        return { id, title: t.title, rule: t.rule, phase: t.phase, beginAt: +t.beginAt, endAt: +t.endAt, attend: t.attend || 0,
            sites: sites.get(id) || 0, links: { center: root + '/control/center?view=page', control: root + '/control', sites: root + '/sites' } };
    });
    return { checkedAt: +now, counts, page: Number(page), pageSize, rows };
}

export function applyCenterList(ctx: Context, codeBase: string) {
    const path = '/hcb/center';
    abstract class ListBase extends Handler {
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            if (!this.user._id || this.request.headers['x-hcb-desktop']) throw new ForbiddenError('请使用比赛管理员登录网页');
            if (!allContests(this.user) && !this.user.hasPerm(PERM.PERM_CREATE_CONTEST)
                && !await ContestModel.getMulti(this.domain._id, scope(this.user)).limit(1).hasNext())
                throw new ForbiddenError('本域暂无可管理的比赛');
        }
    }
    class CenterListHandler extends ListBase {
        async get() {
            const domain = base(this.domain._id);
            this.response.template = 'hcb_center_list.html';
            this.response.body = { codeBase, base: domain + path, timeZone: timeZone(), systemAdmin: this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM),
                createUrl: this.user.hasPerm(PERM.PERM_CREATE_CONTEST) ? domain + '/contest/create' : null, contestsUrl: domain + '/contest' };
        }
    }
    class CenterListDataHandler extends ListBase {
        notUsage = true;
        async get() {
            await this.limitRate('hcb_center_list', 60, 90, '{{user}}');
            this.response.body = await list(ctx, this);
        }
    }
    class CenterListHostHandler extends ListBase {
        notUsage = true;
        async get() {
            this.checkPriv(PRIV.PRIV_EDIT_SYSTEM);
            await this.limitRate('hcb_center_host', 60, 90, '{{user}}');
            this.response.body = await centerHost(true);
        }
    }
    ctx.Route('hcb_center_list', path, CenterListHandler);
    ctx.Route('hcb_center_list_data', path + '/data', CenterListDataHandler);
    ctx.Route('hcb_center_list_host', path + '/host', CenterListHostHandler);
    ctx.i18n.load('zh', { hcb_center_list: '办赛中心' });
    ctx.i18n.load('en', { hcb_center_list: 'Contest operations' });
    ctx.injectUI('ControlPanel', 'hcb_center_list', {}, PRIV.PRIV_EDIT_SYSTEM);
    ctx.on('handler/after', async h => {
        if (!h.UiContext || h.response.template !== 'contest_main.html' || !h.user?._id || !h.user.hasPriv(PRIV.PRIV_USER_PROFILE)) return;
        const shown: Tdoc[] = h.response.body?.tdocs || [];
        // A public contest listing must not add a database read for every participant.
        if (allContests(h.user) || h.user.hasPerm(PERM.PERM_CREATE_CONTEST)
            || shown.some(t => supportedRule(t.rule) && managesContest(h.user, t))) {
            h.response.addHeader('Cache-Control', 'private, no-store');
            h.UiContext.hcbCenterListUrl = base(h.domain._id) + path;
        }
    });
}
