import { primaryRelay, relayAvailable, relayStatus } from './video-relay';

export type RelayPlan = { primary: string; standby: string; automatic: boolean; revision: number };
export type Observation = { at: Date; failures: number; primaryOnline: boolean; standbyOnline: boolean };
export type RelayAssignment = {
    relayId?: string;
    relayRequired?: boolean;
    relayPlan?: RelayPlan;
    relayProbe?: Observation;
    relaySwitchedAt?: Date;
    relayAutomatic?: boolean;
};
export const failoverThreshold = 3;
export const probePeriod = 10_000;
export function planOf(doc?: RelayAssignment | null): RelayPlan {
    return doc?.relayPlan || { primary: doc?.relayId || primaryRelay, standby: '', automatic: false, revision: 0 };
}
export function nextRelay(
    doc: RelayAssignment | null,
    input: Record<string, unknown>,
    available: (id: string) => boolean = relayAvailable,
) {
    const old = planOf(doc),
        current = doc?.relayId || primaryRelay;
    const { id, previous, revision } = input;
    if (
        current !== previous ||
        ((input.plan !== undefined || revision !== undefined || !!old.standby) && revision !== old.revision)
    )
        throw Error('中转配置已更新，请刷新后再试');
    if (typeof id !== 'string' || !id) throw Error('请选择可用的中转节点');
    // A one-node switch from an older Desktop cannot silently disable a configured standby.
    const candidate =
        input.plan === undefined ? (old.standby ? old : { primary: id, standby: '', automatic: false }) : input.plan;
    if (!candidate || typeof candidate !== 'object') throw Error('请核对主备配置');
    const { primary, standby, automatic } = candidate as RelayPlan;
    if (
        typeof primary !== 'string' ||
        !primary ||
        typeof standby !== 'string' ||
        typeof automatic !== 'boolean' ||
        primary === standby ||
        (id !== primary && id !== standby) ||
        (automatic && !standby)
    )
        throw Error('主备节点必须不同，且当前节点必须属于本场主备配置');
    // An administrator must still be able to disarm failover if a site operator
    // has disabled one or both nodes. No new routing is authorized in this case.
    const disarm =
        doc?.relayRequired &&
        id === current &&
        primary === old.primary &&
        old.automatic &&
        !automatic &&
        (!standby || standby === old.standby);
    if (!available(id) && !disarm) throw Error('请选择可用的中转节点');
    if ((primary !== old.primary && !available(primary)) || (standby && standby !== old.standby && !available(standby)))
        throw Error('请选择已接入的主备节点');
    return { primary, standby, automatic, revision: old.revision + 1 };
}

export function evaluateRoute(doc: RelayAssignment, at: Date, primaryOnline: boolean, standbyOnline: boolean) {
    const plan = planOf(doc);
    const previous = doc.relayProbe;
    const age = previous && +at - +previous.at;
    const recent = age != null && age >= 0 && age <= 3 * probePeriod;
    const failures = primaryOnline ? 0 : Math.min(failoverThreshold, 1 + (recent ? previous!.failures : 0));
    const probe: Observation = { at, failures, primaryOnline, standbyOnline };
    // Never bounce back. Returning to the primary always requires an operator.
    const takeover =
        !!plan.standby &&
        plan.automatic &&
        (doc.relayId || primaryRelay) === plan.primary &&
        failures >= failoverThreshold &&
        standbyOnline;
    return { probe, takeover };
}

export function checkRelay(id: string) {
    if (!id || !relayAvailable(id)) return Promise.resolve({ enabled: true, online: false });
    return relayStatus(id);
}
export async function routeHealth(doc: RelayAssignment | null, selectedOnline?: boolean) {
    const plan = planOf(doc),
        selected = doc?.relayId || primaryRelay;
    const online = async (id: string) =>
        id === selected && selectedOnline != null ? selectedOnline : (await checkRelay(id)).online;
    const [primaryOnline, standbyOnline] = await Promise.all([online(plan.primary), plan.standby ? online(plan.standby) : false]);
    const onStandby = selected === plan.standby;
    const warning = onStandby
        ? !standbyOnline
            ? '正在使用的备用节点离线，请立即检查'
            : primaryOnline
              ? '备用节点值守中，主节点已恢复，可手动切回'
              : '主节点故障，备用节点值守中'
        : !primaryOnline
          ? !plan.standby || !standbyOnline
              ? '当前无可用中转，禁止回退直连'
              : plan.automatic
                ? '主节点异常，连续三次检查失败后自动接管'
                : '主节点离线，可手动启用备用节点'
          : plan.standby && !standbyOnline
            ? '备用节点离线，请检查备用线路'
            : '';
    return {
        ...plan,
        primaryOnline,
        standbyOnline,
        onStandby,
        warning,
        failures: doc?.relayProbe?.failures || 0,
        lastProbe: doc?.relayProbe?.at,
        switchedAt: doc?.relaySwitchedAt,
        lastAutomatic: doc?.relayAutomatic === true,
    };
}
