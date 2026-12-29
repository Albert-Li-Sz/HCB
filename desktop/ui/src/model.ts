import { batch, cleanup, computed, signal, Storage, setColorScheme } from 'nsh'
import { linux } from './linux'
import { Application } from 'nsh/desktop'
import { checkForUpdate, downloadUpdate, installAndRestart, shellInfo, type AppUpdate } from 'nsh/updater'

import { workspace, type Request } from './workspace'
import { defaultKeys, printPage, validKeys, type Page } from './navigation'
export type Area = Page
export type Filter = 'all' | 'document' | 'receipt' | 'pending'
export type Action =
  | 'boot'
  | 'snapshot'
  | 'restart'
  | 'demo'
  | 'refresh'
  | 'pair'
  | 'pause'
  | 'resume'
  | 'sample'
  | 'disconnect'
  | 'stop'
  | 'stopForUpgrade'
export type Theme = 'light' | 'dark' | 'system'
export interface Device {
  isDefault?: boolean
  name: string
  status: string
  enabled: boolean
  receipt: boolean
  width: number
  mode: string
  queue: number
  virtual: boolean
}
export interface Job {
  id: string
  title: string
  kind: 'document' | 'receipt'
  printer: string
  state: 'dispatching' | 'review' | 'report' | 'done' | 'released' | 'settled'
  at: number
  detail: string
}
export interface Snapshot {
  scanError?: string
  plainHttp?: boolean
  name: string
  host: string
  worker?: string
  checkedSample?: boolean
  stationId?: string
  revoked?: boolean
  connected: boolean
  online: boolean
  enabled: boolean
  paused: boolean
  demo: boolean
  notice: string
  lastBeat: number
  prefixes: string[]
  contests: number
  devices: Device[]
  jobs: Job[]
}
export const blank = (): Snapshot => ({
  name: '',
  host: '',
  connected: false,
  online: false,
  enabled: false,
  paused: true,
  demo: false,
  notice: '',
  lastBeat: 0,
  prefixes: [],
  contests: 0,
  devices: [],
  jobs: [],
})
export type Transport = (action: Action | 'inspectPair' | 'sampleChecked', arg: string) => Promise<string>
export type Popup =
  | 'background'
  | 'guide'
  | 'commands'
  | 'details'
  | 'sample'
  | 'stop'
  | 'disconnect'
  | 'update'
  | 'install'
  | 'resume'
  | ''
export const pending = (j: Job) => ['dispatching', 'review', 'report'].includes(j.state)
export const usable = (d: Device) => d.enabled && ['idle', 'printing'].includes(d.status)
export const labels: Record<Job['state'], string> = {
  done: '已回报',
  review: '待核对',
  report: '待回报',
  released: '已退回',
  settled: '已结案',
  dispatching: '提交中',
}
export const devices: Record<string, string> = {
  idle: '就绪',
  printing: '打印中',
  paused: '已暂停',
  offline: '离线',
  error: '异常',
}

export function time(at: number, withDate = false) {
  if (!at) return '暂无'
  const d = new Date(at)
  const num = (n: number) => String(n).padStart(2, '0')
  return (
    (withDate ? num(d.getMonth() + 1) + '/' + num(d.getDate()) + '  ' : '') +
    [d.getHours(), d.getMinutes(), d.getSeconds()].map(num).join(':')
  )
}

export function subset(all: Job[], filter: Filter, query: string) {
  const q = query.trim().toLowerCase()
  return all.filter(
    (j) =>
      (filter === 'all' || (filter === 'pending' ? pending(j) : filter === j.kind)) &&
      (!q || [j.id, j.title, j.printer].some((value) => value.toLowerCase().includes(q))),
  )
}
export function activity(jobs: Job[], now: number) {
  const end = Math.floor(now / 300000)
  const bins = Array.from({ length: 12 }, (_, i) => ({ at: (end - 11 + i) * 300000, document: 0, receipt: 0 }))
  for (const job of jobs) {
    const i = Math.floor(job.at / 300000) - end + 11
    if (job.at <= now && i >= 0 && i < bins.length) bins[i][job.kind]++
  }
  return bins
}
export function blockUpdate(v: Snapshot): string {
  if (v.connected && !v.demo && !v.paused) return '请先暂停接单，再安装更新。'
  if (v.jobs.some(pending)) return '还有任务需要回报或核对，请先到任务页处理。'
  return ''
}
type Channel = 'stable' | 'preview'
export function checkDue(last: number, now: number) {
  return !last || last > now || now - last >= 12 * 3600 * 1000
}
export type DesktopUpdate = AppUpdate & { format?: 'deb' | 'rpm' | 'AppImage' | 'tar.gz' }
export interface Updates {
  check(channel: Channel): Promise<DesktopUpdate | null>
  download(progress: (p: { received: number; total?: number | null }) => void): Promise<void>
  install(): Promise<void>
}
const nativeUpdates: Updates = {
  check: (channel) => checkForUpdate({ locale: 'zh-CN', channel }),
  download: (progress) => downloadUpdate(progress),
  install: () => installAndRestart(),
}

export function createStore(
  transport: Transport,
  updateAPI = nativeUpdates,
  network: Request = async () => JSON.stringify({ error: '无法连接 Hydro' }),
) {
  const view = signal<Snapshot>(blank())
  const ready = signal(false),
    offline = signal(false),
    busy = signal<Action | ''>('')
  const startTab = signal('')
  const printSetup = signal(false)
  const printReview = signal(false)
  const printFocus = signal(0)
  const sample = signal<{ printer: string; context: string; state: 'sending' | 'queued' | 'review'; issue?: string } | null>(null)
  const area = signal<Area>('home'),
    filter = signal<Filter>('all'),
    query = signal('')
  const modal = signal<Popup>(''),
    target = signal(''),
    pairing = signal('')
  const pairHint = signal(''), pairBlocked = signal(false)
  let inspection = 0
  async function setPairing(raw: string) {
    const id = ++inspection
    pairing.set(raw)
    pairHint.set('')
    const code = raw.trim()
    const inspect = code.startsWith('hcb-pair:')
    pairBlocked.set(inspect)
    if (!inspect) return
    try {
      const { View, Error: message } = JSON.parse(await transport('inspectPair', code))
      if (id !== inspection) return
      if (message || !View?.host) {
        pairHint.set(message || '无法识别配对站点，请重新复制配对码。')
        return
      }
      if (View.plainHttp)
        pairHint.set('将通过 HTTP 连接 ' + View.host + '。配对凭证和打印内容会明文传输，仅在可信内网使用。')
      pairBlocked.set(false)
    } catch {
      if (id === inspection) pairHint.set('无法核对配对站点，请重新粘贴配对码。')
    }
  }
  const error = signal(''),
    toast = signal(''),
    theme = signal<Theme>('system')
  const startup = signal<boolean | null>(null),
    autoCheck = signal(true),
    channel = signal<Channel>('stable'),
    transfer = signal('')
  const version = (() => {
    try {
      return shellInfo().version || '0.10.0-rc.1'
    } catch {
      return '0.10.0-rc.1'
    }
  })()
  const wanted = computed(() => view().jobs.filter(pending))
  const printKind = () => area() === 'documents' ? 'document' : area() === 'receipts' ? 'receipt' : ''
  const pendingHere = computed(() => printKind() ? wanted().filter(job => job.kind === printKind()) : wanted())
  const rows = computed(() => subset(printReview() ? pendingHere() : view().jobs, filter(), query()))
  const available = computed(() => view().devices.filter(usable))
  const status = computed(() => {
    const v = view()
    if (!ready()) return '启动中'
    if (offline()) return '后台未连接'
    if (!v.connected) return '未配对'
    if (v.demo) return v.paused ? '演练暂停' : '本机演练'
    if (v.revoked) return '授权已失效'
    if (!v.online) return '等待重连'
    if (!v.enabled) return '已停用'
    if (v.paused) return '已暂停'
    return available().length ? '正在接单' : '等待设备'
  })
  const stage = signal<
    'idle' | 'checking' | 'found' | 'current' | 'loading' | 'downloaded' | 'installing' | 'failed'
  >('idle')
  const update = signal<DesktopUpdate | null>(null),
    updateMessage = signal(''),
    progress = signal(0)
  const installing = computed(() => stage() === 'installing')
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let reading = false,
    revision = 0,
    suspended = false,
    lastResponse = ''
  function say(text: string) {
    if (toastTimer) clearTimeout(toastTimer)
    toast.set(text)
    toastTimer = setTimeout(() => toast.set(''), 2800)
  }
  function open(popup: Popup, name = '') {
    if (linux && popup === 'background') {
      if (busy() || installing() || d.busy() || d.decision()) return say('请先完成当前操作')
      if (d.award() || d.projection().length || d.render().active)
        return say('请先停止投屏、颁奖或 Reaction 渲染，再关闭工作台')
    }
    target.set(name)
    modal.set(popup)
  }
  const d = workspace(network, area, (next, tab) => go(next, 'all', tab), say, async () => {
    if (view().connected && !view().demo && !suspended) {
      await send('pause')
      if(!await send('disconnect')) throw Error('请在本机打印服务中确认停止接单')
    }
  })
  // A persistent worker can still be paired to a previous contest.
  const localStation = computed(() => {
    const v = view()
    return (
      v.connected &&
      !v.revoked &&
      (v.demo || !d.owner() || (!!v.stationId && v.stationId === d.data().station?.id))
    )
  })
  // A host hold is controlled by the contest. The local worker also starts paused
  // after pairing, independently of the host and individual printer switches.
  const stationPage = () => printPage(area()) && !!d.owner() && !view().demo
  const hostPaused = computed(() => stationPage() && localStation() && !!d.data().station?.paused)
  function deviceBlock(activeRoles?: string[]) {
    if (!activeRoles) return ''
    if (!activeRoles.length) return '本场未开启已授权的打印功能。'
    if (!available().some(p => activeRoles.includes(p.receipt ? 'receipts' : 'documents')))
      return '可用设备与本场已开启的任务不匹配，请核对打印用途。'
    return ''
  }
  const intakeBlock = computed(() => {
    const v = view()
    if (!d.allowed('jobs')) return '当前账号没有本场打印岗位。'
    if (offline()) return '本机打印服务已断开，请重新连接。'
    if (v.revoked) return '本机授权已失效，请重新接入。'
    if (!v.connected) return '请先接入打印工作站。'
    if (stationPage()) {
      if (d.loading() && !d.updated()) return '正在核对本场打印主机…'
      if (d.error()) return '本场打印状态未同步，请刷新后重试。'
      if (!localStation()) return '本机尚未接入当前比赛，请核对原工作站后切换接入。'
      if (hostPaused()) return v.paused
        ? '本机也暂停了接单。先点「恢复派单」，再点「开始接单」。'
        : '本机已开启接单，恢复派单后可能立即打印。'
      if (d.data().activeRoles?.length === 0) return '本场未开启已授权的打印功能。'
    }
    if (!v.online) return '正在等待 Hydro 连接恢复。'
    if (!v.enabled) return '工作站未启用，请检查主机和比赛开关。'
    if (v.scanError) return '无法读取打印机，请检查系统队列后重新扫描。'
    if (!available().length)
      return v.devices.some((p) => p.enabled)
        ? '已启用的打印机暂不可用，请检查系统队列。'
        : '请点「设备与座区」，选择设备用途并启用。'
    return stationPage() ? deviceBlock(d.data().activeRoles) : ''
  })
  const canResume = computed(() => !intakeBlock())
  const toggleBlocked = () =>
    !!busy() || installing() || offline() || !view().connected || !!view().revoked ||
    !d.allowed('jobs') || (stationPage() && !localStation()) || (view().paused && !canResume())
  function toggleIntake() {
    if (toggleBlocked()) {
      if (intakeBlock()) say(intakeBlock())
      return
    }
    if (view().paused) ask('resume')
    else void send('pause')
  }
  async function rescan() {
    if (area() === 'devices') filter.set('all')
    if (await send('refresh') && d.owner() && printPage(area()) && !d.busy()) await d.refresh()
  }
  // Keep the current queue mounted. Explicit navigation to the full manager is still available.
  function showPrinters(expand = true) {
    if (!printKind() && area() !== 'jobs') return go('devices')
    if (d.busy() || busy()) return say('请等待当前操作完成')
    batch(() => {
      printReview.set(false)
      printSetup.set(expand)
      if (expand) printFocus.set(printFocus() + 1)
    })
  }
  function showPending() {
    if (!printKind()) return go('jobs', 'pending')
    if (d.busy() || busy()) return say('请等待当前操作完成')
    batch(() => {
      printReview.set(!printReview())
      query.set('')
      printFocus.set(printFocus() + 1)
    })
  }
  const sampleKey = (name: string) => {
    const v = view(), device = v.devices.find(p => p.name === name)
    return JSON.stringify([d.owner(), v.stationId, v.host, v.demo, name, device?.receipt, device?.width, device?.mode])
  }
  function canSample(printer: string) {
    const v = view()
    return localStation() && v.enabled && v.online && !v.scanError && !hostPaused() && !offline() &&
      v.devices.some(p => p.name === printer && usable(p) &&
        (v.demo || !d.owner() || d.allowed(p.receipt ? 'receipts' : 'documents')))
  }
  const sampleResult = computed(() => {
    const result = sample()
    return result && result.context === sampleKey(result.printer) && localStation() ? result : null
  })
  function go(next: Area, by: Filter = 'all', tab = '') {
    if (!d.allowed(next)) { say('当前账号未获此岗位权限'); return }
    if (d.busy()) {
      say('请等待当前操作完成')
      return
    }
    if (d.unsaved()) {
      d.question('放弃未保存的设置', '离开此页会丢失本次修改。', () => {
        d.unsaved.set(false)
        go(next, by, tab)
      })
      return
    }
    batch(() => {
      modal.set('')
      void setPairing('')
      query.set('')
      filter.set(next === 'documents' ? 'document' : next === 'receipts' ? 'receipt' : by)
      if (!d.visible(next)) d.station.set('')
      printSetup.set(false)
      printReview.set(false)
      sample.set(null)
      startTab.set(tab)
      area.set(next)
      error.set('')
      d.navigate()
    })
  }
  async function send(action: Action, arg = ''): Promise<boolean> {
    if (busy() || (suspended && action !== 'restart')) return false
    if (action === 'resume' && (toggleBlocked() || !view().paused || (arg && arg !== view().stationId))) {
      error.set(intakeBlock() || '接单状态已变化，请重新确认。')
      return false
    }
    if (action === 'sample' && !canSample(arg)) {
      error.set('请核对当前比赛、接单主机和打印机状态后再试打。')
      return false
    }
    const poll = action === 'snapshot'
    if (poll && reading) return false
    if (poll) reading = true
    else {
      busy.set(action)
      error.set('')
    }
    if (action === 'pair') void setPairing('')
    const previous = view()
    const test = action === 'sample' ? { printer: arg, context: sampleKey(arg) } : null
    if (test) sample.set({ ...test, state: 'sending' })
    const id = ++revision
    try {
      // Home, the tray and the command palette also offer resume. Recheck the
      // selected contest before any real paper can be dispatched.
      if (action === 'resume' && !previous.demo && d.owner()) {
        const owner = d.owner()
        try {
          const { station, activeRoles } = await d.get('station')
          if (!previous.stationId || station?.id !== previous.stationId || owner !== d.owner() || !d.allowed('jobs'))
            throw Error('本机未接入当前比赛，请在打印页核对工作站。')
          if (station.paused) throw Error('已暂停向本机派单，请在打印页点「恢复派单」。')
          const blocked = deviceBlock(activeRoles)
          if (blocked) throw Error(blocked)
        } catch (e) {
          error.set((e as Error).message)
          return false
        }
      }
      // The print service can refresh its own settings between UI snapshots.
      // Older running services and the offline demo still take a plain queue name.
      const printer = test && previous.checkedSample && !previous.demo && previous.devices.find(p => p.name === arg)
      const response = printer
        ? await transport('sampleChecked', JSON.stringify({
          host: previous.host, stationId: previous.stationId, name: printer.name,
          receipt: printer.receipt, width: printer.width, mode: printer.mode,
        }))
        : await transport(action, action === 'resume' ? '' : arg)
      if (id !== revision) return false
      if (poll && response === lastResponse && !offline()) return true
      const reply = JSON.parse(response) as { View?: Snapshot; Error?: string }
      if (reply.Error) {
        if (test) sample.set({ ...test, state: 'review', issue: reply.Error })
        if (poll || action === 'restart' || action === 'boot' || !reply.View) offline.set(true)
        if (!poll) error.set(reply.Error)
        return false
      }
      const next = reply.View
      if (!next || !Array.isArray(next.jobs) || !Array.isArray(next.devices)) throw Error('incomplete')
      offline.set(false)
      lastResponse = response
      view.set(next)
      if (test && sampleResult()?.state === 'sending') sample.set({ ...test, state: 'queued' })
      if (action === 'resume' || !next.connected || next.revoked || previous.stationId !== next.stationId) sample.set(null)
      if (!d.user() && (previous.connected !== next.connected || previous.demo !== next.demo)) go('home')
      if (action === 'stopForUpgrade' || action === 'stop') suspended = true
      if (action === 'restart') suspended = false
      if (action === 'stop') {
        if (d.base()) await d.disconnect('',true)
        Application.quit()
      }
      const messages: Partial<Record<Action, string>> = {
        pair: '已接入，请选择设备用途并试打后开始接单。',
        pause: '已暂停领取新任务',
        resume: '开始接单',
        refresh: next.demo ? '设备状态已刷新' : '系统已识别 ' + next.devices.length + ' 台打印机',
        disconnect: previous.demo ? '已退出演练' : '已解除本机连接',
        sample: sampleResult() && (printSetup() || area() === 'devices') ? '' :
          previous.demo ? '模拟试打完成，未实际出纸' : '测试页已送入系统打印队列',
        restart: '后台已连接',
      }
      if (messages[action] && !next.notice && !(action === 'refresh' && next.scanError)) say(messages[action]!)
      if ((action === 'pause' || action === 'resume') && stationPage()) void d.refresh()
      return true
    } catch {
      offline.set(true)
      error.set('后台暂时无法响应。请检查打印服务后重新连接。')
      return false
    } finally {
      ready.set(true)
      // A timeout may still have delivered paper. Rescanning must not print again.
      if (test && sampleResult()?.state === 'sending') sample.set({ ...test, state: 'review' })
      if (poll) reading = false
      else busy.set('')
    }
  }
  let sampleApproval = ''
  function confirmSample(printer: string) {
    const expected = sampleApproval
    sampleApproval = ''
    if (!expected || expected !== sampleKey(printer)) {
      error.set('比赛、主机或纸张设置已变化，请重新核对试打设备。')
      return Promise.resolve(false)
    }
    return send('sample', printer)
  }
  function ask(action: 'sample' | 'stop' | 'disconnect' | 'resume', arg = '') {
    sampleApproval = action === 'sample' && !view().demo ? sampleKey(arg) : ''
    if (view().demo && action !== 'stop') void send(action, arg)
    else open(action, action === 'resume' ? view().stationId : arg)
  }
  function changeTheme(t: Theme) {
    theme.set(t)
    setColorScheme(t)
    void Storage.setItem('hcb.theme', t).catch(() => say('主题已切换，但保存失败'))
  }
  async function toggleLogin() {
    try {
      await Application.setLaunchAtLogin(!startup())
      startup.set(await Application.launchAtLogin())
    } catch {
      say('系统未允许登录时启动，请检查系统设置。')
    }
  }
  function setChecks(enabled: boolean) {
    autoCheck.set(enabled)
    void Storage.setItem('hcb.update', enabled ? '1' : '0').catch(() => say('无法保存更新偏好'))
  }
  const pref = (key: string) => 'hcb.' + key + '.' + channel()
  async function changeChannel() {
    if (['checking', 'loading', 'installing'].includes(stage())) {
      say('请等待当前更新操作完成')
      return
    }
    if (modal() === 'update' || modal() === 'install') open('')
    update.set(null)
    stage.set('idle')
    channel.set(channel() === 'preview' ? 'stable' : 'preview')
    void Storage.setItem('hcb.channel', channel()).catch(() => say('无法保存更新通道'))
    await check()
  }
  async function skipVersion() {
    const version = update()?.version
    if (!version || stage() !== 'found') return
    open('')
    stage.set('idle')
    update.set(null)
    try {
      await Storage.setItem(pref('skip'), version)
      say('已跳过 ' + version + '，仍可手动检查')
    } catch {
      say('未能保存跳过记录')
    }
  }
  async function check(quiet = false) {
    if (['checking', 'loading', 'downloaded', 'installing'].includes(stage())) return
    const selected = channel()
    stage.set('checking')
    updateMessage.set('')
    update.set(null)
    try {
      const info = await updateAPI.check(selected)
      if (info && selected === 'stable' && !/^\d+\.\d+\.\d+$/.test(info.version)) throw Error('Invalid stable feed')
      if (quiet && info && await Storage.getItem(pref('skip')).catch(() => null) === info.version) {
        stage.set('idle')
        return
      }
      update.set(info)
      stage.set(info ? 'found' : 'current')
      if (info && (!quiet || autoCheck())) {
        if (!modal() && !d.busy() && !d.award() && !d.projection().length) open('update')
        else say('有可用更新，请在设置中查看')
      }
    } catch {
      stage.set('failed')
      updateMessage.set('暂时无法获取已签名的版本信息。请检查网络，或稍后重试。')
    }
  }
  async function download() {
    if (!update()?.canInstall || stage() !== 'found') return
    if (modal() === 'update') open('')
    progress.set(0)
    transfer.set(linux ? '正在下载并验证安装包…' : '正在连接下载服务器…')
    stage.set('loading')
    const start = Date.now()
    const mb = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MB'
    try {
      await updateAPI.download((p) => {
        progress.set(p.total ? Math.min(100, Math.floor((100 * p.received) / p.total)) : 0)
        const speed = p.received / Math.max(0.25, (Date.now() - start) / 1000)
        const total = p.total ? ' / ' + mb(p.total) : ''
        const remaining = p.total && speed ? ' · 剩余约 ' + Math.max(0, Math.ceil((p.total - p.received) / speed)) + ' 秒' : ''
        transfer.set(mb(p.received) + total + ' · ' + mb(speed) + '/s' + remaining)
      })
      stage.set('downloaded')
    } catch {
      stage.set('failed')
      updateMessage.set('下载或校验失败，当前版本未更改。请重新检查更新。')
    }
  }
  function portable() {
    return update()?.format === 'AppImage' || update()?.format === 'tar.gz'
  }
  async function install() {
    if (stage() === 'downloaded' && portable()) {
      stage.set('installing')
      try {
        await updateAPI.install()
        stage.set('downloaded')
      } catch {
        stage.set('failed')
        updateMessage.set('无法校验更新包或打开下载目录。请重新检查更新。')
      }
      return
    }
    if (stage() !== 'downloaded' || busy() || offline()) return
    if (d.busy() || d.award() || d.projection().length || d.render().active) {
      say('请等待赛事操作结束并停止本机投放和渲染，再安装更新')
      return
    }
    const blocker = blockUpdate(view())
    if (blocker) {
      say(blocker)
      return
    }
    stage.set('installing')
    if (d.base()) await d.disconnect('',true)
    if (!(await send('stopForUpgrade'))) {
      stage.set('downloaded')
      return
    }
    try {
      await updateAPI.install()
      if (linux) Application.quit()
    } catch {
      await send('restart')
      stage.set('failed')
      updateMessage.set(linux ? '安装未完成，已尝试恢复后台。请检查系统授权和 pkexec，重新检查更新。'
        : '安装未完成，已尝试恢复当前版本的后台。请重新检查更新。')
    }
  }
  const shortcuts = signal<Page[]>(defaultKeys)
  function saveShortcuts(value: Page[]) {
    if (!validKeys(value)) return
    shortcuts.set(value)
    void Storage.setItem('hcb.shortcuts', JSON.stringify(value)).catch(() => say('快捷键已生效，无法保存到本机'))
  }
  function start() {
    void Storage.getItem('hcb.shortcuts')
      .then((text) => {
        const value = text && JSON.parse(text)
        if (shortcuts() === defaultKeys && validKeys(value)) shortcuts.set(value)
      })
      .catch(() => {})
    d.start()
    void send('boot')
    const poll = setInterval(() => {
      if (!suspended) void send('snapshot')
    }, 3000)
    void Storage.getItem('hcb.theme')
      .then((t) => {
        if (t === 'light' || t === 'dark' || t === 'system') {
          theme.set(t)
          setColorScheme(t)
        }
      })
      .catch(() => {})
    void Application.launchAtLogin()
      .then((enabled) => startup.set(enabled))
      .catch(() => startup.set(null))
    const preferences = Promise.all([Storage.getItem('hcb.update'), Storage.getItem('hcb.channel')])
      .then(([enabled, preferred]) => {
        autoCheck.set(enabled !== '0')
        if (preferred === 'preview' && stage() === 'idle') channel.set('preview')
      })
      .catch(() => {})
    const initial = setTimeout(async () => {
      await preferences
      if (!autoCheck() || stage() !== 'idle') return
      const key = pref('lastCheck')
      const last = await Storage.getItem(key).catch(() => null)
      const previous = last ?? (channel() === 'stable' ? await Storage.getItem('hcb.lastCheck').catch(() => null) : null)
      if (!checkDue(Number(previous), Date.now()) || stage() !== 'idle' || !autoCheck()) return
      await Storage.setItem(key, String(Date.now())).catch(() => {})
      if (stage() === 'idle' && autoCheck() && key === pref('lastCheck')) await check(true)
    }, 4500)
    cleanup(() => {
      clearInterval(poll)
      clearTimeout(initial)
      if (toastTimer) clearTimeout(toastTimer)
    })
  }
  return {
    d,
    shortcuts,
    saveShortcuts,
    view,
    ready,
    offline,
    busy,
    area,
    filter,
    query,
    modal,
    target,
    pairing,
    pairHint,
    pairBlocked,
    setPairing,
    error,
    toast,
    theme,
    startup,
    autoCheck,
    channel,
    changeChannel,
    skipVersion,
    transfer,
    version,
    wanted,
    rows,
    available,
    localStation,
    rescan,
    canResume,
    intakeBlock,
    hostPaused,
    toggleBlocked,
    toggleIntake,
    status,
    stage,
    portable,
    update,
    updateMessage,
    progress,
    installing,
    say,
    open,
    go,
    startTab,
    printSetup,
    printFocus,
    printReview,
    pendingHere,
    showPrinters,
    showPending,
    sampleResult,
    canSample,
    confirmSample,
    dismissSample: () => sample.set(null),
    send,
    ask,
    changeTheme,
    toggleLogin,
    setChecks,
    check,
    download,
    install,
    start,
  }
}
export type Store = ReturnType<typeof createStore>
