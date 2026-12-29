import { primaryRelay, recordingHealth, relayAvailable, relayStatus, type RelayStatus } from './video-relay';

export type RelayPlan = { primary: string; standby: string; automatic: boolean; revision: number };
export type Observation = {
    at: Date; failures: number; primaryOnline: boolean; standbyOnline: boolean;
    recordingRequired?: boolean; primaryRecordable?: boolean; standbyRecordable?: boolean;
};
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

type Status = RelayStatus | boolean;
const asStatus = (value: Status): RelayStatus => typeof value === 'boolean' ? { online: value } : value;

export function routeIssue(status: RelayStatus, recordingRequired: boolean) {
    return recordingRequired ? recordingHealth(status).reason : status.online ? '' : '离线';
}

export function evaluateRoute(doc: RelayAssignment, at: Date, primary: Status, standby: Status, recordingRequired = false) {
    const plan = planOf(doc);
    const previous = doc.relayProbe;
    const age = previous && +at - +previous.at;
    const recent = age != null && age >= 0 && age <= 3 * probePeriod &&
        !!previous?.recordingRequired === recordingRequired;
    const main = asStatus(primary), backup = asStatus(standby);
    const failures = routeIssue(main, recordingRequired)
        ? Math.min(failoverThreshold, 1 + (recent ? previous!.failures : 0)) : 0;
    const probe: Observation = {
        at, failures, primaryOnline: main.online, standbyOnline: backup.online, recordingRequired,
        primaryRecordable: recordingHealth(main).recordable, standbyRecordable: recordingHealth(backup).recordable,
    };
    // Never bounce back. Returning to the primary always requires an operator.
    const takeover =
        !!plan.standby &&
        plan.automatic &&
        (doc.relayId || primaryRelay) === plan.primary &&
        failures >= failoverThreshold &&
        !routeIssue(backup, recordingRequired);
    return { probe, takeover };
}

export function checkRelay(id: string) {
    if (!id || !relayAvailable(id)) return Promise.resolve({ enabled: true, online: false });
    return relayStatus(id);
}
export async function routeHealth(doc: RelayAssignment | null, selectedStatus?: Status, recordingRequired = false) {
    const plan = planOf(doc),
        selected = doc?.relayId || primaryRelay;
    const status = (id: string) => id === selected && selectedStatus != null ? asStatus(selectedStatus) : checkRelay(id);
    const [primary, standby] = await Promise.all([status(plan.primary), status(plan.standby)]);
    const main = recordingHealth(primary), backup = recordingHealth(standby);
    const mainIssue = routeIssue(primary, recordingRequired), backupIssue = routeIssue(standby, recordingRequired);
    const onStandby = selected === plan.standby;
    let warning = '';
    if (mainIssue && (!plan.standby || backupIssue)) {
        const details = '主节点' + mainIssue + (plan.standby ? '，备用节点' + backupIssue : '');
        warning = details + (recordingRequired ? '，当前无可用录像节点，禁止回退直连' : '，当前无可用中转，禁止回退直连');
    } else if (onStandby) {
        if (backupIssue) warning = '正在使用的备用节点' + backupIssue + '，请手动切回主节点';
        else warning = mainIssue ? '主节点' + mainIssue + '，备用节点值守中' : '备用节点值守中，主节点已恢复，可手动切回';
    } else if (mainIssue) {
        warning = '主节点' + mainIssue + (plan.automatic ? '，连续三次检查失败后自动接管' : '，可手动启用备用节点');
    } else if (plan.standby && backupIssue) {
        warning = '备用节点' + backupIssue + '，请检查备用线路';
    }
    return {
        ...plan,
        recordingRequired,
        primaryOnline: primary.online,
        standbyOnline: standby.online,
        primaryRecordable: main.recordable,
        standbyRecordable: backup.recordable,
        primaryRecordingReason: main.reason,
        standbyRecordingReason: plan.standby ? backup.reason : '',
        onStandby,
        warning,
        failures: doc?.relayProbe?.failures || 0,
        lastProbe: doc?.relayProbe?.at,
        switchedAt: doc?.relaySwitchedAt,
        lastAutomatic: doc?.relayAutomatic === true,
    };
}
