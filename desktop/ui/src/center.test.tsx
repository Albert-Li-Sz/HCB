import { expect, open, test } from 'nsh/test'
import { bytes, resourceCards } from './center-host'
import { exampleCenter } from './center-fixture'
import { destination, filterTeams, indexTeams, versionRequest } from './center-model'
import { centerInterval, centerSync, historySize, hostInterval } from './center-sync'
import { permittedPage, type Page } from './navigation'
import { workspace } from './workspace'

const fixture = './center-harness.tsx'
const start = 1800000000000

test('only contest managers may enter the center and site actions never fall back to another venue', () => {
  expect(permittedPage('center')).toBe(false)
  expect(permittedPage('center', ['overview', 'control'], false, true)).toBe(false)
  expect(permittedPage('center', [], true, false, 'strictioi')).toBe(true)
  const d = workspace(async () => '{}', () => 'center', () => {}, () => {})
  const team = exampleCenter(start).teams[0]
  d.profile.set({ contest: {}, manager: true, siteAccess: [{ id: 'east' }] })
  expect(destination(d, team, 'device')).toBe(undefined)
  expect(destination(d, team, 'admission')?.tab).toBe('roster:-17')
  d.profile.set({ contest: {}, manager: true, siteAccess: [{ id: 'west' }] })
  expect(destination(d, team, 'device')?.siteId).toBe('west')
  expect(destination(d, team, 'seat')?.tab).toBe('seats')
  d.profile.set({ contest: {}, manager: false })
  expect(destination(d, team, 'admission')).toBe(undefined)
})

test('a problem filter counts only failing or unknown checks, with multiword search and negative team IDs', () => {
  const index = indexTeams(exampleCenter(start).teams)
  expect(filterTeams(index, '南城 -17 a-17', 'west', 'blocked', 'print').length).toBe(1)
  expect(filterTeams(index, '换机', 'west', '', 'device').length).toBe(1)
  expect(filterTeams(index, '南城', 'east', '', '').length).toBe(0)
  expect(filterTeams(index, '', '', '', 'device').length).toBe(1)
  expect(filterTeams(index, '', '', '', 'seat').length).toBe(0)
  expect(filterTeams(index, '南城', 'west', 'attention', 'submission')[0].team.uid).toBe(-18)
})

test('version operations pin the reviewed timestamp and stop when the contest opens', () => {
  const cc = exampleCenter(start).cc!, [stable, preview] = cc.channels
  expect(versionRequest(cc, stable, cc.opensAt - 1)).toBe(undefined)
  expect(versionRequest(cc, stable, cc.opensAt)?.action).toBe('freeze')
  expect(versionRequest(cc, preview, cc.beginAt)).toBe(undefined)
  const body = versionRequest(cc, preview, cc.beginAt - 1)
  expect(body?.action === 'release' && body.frozenAt).toBe(preview.frozenAt)
  delete preview.frozenAt
  expect(versionRequest(cc, preview, start)).toBe(undefined)
})

test('host cards distinguish unknown readings from zero and keep GPU models and rate scales separate', () => {
  const h = exampleCenter(start).host!
  h.gpus = [{ model: 'A', usagePercent: 42, memoryUsedBytes: 2000, memoryTotalBytes: 4096, temperatureC: 0, reason: null }]
  const previous = { ...h, cpu: { ...h.cpu, usagePercent: null }, gpus: [{ ...h.gpus[0], model: 'B' }] }
  const cards = resourceCards([previous, h])
  const value = (id: string) => cards.find(item => item.id === id)!
  expect(value('cpu').series[0]).toBe(null)
  expect(value('gpu-0').series[0]).toBe(null)
  expect(value('gpu-0').detail).toContain('0 °C')
  expect(value('rx').value).toBe('1 KiB/s')
  expect(value('tx').value).toBe('0 B/s')
  expect(value('tx').peak).toBe(value('rx').peak)
  expect(bytes(null)).toBe('—')
  expect(bytes(1024 ** 4)).toBe('1 TiB')
})

test('a simultaneous host poll and manual refresh serialize, and a late reply cannot revive the previous page', async () => {
  let now = start, active = true
  const paths: string[] = []
  let done: () => void = () => {}
  const monitor = centerSync(async path => {
    paths.push(path)
    if (path.includes('?')) await new Promise<void>(resolve => { done = resolve })
    return exampleCenter(now)
  }, () => active, () => now)
  const reload = async () => { await monitor.snapshot() }
  await reload()
  now += hostInterval
  const light = monitor.poll(reload)
  await monitor.poll(reload)
  const manual = reload()
  expect(paths.length).toBe(2)
  done()
  await Promise.all([light, manual])
  expect(paths.join()).toBe('control/center,control/center?view=host,control/center')
  now += hostInterval
  const late = monitor.poll(reload)
  monitor.clear()
  active = false
  done()
  await late
  now += centerInterval
  await monitor.poll(reload)
  expect(monitor.history().length).toBe(0)
  expect(paths.length).toBe(4)
})

test('history is bounded and a host-only 403 erases it without dropping the teams or retrying as an organizer', async () => {
  let now = start, reads = 0, deny = false
  const monitor = centerSync(async path => {
    reads++
    if (deny && path.includes('?')) throw Object.assign(Error('权限已撤销'), { status: 403 })
    return exampleCenter(now)
  }, () => true, () => now)
  const data = await monitor.snapshot()
  expect('host' in data).toBe(false)
  const reload = async () => { await monitor.snapshot() }
  for (let i = 0; i < historySize + 1; i++) { now += hostInterval; await monitor.poll(reload) }
  expect(monitor.history().length).toBe(historySize)
  await reload()
  expect(monitor.history().length).toBe(historySize)
  deny = true
  now += hostInterval
  await monitor.poll(reload)
  expect(monitor.permitted()).toBe(false)
  expect(monitor.history().length).toBe(0)
  const before = reads
  now += hostInterval
  await monitor.poll(reload)
  expect(reads).toBe(before)
  expect('teams' in data && Array.isArray(data.teams) && data.teams.length).toBe(3)
})

test('workspace clears host history and team data when access is revoked', async () => {
  let manager = true, page: Page = 'center'
  const d = workspace(async (_, raw) => {
    const { path } = JSON.parse(raw)
    return JSON.stringify({ data: path.endsWith('control/center') ? exampleCenter(start) :
      { manager, contest: { id: 'spring' }, jobs: ['overview'] } })
  }, () => page, next => { page = next }, () => {})
  d.user.set('manager')
  d.contest.set({ id: 'spring', title: '春季赛', count: 3, beginAt: '', endAt: '', manager: true })
  await d.refresh()
  expect(d.center.history().length).toBe(1)
  manager = false
  await d.refresh(true, true)
  expect(d.center.history().length).toBe(0)
  expect(d.data().teams).toBe(undefined)
  expect(d.allowed('center')).toBe(false)
  expect(page).toBe('home')
})

test('a pending CC receipt opens the incident report even in a mixed competition', async () => {
  const app = await open(fixture, { width: 820, height: 620 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('open-center')
  await click('center-team--18')
  await click('center-go-submission')
  await app.waitFor('CC 提交已收件 27 份 · 待查收 1 份。请按原回执核对。')
  expect(app.texts().some(value => value.includes('3 / 4 台已同步'))).toBe(true)
  await click('incident-toggle')
  await app.waitFor('id:incident-refresh', { state: 'gone' })
})

test('a site and issue filter lead to the affected venue and the device tab', async () => {
  const app = await open(fixture, { width: 820, height: 620 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('open-center')
  await click('center-site')
  await app.press('text:西校区')
  await app.waitFor('id:center-team-59', { state: 'gone' })
  await click('center-topic')
  await app.press('text:设备')
  await app.waitFor('id:center-team--18', { state: 'gone' })
  await click('center-team--17')
  await click('center-go-device')
  await app.waitFor('id:lab-tab-devices')
  expect(app.shows('西校区')).toBe(true)
  expect(app.shows('id:lab-agent-setup')).toBe(true)
})

for (const width of [820, 1200]) {
  test('the manager can filter and inspect a team, and open resource trends at width ' + width, async () => {
    const app = await open(fixture, { width, height: width === 820 ? 620 : 790,
      colorScheme: width === 820 ? 'dark' : 'light', reducedMotion: true })
    const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
    await click('open-center')
    await app.waitFor('id:center-query')
    expect(app.layout('id:center-tab-host')?.clipped).toBe(false)
    await click('center-state-blocked')
    expect(app.shows('id:center-team--18')).toBe(false)
    await app.type('id:center-query', '南城 A-17')
    await click('center-host-summary')
    await click('center-tab-teams')
    expect(app.value('id:center-query')).toBe('南城 A-17')
    expect(app.shows('id:center-team--18')).toBe(false)
    await click('center-team--17')
    await app.waitFor('id:center-go-device')
    expect(app.shows('换机后待确认')).toBe(true)
    await click('center-back')
    await click('center-reset')
    await click('center-team--18')
    expect(app.texts().some(t => t.includes('CC 回执已确认 2 份，待核对 1 份'))).toBe(true)
    await click('center-back')
    await click('center-host-summary')
    await app.waitFor('id:center-host-disk')
    for (const key of ['cpu', 'memory', 'disk', 'gpu', 'rx', 'tx'])
      expect(app.shows('id:center-host-' + key)).toBe(true)
    expect(app.shows('驱动未提供显卡数据')).toBe(true)
    expect(app.texts().some(t => t.includes('可用 39 GiB'))).toBe(true)
    await click('center-tab-services')
    await app.waitFor('3 / 4 在线')
    expect(app.shows('0 台可用')).toBe(true)
    await click('page-home')
    await app.waitFor('id:open-center')
    expect(app.shows('id:center-host-summary')).toBe(false)
  })
}

test('CC freeze and release each require confirmation and post only the selected channel and reviewed times', async () => {
  const app = await open(fixture, { width: 820, height: 620 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('open-center')
  await click('center-tab-cc')
  await click('center-cc-stable')
  await click('cancel-action')
  expect(app.shows('尚未核验')).toBe(true)
  await click('center-cc-stable')
  await click('do-action')
  await app.waitFor('稳定版 · 0.9.0')
  await click('center-cc-stable')
  await click('cancel-action')
  expect(app.shows('稳定版 · 0.9.0')).toBe(true)
  await click('center-cc-stable')
  await click('do-action')
  await app.waitFor('稳定版已恢复自动核验')
  expect(app.shows('预览版 · 0.10.0-rc.1')).toBe(true)
})

test('a mismatched CC reply never reports a successful freeze', async () => {
  const app = await open(fixture, { width: 820, height: 620, storage: { access: 'bad-ack' } })
  for (const id of ['open-center', 'center-tab-cc', 'center-cc-stable', 'do-action']) {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await app.waitFor('未能确认 CC 版本变更，请刷新后核对当前通道。')
  expect(app.shows('已冻结 CC 稳定版')).toBe(false)
  expect(app.enabled('id:center-cc-stable')).toBe(false)
})

test('changing pages clears local filters, and command search can open the host section directly', async () => {
  const app = await open(fixture, { width: 820, height: 620 })
  await app.waitFor('id:open-center')
  await app.press('id:open-center')
  await app.waitFor('id:center-query')
  await app.type('id:center-query', '南城')
  await app.press('id:page-home')
  await app.waitFor('id:open-center')
  await app.keyboard.press('mod+k')
  await app.waitFor('id:search')
  await app.type('id:search', 'GPU')
  await app.press('id:cmd-办赛中心  /  服务器资源')
  await app.waitFor('id:center-host-cpu')
  await app.press('id:center-tab-teams')
  await app.waitFor('id:center-query')
  expect(app.value('id:center-query')).toBe('')
})

test('a site operator has no center entry and a contest manager sees only business data', async () => {
  const site = await open(fixture, { width: 820, height: 620, storage: { access: 'site' } })
  await site.waitFor('id:alerts')
  expect(site.shows('id:open-center')).toBe(false)
  expect(site.shows('id:page-center')).toBe(false)
  const app = await open(fixture, { width: 820, height: 620, storage: { access: 'manager' } })
  await app.waitFor('id:open-center')
  await app.press('id:open-center')
  await app.waitFor('id:center-team--17')
  expect(app.shows('id:center-host-summary')).toBe(false)
  await app.press('id:center-tab-host')
  await app.waitFor('仅系统管理员可查看资源')
  expect(app.shows('id:center-host-cpu')).toBe(false)
})

test('load-balanced samples from different Hydro nodes never share a chart, even at the same timestamp', async () => {
  let node = '一号'
  const sync = centerSync(async () => {
    const data = exampleCenter(start)
    data.host!.nodeLabel = node
    return data
  }, () => true)
  await sync.snapshot()
  node = '二号'
  await sync.snapshot()
  expect(sync.history().length).toBe(1)
  expect(sync.history()[0].nodeLabel).toBe('二号')
})
