import { expect, open, test } from 'nsh/test'
import { demoDeployment, demoLab, demoScope, grant } from './deploy-fixture'
import { controllerURL, deployment, deploymentBlock, deploymentFilter, deploymentRows, deployProgress } from './deploy-model'
import { bySeat } from './lab-devices-model'

const fixture = './deploy-harness.tsx'
const key = 'd'.repeat(64)
const id = demoDeployment.batches[0].id
async function connected(width = 870) {
  const app = await open(fixture, { width, height: 980 })
  await app.press('id:deploy-toggle')
  await app.type('id:deploy-origin', demoDeployment.origin)
  await app.type('id:deploy-token', key)
  await app.press('id:deploy-connect')
  await app.waitFor('id:deploy-batch')
  return app
}

test('the physical join ignores IP and hostname collisions, revoked rows and ambiguous IDs', () => {
  const rows = deploymentRows(demoDeployment, demoLab)
  expect(rows[0].agent).toBe(undefined)
  expect(rows[3].agent?.id).toBe(demoLab.devices[0].id)
  expect(rows[3].issue).toBe(true)
  expect(deployProgress(rows[4].machine)).toBe(26)
  expect(deploymentFilter(rows, id, '', 'eligible').visible.length).toBe(2)
  expect(deploymentFilter(rows, id, '10.0.1.102', 'all').eligible.length).toBe(1)
  expect(deploymentFilter(rows, id, '10.0.1.104', 'all').visible.length).toBe(0)
  expect(deploymentFilter(rows, '', 'B-04', 'all').visible.length).toBe(1)
  const duplicate = { ...demoLab.devices[0], id: 'other' }
  const conflict = deploymentRows(demoDeployment, { ...demoLab, devices: [...demoLab.devices, duplicate] })
  expect(conflict[3].agent).toBe(undefined)
  expect(conflict[3].issue).toBe(true)
  const revoked = deploymentRows(demoDeployment, { ...demoLab, devices: [{ ...duplicate, state: 'revoked' }] })
  expect(revoked[3].agent).toBe(undefined)
})

test('scope, current publication, pairing and the chosen batch all gate enrollment', () => {
  const batch = demoDeployment.batches[0]
  expect(deploymentBlock(demoLab, batch)).toBe('')
  for (const change of [{ siteId: 'other' }, { agentAreas: ['B'] }, { needsRepublish: true }, { pairingUntil: 0 }, { published: null }])
    expect(!!deploymentBlock({ ...demoLab, ...change }, batch)).toBe(true)
  for (const url of ['https://x/path', 'https://k@x', 'https://x?token=bad', 'https://x#fragment', 'file:///tmp/f']) expect(controllerURL(url)).toBe('')
  expect(controllerURL(demoDeployment.origin)).toBe(demoDeployment.origin + '/')
  for (const invalid of [
    { ...demoDeployment, batches: [{ ...batch, siteId: 'other' }] },
    { ...demoDeployment, machines: [...demoDeployment.machines, demoDeployment.machines[0]] },
    { ...demoDeployment, origin: 'https://deploy.example.edu/?secret' },
  ]) {
    let rejected = false
    try { deployment(invalid, demoScope.server, demoScope.tid, demoScope.siteId) } catch { rejected = true }
    expect(rejected).toBe(true)
  }
  const seats = ['AB-02', 'A-101', 'A-11', 'A-02', 'AA-10', '', 'B-10', 'A-100'].map(seat => ({ seat }))
  expect(seats.sort(bySeat).map(a => a.seat).join(',')).toBe('A-02,A-11,A-100,A-101,AA-10,AB-02,B-10,')
})

test('pending seat-address moves are searchable and do not masquerade as confirmed network settings', () => {
  const next = { ...demoDeployment.machines[3], requestedSeat: 'B-05', requestedIP: '10.0.1.105/24' }
  const rows = deploymentRows({ ...demoDeployment, machines: [next] }, demoLab)
  expect(deploymentFilter(rows, '', '10.0.1.105', 'all').visible.length).toBe(1)
  expect(rows[0].warning).toContain('等待新地址确认')
  expect(rows[0].machine.report.ip).toBe('10.0.1.104')
  expect(deploymentRows(demoDeployment, { ...demoLab, pairingUntil: 0 }).some(row => row.eligible)).toBe(false)
})

test('only explicitly selected staged machines go to the native scoped enrollment action', async () => {
  const app = await connected()
  expect(app.texts().some(text => text.includes(key))).toBe(false)
  expect(app.shows('id:deploy-issue')).toBe(false)
  await app.press('id:deploy-batch')
  await app.press('text:一楼机房 · A 区 · 草稿 · aaaaaa')
  await app.press('id:deploy-pick-all')
  expect(app.texts()).toContain('授权 2 台')
  await app.type('id:deploy-search', '10.0.1.102')
  expect(app.enabled('id:deploy-issue')).toBe(false)
  await app.press('id:deploy-pick-all')
  await app.press('id:deploy-issue')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ action: 'desk.labDeployEnroll',
    body: { session: 'test-session', revision: 5, deployBatchId: id, pairArea: 'A', minutes: 60,
      targets: [{ machineId: 'PC-001ABF000002', revision: 2 }] }, siteId: 'east' }))
})

test('narrow machine details and verified-agent drilldown do not retain an earlier selection', async () => {
  const app = await connected(420)
  expect(app.shows('id:deploy-agent-PC-001ABF000001')).toBe(false)
  expect(app.texts()).toContain('多播接收 26%')
  await app.press('id:deploy-more-PC-001ABF000004')
  expect(app.texts()).toContain('未通过 · 打印 · 未找到 printfile')
  await app.press('id:lab-device-pick-' + demoLab.devices[1].id)
  await app.press('id:deploy-agent-PC-001ABF000004')
  expect(app.shows('id:lab-device-pick-' + demoLab.devices[1].id)).toBe(false)
  expect(app.shows('id:lab-device-pick-' + demoLab.devices[0].id)).toBe(true)
  expect(app.texts()).toContain('已选 0 台 · 当前筛选 1 台')
})

test('capacity details show effective throughput and a per-device RAM deficit after an inventory refresh', async () => {
  const app = await connected(420)
  expect(app.texts().some(t => t.includes('HTTP 预算'))).toBe(false)
  await app.press('id:fixture-limit')
  await app.press('id:deploy-refresh')
  expect(app.texts()).toContain('全场 HTTP 预算 100 MiB/s')
  await app.press('id:deploy-batch')
  await app.press('text:一楼机房 · A 区 · 草稿 · aaaaaa')
  expect(app.texts().some(t => t.includes('本批上限 80 MiB/s'))).toBe(true)
  expect(app.texts().some(t => t.includes('预计速率 32 MiB/s'))).toBe(true)
  expect(app.texts().some(t => t.includes('建议每批最多 1 台'))).toBe(true)
  await app.press('id:deploy-filter-issue')
  expect(app.texts()).toContain('内存缺口 2 GiB')
  await app.press('id:deploy-more-PC-001ABF000001')
  expect(app.texts()).toContain('可用内存 4 GiB · 需要 6 GiB · 缺少 2 GiB')
})

test('stale device or venue revisions never carry an earlier confirmation', async () => {
  const app = await connected()
  await app.press('id:deploy-batch')
  await app.press('text:一楼机房 · A 区 · 草稿 · aaaaaa')
  await app.press('id:deploy-pick-all')
  await app.press('id:fixture-change')
  await app.press('id:deploy-refresh')
  expect(app.enabled('id:deploy-issue')).toBe(false)
  await app.press('id:deploy-clear')
  await app.press('id:deploy-pick-all')
  await app.press('id:deploy-issue')
  await app.press('id:fixture-site')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain('未发送')
  expect(app.shows('id:deploy-batch')).toBe(false)
})

test('revocation uses Hydro when Deploy is unreachable and legacy pairing remains available', async () => {
  const app = await connected()
  await app.press('id:fixture-offline')
  await app.press('id:deploy-refresh')
  expect(app.shows('id:deploy-batch')).toBe(false)
  await app.press('id:deploy-revoke-' + grant)
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ action: 'desk.api',
    body: { siteRevision: 8, revision: 5, batchId: grant, action: 'deploy-revoke', siteId: 'east' }, siteId: undefined }))
  await app.press('id:fixture-legacy')
  expect(app.shows('id:deploy-toggle')).toBe(false)
  expect(app.shows('id:lab-agent-setup')).toBe(true)
  expect(app.shows('id:lab-pairing-start')).toBe(true)
})

test('online revocation pins the session, and release staff cannot see Deploy credentials', async () => {
  const app = await connected()
  await app.press('id:deploy-revoke-' + grant)
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ action: 'desk.labDeployRevoke',
    body: { revision: 5, batchId: grant, session: 'test-session' }, siteId: 'east' }))
  await app.press('id:fixture-permission')
  expect(app.shows('id:deploy-toggle')).toBe(false)
  expect(app.shows('id:lab-device-release')).toBe(true)
})

test('leaving the lab retains a read-only installation status only while authorized', async () => {
  const app = await connected()
  await app.press('id:fixture-center')
  expect(app.shows('id:deploy-batch')).toBe(false)
  expect(app.texts()).toContain('安装完成')
  for (const action of ['deploy-disconnect', 'fixture-permission']) {
    const cleared = await connected()
    await cleared.press('id:' + action)
    await cleared.press('id:fixture-center')
    expect(cleared.texts()).toContain('未知')
  }
})

test('private HTTP needs a separate explicit operator decision', async () => {
  const app = await open(fixture, { width: 450, height: 980 })
  await app.press('id:deploy-toggle')
  await app.type('id:deploy-origin', 'http://10.0.0.1')
  await app.type('id:deploy-token', key)
  expect(app.enabled('id:deploy-connect')).toBe(false)
  await app.press('id:deploy-lan')
  expect(app.enabled('id:deploy-connect')).toBe(true)
})
