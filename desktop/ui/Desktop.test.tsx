import { test, open, expect } from 'nsh/test'
import { activity, blank, blockUpdate, createStore, subset, type Job } from './src/model'

const job: Job = {
  kind: 'document',
  id: 'case-a',
  printer: 'laser',
  title: 'alpha.cpp',
  at: 3600000,
  state: 'report',
  detail: '',
}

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
        return { version: '0.3.0', canInstall: true, url: '', shell: true }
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
        return { version: '0.3.0', canInstall: true, url: '', shell: true }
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
  test(
    'pair, demo, filters, trial ticket, settings and safe exit ' + width,
    async () => {
      const app = await open('./Harness.tsx', { width, height })
      await app.waitFor('id:demo')
      await app.type('id:pairing', 'invalid')
      await app.press('id:pair')
      await app.waitFor('请输入 hcb-pair: 配对码')
      await app.press('id:demo')
      await app.waitFor('id:toggle')
      await app.press('id:toggle')
      expect(app.shows('开始接单')).toBe(true)
      await app.press('id:toggle')
      await app.press('id:nav-devices')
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
      await app.waitFor('下载更新')
      await app.press('id:check')
      await app.waitFor('安装并重启')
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
