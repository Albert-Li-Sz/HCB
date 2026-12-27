import { randomBytes, randomUUID } from 'node:crypto';
import { ContestModel, type Context, DocumentModel, Handler, ObjectId, PERM, PRIV, RecordModel, type Tdoc } from 'hydrooj';
import { canEditContest, checkContestPatch, verifyProblemList } from './contest-schedule';
import { unfreezeAt } from './auto-unfreeze';
import { copyTemplate, copyDigest, newSchedule, requiresSiteTemplate, sameRuleHelp, siteCopyHelp } from './contest-copy';
import { entryOf, type Participation } from './contest-entry';
import { profileOf } from './contest-features';
import { contestHistory, RevisionConflict } from './contest-ops';
import { isPointsRule, supportedRule } from './contest-sites';
import { defaultSettings, type BoardSettings } from './settings';
import { emptyVenue, venueKey } from './workstations';

declare module 'hydrooj' {
    interface Collections {
        'hcb.copy.requests': { _id: string; expires: Date; tid?: string };
    }
}

const schedule = ({ title, rule, beginAt, endAt, docId, pids }: Tdoc) => ({
    title,
    rule,
    beginAt,
    endAt,
    id: String(docId),
    problems: pids.length,
});
const stamp = (doc: Tdoc) => ({
    ...schedule(doc),
    pids: doc.pids,
    allowTeam: doc.allowTeam,
    allowPrint: doc.allowPrint,
    langs: doc.langs,
    duration: doc.duration,
    lockAt: doc.lockAt,
    keepScoreboardHidden: doc.keepScoreboardHidden,
    assign: doc.assign,
    autoHide: doc.autoHide,
    owner: doc.owner,
    maintainer: doc.maintainer,
    profile: profileOf(doc),
    entry: entryOf(doc),
});
const revision = (doc?: { revision?: number } | null) => doc?.revision ?? { $exists: false };

export function applyContestCopy(ctx: Context, loadSettings: (t: Tdoc) => Promise<BoardSettings>) {
    const requests = ctx.db.collection('hcb.copy.requests');
    const sites = ctx.db.collection('hcb.sites');
    const venues = ctx.db.collection('hcb.venues');
    const boards = ctx.db.collection('xcpcio.enhanced.settings');
    const balloons = ctx.db.collection('xcpcio.balloon.settings' as never) as any;
    const docs = ctx.db.collection('document');
    const history = contestHistory(ctx);
    ctx.on('app/started', async () => {
        await requests.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    });

    // Either the Hydro marker or a site record is enough, including while activation is in progress.
    async function hasSites(t: Tdoc) {
        return requiresSiteTemplate(t) || !!await sites.findOne(
            { _id: venueKey(t.domainId, String(t.docId)) }, { projection: { _id: 1 } },
        );
    }

    async function empty(t: Tdoc, rule: string) {
        if (await hasSites(t)) throw new RevisionConflict('目标比赛已启用分区参赛，请在「考点与分区」套用考点模板。');
        if (t.rule !== rule) throw new RevisionConflict(sameRuleHelp);
        if (t.attend || +t.beginAt <= Date.now() || entryOf(t).locked)
            throw new RevisionConflict('目标必须是同域未开赛的空比赛');
        const domainId = t.domainId,
            contestId = String(t.docId);
        const [attended, records, snapshot] = await Promise.all([
            ContestModel.getMultiStatus(domainId, { docId: t.docId, attend: { $gt: 0 } })
                .limit(1)
                .hasNext(),
            RecordModel.getMulti(domainId, { contest: t.docId }).limit(1).hasNext(),
            // Opening the results page pins a temporary export even before anyone enters.
            // Match ResultsStore.list so only saved snapshots block configuration reuse.
            ctx.db
                .collection('xcpcio.results.snapshots')
                .findOne({ domainId, contestId, expiresAt: { $exists: false } }, { projection: { _id: 1 } }),
        ]);
        if (attended || records || snapshot) throw new RevisionConflict('目标已有参赛者、提交或成绩快照，无法覆盖');
    }

    async function previous(t: Tdoc) {
        const _id = venueKey(t.domainId, String(t.docId));
        const [venue, board, balloon] = await Promise.all([
            venues.findOne({ _id }),
            boards.findOne({ _id }),
            balloons.findOne({ _id }),
        ]);
        if (venue?.seats.length || venue?.layout?.length || balloon?.seq)
            throw new RevisionConflict('目标已有机房或发放记录，请选择空比赛');
        return { venue, board, balloon };
    }

    class CopyHandler extends Handler {
        source!: Tdoc;
        domainManager() {
            return this.user.role === 'root' || this.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || this.user.hasPerm(PERM.PERM_EDIT_CONTEST);
        }
        canEdit(t: Tdoc) {
            return this.domainManager() || canEditContest(this.user, t);
        }
        async prepare() {
            this.response.addHeader('Cache-Control', 'private, no-store');
            this.checkPriv(PRIV.PRIV_USER_PROFILE);
            const tid = String(this.request.params.tid);
            if (!/^[a-f0-9]{24}$/.test(tid)) this.fail(400, '比赛编号无效');
            this.source = await ContestModel.get(this.domain._id, new ObjectId(tid));
            if (!this.user.own(this.source) && !this.domainManager())
                this.fail(403, '仅比赛管理员可复制本场配置');
            if (!supportedRule(this.source.rule)) this.fail(409, '本场赛制不支持复制比赛配置。');
        }
        fail(status: number, message: string): never {
            throw Object.assign(Error(message), { status });
        }
        async onerror(error: Parameters<Handler['onerror']>[0]) {
            const status = (error as { status?: number }).status;
            if (status && [400, 403, 409].includes(status)) {
                this.response.status = status;
                this.response.body = { error: error.message };
                return;
            }
            return super.onerror(error);
        }
        async get() {
            if (await hasSites(this.source)) {
                this.response.body = { source: schedule(this.source), blocked: siteCopyHelp, canCreate: false, targets: [], next: '' };
                return;
            }
            const all = this.domainManager();
            const cursor = this.request.query?.after;
            const after = typeof cursor === 'string' && /^(\d{1,16})-([a-f0-9]{24})$/.exec(cursor);
            if (cursor && (!after || !Number.isFinite(+new Date(Number(after[1]))))) this.fail(400, '无效的目标比赛分页位置');
            const size = 50;
            // Federations often schedule whole series for the same time. Use the contest
            // id to break ties and don't load problem statements or contest descriptions.
            const start = after ? new Date(Number(after[1])) : null;
            const targets = await ContestModel.getMulti(this.domain._id, {
                rule: this.source.rule,
                docId: { $ne: this.source.docId },
                attend: 0,
                beginAt: { $gt: new Date() },
                'hcbEntry.locked': { $ne: true },
                hcbSitesRequired: { $ne: true },
                'xcpcioProfile.kind': { $ne: 'mixed' },
                ...(after && start
                    ? {
                          $and: [
                              { $or: [{ beginAt: { $gt: start } }, { beginAt: start, docId: { $gt: new ObjectId(after[2]) } }] },
                          ],
                      }
                    : {}),
                ...(!all ? { $or: [{ owner: this.user._id }, { maintainer: this.user._id }] } : {}),
            })
                .project<Tdoc>({ docId: 1, title: 1, rule: 1, owner: 1, maintainer: 1, pids: 1, beginAt: 1, endAt: 1 })
                .sort({ beginAt: 1, docId: 1 })
                .limit(size + 1)
                .toArray();
            const last = targets[size - 1];
            const keyOf = (t: Tdoc) => venueKey(this.domain._id, String(t.docId));
            const reserved = new Set(await sites.distinct('_id', { _id: { $in: targets.map(keyOf) } }));
            this.response.body = {
                canCreate: this.source.rule !== 'strictioi' && this.user.hasPerm(PERM.PERM_CREATE_CONTEST),
                source: schedule(this.source),
                targets: targets
                    .slice(0, size)
                    .filter((t) => this.canEdit(t) && !reserved.has(keyOf(t)))
                    .map(schedule),
                next: targets.length > size ? +last.beginAt + '-' + last.docId : '',
            };
        }
        async post() {
            if (await hasSites(this.source)) this.fail(409, siteCopyHelp);
            const input = this.request.body;
            if (!['preview', 'apply'].includes(input.action)) this.fail(400, '请先预览复制范围');
            const source = this.source,
                domain = source.domainId,
                origin = String(source.docId);
            const key = venueKey(domain, origin);
            const points = isPointsRule(source.rule);
            let target: Tdoc | undefined;
            if (input.mode === 'existing') {
                if (typeof input.target !== 'string' || !/^[a-f0-9]{24}$/.test(input.target) || input.target === origin)
                    this.fail(400, '请选择另一场比赛');
                target = await ContestModel.get(domain, new ObjectId(input.target));
                if (!this.canEdit(target)) this.fail(403, '没有目标比赛的编辑权限');
                await empty(target, source.rule);
            } else if (input.mode === 'create') {
                if (source.rule === 'strictioi') this.fail(409, '本场只能套用到同赛制的已有空比赛，不能复制新建。');
                this.checkPerm(PERM.PERM_CREATE_CONTEST);
            } else this.fail(400, '请选择目标比赛');
            let when;
            try {
                when = target ? schedule(target) : newSchedule(input, Date.now());
            } catch (e) {
                this.fail(400, (e as Error).message);
            }
            const pids = input.problems === true ? source.pids : target?.pids || [];
            if (input.problems === true) {
                if (target?.pids.length) this.fail(409, '目标题单已有题目，不能替换');
                if (target?.autoHide) this.fail(409, '目标开启了自动隐藏题目，请先在 Hydro 核对题单和定时操作');
                try {
                    await verifyProblemList(this.user, domain, pids);
                } catch (e) {
                    this.fail(400, (e as Error).message);
                }
            }
            const [settings, venue, delivery, old] = await Promise.all([
                points ? defaultSettings : loadSettings(source),
                points ? null : venues.findOne({ _id: key }),
                points ? null : balloons.findOne({ _id: key }),
                target ? previous(target) : null,
            ]);
            let template;
            try {
                template = copyTemplate(source, settings, venue || emptyVenue(domain, origin), delivery?.settings || {}, {
                    rule: source.rule,
                    allowTeam: target?.allowTeam,
                    ...when,
                    pids,
                });
            } catch (e) {
                this.fail(400, (e as Error).message);
            }
            const preview = {
                ...template.summary,
                ...when,
                existing: !!target,
                visible: !target && input.visible === true,
                replacesRules: !points && !!old?.board,
                problems: pids.length,
                reused: input.problems === true,
            };
            const uid = this.user._id;
            const version = copyDigest([
                domain,
                origin,
                uid,
                template,
                pids,
                preview,
                target && stamp(target),
                revision(old?.venue),
                revision(old?.board),
                revision(old?.balloon),
            ]);
            if (input.action === 'preview') {
                this.response.body = { preview, version };
                return;
            }
            if (version !== input.version) this.fail(409, '源配置、时间或目标比赛已经变化，请重新预览');
            const request = copyDigest([domain, uid, version]);
            const existing = await requests.findOne({ _id: request });
            if (existing?.tid) {
                this.response.body = { ok: true, id: existing.tid, title: when.title };
                return;
            }
            const expires = new Date(Date.now() + 600_000);
            try {
                await requests.insertOne({ _id: request, expires });
            } catch (e) {
                if ((e as { code?: number }).code === 11000) this.fail(409, '这次复制正在进行，请勿重复操作');
                throw e;
            }

            // Standalone Hydro installations may not support transactions. Use versioned writes and
            // compensate in reverse order, only for revisions that still belong to this request.
            const undo: (() => Promise<unknown>)[] = [];
            let discardDraft: (() => Promise<void>) | undefined;
            let destination: Tdoc;
            try {
                if (!target) {
                    const draft = 'HCB-待开放-' + randomUUID().slice(0, 12);
                    const tid = await ContestModel.add(domain, when.title, '', uid, source.rule, when.beginAt, when.endAt, [], false, {
                        assign: [draft],
                    });
                    destination = await ContestModel.get(domain, tid);
                    // An organizer can start editing a restricted draft while the hooks below run.
                    // Only delete our unchanged temporary document, never a newer revision.
                    const original = { ...destination };
                    discardDraft = async () => {
                        const removed = await docs.deleteOne({
                            domainId: domain,
                            docType: DocumentModel.TYPE_CONTEST,
                            docId: tid,
                            attend: 0,
                            assign: [draft],
                            $expr: { $eq: ['$$ROOT', { $literal: original }] },
                        });
                        if (!removed.deletedCount) throw Error('新建的比赛已经被修改');
                        await Promise.all([
                            ctx.parallel('contest/del', domain, tid),
                            DocumentModel.deleteMultiStatus(domain, DocumentModel.TYPE_CONTEST, { docId: tid }),
                        ]);
                    };
                } else destination = target;
                const tid = String(destination.docId);
                const _id = venueKey(domain, tid);
                const before = old || (await previous(destination));
                const now = new Date();
                const write = async (coll: any, prev: any, next: object) => {
                    const serial = (prev?.revision || 0) + 1;
                    const data = { ...next, _id, revision: serial, updatedBy: uid, updatedAt: now };
                    if (!prev) await coll.insertOne(data);
                    else {
                        const changed = await coll.replaceOne({ _id, revision: revision(prev) }, data);
                        if (!changed.matchedCount) this.fail(409, '目标比赛配置已变化，请重新预览');
                    }
                    undo.push(async () => {
                        const check = { _id, revision: serial, updatedAt: now };
                        const result = prev ? await coll.replaceOne(check, prev) : await coll.deleteOne(check);
                        if (!(result.matchedCount || result.deletedCount)) throw Error('配置已变化');
                    });
                };
                const { config, layout, board, balloon } = template;
                const edits = {
                    ...config,
                    pids,
                    ...(preview.visible ? { assign: [] } : !target ? { hcbDraft: destination.assign?.[0] } : {}),
                    xcpcioProfile: { ...config.xcpcioProfile, revision: (profileOf(destination)?.revision || 0) + 1 },
                    hcbEntry: { ...config.hcbEntry, revision: entryOf(destination).revision + 1 },
                };
                const patch = edits as Partial<Tdoc>;
                // Follow Hydro's edit lifecycle but keep the final write conditional on the preview.
                await checkContestPatch(ctx, destination, patch);
                if (!points) {
                    const freeze = unfreezeAt(
                        { ...destination, lockAt: config.lockAt ?? undefined, unlocked: false },
                        board.autoUnfreezeMinutes,
                    );
                    await write(boards, before.board, { settings: board, unlockCheckAt: freeze });
                    await write(venues, before.venue, { ...(before.venue || emptyVenue(domain, tid)), layout });
                    const token = () => randomBytes(24).toString('base64url');
                    await write(balloons, before.balloon, {
                        ...(before.balloon || { token: token(), tokenAt: now, seed: token(), seq: 0 }),
                        settings: balloon,
                    });
                }
                await empty(destination, source.rule);
                const current = await ContestModel.get(domain, source.docId);
                if (!this.user.own(current) && !this.domainManager()) this.fail(403, '来源比赛的编辑权限已变化');
                if (current.rule !== source.rule) this.fail(409, '来源赛制已变化，请重新预览');
                if (await hasSites(current)) this.fail(409, siteCopyHelp);
                const applied = await docs.findOneAndUpdate(
                    {
                        domainId: domain,
                        docType: DocumentModel.TYPE_CONTEST,
                        docId: destination.docId,
                        attend: 0,
                        rule: source.rule,
                        hcbSitesRequired: { $ne: true },
                        'xcpcioProfile.kind': { $ne: 'mixed' },
                        beginAt: destination.beginAt,
                        endAt: destination.endAt,
                        pids: destination.pids,
                        $and: [{ beginAt: { $gt: new Date() } }],
                        'hcbEntry.locked': { $ne: true },
                        'hcbEntry.revision': revision((destination as Tdoc & { hcbEntry?: Participation }).hcbEntry),
                        'xcpcioProfile.revision': revision(profileOf(destination)),
                        ...Object.fromEntries(
                            [
                                'title',
                                'owner',
                                'maintainer',
                                'autoHide',
                                'allowTeam',
                                'langs',
                                'allowPrint',
                                'duration',
                                'lockAt',
                                'unlocked',
                                'keepScoreboardHidden',
                                'assign',
                            ].map((k) => [k, destination[k as keyof Tdoc] ?? null]),
                        ),
                    },
                    { $set: patch } as never,
                    { returnDocument: 'after' },
                );
                if (!applied) this.fail(409, '目标比赛已变化，复制已取消');
                destination = applied as Tdoc;
                undo.length = 0;
            } catch (e) {
                let restored = true;
                for (const reverse of undo.reverse())
                    try {
                        await reverse();
                    } catch {
                        restored = false;
                    }
                if (restored && discardDraft) {
                    try {
                        await discardDraft();
                    } catch {
                        restored = false;
                    }
                }
                if (!restored) this.fail(409, '目标又有更新，部分变更未撤回，请核对目标配置');
                await requests.deleteOne({ _id: request });
                if ((e as { code?: number }).code === 11000) this.fail(409, '目标配置已变化，请重新预览');
                throw e;
            }
            const id = String(destination.docId);
            await requests
                .updateOne({ _id: request }, { $set: { tid: id } })
                .catch(() => ctx.logger('hcb').warn('复制回执未保存'));
            await ctx
                .parallel('contest/edit', destination)
                .catch(() => ctx.logger('hcb').warn('比赛已复制，保存后通知未完成 %s/%s', domain, id));
            ctx.broadcast('xcpcio/features', venueKey(domain, id));
            ctx.broadcast('xcpcio/ccs-touch', venueKey(domain, id));
            ctx.broadcast('hcb/seats-changed', venueKey(domain, id));
            await history.write(destination, uid, '复制比赛', '套用同域比赛配置', {}, { source: origin });
            this.response.body = { ok: true, id, title: when.title };
        }
    }
    ctx.Route('hcb_copy', '/contest/:tid/control/copy', CopyHandler);
}
