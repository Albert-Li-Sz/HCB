import { computed } from 'nsh'
import { expect, test } from 'nsh/test'
import { batchAtRisk, deploymentCapacity, deployMemory } from './deploy-capacity'
import { demoDeployment, demoLab, demoScope, limitedDeployment } from './deploy-fixture'
import { deployAgent, deployment, deploymentFilter, deploymentRows } from './deploy-model'
import { clearDeployOverview, deployOverview, rememberDeployOverview } from './deploy-overview'

const { server, tid, siteId } = demoScope
const now = demoLab.now
const limited = limitedDeployment.batches[0]

test('capacity keeps the global, configured and effective HTTP rates separate', () => {
  const snapshot = deployment(limitedDeployment, server, tid, siteId)
  const global = deploymentCapacity(snapshot, undefined, now)
  expect(global.budget).toBe('全场 HTTP 预算 100 MiB/s')
  expect(global.warning).toContain(limited.name)
  expect(global.shortages).toBe(1)
  const specific = deploymentCapacity(snapshot, limited, now)
  expect(specific.budget).toContain('本批上限 80 MiB/s')
  expect(specific.estimate).toContain('按多播余量全部转 HTTP 估算')
  expect(specific.estimate).toContain('剩余 9 GiB · 预计速率 32 MiB/s · 约需 4 分 48 秒')
  expect(specific.remaining).toBe('还剩 1 分 40 秒')
  expect(specific.warning).toContain('建议每批最多 1 台')
  expect(specific.deadline).toBe(limited.httpPlan?.expiresAt)
  expect(deploymentCapacity(snapshot, snapshot.batches[1], now).shortages).toBe(0)
  for (const rate of [0, undefined])
    expect(deploymentCapacity(snapshot, { ...limited, httpBytesPerSecond: rate }, now).budget).toContain('本批沿用全场预算')
})

test('an expired or tight deadline is distinguished from a completed transfer', () => {
  const revised = { ...limited, httpPlan: { ...limited.httpPlan!, suggestedMachines: 0, fallback: false } }
  const warning = deploymentCapacity(limitedDeployment, revised, now).warning
  expect(warning).toContain('不足以传完一份完整镜像')
  expect(warning.includes('0 台')).toBe(false)
  expect(deploymentCapacity(limitedDeployment, revised, revised.httpPlan.expiresAt).warning).toContain('授权已到期')
  const expired = { ...limited, httpPlan: undefined, state: 'active', expiresAt: now }
  expect(batchAtRisk(expired, now)).toBe(true)
  expect(batchAtRisk({ ...expired, state: 'completed' }, now)).toBe(false)
  expect(deploymentCapacity(limitedDeployment, expired, now).warning).toContain('安装授权已过期')
  const expiredRow = deploymentRows(demoDeployment, { ...demoLab, now: now + 90_000 })[2]
  expect(expiredRow.warning).toContain('配机授权已过期')
  expect(deployAgent(expiredRow)).toBe('可重新授权')
})

test('legacy memory estimates do not turn a measured zero into installed RAM', () => {
  const old = demoDeployment.machines[0]
  const legacy = deploymentCapacity(demoDeployment, demoDeployment.batches[0], now)
  expect(legacy.budget + legacy.estimate + legacy.warning).toBe('')
  expect(deployMemory(old)).toBe('')
  expect(deployMemory({ ...old, requiredRam: 1024 })).toContain('按总内存 16 GiB 估算')
  expect(deployMemory({ ...old, availableRam: 0, requiredRam: 1024 })).toContain('可用内存 0 B · 需要 1 KiB')
  const rows = deploymentRows(limitedDeployment, demoLab)
  const issue = deploymentFilter(rows, limited.id, '', 'issue')
  expect(issue.visible.length).toBe(1)
  expect(deployMemory(issue.visible[0].machine)).toBe('可用内存 4 GiB · 需要 6 GiB · 缺少 2 GiB')
})

function workspace() {
  const d = { manager: () => true, owner: () => tid, siteId: () => siteId, base: () => server, page: () => 'lab' }
  rememberDeployOverview(d, demoLab, limitedDeployment, now)
  d.page = () => 'center'
  return d
}

test('the centre exposes only a short-lived summary linked through verified, active Hydro devices', () => {
  const d = workspace()
  const machineId = demoLab.devices[0].machineId!
  const view = deployOverview(d, demoLab, now + 5)!
  expect(view.total).toBe(5)
  expect(view.done).toBe(1)
  expect(view.installing).toBe(1)
  expect(view.ramShortages).toBe(1)
  expect(view.atRiskBatches).toBe(1)
  expect(view.byMachineId(machineId)?.stage).toBe('安装完成')
  expect(view.byMachineId(machineId)?.seenAt).toBe(demoDeployment.machines[3].seenAt)
  expect(view.byMachineId(demoDeployment.machines[0].machineId)).toBe(undefined)
  for (const secret of [machineId, demoDeployment.origin, demoDeployment.session, demoDeployment.machines[0].mac])
    expect(JSON.stringify(view).includes(secret)).toBe(false)
  const revoked = { ...demoLab, devices: [{ id: demoLab.devices[0].id, machineId, state: 'revoked' }] }
  expect(deployOverview(d, revoked, now)?.byMachineId(machineId)).toBe(undefined)
  const duplicate = { ...demoLab, devices: [...demoLab.devices, { id: 'other', machineId }] }
  expect(deployOverview(d, duplicate, now)?.byMachineId(machineId)).toBe(undefined)
  expect(deployOverview(d, demoLab, now + 120_000)).toBe(undefined)
  expect(view.byMachineId(machineId)).toBe(undefined)
})

test('a session or authority change clears the last venue summary', () => {
  for (const lab of [{ operator: 8 }, { siteId: 'west' }, { siteRevision: 9 }, { permissions: { pair: false } }]) {
    const d = workspace()
    expect(deployOverview(d, { ...demoLab, ...lab }, now)).toBe(undefined)
    expect(deployOverview(d, demoLab, now)).toBe(undefined)
  }
  const d = workspace()
  expect(deployOverview({ ...d, owner: () => tid }, demoLab, now)).toBe(undefined)
  expect(deployOverview({ ...d, manager: () => false }, demoLab, now)).toBe(undefined)
  expect(deployOverview(d, demoLab, now)).toBe(undefined)
  const active = workspace()
  const rendered = computed(() => deployOverview(active, demoLab, now))
  expect(rendered()?.total).toBe(5)
  clearDeployOverview(active.owner)
  expect(rendered()).toBe(undefined)
})
