import { managesContest } from './contest-manager';
import { ContestModel, type Context, DocumentModel, type Handler, PERM, PRIV, ProblemModel, type Tdoc } from 'hydrooj';
import { copyDigest, newSchedule } from './contest-copy';
import { entryOf, stagedContest } from './contest-entry';
import { readSitePlan } from './site-store';
import { siteCCOptions } from './contest-sites';
import { RevisionConflict } from './contest-ops';

export function canEditContest(user: Handler['user'], t: Tdoc) {
    if ((t as Tdoc & { hcbSitesRequired?: boolean }).hcbSitesRequired) return managesContest(user, t);
    return user.role === 'root' || user.hasPerm(PERM.PERM_EDIT_CONTEST) || !!user.hasPriv?.(PRIV.PRIV_EDIT_SYSTEM)
        || (user.own(t) && user.hasPerm(PERM.PERM_EDIT_CONTEST_SELF));
}

// This also verifies numeric document IDs. A public problem slug that looks like a
// different document's number must not resolve a missing or hidden problem.
export async function verifyProblemList(user: Handler['user'], domain: string, pids: number[]) {
    const docs = await ProblemModel.getList(
        domain,
        pids,
        user.hasPerm(PERM.PERM_VIEW_PROBLEM_HIDDEN) || user._id,
        false,
        ['docId', 'hidden', 'owner', 'maintainer'],
        true,
    );
    if (pids.some((id) => docs[id]?.docId !== id)) throw Error('题单包含不存在或无权使用的同域题目');
}

export function scheduleView(t: Tdoc, user: Handler['user']) {
    const staged = stagedContest(t);
    const locked = !canEditContest(user, t)
        ? '需要 Hydro 比赛编辑权限。'
        : +t.beginAt <= Date.now() || entryOf(t).locked
          ? '比赛已开始或选手已入场。'
          : t.attend
            ? '已有选手报名，请在 Hydro 核对参赛信息后编辑。'
            : t.autoHide
              ? '本场使用自动隐藏题目，请在 Hydro 中一并调整恢复计划。'
              : '';
    const values = {
        title: t.title,
        beginAt: t.beginAt,
        endAt: t.endAt,
        lockAt: t.lockAt || null,
        pids: t.pids,
        duration: t.duration || null,
        staged,
        restricted: !!t.assign?.length,
    };
    const live = +t.beginAt <= Date.now() && Date.now() < +t.endAt && !staged;
    const extensionBlock = !canEditContest(user, t) ? '请联系有本场编辑权限的主办方。'
        : t.autoHide ? '本场会自动恢复题目，请在 Hydro 编辑比赛时一并调整恢复时间。'
            : t.duration ? '本场按个人限时，请在 Hydro 核对每位选手的计时。' : '';
    const before = !staged && +t.beginAt > Date.now();
    const freeze = t.rule === 'acm' && !staged && +t.endAt > Date.now() && canEditContest(user, t) && !t.duration && !t.unlocked;
    return { ...values, locked, entrants: t.attend || 0, freeze, frozen: ContestModel.isLocked(t),
        delay: before && !extensionBlock, extension: live ? { blocked: extensionBlock, entrants: t.attend || 0 } : undefined,
        version: copyDigest([t.domainId, t.docId, values, t.assign, t.owner, t.maintainer, t.unlocked, t.autoHide, entryOf(t)]) };
}

// Match Hydro's ContestModel.edit and DocumentModel.set before the conditional
// write. Hydro 5.1 types $unset as mandatory even though the model passes undefined.
export async function checkContestPatch(ctx: Context, t: Tdoc, fields: Partial<Tdoc>, unset?: { hcbDraft: '' }) {
    await ctx.parallel('contest/before-edit', t, fields);
    ContestModel.RULES[t.rule].check({ ...t, ...fields });
    await ctx.parallel('document/set', t.domainId, DocumentModel.TYPE_CONTEST, t.docId, fields, unset as never);
}

export async function saveSchedule(ctx: Context, user: Handler['user'], t: Tdoc, patch: Record<string, unknown>) {
    if (!canEditContest(user, t)) throw Object.assign(Error('缺少本场比赛编辑权限'), { status: 403 });
    const before = scheduleView(t, user);
    if (patch.version !== before.version) throw new RevisionConflict('赛程或题单已变更，请先刷新核对');
    const actions = ['extendMinutes', 'delayMinutes', 'freezeMinutes'].filter(k => patch[k] !== undefined);
    if (actions.length) {
        if (actions.length !== 1) throw Error('请分别核对每次赛程调整');
        const delay = actions[0] === 'delayMinutes', freeze = actions[0] === 'freezeMinutes';
        const minutes = patch[actions[0]];
        if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes < (freeze ? 0 : 1))
            throw Error(freeze ? '请填写封榜分钟数，取消封榜填 0' : '请用正整数填写分钟数');
        const fields: Partial<Tdoc> = {};
        if (freeze) {
            if (!before.freeze) throw new RevisionConflict('本场不可调整封榜，请核对赛程');
            const lockAt = minutes ? new Date(+t.endAt - minutes * 60000) : null;
            if (lockAt && !(+lockAt > +t.beginAt && +lockAt < +t.endAt)) throw Error('封榜时刻须在比赛起止之间');
            if (+(lockAt || 0) === +(t.lockAt || 0)) throw Error('封榜时间未变化');
            if (before.frozen && (!lockAt || lockAt > t.lockAt!) && patch.confirmExposure !== true)
                throw new RevisionConflict('调整将公开此前封榜的部分成绩，请核对后确认');
            // Hydro stores a cleared freeze as null although Tdoc marks lockAt optional.
            Object.assign(fields, { lockAt });
        } else {
            if (delay && !before.delay) throw new RevisionConflict('只能在开赛前整体顺延普通比赛');
            if (!delay && (!before.extension || before.extension.blocked))
                throw new RevisionConflict(before.extension?.blocked || '只可延长正在进行的比赛');
            if (delay && await ContestModel.getMultiStatus(t.domainId, {
                docId: t.docId, startAt: { $type: 'date' },
            }).limit(1).hasNext()) throw new RevisionConflict('已有队伍计时，请核对赛程');
            const offset = minutes * 60000;
            fields.endAt = new Date(+t.endAt + offset);
            if (!Number.isFinite(+fields.endAt)) throw Error('超出可用日期范围');
            if (delay) {
                fields.beginAt = new Date(+t.beginAt + offset);
                if (t.lockAt) fields.lockAt = new Date(+t.lockAt + offset);
            }
        }
        await checkContestPatch(ctx, t, fields);
        const next = await ctx.db.collection('document').findOneAndUpdate({
            domainId: t.domainId, docType: DocumentModel.TYPE_CONTEST, docId: t.docId, rule: t.rule,
            beginAt: t.beginAt, endAt: t.endAt, lockAt: t.lockAt ?? null, pids: t.pids, owner: t.owner,
            duration: t.duration ?? null, autoHide: freeze ? t.autoHide ?? null : { $ne: true }, hcbDraft: { $exists: false },
            unlocked: t.unlocked ?? null, maintainer: t.maintainer ?? null,
            $and: [{ endAt: { $gt: new Date() } }, ...(delay ? [{ beginAt: { $gt: new Date() } }] : []),
                ...(freeze && !before.frozen && t.lockAt && patch.confirmExposure !== true ? [{ lockAt: { $gt: new Date() } }] : [])],
        } as never, { $set: fields } as never, { returnDocument: 'after' });
        if (!next) throw new RevisionConflict('赛程已更新或比赛阶段变化，请先刷新核对');
        await ctx.parallel('contest/edit', next as Tdoc).catch(() => ctx.logger('hcb').warn('赛程已保存，未能通知所有监听器'));
        ctx.broadcast('xcpcio/ccs-touch', t.domainId + '/' + t.docId);
        return next as Tdoc;
    }
    if (before.locked) throw new RevisionConflict(before.locked);
    if (patch.open && (!before.staged || patch.open !== true)) throw Error('只能开放由 HCB 复制且尚未开放的比赛');
    const when = newSchedule(patch, Date.now());
    const lockAt = patch.lockAt ? new Date(String(patch.lockAt)) : null;
    if (lockAt && !(+lockAt > +when.beginAt && +lockAt < +when.endAt)) throw Error('封榜时间必须在比赛开始和结束之间');
    if (t.duration && (lockAt || +when.endAt - +when.beginAt < t.duration * 3600_000))
        throw Error('请核对个人时长。限时个人赛不能设置封榜');
    const { pids } = patch;
    if (
        !Array.isArray(pids) ||
        pids.length > 5000 ||
        pids.some((id) => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647) ||
        new Set(pids).size !== pids.length
    )
        throw Error('请按顺序填写不重复的题目数字编号');
    if (patch.open && !pids.length) throw Error('请先添加比赛题目再开放');
    const plan = await readSitePlan(ctx, t, 0);
    const entry = entryOf(t);
    const warmups = new Set([entry.warmup, plan?.ccDefaults?.warmup,
        ...(plan?.sites.map(site => siteCCOptions(plan, site, entry).warmup) ?? [])]);
    if (pids.some(pid => warmups.has(pid))) throw Error('请先更换 CC 赛前测试题，测试题不能出现在正赛题单中');
    await verifyProblemList(user, t.domainId, pids);
    const fields = { ...when, pids, lockAt, ...(patch.open ? { assign: [] } : {}) } as Partial<Tdoc>;
    const clearDraft = patch.open ? { hcbDraft: '' as const } : undefined;
    await checkContestPatch(ctx, t, fields, clearDraft);
    const result = await ctx.db.collection('document').findOneAndUpdate(
        {
            domainId: t.domainId,
            docType: DocumentModel.TYPE_CONTEST,
            docId: t.docId,
            rule: t.rule,
            attend: 0,
            beginAt: t.beginAt,
            endAt: t.endAt,
            lockAt: t.lockAt ?? null,
            title: t.title,
            pids: t.pids,
            duration: t.duration ?? null,
            owner: t.owner,
            maintainer: t.maintainer ?? null,
            assign: t.assign ?? null,
            autoHide: { $ne: true },
            hcbEntry: (t as Tdoc & { hcbEntry?: unknown }).hcbEntry ?? null,
            hcbDraft: (t as Tdoc & { hcbDraft?: string }).hcbDraft ?? null,
            $and: [{ beginAt: { $gt: new Date() } }],
        } as never,
        { $set: fields, ...(clearDraft ? { $unset: clearDraft } : {}) } as never,
        { returnDocument: 'after' },
    );
    if (!result) throw new RevisionConflict('已有选手报名、比赛开始或其他管理员修改了本场，请刷新核对');
    const updated = result as Tdoc;
    await ctx.parallel('contest/edit', updated).catch(() => ctx.logger('hcb').warn('赛程已保存，未能通知所有监听器'));
    ctx.broadcast('xcpcio/ccs-touch', t.domainId + '/' + t.docId);
    return updated;
}
