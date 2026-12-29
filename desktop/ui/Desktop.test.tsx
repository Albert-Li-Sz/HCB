import { test, open, expect } from 'nsh/test'
import { checkDue, activity, blank, blockUpdate, createStore, subset, type Job } from './src/model'
import { workspace } from './src/workspace'
import { linuxUpdates } from './src/linux'

test('a worker warning has one title-bar target and preserves restart', async () => {
  const app = await open('./AlertsHarness.tsx', { width: 820, height: 620 })
  await app.waitFor('id:service-alerts')
  expect(app.shows('id:print-status')).toBe(false)
  expect(app.shows('id:restart')).toBe(false)
  await app.press('id:service-alerts')
  await app.waitFor('id:restart')
  await app.press('id:close-alerts')
  expect(app.shows('id:restart')).toBe(false)
  await app.press('id:service-alerts')
  await app.press('id:restart')
  // The same dot is present before and after reconnecting. Wait for the
  // new notice before pinning it, since a changed notice closes the panel.
  await app.waitUntil(() => !!app.accessibility('id:service-alerts')?.label?.includes('授权已失效'))
  await app.press('id:service-alerts')
  await app.waitFor('id:alert-devices')
  await app.press('id:alert-devices')
  expect(app.shows('id:alert-devices')).toBe(false)
})

test('a pasted code warns before HTTP pairing and an old inspection cannot overwrite the new one', async () => {
  let finish!: (reply: string) => void
  const s = createStore(async (action, arg) => {
    expect(action).toBe('inspectPair')
    if (arg.endsWith('wait')) return new Promise<string>((resolve) => { finish = resolve })
    if (arg.endsWith('bad')) return JSON.stringify({ Error: '配对码不完整' })
    return JSON.stringify({ View: { host: 'lab.example:8080', plainHttp: arg.endsWith('http') } })
  })
  await s.setPairing('hcb-pair:http')
  expect(s.pairHint().includes('HTTP 连接 lab.example:8080')).toBe(true)
  expect(s.pairBlocked()).toBe(false)
  const old = s.setPairing('hcb-pair:wait')
  expect(s.pairBlocked()).toBe(true)
  await s.setPairing('hcb-pair:https')
  finish(JSON.stringify({ View: { host: 'previous', plainHttp: true } }))
  await old
  expect(s.pairHint()).toBe('')
  expect(s.pairBlocked()).toBe(false)
  await s.setPairing('hcb-pair:bad')
  expect(s.pairBlocked()).toBe(true)
  await s.setPairing('')
  expect(s.pairHint()).toBe('')
})

test('an old pairing can scan local queues but never trial print for another contest', async () => {
  let samples = 0
  const v = { ...blank(), connected: true, stationId: 'old', online: true, enabled: true }
  const s = createStore(async (action) => {
    if (action === 'sample') samples++
    return JSON.stringify({ View: v })
  })
  s.d.contest.set({ id: 'final', title: '决赛', count: 1, beginAt: '', endAt: '' })
  s.d.data.set({ station: { id: 'here' } })
  await s.send('refresh')
  expect(s.toast()).toBe('系统已识别 0 台打印机')
  expect(s.localStation()).toBe(false)
  expect(await s.send('sample', 'A4')).toBe(false)
  expect(samples).toBe(0)
  s.d.data.set({ station: { id: 'old' } })
  expect(s.localStation()).toBe(true)
})

test('a sample confirmation stays with its printer and a lost response never retries on rescan', async () => {
  const device = { name: 'A4', status: 'idle', enabled: true, receipt: false, mode: '', width: 0, queue: 0, virtual: false }
  let attempts = 0
  const v = { ...blank(), connected: true, stationId: 'here', online: true, enabled: true, devices: [device] }
  const s = createStore(async action => {
    if (action === 'sample') {
      attempts++
      return JSON.stringify({ View: v, Error: '试打结果未返回' })
    }
    return JSON.stringify({ View: v })
  })
  await s.send('snapshot')
  s.ask('sample', 'A4')
  s.view.set({ ...v, stationId: 'other' })
  expect(await s.confirmSample('A4')).toBe(false)
  s.view.set(v)
  s.ask('sample', 'A4')
  s.view.set({ ...v, devices: [{ ...device, receipt: true, width: 58 }] })
  expect(await s.confirmSample('A4')).toBe(false)
  expect(attempts).toBe(0)
  s.view.set(v)
  s.ask('sample', 'A4')
  expect(await s.confirmSample('A4')).toBe(false)
  expect(s.sampleResult()?.state).toBe('review')
  await s.rescan()
  expect(attempts).toBe(1)
  expect(s.sampleResult()?.state).toBe('review')
  expect(await s.confirmSample('A4')).toBe(false)
  expect(attempts).toBe(1)
  s.dismissSample()
  expect(s.sampleResult()).toBe(null)
})

test('the worker checks the station, queue, purpose and paper shown by the window before printing', async () => {
  const device = { name: 'A · 03', status: 'idle', enabled: true, receipt: true, mode: 'driver', width: 58, queue: 0, virtual: false }
  const v = { ...blank(), checkedSample: true, host: 'lab.example', connected: true, stationId: 'here', online: true, enabled: true, devices: [device] }
  const requests: string[] = []
  const s = createStore(async (action, arg) => {
    if (action !== 'snapshot') requests.push(action + ' ' + arg)
    return JSON.stringify({ View: v })
  })
  await s.send('snapshot')
  s.ask('sample', device.name)
  expect(await s.confirmSample(device.name)).toBe(true)
  expect(requests.length).toBe(1)
  expect(requests[0]).toBe('sampleChecked ' + JSON.stringify({
    host: v.host, stationId: 'here', name: device.name, receipt: true, width: 58, mode: 'driver',
  }))
  expect(s.sampleResult()?.state).toBe('queued')
})

test('an intake confirmation cannot resume a stale station, revoked role, scan failure or host hold', async () => {
  let starts = 0
  let station = { id: 'here', paused: false }
  const device = { name: 'A4', status: 'idle', enabled: true, receipt: false, mode: '', width: 0, queue: 0, virtual: false }
  const v = { ...blank(), connected: true, stationId: 'here', online: true, enabled: true, devices: [device] }
  const s = createStore(async action => {
    if (action === 'resume') starts++
    return JSON.stringify({ View: { ...v, paused: action !== 'resume' } })
  }, undefined, async () => JSON.stringify({ data: { station } }))
  s.d.contest.set({ id: 'final', title: '决赛', count: 1, beginAt: '', endAt: '', jobs: ['documents'] })
  s.area.set('documents')
  s.d.data.set({ station, activeRoles: ['documents'] })
  await s.send('snapshot')
  expect(s.canResume()).toBe(true)
  s.toggleIntake()
  expect(s.modal()).toBe('resume')
  expect(s.target()).toBe('here')
  expect(starts).toBe(0)
  s.open('')
  for (const patch of [{ revoked: true }, { online: false }, { scanError: 'CUPS' }, { devices: [] },
    { devices: [{ ...device, enabled: false }] }, { stationId: 'wrong' }]) {
    s.view.set({ ...v, ...patch })
    expect(s.canResume()).toBe(false)
    expect(await s.send('resume')).toBe(false)
  }
  s.view.set(v)
  s.d.data.set({ station, activeRoles: [] })
  expect(await s.send('resume')).toBe(false)
  s.d.data.set({ station, activeRoles: ['receipts'] })
  expect(s.canResume()).toBe(false)
  expect(await s.send('resume')).toBe(false)
  s.d.data.set({ station, activeRoles: ['documents'] })
  s.d.profile.set({ jobs: ['watch'] })
  expect(await s.send('resume')).toBe(false)
  s.d.profile.set({ jobs: ['documents'] })
  expect(await s.send('resume', 'another')).toBe(false)
  station = { id: 'here', paused: true }
  expect(await s.send('resume')).toBe(false)
  s.area.set('home')
  station = { id: 'other', paused: false }
  expect(await s.send('resume')).toBe(false)
  expect(starts).toBe(0)
  station = { id: 'here', paused: false }
  expect(await s.send('resume', 'here')).toBe(true)
  expect(starts).toBe(1)
})

test('a small workstation can copy a pending code and check its status without signing in', async () => {
  const app = await open('./AuthHarness.tsx', { width: 820, height: 620 })
  await app.waitFor('id:copy-auth-code')
  await app.press('id:copy-auth-code')
  await app.waitFor('已复制八位授权码，请在 Hydro 授权页粘贴')
  await app.press('id:check-auth')
  await app.waitFor('尚未收到确认，请在 Hydro 授权页完成授权')
  expect(app.shows('id:sign-out')).toBe(false)
}, 20000)

test('copy only the live eight digits and keep printing when cancelling a pending login', async () => {
  const writes: string[] = []
  const messages: string[] = []
  let stops = 0
  const d = workspace(async () => '{"data":{}}', () => 'services', () => {},
    (msg) => messages.push(msg), async () => { stops++ })
  d.base.set('https://oj.example.org/d/demo')
  d.code.set('00123456')
  d.expires.set(Date.now() + 180000)
  const write = async (v: string) => { writes.push(v); return 'written' as const }
  await d.copyCode(write)
  expect(writes.join()).toBe('00123456')
  await d.copyCode(async () => { throw Error('denied') })
  expect(messages.at(-1)?.includes('手动输入')).toBe(true)
  await d.copyCode(async () => 'requested')
  expect(messages.at(-1)?.includes('核对')).toBe(true)
  await d.copyCode(async () => 'failed')
  expect(messages.at(-1)?.includes('手动输入')).toBe(true)
  d.expires.set(Date.now() - 1)
  await d.copyCode(write)
  expect(writes.length).toBe(1)
  await d.disconnect()
  expect(d.code()).toBe('')
  expect(stops).toBe(0)
  d.user.set('staff')
  await d.disconnect()
  expect(stops).toBe(1)
})

test('Linux installer uses the verified version and reports actual bytes before handoff', async () => {
  const calls: string[] = []
  const updates = linuxUpdates(async (name, arg) => {
    calls.push(name + '/' + arg)
    if (name === 'deb.check') return JSON.stringify({ ok: true, info: { version: '0.5.1' } })
    if (name === 'deb.download') return JSON.stringify({ ok: true, progress: { received: 1234, total: 4096 } })
    return JSON.stringify({ ok: true })
  })
  expect((await updates.check('stable'))?.version).toBe('0.5.1')
  let written = 0
  await updates.download(({ received }) => { written = received })
  expect(written).toBe(1234)
  await updates.install()
  expect(calls.join(',')).toBe('deb.check/stable,deb.download/0.5.1,deb.progress/0.5.1,deb.install/0.5.1')
})

test('portable updates reveal the verified download without stopping printing', async () => {
  for (const format of ['AppImage', 'tar.gz']) {
    const calls: string[] = []
    const api = linuxUpdates(async (action) => {
      calls.push(action)
      return JSON.stringify({ ok: true, info: { version: '1.0.0', format } })
    })
    const s = createStore(async () => { calls.push('print'); return '' }, api)
    await s.check()
    await s.download()
    expect(s.portable()).toBe(true)
    await s.install()
    expect(s.stage()).toBe('downloaded')
    expect(calls.join(',')).toBe('deb.check,deb.download,deb.install')
  }
})

test('award confirmation rechecks the live session and job before showing the selected winner', async () => {
  let revoked = false
  let status = 200
  let shown = 0
  const contest = { id: 'final', title: '决赛', count: 2, beginAt: '', endAt: '' }
  const d = workspace(
    async (_, args) => {
      const { path } = JSON.parse(args)
      if (path.endsWith('control/data'))
        return JSON.stringify({ data: { contest, jobs: revoked ? ['resolver'] : ['ceremony'] } })
      expect(path.endsWith('/show/playback?desktop=1')).toBe(true)
      return JSON.stringify(status === 200 ? { data: {} } : { code: status, error: '会话已失效' })
    },
    () => 'ceremony',
    () => {},
    () => {},
  )
  d.contest.set(contest)
  d.session.set('show')
  d.data.set({ scriptSession: 'show', script: { segments: [] } })
  const confirm = () => d.publishAward('show', () => { shown++ })
  expect(await confirm()).toBe(true)
  revoked = true
  expect(await confirm()).toBe(false)
  revoked = false
  status = 503
  expect(await confirm()).toBe(false)
  expect(d.session()).toBe('show')
  status = 410
  expect(await confirm()).toBe(false)
  expect(d.session()).toBe('')
  expect(d.data().script).toBe(null)
  status = 200
  expect(await confirm()).toBe(false)
  expect(shown).toBe(1)
})

test('off-page outputs survive timeouts but stop on a DQ or loss of the corresponding job', async () => {
  let status = 200
  let jobs = ['screens', 'ceremony']
  const contest = { id: 'final', title: '决赛', count: 2, beginAt: '', endAt: '' }
  const d = workspace(
    async (_, args) => {
      const { path } = JSON.parse(args)
      if (path.endsWith('control/data')) return JSON.stringify({ data: { contest, jobs } })
      expect(path.endsWith('/show/playback?desktop=1')).toBe(true)
      return JSON.stringify({ code: status, error: '同步失败' })
    },
    () => 'services',
    () => {},
    () => {},
  )
  d.contest.set(contest)
  d.user.set('staff')
  d.session.set('show')
  d.token.set('token')
  d.award.set({ display: 'stage', title: '冠军', name: 'A', school: '', extras: '' })
  d.projection.set([{ display: 'hall', src: 'screen', name: '主屏' }])
  for (status of [0, 408, 429, 503]) {
    await d.checkOutputs()
    expect(d.award()?.name).toBe('A')
    expect(d.projection().length).toBe(1)
  }
  status = 410
  await d.checkOutputs()
  expect(d.award()).toBe(null)
  expect(d.session()).toBe('')
  expect(d.token()).toBe('')
  expect(d.projection().length).toBe(1)
  jobs = ['ceremony']
  await d.checkOutputs()
  expect(d.projection().length).toBe(0)
})

test('temporary sync failures preserve the stage until recovery, revocation or deletion', async () => {
  for (const [page, invalid] of [['ceremony', 403], ['resolver', 404], ['ceremony', 410], ['resolver', 410]] as const) {
    let status = 200
    const contest = { id: 'spring', title: '春季赛', count: 1, beginAt: '', endAt: '' }
    const d = workspace(
      async (_, args) => {
        const { path } = JSON.parse(args)
        if (path.endsWith('control/data')) return JSON.stringify({ data: { contest, jobs: [page] } })
        if (path.includes('/playback')) {
          if (status !== 200) return JSON.stringify({ code: status || undefined, error: '同步失败' })
          return JSON.stringify({ data: { playback: { revision: 42 } } })
        }
        return JSON.stringify({ data: { sessions: [{ id: 'show' }], script: {} } })
      },
      () => page,
      () => {},
      () => {},
    )
    d.user.set('operator')
    d.contest.set(contest)
    d.session.set('show')
    d.token.set('control')
    await d.refresh()
    expect(d.data().playback.revision).toBe(42)
    d.award.set({ display: 'hall', title: '金奖', name: '云帆', school: '学校', extras: '' })
    for (status of [0, 408, 429, 503]) {
      await d.refresh(true)
      expect(d.error().includes('同步失败')).toBe(true)
      expect(d.session()).toBe('show')
      expect(d.token()).toBe('control')
      expect(d.award()?.title).toBe('金奖')
      expect(d.data().playback.revision).toBe(42)
      expect(d.updated() > 0).toBe(true)
    }
    status = 200
    await d.refresh(true)
    expect(d.error()).toBe('')
    status = invalid
    await d.refresh(true)
    expect(d.session()).toBe('')
    expect(d.token()).toBe('')
    expect(d.award()).toBe(null)
    expect(d.updated()).toBe(0)
  }
})

test('editor refresh keeps the last view on a timeout and clears it on loss of access', async () => {
  for (const page of ['director', 'devices', 'seats'] as const) {
    const contest = { id: 'final', title: '决赛', count: 1, beginAt: '', endAt: '', manager: true }
    let status = 200
    const d = workspace(
      async (_, args) => {
        const { path } = JSON.parse(args)
        if (path.endsWith('control/data')) return JSON.stringify({ data: { contest, jobs: ['director', 'documents', 'presence'] } })
        if (status !== 200) return JSON.stringify({ code: status, error: '连接中断' })
        return JSON.stringify({ data: { revision: 'keep' } })
      },
      () => page,
      () => {},
      () => {},
    )
    d.user.set('operator')
    d.contest.set(contest)
    await d.refresh()
    expect(d.data().revision).toBe('keep')
    for (status of [0, 408, 429, 503]) {
      await d.refresh(true)
      expect(d.error().includes('连接中断')).toBe(true)
      expect(d.updated() > 0).toBe(true)
      expect(d.data().revision).toBe('keep')
    }
    status = 200
    await d.refresh(true)
    expect(d.error()).toBe('')
    status = 403
    await d.refresh(true)
    expect(d.updated()).toBe(0)
    expect(!!d.data().revision).toBe(false)
  }
})

const job: Job = {
  kind: 'document',
  id: 'case-a',
  printer: 'laser',
  title: 'alpha.cpp',
  at: 3600000,
  state: 'report',
  detail: '',
}

test('updater keeps channels separate, including pending downloads', async () => {
  const channels: string[] = []
  let installs = 0
  const s = createStore(async () => '', {
    async check(channel) {
      channels.push(channel)
      return { version: '0.4.0-beta.1', canInstall: true, shell: true, url: '' }
    },
    async download() {},
    async install() {
      installs++
    },
  })
  expect(s.autoCheck()).toBe(true)
  expect(checkDue(100, 100 + 43199999)).toBe(false)
  expect(checkDue(100, 100 + 43200000)).toBe(true)
  await s.check()
  expect(s.stage()).toBe('failed')
  await s.changeChannel()
  expect(s.modal()).toBe('update')
  s.open('')
  expect(s.stage()).toBe('found')
  await s.download()
  expect(s.stage()).toBe('downloaded')
  await s.changeChannel()
  await s.install()
  expect(installs).toBe(0)
  expect(channels).toEqual(['stable', 'preview', 'stable'])
})

test('filters, time boundaries and safe update rules', () => {
  const ready = { ...blank(), connected: true, paused: false }
  expect(blockUpdate(ready).length > 0).toBe(true)
  expect(blockUpdate({ ...ready, paused: true, jobs: [job] }).length > 0).toBe(true)
  expect(blockUpdate({ ...ready, paused: true, jobs: [{ ...job, state: 'done' }] })).toBe('')
  expect(subset([job], 'pending', ' LASER ')).toEqual([job])
  expect(subset([job], 'receipt', '')).toEqual([])
  const b = activity([job, { ...job, at: 1 }, { ...job, at: 3600001 }], 3600000)
  expect(b.length).toBe(12)
  expect(b.reduce((sum, bin) => sum + bin.document, 0)).toBe(1)
})

test('signed update path refuses active service, handles errors and restores the worker', async () => {
  const calls: string[] = []
  const v = { ...blank(), connected: true, paused: false }
  const s = createStore(
    async (action) => {
      calls.push(action)
      return JSON.stringify({ View: v })
    },
    {
      async check() {
        return { version: '0.3.1', canInstall: true, url: '', shell: true }
      },
      async download(progress) {
        progress({ received: 4, total: 8 })
      },
      async install() {
        throw Error('simulated installer failure')
      },
    },
  )
  await s.send('boot')
  await s.check()
  await s.download()
  expect(s.progress()).toBe(50)
  await s.install()
  expect(calls).toEqual(['boot'])
  v.paused = true
  await s.send('snapshot')
  await s.install()
  expect(calls).toEqual(['boot', 'snapshot', 'stopForUpgrade', 'restart'])
  expect(s.stage()).toBe('failed')
  expect(await s.send('snapshot')).toBe(true)
})

test('failed verification never stops local printing', async () => {
  const s = createStore(
    async () => {
      throw Error('unexpected IPC')
    },
    {
      async check() {
        return { version: '0.3.1', canInstall: true, url: '', shell: true }
      },
      async download() {
        throw Error('verification failed')
      },
      async install() {
        throw Error('unexpected installation')
      },
    },
  )
  await s.check()
  await s.download()
  await s.install()
  expect(s.stage()).toBe('failed')
  expect(s.offline()).toBe(false)
})

for (const [width, height] of [
  [1200, 790],
  [820, 620],
]) {
  test('trial, paper check, intake, queue and printer settings stay in document printing ' + width, async () => {
    const app = await open('./EventHarness.tsx', { width, height })
    const click = async (id: string) => {
      await app.waitFor('id:' + id)
      await app.press('id:' + id)
    }
    await click('event-' + 'a'.repeat(24))
    await click('nav-onsite')
    await click('page-documents')
    await app.waitFor('接入工作站  ·  仅未分区')
    await app.type('id:station-area', 'A，B、A')
    await app.waitFor('只接收座位以 A、B 开头的任务。')
    await click('station-rest')
    await app.type('id:station-area', 'X'.repeat(17))
    await app.waitFor('每个座位前缀最多 16 个字符，多个前缀请用逗号分隔。')
    await click('station-all')
    await app.waitFor('接入工作站  ·  所有座位')
    await app.waitFor('接收所有座位的任务，包括未填写座位的队伍。')
    await app.type('id:station-name', 'X'.repeat(41))
    await app.waitFor('工作站名称不能超过 40 个字符。')
    await app.keyboard.press('mod+a')
    await app.type('id:station-name', '西区工作站')
    await app.waitFor('接收所有座位的任务，包括未填写座位的队伍。')
    await click('station-connect')
    await app.waitFor('id:scan')
    await click('sample-A4 · 西区')
    await click('confirm')
    await app.waitFor('id:sample-resume')
    expect(app.shows('id:take-paper1')).toBe(true)
    await click('sample-resume')
    await click('cancel')
    await app.waitFor('id:sample-resume')
    await click('sample-resume')
    await click('confirm')
    await app.waitFor('暂停接单')
    expect(app.shows('id:sample-resume')).toBe(false)
    await click('manage-printers')
    expect(app.shows('id:scan')).toBe(false)
    await click('print-status')
    await app.waitFor('id:scan')
    expect(app.shows('id:take-paper1')).toBe(true)
    await click('pending-jobs')
    await app.waitFor('本机待处理')
    expect(app.shows('id:job-local-document')).toBe(true)
    expect(app.shows('id:job-local-receipt')).toBe(false)
    expect(app.shows('id:take-paper1')).toBe(true)
    await click('pending-jobs')
    await app.waitFor('任务记录')
    expect(app.shows('id:take-paper1')).toBe(true)
  })
  test('paused local intake is actionable across the contest workspace ' + width, async () => {
    const app = await open('./EventHarness.tsx', { width, height })
    const click = async (id: string) => {
      await app.waitFor('id:' + id)
      await app.press('id:' + id)
    }
    await click('event-' + 'a'.repeat(24))
    await click('nav-onsite')
    await click('station-connect')
    await app.waitFor('id:toggle')
    await click('page-documents')
    await app.waitFor('id:take-paper1')
    await click('manage-printers')
    await app.waitFor('id:scan')
    expect(app.shows('id:take-paper1')).toBe(true)
    await click('manage-printers')
    expect(app.shows('id:scan')).toBe(false)
    await app.waitFor('请先开始接单')
    expect(app.shows('本场未开启气球配送，对应任务暂停分发。')).toBe(false)
    expect(app.shows('id:station-control')).toBe(false)
    await click('toggle')
    await click('cancel')
    await app.waitFor('请先开始接单')
    await click('print-status')
    await click('confirm')
    await app.waitFor('暂停接单')
    await click('take-paper1')
    await click('do-action')
    await app.waitFor('已接管')
    await click('page-receipts')
    await app.waitFor('id:balloon-intake')
    expect(app.shows('id:station-control')).toBe(false)
    expect(app.shows('id:take-paper2')).toBe(false)
    await click('toggle')
    await click('nav-jobs')
    await app.waitFor('请先开始接单')
    await click('toggle')
    await click('cancel')
    await click('manage-printers')
    await app.waitFor('id:scan')
    await click('purpose-Thermal')
    await click('local-receipt-58-Thermal')
    await app.waitFor('就绪  ·  队列 0  ·  气球小票  ·  58 mm  ·  DRIVER')
    await click('local-disable-Thermal')
    await app.waitFor('就绪  ·  队列 0')
    await click('purpose-Thermal')
    expect(app.shows('本机 · 本机')).toBe(false)
    await app.waitFor('暂停派单')
    await click('host-pause')
    await app.waitFor('暂停向这台主机派单')
    await click('do-action')
    await app.waitFor('id:resume-host')
    await app.waitFor('本机也暂停了接单。先点「恢复派单」，再点「开始接单」。')
    await click('page-documents')
    await app.waitFor('id:take-paper2')
    expect(app.shows('id:toggle')).toBe(true)
    await click('resume-host')
    await app.waitFor('恢复向这台主机派单')
    await click('cancel-action')
    await click('resume-host')
    await click('do-action')
    await app.waitFor('请先开始接单')
    await click('toggle')
    await click('cancel')
    await click('nav-home')
    await click('page-equipment')
    await app.waitFor('id:toggle')
    await click('nav-services')
    await app.waitFor('id:toggle')
  }, 30000)
  test(
    'pair, demo, filters, trial ticket, settings and safe exit ' + width,
    async () => {
      const app = await open('./Harness.tsx', { width, height })
      await app.waitFor('id:demo')
      await app.type('id:pairing', 'invalid')
      await app.press('id:pair')
      await app.waitFor('id:service-alerts')
      expect(app.shows('请输入 hcb-pair: 配对码')).toBe(false)
      await app.press('id:service-alerts')
      await app.waitFor('请输入 hcb-pair: 配对码')
      await app.press('id:dismiss-error')
      expect(app.shows('id:service-alerts')).toBe(false)
      await app.press('id:demo')
      await app.waitFor('id:toggle')
      await app.press('id:toggle')
      expect(app.shows('开始接单')).toBe(true)
      await app.press('id:toggle')
      await app.press('id:nav-onsite')
      await app.press('id:tab-receipt')
      expect(app.shows('id:sample-Laser A4 · 01')).toBe(false)
      await app.press('id:sample-Ticket 80 · 02')
      await app.press('id:nav-jobs')
      await app.press('id:tab-receipt')
      await app.type('id:query', 'sample')
      await app.press('id:job-sample')
      await app.waitFor('演练完成，未实际打印')
      await app.press('id:close')
      await app.press('id:nav-settings')
      await app.press('id:check')
      await app.waitFor('id:update-skip')
      await app.press('id:update-skip')
      await app.press('id:check')
      await app.waitFor('id:update-later')
      await app.press('id:update-later')
      await app.waitFor('下载更新')
      await app.press('id:preview')
      await app.waitFor('id:update-download')
      await app.press('id:update-download')
      await app.waitFor('已校验更新包，可以安装。')
      expect(app.shows('打开系统安装器') || app.shows('安装并重启')).toBe(true)
      await app.press('id:check')
      await app.press('id:cancel')
      await app.press('id:nav-home')
      await app.press('id:leave')
      await app.waitFor('id:demo')
    },
    30000,
  )
}
test('command palette filtering and pairing help', async () => {
  const app = await open('./Harness.tsx', { width: 1000, height: 700 })
  await app.waitFor('id:commands')
  await app.press('id:commands')
  await app.type('id:search', '设置')
  await app.press('id:cmd-设置')
  await app.waitFor('id:check')
  await app.press('id:nav-home')
  await app.press('id:guide')
  await app.press('id:close')
  expect(app.shows('id:pair')).toBe(true)
})
test('task search opens the right section and preserves unsaved edits', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.press('id:event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  const find = async (query: string) => {
    await app.press('id:commands')
    await app.type('id:search', query)
  }
  await find('打印队列')
  await app.press('id:cmd-现场服务  /  文档打印')
  await app.waitFor('id:station-connect')
  await find('发公告')
  await app.keyboard.press('enter')
  await app.waitFor('id:notice')
  await find('比赛 延时')
  await app.press('id:cmd-比赛配置  /  赛程与题单')
  await app.waitFor('id:set-endAt')
  await find('参赛入口')
  await app.press('id:cmd-比赛配置  /  参赛方式')
  await app.waitFor('id:set-mode-cc')
  await app.press('id:set-mode-cc')
  await find('重测')
  await app.press('id:cmd-裁判工作台  /  异常处理')
  await app.waitFor('放弃未保存的设置')
  await app.press('id:cancel-action')
  expect(app.shows('id:set-warmup')).toBe(true)
})

import { defaultKeys, nav, rebindKeys, validKeys, permittedPage, landing } from './src/navigation'
import { outputURL, type RecordData } from './src/workspace'
import { feedPage, matchingFeeds, refreshFeeds } from './src/feeds'
test('monitor refresh only reuses the live page after an exact revision match', async () => {
  const revision = 'a'.repeat(64)
  const previous = { revision, devices: [{ id: '1' }] }
  const content = await refreshFeeds(async path => {
    expect(path.endsWith('&since=' + revision)).toBe(true)
    return { unchanged: true, revision }
  }, previous)
  expect(content === previous).toBe(true)
  const gone = await refreshFeeds(async () => ({ devices: [] }), previous)
  expect(gone.devices.length).toBe(0)
  const old = await refreshFeeds(async path => {
    expect(path.endsWith('&since=0')).toBe(true)
    return { devices: [{ id: '2' }] }
  }, gone)
  expect(old.devices[0].id).toBe('2')
  for (const state of [undefined, previous]) {
    let rejected = false
    try {
      await refreshFeeds(async () => ({ unchanged: true, revision: 'b'.repeat(64) }), state)
    } catch { rejected = true }
    expect(rejected).toBe(true)
  }
})
const groupFeeds = (devices: RecordData[], stream: string, prefix: string, group: number, limit: number) =>
  feedPage(matchingFeeds(devices, stream, prefix), stream, group, limit)

test('51 native destinations and output-only URLs, camera groups are disjoint and wrap', () => {
  const pages = nav.flatMap((g) => g.tabs.map((t) => t.id))
  expect(nav.length).toBe(10)
  const changed = rebindKeys(defaultKeys, 0, 'screens')
  expect(validKeys(changed)).toBe(true)
  expect(changed[6]).toBe('home')
  expect(defaultKeys[0]).toBe('home')
  expect(validKeys(['unknown', ...changed.slice(1)])).toBe(false)
  expect(new Set(pages).size).toBe(51)
  expect(pages.length).toBe(51)
  expect(nav[0].tabs.find(tab => tab.id === 'center')?.name).toBe('办赛中心')
  expect(permittedPage('center', [], true)).toBe(true)
  expect(permittedPage('center', ['overview', 'control'], false, true)).toBe(false)
  for (const page of ['workbench','qualification','divisions','lab','sites','floor','copy','audit','staff','archive'] as const)
    expect(pages.includes(page)).toBe(true)
  const id = 'a'.repeat(24),
    origin = 'https://oj.example',
    path = '/d/test/contest/' + id + '/screen/' + '0'.repeat(64) + '/resolver'
  expect(outputURL(origin + '/d/test', id, path)).toBe(origin + path)
  for (const bad of [
    'https://another.example',
    path + '/../../control',
    path + '?next=abc',
    path.replace('/test/', '/other/'),
    '/d/test/contest/' + id + '/live',
  ]) {
    expect(outputURL(origin + '/d/test', id, bad)).toBe('')
  }
  const devices = Array.from({ length: 500 }, (_, i) => ({
    id: String(i),
    online: i !== 15,
    seat: 'A-' + i,
    streams: i === 40 ? ['screen'] : ['screen', 'webcam'],
  }))
  const first = groupFeeds(devices, 'webcam', 'a-', 0, 20),
    last = groupFeeds(devices, 'webcam', 'A-', 24, 20)
  expect(first.count).toBe(25)
  expect(first.total).toBe(498)
  expect(last.feeds.length).toBe(18)
  expect(groupFeeds(devices, 'webcam', 'A-', 25, 20).feeds).toEqual(first.feeds)
  expect(groupFeeds(devices, 'screen', 'B', 0, 4).total).toBe(0)
  expect(groupFeeds(devices, 'screen', 'B、*', 0, 4).total).toBe(499)
})

test('staff choose a contest, rank, step a rehearsal, review awards and cancel a sensitive action', async () => {
  const app = await open('./EventHarness.tsx', { width: 1200, height: 790 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  await click('nav-ranking')
  await app.waitFor('云帆')
  await click('page-exports')
  await click('reconcile-check')
  await app.waitFor('— · 待查收，未绑定记录')
  await click('reconcile-tab-media')
  await app.waitFor('缺失 4.5 秒 · 补回 2.5 秒')
  await click('reconcile-tab-reports')
  await click('reconcile-new')
  await app.type('id:set-title', '临时掉线')
  await app.type('id:set-owner', '技术组')
  await app.type('id:set-impact', '一队')
  await app.type('id:issue-reproduce', '切换网络')
  await click('reconcile-save')
  await app.waitFor('id:reconcile-edit-review1')
  await click('save-reconcile')
  await click('do-action')
  await app.waitFor('已保存到 Downloads/HCB/核对报告.json')
  await click('save-cdp')
  await click('cancel-action')
  await click('page-resolver')
  await click('load-show')
  await click('next-step')
  await app.waitFor('步骤 2 / 3')
  await click('back-step')
  await app.waitFor('步骤 1 / 3')
  await click('page-ceremony')
  await app.waitFor('id:award-display')
  await click('nav-services')
  await click('sign-out')
  await click('do-action')
  await app.waitFor('id:authorize')
  expect(app.shows('id:sign-out')).toBe(false)
}, 50000)

test('admin at a small desk can configure an individual login and operate a different printer host', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-onsite')
  await app.waitFor('本机打印机 · 已识别 2 台')
  await app.waitFor('系统默认  ·  就绪  ·  队列 0')
  await click('scan')
  await app.waitFor('id:station-connect')
  await click('manage-host-west')
  await click('host-test-resolve-waiting')
  await app.waitFor('取消待领取的试打')
  await click('cancel-action')
  await click('host-test-resolve-lost')
  await app.waitFor('确认试打已结束')
  await click('cancel-action')
  await click('host-edit')
  await click('host-save')
  expect(app.shows('id:cancel-action')).toBe(false)
  expect(app.shows('id:host-name')).toBe(false)
  await click('host-edit')
  await app.type('id:host-name', '西区备机')
  await click('host-save')
  await app.waitFor('已更新工作站名称')
  expect(app.shows('id:cancel-action')).toBe(false)
  await click('host-edit')
  await app.type('id:host-prefixes', 'A')
  await click('host-save')
  await app.waitFor('保存主机设置')
  await click('cancel-action')
  await click('host-remove')
  await app.waitFor('删除打印主机')
  await click('cancel-action')
  await click('page-seats')
  await click('seat-new')
  await app.waitFor('id:seat-room')
  await click('seat-cancel')
  await click('seat-edit-83')
  await click('seat-mode-ip')
  await click('seat-save')
  await app.waitFor('确认改派机位')
  await click('do-action')
  await app.waitFor('已保存机位')
  await click('seat-remove-83')
  await click('cancel-action')
  await app.waitFor('id:seat-edit-83')
})

test('director programs both PVP slots, edits the short ticker and can cancel on-air deletion', async () => {
  const app = await open('./EventHarness.tsx', { width: 1040, height: 740 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-broadcast')
  await click('page-director')
  await click('team-mixer')
  await click('layout-teamPVP')
  await click('team-name')
  await click('team-name-A07')
  await click('slot-PVP_BOTTOM')
  await click('team-name')
  await click('team-name-B15')
  await click('team-show')
  await click('do-action')
  await app.waitFor('已更新队伍画面')
  await click('team-mixer')
  await click('settings-queue')
  await click('queue-row')
  await click('widget-save')
  await click('cancel-action')
  await click('widget-cancel')
  await click('director-settings')
  await click('choose-overview')
  await app.waitFor('id:overview-count')
  await click('widget-cancel')
  await click('widget-close')
  await click('hide-teamView/SINGLE')
  await click('do-action')
  await app.waitFor('导播指令已提交')
  await click('material-edit-0')
  await app.waitFor('id:material-copy')
  await app.waitFor('左栏文字')
  await click('material-save')
  await click('do-action')
  await app.waitFor('已更新素材')
  await click('material-delete-0')
  await app.waitFor('下屏并删除素材')
  await click('cancel-action')
  await click('ticker-short')
  await click('ticker-type-clock')
  await click('clock-countdown')
  await click('material-title')
  await app.waitFor('id:title-preset')
  await click('load-media')
  await click('media-library')
  await click('media-library-team.svg')
  await click('highlights')
  await app.waitFor('id:highlight-ttl')
})

test('each remote screen has its own controls, removal can be cancelled, other screens survive', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-screens')
  await click('page-switcher')
  await click('screen-source-hall')
  expect(app.shows('id:screen-kind')).toBe(false)
  expect(app.shows('id:source-other-resolver')).toBe(false)
  await click('board-hall-junior')
  await click('do-action')
  await app.waitFor('已更新「礼堂主屏」的输出画面')
  await click('screen-source-hall')
  await click('source-hall-resolver')
  await click('do-action')
  await app.waitFor('id:screen-source-hall')
  await click('delete-screen-hall')
  await click('cancel-action')
  await click('delete-screen-hall')
  await click('do-action')
  await app.waitFor('已删除「礼堂主屏」')
  await app.waitFor('id:screen-source-other')
  expect(app.shows('id:screen-source-hall')).toBe(false)
}, 50000)

test('rehearsal can be removed after stepping and its control state is cleared', async () => {
  const app = await open('./EventHarness.tsx', { width: 1200, height: 790 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-ranking')
  await click('page-resolver')
  await click('delete-session-show')
  await click('cancel-action')
  await click('load-show')
  await click('next-step')
  await app.waitFor('步骤 2 / 3')
  await click('delete-current')
  await click('do-action')
  await app.waitFor('尚未创建滚榜会话')
  expect(app.shows('id:next-step')).toBe(false)
}, 50000)

test('Markdown drafts stay separate by question and public visibility, before and after confirmation', async () => {
  const app = await open('./EventHarness.tsx', { width: 1200, height: 790 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-jury')
  await click('page-desk')
  await click('reply-q1')
  await app.type('id:reply', '**private**\n\n- 100')
  await app.waitFor('id:reply-preview')
  await click('reply-q2')
  expect(app.shows('id:reply-preview')).toBe(false)
  await click('desk-announcements')
  expect(app.shows('id:notice-preview')).toBe(false)
  await app.type('id:notice', '## Announcement\n\n- 200')
  await app.waitFor('id:notice-preview')
  await click('notice-send')
  await app.waitFor('向全场发布公告')
  await app.waitFor('将通知全部参赛队，可在公告列表核对送达情况。')
  await click('cancel-action')
  await click('notice-important')
  await click('notice-send')
  await app.waitFor('全场可见，仅通知已订阅的队伍，无需确认。')
  await click('cancel-action')
  await click('notice-important')
  await click('desk-pending')
  await click('reply-q1')
  await app.waitFor('id:reply-preview')
  await click('reply-send')
  await app.waitFor('私下回复 云帆')
  await click('do-action')
  await app.waitFor('已私下回复')
  await click('desk-announcements')
  await app.waitFor('id:notice-preview')
  await click('notice-send')
  await click('do-action')
  await app.waitFor('已发布公告')
  expect(app.shows('id:notice-preview')).toBe(false)
  await app.waitFor('已确认 1 / 2 队')
  await click('missing-notice')
  await app.waitFor('A02 星火')
  await click('remind-notice')
  await app.waitFor('仅发送给仍未确认该版本的队伍（当前 1 队）。')
  await click('do-action')
  await app.waitFor('已处理提醒，请核对确认名单')
  expect(app.shows('已确认 1 / 2 队')).toBe(true)
  await click('edit-announcement-notice')
  await app.waitFor('id:correction-preview')
  await app.type('id:correction', 'Updated notice')
  await click('correction-send')
  await app.waitFor('更正比赛页公告')
  await app.waitFor('id:do-action')
  await click('cancel-action')
  await click('cancel-correction')
  await click('edit-announcement-notice')
  await app.waitFor('id:correction-preview')
  await app.type('id:correction', 'Corrected')
  await click('correction-send')
  await click('do-action')
  await app.waitFor('已更正公告')
  expect(app.shows('id:correction')).toBe(false)
  await click('remove-announcement-notice')
  await app.waitFor('撤下比赛页公告')
  await click('cancel-action')
  await app.type('id:notice', 'unsent draft')
  await click('nav-events')
  await click('event-' + 'b'.repeat(24))
  await app.waitFor('将清空尚未发送的答疑和公告草稿，再进入「监考岗位演练」。')
  await click('cancel-action')
  await click('nav-jury')
  await click('page-desk')
  await click('desk-announcements')
  await app.waitFor('id:notice-preview')
}, 50000)

test('small native window can reach the screen, director, monitoring, jury and service controls', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  await click('nav-screens')
  await app.waitFor('id:screen-code')
  await click('page-displays')
  await app.waitFor('id:screen-kind')
  await click('page-switcher')
  await app.waitFor('礼堂主屏')
  await click('nav-broadcast')
  await click('page-director')
  await app.waitFor('预览输出')
  await click('director-filter')
  expect(app.shows('id:widget-statistics')).toBe(false)
  await click('widget-scoreboard')
  await app.waitFor('撤下实时榜单')
  await click('cancel-action')
  await click('director-filter')
  await app.waitFor('id:widget-statistics')
  await click('page-obs')
  await app.waitFor('复制浏览器源')
  await click('nav-watch')
  await click('page-patrol')
  await app.waitFor('开始轮巡')
  await click('nav-jury')
  await click('page-jury')
  await app.waitFor('id:reason')
  await click('nav-services')
  await click('page-storage')
  await app.waitFor('id:probe')
  await click('nav-settings')
  await click('page-keys')
  await app.waitFor('id:reset-keys')
}, 50000)

test('empty search recovers and the dashboard opens the affected equipment', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.type('id:find-contest', 'missing-event')
  await app.waitFor('id:clear-contest')
  await app.press('id:clear-contest')
  await app.press('id:event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  await app.press('id:inspect-screens-大屏')
  await app.waitFor('id:screen-code')
})
test('contest-specific navigation and station capabilities', () => {
  expect(landing(['watch'])).toBe('watch')
  expect(landing(['receipts'])).toBe('devices')
  expect(permittedPage('documents', ['receipts'])).toBe(false)
  expect(permittedPage('replay', ['storage'])).toBe(false)
  expect(permittedPage('watch', ['director'])).toBe(false)
  expect(permittedPage('resolver', ['ceremony'])).toBe(false)
  expect(permittedPage('director', ['director'])).toBe(true)
})
test('restricted contest hides all unrelated panels and blocks shortcuts', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.press('id:event-' + 'b'.repeat(24))
  await app.waitFor('id:monitor-play')
  expect(app.shows('id:nav-ranking')).toBe(false)
  expect(app.shows('id:nav-broadcast')).toBe(false)
  expect(app.shows('id:print-status')).toBe(false)
  expect(app.shows('id:page-replay')).toBe(false)
  await app.press('id:commands')
  expect(app.shows('id:cmd-打印机')).toBe(false)
  await app.type('id:search', '延时')
  expect(app.shows('id:cmd-比赛配置  /  赛程与题单')).toBe(false)
  await app.press('id:close')
  await app.press('id:commands')
  await app.type('id:search', '监考 轮巡')
  await app.press('id:cmd-视频监考  /  自动轮巡')
  await app.waitFor('id:seat')
  await app.keyboard.press('mod+2')
  expect(app.shows('id:monitor-play')).toBe(true)
})
test('rendering service and production controls fit the narrow workspace', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.press('id:event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  await app.press('id:nav-broadcast')
  await app.waitFor('id:camera-position')
  await app.press('id:page-reactions')
  await app.waitFor('id:render-service')
  await app.waitFor('停止本机渲染')
  await app.press('id:nav-onsite')
  await app.waitFor('id:station-connect')
})

test('receipt routing needs a selected printer and supports problem filters', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.press('id:event-' + 'a'.repeat(24))
  await app.waitFor('id:alerts')
  await app.press('id:nav-onsite')
  await app.waitFor('id:station-connect')
  await app.waitFor('id:scan')
  await app.waitFor('A4 · 西区')
  await app.type('id:station-area', '*')
  await app.press('id:page-receipts')
  await app.waitFor('id:dispatch-add')
  await app.press('id:dispatch-add')
  await app.press('id:dispatch-problem-1')
  await app.press('id:dispatch-printer-Thermal')
  await app.waitFor('已选')
  await app.press('id:dispatch-save')
  await app.waitFor('小票分单已保存')
})

test('contest configuration stays manager-only without granting monitoring or replay', () => {
  for (const page of ['configuration', 'recording', 'publication'] as const) {
    expect(permittedPage(page, ['control', 'storage', 'watch', 'render'])).toBe(false)
    expect(permittedPage(page, ['presence'], true)).toBe(true)
  }
  expect(permittedPage('watch', ['presence'], true)).toBe(false)
  expect(permittedPage('replay', ['presence'], true)).toBe(false)
})

for (const width of [820, 1200]) {
  async function openSettingsDesk() {
    const app = await open('./EventHarness.tsx', { width, height: width === 820 ? 620 : 790 })
    const click = async (id: string) => {
      await app.waitFor('id:' + id)
      await app.press('id:' + id)
    }
    await click('event-' + 'a'.repeat(24))
    await app.waitFor('id:alerts')
    return { app, click }
  }
  test('contest scenario selection at creation and versioned edit preview on ' + width, async () => {
    const app = await open('./EventHarness.tsx', { width, height: width === 820 ? 620 : 790 })
    const click = async (id: string) => {
      await app.waitFor('id:' + id)
      await app.press('id:' + id)
    }
    await click('new-contest')
    await app.waitFor('这场比赛怎么办？')
    for (const id of ['xcpc-onsite', 'xcpc-online', 'mixed', 'daily-onsite', 'casual'])
      await app.waitFor('id:create-scenario-' + id)
    await click('create-scenario-xcpc-online')
    await app.waitFor('id:create-in-hydro')
    await click('create-cancel')
    expect(app.shows('id:edit-event-' + 'b'.repeat(24))).toBe(false)
    await click('edit-event-' + 'a'.repeat(24))
    expect(app.shows('id:builtin-online')).toBe(false)
    await click('scenario-xcpc-online')
    await app.waitFor('连接 Relay 后才能开始录像')
    await click('scenario-apply')
    await app.waitFor('套用「网络赛」')
    await click('cancel-action')
    await app.waitFor('当前 · 既有配置')
    await click('scenario-daily-onsite')
    await click('scenario-apply')
    await click('do-action')
    await app.waitFor('当前 · 日常训练赛')
  })
  test('contest configuration and leaving with unsaved changes on ' + width, async () => {
    const { app, click } = await openSettingsDesk()
    await click('nav-events')
    await click('page-configuration')
    await click('config-board')
    await click('rules-icpc')
    await app.waitFor('套用「ICPC 区域赛」赛制')
    await click('cancel-action')
    await click('set-ccpcBoard.enabled')
    await click('set-ccpcBoard.revealBasis-min')
    await app.waitFor('id:set-ccpcBoard.revealPercent')
    await click('settings-reset')
    await click('do-action')
    await click('config-awards')
    await click('set-honors.enabled')
    await app.waitFor('id:set-honors.highest')
    await click('set-honors.enabled')
    await click('add-tier')
    await app.waitFor('id:tier-name-3')
    await click('delete-tier-3')
    expect(app.shows('id:tier-name-3')).toBe(false)
    await click('config-participation')
    await click('set-mode-cc')
    await app.waitFor('id:set-warmup')
    expect(app.shows('id:set-retention')).toBe(true)
    expect(app.shows('id:set-contact')).toBe(false)
    await click('config-print')
    await click('do-action')
    await app.waitFor('id:set-allowPrint')
    await click('config-balloons')
    await click('set-afterFreeze-encourage')
    await app.waitFor('id:set-encourageCount')
    await click('nav-watch')
    await click('do-action')
    await app.waitFor('id:page-recording')
  })
  test('restore CC after an emergency with the rear camera setting just previewed on ' + width, async () => {
    const { app, click } = await openSettingsDesk()
    await click('nav-events')
    await click('page-configuration')
    await click('config-participation')
    await click('set-mode-cc')
    expect(app.shows('id:set-cliSubmit')).toBe(false)
    expect(app.shows('id:set-cliPrint')).toBe(false)
    await click('settings-save')
    await click('do-action')
    await click('config-features')
    await click('scenario-xcpc-onsite')
    await app.waitFor('已有队伍入场，改入口需应急交接。')
    await click('scenario-emergency')
    await click('entry-preview')
    await app.type('id:entry-reason', '临时机房故障')
    await click('entry-confirm')
    await app.waitFor('确认全场改用浏览器')
    await click('do-action')
    await app.waitFor('id:entry-rear')
    expect(app.shows('id:entry-submit')).toBe(false)
    expect(app.shows('id:entry-print')).toBe(false)
    await click('entry-preview')
    await app.waitFor('id:entry-confirm')
    await click('entry-rear')
    expect(app.shows('id:entry-confirm')).toBe(false)
    await click('entry-preview')
    await app.type('id:entry-reason', '恢复监考')
    await click('entry-confirm')
    await app.waitFor('确认全场改用HCB CC')
    await click('do-action')
    await app.waitFor('已切换到HCB CC，请核对首队重新入场、交题和共享。')
  })
  test('recording, planning, trial and publication on ' + width, async () => {
    const { app, click } = await openSettingsDesk()
    await click('nav-watch')
    await click('page-recording')
    await click('rec-archive')
    await click('set-recording.archive.enabled')
    await click('recording.archive.screen-high')
    await click('rec-capacity')
    await click('estimate')
    await app.waitFor('100.0 GB')
    await app.waitFor('182.9 Mbps')
    await app.waitFor('13.7 Mbps')
    await click('settings-save')
    await app.waitFor('确认本场采集范围')
    await click('do-action')
    await app.waitFor('采集与录像设置已更新')
    await click('rec-archive')
    await app.waitFor('屏幕   ·   720p  ·  2 帧/秒  ·  250 kbps')
    await click('rec-trial')
    await click('probe-storage')
    await app.waitFor('存储读写检查完成')
    await click('test-device')
    await click('test-device-camera1')
    await click('start-test')
    await app.waitFor('确认开始试录')
    await click('do-action')
    await app.waitFor('进行中')
    await click('rec-relay')
    await click('standby-west')
    await app.waitFor('由管理员手动接管')
    await click('relay-auto')
    await app.waitFor('启用自动接管')
    await click('cancel-action')
    await click('relay-auto')
    await click('do-action')
    await app.waitFor('自动接管已开启')
    await click('relay-west')
    await app.waitFor('切换到「西楼中转」')
    await click('do-action')
    await app.waitFor('正在使用备用节点')
    await click('relay-promote')
    await click('cancel-action')
    await click('relay-east')
    await click('do-action')
    await app.waitFor('id:standby-west')
    await click('relay-auto')
    await app.waitFor('由管理员手动接管')
    await click('nav-broadcast')
    await click('page-publication')
    await click('set-enabled')
    await click('settings-save')
    await app.waitFor('公开 Reaction 成片')
    await click('cancel-action')
  })
}

import { mapRooms, roomWindow, parseSchedule, changeMembers } from './src/management'
import { inStation } from './src/navigation'

test('large room keeps empty positions sparse and uses the assigned member for a team', () => {
  const positions = Array.from({length:5000},(_,i) => ({room:'主楼',zone:'西',row:1+Math.floor(i/14),column:1+i%14,seat:String(i),uid:i+10}))
  const presence = {zones:[{teams:[{uid:123,seatUid:10,name:'Cloud',state:'online'}]}], alerts:[{uid:123,text:'复核登录'}]}
  const data = mapRooms({positions,presence})
  expect(data.rooms.length).toBe(1)
  expect(data.positions[0].team.name).toBe('Cloud')
  expect(data.positions[0].attention).toBe(true)
  expect(data.positions[113].state).toBe('unknown')
  const last = roomWindow(data.positions,data.positions[4999].tile)
  expect(last.grid.flatMap(r => r.seats).length <= 48).toBe(true)
  expect(last.grid.flatMap(r => r.seats).some(s => s.seat?.uid===5009)).toBe(true)
  // The last row can be shorter than the one above it, so the largest
  // seat number need not be in the rightmost block.
  expect(last.pages[last.index]).toBe(data.positions[4999].tile)
  const right = roomWindow(data.positions,last.pages[last.pages.length-1])
  expect(right.grid.flatMap(r => r.seats).some(s => s.seat?.uid===5007)).toBe(true)
})
test('filtering by a workstation cannot promote permissions or interrupt background outputs', () => {
  expect(inStation('jobs','jury')).toBe(false)
  expect(inStation('workbench','jury')).toBe(true)
  expect(inStation('jury','jury')).toBe(true)
  expect(permittedPage('jobs',['documents'])).toBe(true)
  for (const page of ['staff','divisions','qualification','copy','audit','seats'] as const)
    expect(permittedPage(page,['control','overview','presence','jury'])).toBe(false)
  expect(permittedPage('archive',['exports'])).toBe(true)
  expect(permittedPage('floor',['presence'])).toBe(true)
  expect(permittedPage('preflight',['overview'])).toBe(true)
  expect(changeMembers(['3','2'],['2','4'],true).join(',')).toBe('3,2,4')
  expect(changeMembers(['3','2'],['2','4'],false).join(',')).toBe('3')
  expect(+new Date(parseSchedule('2030-03-03 14:30'))).toBe(+new Date(2030,2,3,14,30))
  let invalid = false
  try {parseSchedule('2030-02-30 14:30')} catch { invalid = true }
  expect(invalid).toBe(true)
})

for (const width of [820,1200]) {
  async function manage() {
    const app = await open('./EventHarness.tsx',{width,height:width===820?620:800})
    const click = async (key: string) => {
      await app.waitFor('id:'+key)
      await app.press('id:'+key)
    }
    await click('event-'+'a'.repeat(24))
    await app.waitFor('id:alerts')
    return {app,click}
  }
  test('contest management can review, cancel and restore eligibility without losing the reason at ' + width, async () => {
    const {app, click} = await manage()
    await click('nav-jury')
    await click('page-qualification')
    await click('inspect-83')
    await app.type('id:ruling-reason', '裁判核对记录')
    await click('disqualify')
    await click('cancel-action')
    await click('disqualify')
    await click('do-action')
    await app.waitFor('已取消参赛资格')
    await click('ruling-dq')
    await click('inspect-83')
    await app.waitFor('裁判核对记录')
    await click('restore-qualification')
    await click('do-action')
    await app.waitFor('已恢复参赛资格')
    await app.waitFor('没有符合条件的队伍')
  })
  test('incident view shows the clock and affected teams, then opens the exact time controls at ' + width, async () => {
    const { app, click } = await manage()
    await click('incident-toggle')
    await app.waitFor('58 / 60 台已同步 · 1 台待回报 · 1 台失联')
    await app.waitFor('队伍 17 · 失联')
    await click('incident-refresh')
    await app.waitFor('队伍 44 · 待回报')
    await click('incident-time')
    await app.waitFor('id:set-pids')
  })
  test('preflight submits only on an explicit check and polls the same record at ' + width, async () => {
    const { app, click } = await manage()
    await click('run-checks')
    await app.waitFor('等待独立判题')
    expect(app.shows('id:trial-submit')).toBe(false)
    await app.wait(3200)
    await app.waitFor('评测通过，试交次数 1')
    await app.type('id:trial-pid', '42')
    await click('check-all')
    await app.waitFor('题号 42 未确认投递成功。该题属于正式题单')
    await app.waitFor('id:fix-题目可用性')
  })
  test('preflight offers a temporary problem without CC or a configured warmup at ' + width, async () => {
    const app = await open('./EventHarness.tsx', { width, height: 720 })
    const click = async (id: string) => {
      await app.waitFor('id:' + id)
      await app.press('id:' + id)
    }
    await click('event-' + 'd'.repeat(24))
    await click('nav-events')
    await click('page-preflight')
    await app.waitFor('尚未提交测试程序')
    await click('trial-submit')
    await app.waitFor('请填写公开编程题的数字编号。')
    await app.type('id:trial-pid', '43')
    await click('trial-submit')
    await app.waitFor('自测输出不符')
  })
  test('preflight opens the exact schedule and standby tabs, and opening a copy requires explicit confirmation at '+width, async () => {
    const { app, click } = await manage()
    await click('nav-events')
    await click('page-preflight')
    await click('fix-题目可用性')
    await app.waitFor('id:set-pids')
    await app.type('id:set-pids','3, 2 1')
    await click('set-open')
    await click('settings-save')
    await click('cancel-action')
    await click('settings-save')
    await click('do-action')
    await app.waitFor('比赛配置已更新')
    await app.waitFor('没有用户组限制 · 更改用户组请在 Hydro 设置。')
    await click('page-preflight')
    await click('fix-主备状态')
    await app.waitFor('id:standby-west')
  })
  test('workbench focuses and restores authorized pages, preflight links to grants, audit is searchable at '+width, async () => {
    const {app,click} = await manage()
    await click('page-workbench')
    await click('role-jury')
    expect(app.shows('id:nav-onsite')).toBe(false)
    expect(app.shows('id:nav-jury')).toBe(true)
    await click('role-all')
    await click('open-admin-preflight')
    await click('check-view-issues')
    await click('fix-岗位分配')
    await click('grant-edit-84')
    await click('grant-watch')
    await click('grant-save')
    await app.waitFor('已保存本场岗位')
    await click('grant-edit-84')
    await click('grant-revoke')
    await click('cancel-action')
    await click('grant-back')
    await click('nav-services')
    await click('page-audit')
    await click('log-state-ok')
    await app.waitFor('id:log-uid')
    await app.type('id:log-uid','82')
    await click('log-filter')
    await app.waitFor('机房与机位　分配机位')
  })
  test('the floor jumps between rooms, moves a blank desk, edits a bound seat and imports only after preview at '+width, async () => {
    const {app,click} = await manage()
    await click('nav-onsite')
    await click('page-floor')
    await click('place-1-1')
    await click('floor-move')
    await click('floor-save')
    await app.waitFor('机房布局已更新')
    await app.type('id:floor-search','云帆')
    await click('locate-A01')
    await click('floor-after')
    await app.waitFor('id:place-7-1')
    await click('floor-before')
    await click('place-1-1')
    await click('floor-bind')
    await app.waitFor('编辑机位 · UID 83')
    await click('seat-cancel')
    await click('seat-import')
    await app.type('id:seat-bulk','84,东楼,B,B01')
    await click('seat-apply')
    await app.waitFor('确认替换机位表')
    await click('seat-apply')
    await app.waitFor('已更新全场机位')
  })
  test('manual board selection, independent first solve and special awards at '+width, async () => {
    const {app,click} = await manage()
    await click('nav-ranking')
    await click('page-divisions')
    await click('division-new')
    await app.type('id:set-name','正式队伍')
    await click('team-view-regular')
    await click('teams-add')
    await click('division-save')
    await app.waitFor('分榜设置已保存')
    await click('awards-new')
    await click('set-firstSolve')
    await click('division-save')
    await click('division-special')
    await click('edit-prize-champ')
    await click('choose-83')
    await click('division-back')
    await click('do-action')
    await click('delete-prize-champ')
    await click('cancel-action')
  })
  test('copy and archive require their respective previews, bypass existing question lists and skip unauthorized video at '+width, async () => {
    const {app,click} = await manage()
    await click('nav-events')
    await click('page-copy')
    await click('copy-mode-existing')
    await click('copy-more')
    await click('copy-target')
    await click('copy-target-target3')
    await app.waitFor('id:set-problems')
    await click('copy-target')
    await click('copy-target-target2')
    expect(app.shows('id:set-problems')).toBe(false)
    await click('copy-target')
    await click('copy-target-target1')
    await click('set-problems')
    await click('copy-mode-create')
    await click('copy-preview')
    await click('copy-apply')
    await app.waitFor('id:copy-list')
    await click('copy-open')
    await app.waitFor('id:set-pids')
    await click('nav-ranking')
    await click('page-archive')
    await click('bundle-preview')
    await app.waitFor('全部提交源代码、处罚原因')
    await click('include-dq')
    expect(app.shows('id:include-recordings')).toBe(false)
    expect(app.shows('id:bundle-export')).toBe(false)
    await click('bundle-preview')
    await app.waitFor('全部提交源代码')
    await click('bundle-export')
    await app.waitFor('已保存到 Downloads/HCB/备份.zip')
  })
}

test('screen wall drafts and remote keys are scoped to their device and pane', async () => {
  const app = await open('./EventHarness.tsx', { width: 1080, height: 820 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'a'.repeat(24))
  await click('nav-screens')
  await click('page-switcher')
  await click('wall-edit-hall')
  await click('wall-count-4')
  await click('wall-target-3')
  await click('wall-count-1')
  expect(app.shows('id:wall-target-1')).toBe(false)
  await click('wall-count-3')
  await click('wall-edit-other')
  expect(app.shows('id:wall-target-1')).toBe(false)
  await click('wall-edit-hall')
  await click('wall-count-3')
  await click('wall-target-1')
  await click('wall-kind')
  await click('wall-kind-clock')
  await click('wall-target-2')
  await click('wall-kind')
  await click('wall-kind-queue')
  await click('wall-save')
  await click('do-action')
  await app.waitFor('id:wall-remote-2')
  expect(app.shows('id:wall-remote-3')).toBe(false)
  await click('wall-remote-1')
  await click('wall-remote-blank')
  await app.waitFor('恢复显示')
  await click('wall-edit-other')
  expect(app.shows('id:wall-target-1')).toBe(false)
}, 50000)

test('preflight opens paused print applications directly in document printing', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'd'.repeat(24))
  await click('nav-onsite')
  await click('page-documents')
  await click('prepare-print')
  await click('do-action')
  await app.waitFor('文档打印 · 已暂停新申请')
  await click('nav-events')
  await click('page-preflight')
  await click('check-view-off')
  await app.waitFor('已暂停')
  await click('fix-文档打印')
  await app.waitFor('开放打印申请')
  await click('print-service')
  await click('do-action')
  await app.waitFor('本场允许文档打印')
}, 45000)

test('single service setup keeps the current screen and paused jobs', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'd'.repeat(24))
  await click('nav-events')
  await click('page-configuration')
  await click('config-participation')
  await click('enable-submit')
  await click('do-action')
  await app.waitFor('已允许使用 Agent 命令行交题，选手仍可直接在网页提交。')
  await app.waitFor('id:set-mode-cc')
  await click('config-balloons')
  await click('prepare-balloons')
  await click('do-action')
  await app.waitFor('id:set-enabled')
  await click('nav-onsite')
  await click('page-documents')
  await click('print-service')
  await click('cancel-action')
  await app.waitFor('id:prepare-print')
  await click('print-service')
  await click('do-action')
  await app.waitFor('本场允许文档打印')
  await click('page-receipts')
  await app.waitFor('气球配送已暂停')
  await click('balloon-intake')
  await click('do-action')
  await app.waitFor('气球配送中')
  await click('page-floor')
  await click('enable-presence')
  await click('do-action')
  await app.waitFor('id:floor-seats')
  await click('nav-jury')
  await click('page-desk')
  await click('enable-desk')
  await click('do-action')
  await app.waitFor('id:reply-q1')
}, 60000)

test('single service setup separates recording tracks and keeps edits', async () => {
  const app = await open('./EventHarness.tsx', { width: 1200, height: 790 })
  const click = async (id: string) => {
    await app.waitFor('id:' + id)
    await app.press('id:' + id)
  }
  await click('event-' + 'd'.repeat(24))
  await click('nav-watch')
  await click('page-recording')
  await click('enable-capture')
  await click('do-action')
  await app.waitFor('id:enable-recording')
  await click('enable-live')
  await click('do-action')
  await app.waitFor('id:set-allowBroadcast')
  await click('rec-archive')
  await click('enable-recording')
  await click('do-action')
  await click('set-recording.archive.enabled')
  await click('rec-clips')
  await app.waitFor('请先保存或放弃当前修改，避免丢失设置。')
  await click('settings-reset')
  await click('do-action')
  await click('enable-reactions')
  await click('do-action')
  await app.waitFor('id:set-recording.clips.enabled')
}, 60000)

test('single service setup never offers enable to a monitoring operator', async () => {
  const app = await open('./EventHarness.tsx', { width: 820, height: 620 })
  await app.press('id:event-' + 'e'.repeat(24))
  await app.waitFor('需要本场管理员开启。')
  expect(app.shows('id:enable-capture')).toBe(false)
  expect(app.shows('id:page-configuration')).toBe(false)
})
