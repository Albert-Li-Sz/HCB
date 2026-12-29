import type { Deployment, DeploymentMachine } from './deploy-model'
import type { LabDeviceData } from './lab-devices-model'

const now = Date.now()
export const demoScope = { tid: '0123456789abcdef01234567', server: 'https://oj.example.edu/d/arena', siteId: 'east' }
const batchId = 'a'.repeat(24)
export const grant = 'f647b4148c62cd3106ab8f7e'
const machine = (n: number, state = 'staged'): DeploymentMachine => ({
  machineId: 'PC-001ABF00000' + n, batchId, state, revision: n, order: n, seenAt: now - 3500, hostname: (n > 3 ? 'HCB-B00' : 'HCB-A00') + n,
  mac: '00:1A:BF:00:00:0' + n, seat: '', cpu: 'Ryzen 7', firmware: 'UEFI', ram: 16 * 1024 ** 3,
  disk: { name: 'nvme0n1', model: 'SSD', serial: 'EXAMPLE-' + n, size: 256 * 1024 ** 3 },
  network: { mode: 'static', address: '10.0.1.10' + n + '/24' },
  enrollment: '', enrollBatchId: '', enrollmentExpires: 0,
  report: { phase: '', bytes: 0, total: 0, ip: '', message: '' },
})

export const demoDeployment: Deployment = {
  origin: 'https://deploy.example.edu', session: 'test-session',
  batches: [
    { ...demoScope, id: batchId, name: '一楼机房', area: 'A', state: 'draft', imageId: 'lab-image', expiresAt: 0 },
    { ...demoScope, id: 'c'.repeat(24), name: '二楼机房', area: 'B', state: 'active', imageId: 'lab-image', expiresAt: now + 120000 },
  ],
  machines: [
    machine(1), machine(2),
    { ...machine(3), enrollment: 'pending', enrollBatchId: grant, enrollmentExpires: now + 60_000 },
    { ...machine(4, 'done'), batchId: 'c'.repeat(24), report: {
      phase: 'ready', bytes: 100, total: 100, ip: '10.0.1.104', message: '',
      checks: [{ name: '浏览器', ok: true, detail: 'Firefox' }, { name: '打印', ok: false, detail: '未找到 printfile' }],
    } },
    { ...machine(5, 'installing'), batchId: 'c'.repeat(24), report: {
      phase: 'multicast', bytes: 26, total: 100, ip: '', message: '',
    } },
  ],
}

export const limitedDeployment: Deployment = {
  ...demoDeployment, httpBytesPerSecond: 100 * 1024 ** 2,
  batches: [{ ...demoDeployment.batches[0], httpBytesPerSecond: 80 * 1024 ** 2, httpPlan: {
    bytesPerSecond: 32 * 1024 ** 2, remainingBytes: 9 * 1024 ** 3, seconds: 288, machines: 3, suggestedMachines: 1,
    expiresAt: now + 100_000, atRisk: true, fallback: true,
  } }, demoDeployment.batches[1]],
  machines: [{ ...machine(1), availableRam: 4 * 1024 ** 3, requiredRam: 6 * 1024 ** 3, ramShortfall: 2 * 1024 ** 3 },
    machine(2), { ...demoDeployment.machines[2], enrollmentExpires: now + 100_000 }, ...demoDeployment.machines.slice(3)],
}

export const demoLab: LabDeviceData = {
  revision: 5, siteRevision: 8, siteId: 'east', siteName: '东校区', operator: 17, enabled: true, now,
  pairingUntil: now + 30 * 60_000, beginAt: now + 3_600_000, agentAreas: ['A', 'B'], logos: {},
  settings: { title: '校赛', english: 'Campus Contest', gate: 'manual', policy: 'mixed', minutes: 0 },
  permissions: { manage: true, pair: true, release: true },
  published: {
    areas: ['A', 'B'].map(code => ({ code, name: code + ' 机房', start: 1, count: 30, reserved: [], disabled: [] })),
    teams: [{ id: 'one', uid: 1, username: 'team', team: -1, name: '飞鸟', english: 'Birds', school: '校队', area: 'B', seat: 'B-04', fixed: true }],
  },
  devices: [
    { id: 'e7c240ad', machineId: 'PC-001ABF000004', pairArea: 'B', host: 'HCB-B004', ip: '10.0.1.104', os: 'Ubuntu',
      state: 'waiting', seat: 'B-04', online: true, lastSeen: now, override: '' },
    // Physical identity must not follow the hostname or a recycled address.
    { id: 'db63b5c4', host: 'HCB-A001', ip: '10.0.1.101', os: 'Windows', state: 'pending', seat: '', online: true, lastSeen: now, override: '' },
    { id: '7e11c533', host: 'HCB-B030', ip: '10.0.1.130', os: 'Ubuntu', state: 'unbound', pairArea: 'B', seat: '',
      online: true, lastSeen: now, override: '' },
  ],
  deployBatches: [{ batchId: grant, pairArea: 'A', remaining: 1, issued: 1, expiresAt: now + 25 * 60_000, operator: 17 }],
}
