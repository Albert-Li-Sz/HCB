// Isolated fixture. This entry is never imported by App.tsx or a release.
import { mount } from 'nsh'
import { blank, createStore, type Snapshot, type Updates } from './src/model'
import { Shell } from './src/shell'

function fixture(): Snapshot {
  const now = Date.now()
  const v: Snapshot = {
    ...blank(),
    demo: true,
    paused: false,
    connected: true,
    enabled: true,
    online: true,
    lastBeat: now,
    name: 'A 区打印室',
    host: '仅本机演练',
    prefixes: ['A-'],
    contests: 1,
    worker: 'HCB Desktop/0.10.0-rc.1',
    devices: [
      {
        name: 'Laser A4 · 01',
        status: 'idle',
        enabled: true,
        receipt: false,
        mode: '',
        width: 0,
        queue: 0,
        virtual: false,
      },
      {
        name: 'Ticket 80 · 02',
        status: 'idle',
        enabled: true,
        receipt: true,
        mode: 'escpos',
        width: 80,
        queue: 0,
        virtual: false,
      },
    ],
  }
  v.jobs = Array.from({ length: 24 }, (_, i) => {
    const ticket = i % 3 === 1
    return {
      id: 'demo-' + (1026 - i),
      title: ticket
        ? '气球 #' + (327 - i) + ' · A-0' + (24 - i).toString().padStart(2, '0') + ' · F'
        : 'A-0' + (24 - i).toString().padStart(2, '0') + ' · main.cpp',
      printer: v.devices[ticket ? 1 : 0].name,
      kind: ticket ? 'receipt' : 'document',
      state: 'done',
      at: now - i * i * 5720,
      detail: '演练完成，未实际打印',
    }
  })
  return v
}

function TestApp() {
  let v = blank()
  const fake: Updates = {
    async check() {
      return { version: '0.3.1', canInstall: true, notes: '改进启动速度', shell: true, url: '' }
    },
    async download(fn) {
      fn({ received: 45, total: 60 })
    },
    async install() {
      throw new Error('simulated')
    },
  }
  const s = createStore(async (action, name) => {
    if (action === 'demo') v = fixture()
    if (action === 'pair') return JSON.stringify({ Error: '请输入 hcb-pair: 配对码', View: v })
    if (action === 'pause' || action === 'resume') v.paused = action === 'pause'
    if (action === 'disconnect') v = blank()
    if (action === 'sample') {
      const j = { ...v.jobs.find((job) => job.printer === name)!, id: 'sample' }
      v.jobs = [j, ...v.jobs.filter((item) => item.id !== j.id)]
    }
    return JSON.stringify({ View: v })
  }, fake)
  void s.send('boot')
  return <Shell s={s} />
}
mount(TestApp)
