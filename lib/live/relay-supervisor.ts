import { ContestModel, ObjectId, type Context, type Tdoc } from 'hydrooj';
import { appendAudit } from '../audit-routes';
import { enabled } from '../contest-features';
import { readSitePlan } from '../site-store';
import { readCaptureSettings } from './capture';
import { effective, needsRecording } from './capture-policy';
import { checkRelay, evaluateRoute, planOf, probePeriod, type RelayAssignment } from './relay-plan';
import { relayAvailable, type RelayStatus } from './video-relay';

interface Candidate extends RelayAssignment {
    _id: string;
    settings: {
        enabled: boolean;
        monitorOnly?: boolean;
        recording?: { archive?: { enabled?: boolean }; clips?: { enabled?: boolean } };
    };
    relayCheckAt: Date;
}

// A concurrent policy edit can make a previously suitable node unusable.
// Compare only the flags that affect routing, including pre-upgrade documents.
export function relaySettingsGuard(settings?: Candidate['settings']) {
    return {
        'settings.enabled': settings?.enabled ?? null,
        'settings.monitorOnly': settings?.monitorOnly ?? null,
        'settings.recording.archive.enabled': settings?.recording?.archive?.enabled ?? null,
        'settings.recording.clips.enabled': settings?.recording?.clips?.enabled ?? null,
    };
}

export function relaySchedule(t: Pick<Tdoc, 'beginAt' | 'endAt'>) {
    return { relayCheckAt: new Date(Math.max(Date.now(), +t.beginAt)), relayBegin: t.beginAt, relayEnd: t.endAt };
}

export function superviseRelays(ctx: Context, reroute: (key: string, previous: string) => void) {
    const configs: any = ctx.db.collection('xcpcio.live.capture.config' as never);
    let active = false,
        disposed = false;
    const scheduled = { 'relayPlan.standby': { $gt: '' } };
    ctx.on('contest/edit', async (t) => {
        await configs.updateOne(
            {
                _id: t.domainId + '/' + t.docId,
                ...scheduled,
                $or: [{ relayBegin: { $ne: t.beginAt } }, { relayEnd: { $ne: t.endAt } }],
            },
            { $set: relaySchedule(t), $unset: { relayProbe: '' } },
        );
    });

    async function check() {
        if (active || disposed) return;
        active = true;
        const probes = new Map<string, Promise<RelayStatus>>();
        const probe = (id: string) => {
            const status = probes.get(id) || checkRelay(id);
            probes.set(id, status);
            return status;
        };
        try {
            const at = new Date();
            const pending: Candidate[] = await configs
                .find(
                    {
                        ...scheduled,
                        'settings.enabled': true,
                        relayEnd: { $gt: at },
                        relayCheckAt: { $lte: at },
                    },
                    { projection: {
                        relayId: 1, relayPlan: 1, relayCheckAt: 1, relayProbe: 1, 'settings.enabled': 1,
                        'settings.monitorOnly': 1, 'settings.recording.archive.enabled': 1, 'settings.recording.clips.enabled': 1,
                    } },
                )
                .sort({ relayCheckAt: 1 })
                .limit(100)
                .toArray();
            // Bound concurrency; a shared node gets one status request per round, even across contests.
            const work = async () => {
                for (let doc = pending.shift(); doc && !disposed; doc = pending.shift()) {
                    const key = doc._id,
                        plan = planOf(doc);
                    const guard = {
                        _id: key,
                        'relayPlan.revision': plan.revision,
                        relayId: doc.relayId,
                        ...relaySettingsGuard(doc.settings),
                    };
                    // Measure from the start of this tick, not after a database round trip.
                    // Otherwise small differences in DB latency can double the probe interval.
                    const lease = new Date(+at + probePeriod - 100);
                    const claimed = await configs.updateOne(
                        { ...guard, relayCheckAt: doc.relayCheckAt },
                        { $set: { relayCheckAt: lease } },
                    );
                    if (!claimed.matchedCount) continue;
                    const [primary, backup] = await Promise.all([probe(plan.primary), probe(plan.standby)]);
                    const split = key.lastIndexOf('/'),
                        domain = key.slice(0, split),
                        tid = key.slice(split + 1);
                    // Monitoring needs no contest/site lookup unless we actually switch nodes.
                    const wantsStorage = !doc.settings.monitorOnly &&
                        (doc.settings.recording?.archive?.enabled || doc.settings.recording?.clips?.enabled);
                    const contest = wantsStorage ? await ContestModel.get(domain, new ObjectId(tid)) : null;
                    if (wantsStorage && !contest) continue;
                    const recordingRequired = !!contest && needsRecording(
                        effective(readCaptureSettings(doc.settings), contest), await readSitePlan(ctx, contest, 0),
                    );
                    const now = new Date();
                    const { probe: result, takeover } = evaluateRoute(doc, now, primary, backup, recordingRequired);
                    const filter = { ...guard, relayCheckAt: lease, relayEnd: { $gt: now } };
                    if (disposed) return;
                    if (!takeover || !relayAvailable(plan.standby)) {
                        await configs.updateOne(filter, { $set: { relayProbe: result } });
                        continue;
                    }
                    const t = contest || await ContestModel.get(domain, new ObjectId(tid));
                    if (disposed || !t || !enabled(t, 'capture') || +t.beginAt > Date.now() || +t.endAt <= Date.now()) continue;
                    const saved = await configs.updateOne(filter, {
                        $set: {
                            relayId: plan.standby,
                            relayRequired: true,
                            relayProbe: result,
                            relaySwitchedAt: now,
                            relayAutomatic: true,
                            updatedAt: now,
                            updatedBy: 0,
                        },
                        $inc: { 'relayPlan.revision': 1 },
                    });
                    if (!saved.matchedCount) continue;
                    reroute(key, plan.primary);
                    await appendAudit(ctx, {
                        domain,
                        tid,
                        device: 'Hydro',
                        uid: 0,
                        scope: 'video',
                        action: primary.online ? '主节点连续无法录像 · 备用节点自动接管' : '主节点连续离线 · 备用节点自动接管',
                        target: plan.primary + ' → ' + plan.standby,
                        status: 200,
                        outcome: 'ok',
                    });
                }
            };
            await Promise.allSettled(Array.from({ length: Math.min(6, pending.length) }, work)).then((results) => {
                if (results.some((r) => r.status === 'rejected')) ctx.logger('hcb').warn('部分中转节点检查未完成');
            });
        } finally {
            active = false;
        }
    }
    ctx.on('app/started', async () => {
        await configs.createIndex({ relayCheckAt: 1, relayEnd: 1 }, { partialFilterExpression: scheduled });
    });
    const timer = setInterval(() => {
        void check().catch(() => ctx.logger('hcb').warn('中转节点检查未完成'));
    }, probePeriod);
    timer.unref();
    ctx.effect(() => () => {
        disposed = true;
        clearInterval(timer);
    });
    return check;
}
