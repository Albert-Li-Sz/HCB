import { desktopId, desktopSecret, isSecret } from './desktop-access';
import { LabSeatingError } from './lab-seating';
import type { LabSite } from './lab-site';
import type { LabClock, LabDevice, LabState } from './lab-state';

interface DeployBatch {
    batchId: string;
    pairArea: string;
    operator: number;
    expiresAt: number;
    issued: number;
}

// Stored under a validated machine ID in the venue, never in the shared image.
// A single-document update can consume this grant and approve the room key together.
export interface DeployGrant extends DeployBatch {
    digest: string;
    publishedVersion: number;
    siteId: string;
}
export interface DeployReceipt {
    machineId: string;
    batchId: string;
    digest: string;
    at: number;
}

type Scope = Pick<LabSite, 'id' | 'agentAreas'>;
const validMachine = (value: unknown): value is string => typeof value === 'string' && /^PC-[0-9A-F]{12}$/.test(value);
const fingerprint = (venue: string, machineId: string, token: string) =>
    desktopId('HCB Deploy/' + venue + '/' + machineId + '/' + token);
export const enrollmentDenied = () => new LabSeatingError('设备配机凭据无效或已撤销，请联系机房技术组', 403);

function active(lab: LabState, grant: DeployGrant, clock: LabClock, site?: Scope) {
    return clock.now < clock.endAt && clock.now < lab.pairingUntil && clock.now < grant.expiresAt
        && grant.publishedVersion === lab.publishedVersion && grant.siteId === site?.id
        && site.agentAreas.includes(grant.pairArea);
}

/** No ticket, digest or unverified hardware address can appear in the operator view. */
export function deployBatches(lab: LabState, clock: LabClock, site?: Scope) {
    const visible = new Map<string, DeployBatch & { remaining: number }>();
    for (const grant of Object.values(lab.deploy || {})) {
        if (!active(lab, grant, clock, site)) continue;
        const { batchId, pairArea, operator, issued, expiresAt } = grant;
        const batch = visible.get(batchId);
        if (batch) batch.remaining++;
        else visible.set(batchId, { batchId, pairArea, operator, issued, expiresAt, remaining: 1 });
    }
    return [...visible.values()];
}

export function issueDeploy(lab: LabState, venue: string, input: Record<string, unknown>, operator: number, clock: LabClock, site?: Scope) {
    const { machineIds, minutes, pairArea } = input;
    if (!site || input.siteId !== site.id) throw new LabSeatingError('请明确选择使用 Agent 的考点', 403);
    if (typeof pairArea !== 'string' || !/^[A-Z0-9]{1,64}$/.test(pairArea)
        || !lab.published?.areas.some(a => a.code === pairArea))
        throw new LabSeatingError('请选择一个已发布的配机区域');
    if (!site.agentAreas.includes(pairArea)) throw new LabSeatingError('请选择本考点使用 Agent 的分区', 403);
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 180)
        throw new LabSeatingError('请设置 1 至 180 分钟的配机凭据有效期');
    const expiresAt = Math.min(clock.now + minutes * 60000, lab.pairingUntil, clock.endAt);
    if (expiresAt <= clock.now) throw new LabSeatingError('请先开启配机并核对结束时间', 409);
    if (!Array.isArray(machineIds) || !machineIds.length || machineIds.length > 1000
        || !Array.from(machineIds).every(validMachine) || new Set(machineIds).size !== machineIds.length)
        throw new LabSeatingError('请核对设备编号，单批仅支持 1 至 1000 台不同设备');
    const current = Object.entries(lab.deploy || {}).filter(([, grant]) => active(lab, grant, clock, site));
    const deploy = Object.fromEntries(current);
    const machines = new Set(lab.devices.map(d => d.enrollment?.machineId));
    if (machineIds.some(id => machines.has(id) || deploy[id]))
        throw new LabSeatingError('所选设备已配机或有待使用的凭据，请先撤销原设备或批次', 409);
    if (lab.devices.length + current.length + machineIds.length > 5000)
        throw new LabSeatingError('机房设备和待配机凭据合计最多 5000 台', 409);
    const batchId = desktopSecret().slice(0, 24);
    const tokens = machineIds.map((machineId: string) => {
        const token = desktopSecret();
        deploy[machineId] = {
            batchId, pairArea, operator, expiresAt, issued: machineIds.length, publishedVersion: lab.publishedVersion,
            siteId: site.id, digest: fingerprint(venue, machineId, token),
        };
        return { machineId, token };
    });
    return { deploy, delivery: { batchId, expiresAt, tokens } };
}

export function revokeDeploy(lab: LabState, batchId: unknown) {
    if (typeof batchId !== 'string' || !/^[a-f0-9]{24}$/.test(batchId)) throw new LabSeatingError('请核对配机批次');
    // Retrying a revocation also succeeds if all grants were already used or discarded.
    return Object.fromEntries(Object.entries(lab.deploy || {}).filter(([, grant]) => grant.batchId !== batchId));
}

export function deployClaim(venue: string, input: Record<string, unknown>, header: unknown, roomKey: string) {
    if (header === undefined && input.machineId === undefined) return;
    const { machineId } = input;
    if (input.action !== 'register' || typeof input.siteId !== 'string' || !input.siteId
        || !isSecret(header) || header === roomKey || !validMachine(machineId))
        throw enrollmentDenied();
    return { machineId, digest: fingerprint(venue, machineId, header) };
}
export type DeployClaim = NonNullable<ReturnType<typeof deployClaim>>;

export function deployApproval(lab: LabState, claim: DeployClaim, device: LabDevice, clock: LabClock, site?: Scope): LabDevice {
    const grant = lab.deploy?.[claim.machineId];
    if (!grant || grant.digest !== claim.digest || !active(lab, grant, clock, site)
        || device.status !== 'pending' || device.seat) throw enrollmentDenied();
    return { ...device, status: 'approved', pairArea: grant.pairArea,
        enrollment: { ...claim, batchId: grant.batchId, at: clock.now } };
}

export function checkDeployReceipt(device: LabDevice | undefined, claim: DeployClaim) {
    if (device?.status !== 'approved' || device.enrollment?.machineId !== claim.machineId || device.enrollment.digest !== claim.digest)
        throw enrollmentDenied();
}
