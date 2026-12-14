import { randomUUID } from 'node:crypto';
import { type Context, DocumentModel, type Tdoc } from 'hydrooj';
import { featureState, namedPreset, parseProfile, profileOf, type NamedPreset } from './contest-features';
import { checkRevision, RevisionConflict } from './contest-ops';
import type { BalloonSettings } from './balloons';

interface PresetDoc extends NamedPreset { _id: string; domainId: string }
declare module 'hydrooj' {
    interface Collections { 'xcpcio.contest.presets': PresetDoc }
}

export function featureStore(ctx: Context) {
    const presets = ctx.db.collection('xcpcio.contest.presets');
    const contests = ctx.db.collection('document');
    ctx.on('app/started', async () => { await presets.createIndex({ domainId: 1, name: 1 }, { unique: true }); });
    ctx.on('domain/delete', async domainId => { await presets.deleteMany({ domainId }); });
    return {
        async read(tdoc: Tdoc, canManage: boolean) {
            const list = await presets.find({ domainId: tdoc.domainId }).sort({ name: 1 }).toArray();
            return featureState(profileOf(tdoc), list.map(({ id, name, revision, features, kind }) =>
                ({ id, name, revision, features, kind })), canManage);
        },
        async editPreset(domainId: string, input: Record<string, unknown>) {
            const { id, revision, action } = input;
            if (action === 'create') {
                const key = randomUUID();
                await presets.insertOne({ ...namedPreset(input), _id: key, id: key, domainId, revision: 1 });
                return;
            }
            if (typeof id !== 'string' || typeof revision !== 'number' || !Number.isSafeInteger(revision)) throw new Error('预设或版本无效');
            const filter = { _id: id, domainId, revision };
            if (action === 'delete') {
                if ((await presets.deleteOne(filter)).deletedCount) return;
            } else if (action === 'update') {
                if ((await presets.updateOne(filter, { $set: namedPreset(input), $inc: { revision: 1 } })).matchedCount) return;
            } else throw new Error('无效预设操作');
            throw new RevisionConflict('该预设已被修改或删除，请重新加载');
        },

        async apply(tdoc: Tdoc, input: Record<string, unknown>, versions: Record<string, unknown>, balloons: BalloonSettings,
            saveBalloons: (enabled: boolean) => Promise<unknown>) {
            const next = parseProfile(input);
            const prev = profileOf(tdoc);
            const allowPrint = !!(tdoc as { allowPrint?: boolean }).allowPrint;
            if (input.revision !== (prev?.revision ?? 0)) throw new RevisionConflict('比赛功能已被修改，请重新加载');
            if (!versions.print || !versions.balloons) throw new RevisionConflict('缺少现场服务配置版本');
            checkRevision({ allowPrint }, versions.print);
            checkRevision(balloons, versions.balloons);
            const profile = { ...next, revision: (prev?.revision ?? 0) + 1 };
            const scope = { docType: DocumentModel.TYPE_CONTEST, domainId: tdoc.domainId, docId: tdoc.docId };
            const applied = await contests.updateOne({ ...scope, 'xcpcioProfile.revision': prev?.revision ?? { $exists: false },
                allowPrint: allowPrint ? true : { $ne: true } }, { $set: { xcpcioProfile: profile, allowPrint: next.features.print } });
            if (!applied.matchedCount) throw new RevisionConflict('比赛功能或打印设置已变化，请重新加载');
            try {
                if (balloons.enabled !== next.features.balloons) await saveBalloons(next.features.balloons);
            } catch (error) {
                // Only reverse this version. Never undo a newer admin's edits.
                const rolled = await contests.updateOne({ ...scope, 'xcpcioProfile.revision': profile.revision, allowPrint: next.features.print },
                    { $set: { allowPrint, ...(prev ? { xcpcioProfile: prev } : {}) }, ...(!prev ? { $unset: { xcpcioProfile: '' } } : {}) });
                if (!rolled.matchedCount) throw new RevisionConflict('同步气球失败且配置又有更新，请核对现场服务');
                throw error;
            }
            return profile;
        },
    };
}
