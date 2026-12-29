import { copyText, type Writer } from './clipboard'
import { centerSync } from './center-sync'
import { clearDeployOverview } from './deploy-overview'
import { refreshFeeds } from './feeds'
import { batch, cleanup, computed, openUrl, signal, Storage } from 'nsh'
import { windowState } from 'nsh/desktop'
import { configurationPage, groupFor, inStation, landing, needs, pointsRule, stations, permittedPage, printPage, sitePage, type Page } from './navigation'
import { scopedBody, scopedPath, type SiteAccess } from './site-scope'

export type RecordData = Record<string, any>
export interface Contest {
  manager?: boolean
  siteManager?: boolean
  siteAccess?: SiteAccess[]
  rule?: string
  jobs?: string[]
  id: string
  title: string
  count: number
  beginAt: string
  endAt: string
}
export type Request = (action: string, arg: string) => Promise<string>
export const rows = (v: unknown): RecordData[] =>
  Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []
export function runtime(doc: RecordData) {
  return typeof doc.runtimeJson === 'string' ? JSON.parse(doc.runtimeJson) : doc
}
export const payload = (operation: string, value: RecordData) => ({
  ...(operation ? { operation } : {}),
  payload: JSON.stringify(value),
})
export function outputURL(base: string, id: string, src: string) {
  if (!base || !id || typeof src !== 'string') return ''
  const origin = base.split('/d/')[0]
  const prefix = base + '/contest/' + id + '/'
  const value = origin + src
  if (
    !value.startsWith(prefix) ||
    !/^(screen\/[a-f0-9]{64}\/[\w-]+|live-overlay\/[\w-]+)$/.test(value.slice(prefix.length))
  )
    return ''
  return value
}
export function clock(t: string | number) {
  const date = new Date(t)
  if (!Number.isFinite(+date)) return '—'
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    [date.getMonth() + 1, date.getDate()].map(two).join('/') +
    '  ' +
    [date.getHours(), date.getMinutes()].map(two).join(':')
  )
}
export const broadcastWidgets = [
  ['scoreboard', '实时榜单'],
  ['queue', '评测队列'],
  ['statistics', '过题统计'],
  ['fullScreenClock', '比赛时钟'],
  ['firstSolve', '首解'],
  ['ticker', '滚动字幕'],
  ['teamLocator', '队伍位置'],
  ['overview', '全场概览'],
  ['medalCutoff', '奖牌线'],
  ['problemFocus', '题目焦点'],
]

export function workspace(
  transport: Request,
  page: () => Page,
  go: (p: Page, tab?: string) => void,
  notify: (text: string) => void,
  stopStation?: () => Promise<void>,
) {
  const site = signal(''),
    domain = signal('system'),
    base = signal(''),
    code = signal(''),
    remaining = signal(0),
    user = signal(''),
    expires = signal(0)
  const contest = signal<Contest | null>(null),
    list = signal<Contest[]>([]),
    index = signal(1),
    more = signal(false)
  const data = signal<RecordData>({}),
    profile = signal<RecordData>({}),
    health = signal<RecordData>({})
  const loading = signal(false),
    busy = signal(false),
    error = signal(''),
    latency = signal(0),
    updated = signal(0)
  const board = signal('all'),
    source = signal('current'),
    session = signal(''),
    token = signal(''),
    recordingPage = signal(1)
  const file = signal(''),
    decision = signal<{ title: string; detail: string; run: () => void; markdown?: string } | null>(null)
  const award = signal<import('./display').OutputGuard & {
    display: string
    title: string
    name: string
    school: string
    extras: string
  } | null>(null)
  const projection = signal<(import('./display').OutputGuard & { display: string; src: string; name: string; deviceId?: string })[]>([])
  const drafts = signal<Record<string, string>>({})
  const render = signal<RecordData>({})
  const roles = computed<string[] | undefined>(() => profile().jobs || contest()?.jobs)
  const manager = () => profile().manager ?? !!contest()?.manager
  const siteManager = () => !!(profile().contest ? profile().siteManager : contest()?.siteManager)
  const rule = () => profile().rule || profile().contest?.rule || contest()?.rule
  const points = () => pointsRule(rule())
  const access = () => profile().contest ? profile().siteAccess : contest()?.siteAccess
  const siteAccess = computed<SiteAccess[]>(() => access() ?? [])
  const selectedSite = signal('')
  const activeSite = computed(() => siteAccess().find(item => item.id === selectedSite()) || siteAccess()[0])
  const siteId = () => activeSite()?.id || ''
  // Legacy lab staff work at the main site. An absent list means the contest
  // still uses a single, unscoped venue and has no site field on native calls.
  const labSiteId = () => siteId() || (Array.isArray(access()) ? 'main' : '')
  const unsaved = signal(false)
  const station = signal('')
  const seatToEdit = signal<RecordData | null>(null)
  const auditQuery = signal('')
  const allowed = (p: Page) => (p !== 'staff' || !!profile().canGrant) &&
    (p !== 'workbench' || !!owner()) && permittedPage(p, roles(), manager(), siteManager(), rule())
  const visible = (p: Page) => allowed(p) && inStation(p, station())
  const stationsForUser = computed(() => stations
    .filter(item => item.id !== 'admin' || manager())
    .map(item => ({...item, pages: item.pages.filter(allowed)})).filter(item => item.pages.length))
  const feature = (k: string) => profile().services?.current?.features?.[k] !== false
  const blocked = computed(() => {
    if (!allowed(page())) return true
    if ((page() === 'storage' || page() === 'replay') && !feature('recording') && !feature('reactions'))
      return true
    const key = needs[page()]
    return !!key && (!feature(key) || !!profile().services?.unavailable?.[key])
  })
  const owner = computed(() => contest()?.id || '')
  let seq = 0,
    authId = 0,
    polling = false,
    checkingOutputs = false,
    active = false
  // Bind native jobs and local file-pickers to the page and contest. Serialize
  // scope changes so a delayed grant cannot re-open a scope after navigation.
  let labScope = '', labQueue = Promise.resolve()
  function enterLab(id: string, venue = '') {
    const key = id ? id + '/' + venue : ''
    if (key === labScope) return labQueue
    labScope = key
    const apply = labQueue.catch(() => {}).then(async () => {
      if (id && labScope !== key) return
      await rpc('labScope', { path: id, ...(venue && { siteId: venue }) })
    })
    labQueue = apply
    void apply.catch(() => { if (apply === labQueue) labScope = '' })
    return apply
  }
  const clear = () => {
    if (labScope) void enterLab('').catch(() => {})
    center.clear()
    seq++
    unsaved.set(false)
    data.set({})
    error.set('')
    updated.set(0)
    auditQuery.set('')
    if (page() !== 'seats') seatToEdit.set(null)
    decision.set(null)
    loading.set(false)
    file.set('')
  }
  const reset = () =>
    batch(() => {
      clear()
      clearDeployOverview(owner)
      if (render().active) void transport('desk.renderStop', '{}').catch(() => {})
      render.set({})
      drafts.set({})
      station.set('')
      selectedSite.set('')
      seatToEdit.set(null)
      contest.set(null)
      profile.set({})
      health.set({})
      projection.set([])
      award.set(null)
      session.set('')
      token.set('')
      source.set('current')
      board.set('all')
      recordingPage.set(1)
    })
  function invalidate() {
    authId++
    reset()
    code.set('')
    remaining.set(0)
    user.set('')
    base.set('')
    expires.set(0)
    list.set([])
    more.set(false)
    index.set(1)
  }
  async function rpc(action: string, input: RecordData = {}) {
    const rev = authId
    const inLab = action.startsWith('lab') && action !== 'labScope'
    const scope = labScope
    if (inLab && labSiteId()) input = { ...input, siteId: labSiteId() }
    const ans = JSON.parse(await transport('desk.' + action, JSON.stringify(input)))
    if (rev !== authId) throw Error('连接已切换')
    if (inLab && scope !== labScope) throw Error('机房已切换，请在当前考点重试')
    if (ans.error || ans.Error) {
      if (
        (ans.code === 401 || (ans.code === 403 && action === 'poll')) &&
        action !== 'end' &&
        action !== 'expire'
      )
        void disconnect('登录已过期，请重新连接', true)
      // The Go transport omits a zero status when no HTTP response was received.
      throw Object.assign(Error(ans.error || ans.Error), { status: ans.code ?? 0 })
    }
    if (ans.data === undefined) throw Error('无法读取桌面端接口，请检查插件版本')
    return ans.data as RecordData
  }
  const route = (path: string) => '/contest/' + owner() + '/' + path
  const requestSite = (path: string) => path === 'workstations/lab' ? labSiteId() : siteId()
  const get = (path: string) => rpc('api', { path: route(scopedPath(path, requestSite(path))), control: token() })
  const center = centerSync(get, () => page() === 'center' && !!user() && !!owner() && manager())
  const post = (path: string, body: RecordData) => {
    if (path === 'workstations/lab' && data().siteRevision !== undefined)
      body = { siteRevision: data().siteRevision, ...body }
    return rpc('api', { path: route(path), body: scopedBody(path, body, requestSite(path)), control: token() })
  }
  const lens = () => rpc('lens', { path: owner() })
  async function login() {
    if (busy() || base()) return
    busy.set(true)
    error.set('')
    try {
      const r = await rpc('start', { site: site().trim(), domain: domain().trim() })
      if (typeof r.code !== 'string' || !/^\d{8}$/.test(r.code)) throw Error('未收到八位授权码，请检查站点')
      batch(() => {
        base.set(r.base)
        code.set(r.code)
        expires.set(r.expires)
        remaining.set(Math.max(0, Math.ceil((r.expires - Date.now()) / 1000)))
        latency.set(r.ms)
      })
      void Storage.setItem('hcb.lastSite', r.base).catch(() => {})
      await approve()
    } catch (e) {
      error.set((e as Error).message)
    } finally {
      busy.set(false)
    }
  }
  async function approve() {
    if (!base()) return
    try {
      await openUrl(base() + '/hcb-desktop')
    } catch {
      error.set('无法打开系统浏览器，请复制下方地址手动打开。')
    }
  }
  async function disconnect(reason = '', expired = false) {
    const signedIn = !!user()
    invalidate()
    go('services')
    try {
      await Promise.all([rpc(expired ? 'expire' : 'end'), !expired && signedIn ? stopStation?.() : undefined])
    } catch {
      notify('本机已断开。可在浏览器授权页再次核对撤销状态。')
    }
    if (reason) error.set(reason)
  }
  async function copyCode(write?: Writer) {
    const digits = code()
    if (!/^\d{8}$/.test(digits) || expires() <= Date.now()) {
      notify('授权码已失效，请重新连接')
      return
    }
    await copyText(digits, (message) => {
      if (code() === digits) notify(message)
    }, '已复制八位授权码，请在 Hydro 授权页粘贴', '无法访问剪贴板，请在浏览器手动输入八位数字', write)
  }
  async function checkAuth(manual = false) {
    if (!base() || polling || busy()) return
    if (expires() <= Date.now()) {
      void disconnect(code() ? '授权码已过期，请重新连接获取新码。' : '登录已过期，已接入的打印服务仍可值守。请重新连接。', true)
      return
    }
    polling = true
    const initial = !!code()
    try {
      const r = await rpc('poll')
      if (initial && r.active) {
        batch(() => {
          code.set('')
          remaining.set(0)
          user.set(r.user)
          expires.set(r.expires)
          error.set('')
        })
        go('events')
      } else if (initial && manual) notify('尚未收到确认，请在 Hydro 授权页完成授权')
    } catch (e) {
      if (base()) error.set((e as Error).message)
    } finally {
      polling = false
    }
  }
  async function openCopy(id: string) {
    let target: Contest | undefined
    const found = await perform(async () => {
      const r = await rpc('api', { path: '/hcb-desktop/contests?tid=' + encodeURIComponent(id) })
      target = r.contests?.find((item: Contest) => item.id === id && item.manager)
      if (!target) throw Error('当前账号无法管理目标比赛，请刷新比赛列表后核对。')
    }, '', false)
    if (found && target) select(target, 'schedule')
  }
  function select(item: Contest, configurationTab?: 'features' | 'schedule') {
    if (busy()) return
    const enter = () => {
      if (configurationTab) go('configuration', configurationTab)
      else if (item.siteManager && !item.manager) go('sites')
      else go(landing(item.jobs, item.rule))
    }
    if (item.id === owner()) {
      enter()
      return
    }
    const change = () => {
      reset()
      contest.set(item)
      enter()
    }
    const effects = []
    if (projection().length || award()) effects.push('停止当前比赛的本机投屏和颁奖画面')
    if (Object.values(drafts()).some((text) => text.trim())) effects.push('清空尚未发送的答疑和公告草稿')
    if (unsaved()) effects.push('放弃未保存的比赛设置')
    if (effects.length)
      question('切换比赛', '将' + effects.join('，并') + '，再进入「' + item.title + '」。', change)
    else change()
  }
  function question(title: string, detail: string, run: () => void, markdown?: string) {
    if (!busy()) decision.set({ title, detail, run, markdown })
  }
  function switchSite(id: string, target: Page = page(), tab = '') {
    if (busy() || !allowed(target) || !siteAccess().some(item => item.id === id)) return
    if (siteId() === id && target === page()) return
    const previous = contest()
    function apply() {
      if (contest() !== previous || busy() || !siteAccess().some(item => item.id === id)) return
      clear()
      seatToEdit.set(null)
      if (siteId() !== id) clearDeployOverview(owner)
      selectedSite.set(id)
      go(target, tab)
    }
    if (unsaved() || page() === 'lab') {
      question('切换考点', [unsaved() && '当前未保存的改动会丢失。', page() === 'lab' &&
        '离开当前考点会关闭本机远程连接和文件选择，停止正在执行的机房任务。'].filter(Boolean).join(''), apply)
    } else apply()
  }
  const stage = () => (session() ? 'resolver/sessions/' + session() : '')
  async function load(p: Page, background = false): Promise<RecordData> {
    if (p === 'events') {
      return rpc('api', { path: '/hcb-desktop/contests?page=' + index() })
    }
    if (!owner() || blocked()) return {}
    switch (p) {
      case 'center':
        return center.snapshot()
      case 'home':
        return feature('overview') ? get('overview/data') : {}
      case 'preflight':
      case 'alerts':
      case 'equipment':
      case 'diagnosis':
        return {}
      case 'configuration':
        return profile()
      case 'recording':
        return get('live/capture/data?view=settings')
      case 'publication':
        return get('reactions/manage/data?view=settings')
      case 'copy':
        return get('control/copy')
      case 'archive':
        return get('results/bundle')
      case 'audit':
        return get('control/audit' + auditQuery())
      case 'qualification':
        return get('qualification?view=desktop')
      case 'divisions':
        return get('control/divisions')
      case 'staff':
        return get('workstations/staff')
      case 'sites': {
        const value = await get('sites/data')
        if (!value.scope || !value.sites?.length || !Array.isArray(value.roster))
          throw Error('无法获取考点设置。请确认 HCB 插件已更新并且有管理权限。')
        return value
      }
      case 'lab': {
        const id = owner(), venue = labSiteId()
        await enterLab(id, venue)
        if (owner() !== id || labSiteId() !== venue || page() !== 'lab') return {}
        const result = await get('workstations/lab')
        if ((result.siteId || '') !== venue) throw Error('机房所属考点已变化，请刷新后重新选择。')
        return result
      }
      case 'floor': {
        const previous = data()
        const version = background && previous.layout && Array.isArray(previous.positions) ? previous.layout : ''
        const [map, presence] = await Promise.all([
          get('workstations/map' + (version ? '?layout=' + encodeURIComponent(version) : '')),
          feature('presence') ? get('presence/data').catch((e) => ({ error: (e as Error).message })) : null,
        ])
        if (map.unchanged && version && version === map.layout) return { ...previous, presence }
        return { ...map, presence }
      }
      case 'control':
        return get('control/history')
      case 'ranking':
      case 'exports':
        if (points()) {
          source.set('current')
          board.set('all')
          return get(p === 'exports' ? 'results?desktop=1' : 'desktop-board?board=all')
        }
        if (p === 'ranking' && (!feature('results') || !allowed('exports'))) {
          source.set('current')
          return get('desktop-board?board=' + encodeURIComponent(board()))
        }
        return get(
          'results?desktop=1&board=' + encodeURIComponent(board()) + '&after=' + encodeURIComponent(source()),
        )
      case 'resolver':
      case 'ceremony': {
        const res = await get('resolver/sessions')
        if (!stage() && p === 'resolver')
          res.config = runtime(
            await get('resolver' + (source() === 'current' ? '' : '?source=' + encodeURIComponent(source()))),
          )
        if (!stage()) return res
        const scriptSession = session()
        const sessionPath = stage()
        const progress = await get(sessionPath + '/playback?desktop=1')
        if (session() !== scriptSession) return res
        const cached = data().scriptSession === scriptSession && data().script
        const script = p === 'ceremony' ? cached || (await get(sessionPath + '/script')).script : null
        if (session() !== scriptSession) return res
        return { ...res, ...progress, script, scriptSession }
      }
      case 'screens':
      case 'switcher':
      case 'displays': {
        const config = runtime(await get('screens'))
        return { ...config, ...(p === 'displays' && !config.wallSupport ? {} : await get('screens/devices')) }
      }
      case 'balloons':
        return get('balloons/data')
      case 'seats':
        return get('workstations/seats')
      case 'presence':
        return get('presence/data')
      case 'jury':
        return get('jury/data')
      case 'monitor':
        return get('monitor/data')
      case 'desk':
        return get('clarification-desk/data')
      case 'watch':
      case 'patrol':
        return refreshFeeds(get, background ? data() : undefined)
      case 'relay':
        return get('live/capture/data?view=relay')
      case 'replay':
        return get('live/capture/recordings/data?teamPage=' + recordingPage() + '&view=replay')
      case 'storage':
        return get('live/capture/recordings/data?teamPage=' + recordingPage())
      case 'broadcast':
        return get('live/api/admin/capture')
      case 'obs':
        return { ...runtime(await get('live')), ...(await get('live/overlays')) }
      case 'director': {
        const panel = await get('live/api/admin/workstation')
        const widgets = broadcastWidgets.map(([id, name]) => ({
          ...panel.widgets?.[id],
          id,
          name,
          shown: !!panel.widgets?.[id]?.shown,
        }))
        return { ...panel, widgets, ...runtime(await get('live')) }
      }
      case 'receipts': {
        const station = await get('station')
        if (!(manager() ? station.roles : station.activeRoles ?? station.roles)?.includes('receipts') || !feature('balloons'))
          return station
        try {
          return { ...station, dispatch: await get('balloons/dispatch') }
        } catch (err) {
          return { ...station, dispatchError: (err as Error).message }
        }
      }
      case 'devices':
      case 'documents':
      case 'jobs':
        return get('station')
      case 'reactions': {
        const generation = seq, contest = owner()
        const local = await rpc('renderState')
        if (generation !== seq || contest !== owner() || page() !== 'reactions') return {}
        if (local.contest && local.contest !== contest)
          throw Error('渲染任务属于另一场比赛，请先返回原比赛停止渲染。')
        render.set(local)
        return get('reactions/manage/data?page=' + recordingPage())
      }
      default:
        return {}
    }
  }
  function applyProfile(state: RecordData) {
    const before = siteId()
    profile.set(state)
    if (before !== siteId() || !manager()) clearDeployOverview(owner)
    if (page() === 'center' && !manager()) {
      center.clear()
      data.set({})
      updated.set(0)
      decision.set(null)
    }
    if (station() && !stationsForUser().some(item => item.id === station())) station.set('')
    if (!feature('resolver') || (!allowed('resolver') && !allowed('ceremony'))) closeSession()
    else if (!allowed('ceremony')) award.set(null)
    if (!feature('screens') || !allowed('displays')) projection.set([])
  }
  // A fullscreen output outlives the page that opened it. Continue checking
  // access and the session while the operator uses a different page.
  async function checkOutputs() {
    if (checkingOutputs || !user() || !owner() || (!award() && !projection().length)) return
    const selected = contest()
    const playing = session()
    const auth = authId
    const current = () => auth === authId && selected === contest()
    checkingOutputs = true
    let checkingSession = false
    try {
      const state = await get('control/data')
      if (!current()) return
      applyProfile(state)
      // An ordinary foreground refresh already verifies playback.
      if (!award() || !playing || playing !== session()) return
      if ((page() === 'resolver' || page() === 'ceremony') && !decision() && !busy()) return
      checkingSession = true
      await get(stage() + '/playback?desktop=1')
    } catch (e) {
      const { status } = e as Error & { status?: number }
      if (!current() || !status || ![403, 404, 410].includes(status)) return
      if (checkingSession && session() !== playing) return
      if (!checkingSession) projection.set([])
      closeSession()
      notify(checkingSession ? '颁奖会话已失效，已撤下画面' : '比赛访问已失效，已停止本机投放')
    } finally {
      checkingOutputs = false
    }
  }
  async function refresh(background = false, readProfile = false) {
    if (groupFor(page()).key === 'settings' || page() === 'services') return
    if (page() === 'center' && (loading() || decision())) return
    if (!user() || (!contest() && page() !== 'events') || busy() || (background && (loading() || decision())))
      return
    const p = page(),
      gen = ++seq,
      t = Date.now()
    loading.set(true)
    try {
      const inspect = ['home', 'equipment', 'alerts', 'preflight', 'control', 'diagnosis'].includes(p)
      if (
        owner() &&
        p !== 'events' &&
        (readProfile || !profile().contest || (printPage(p) && !background) || configurationPage(p) || inspect || p === 'workbench' || (p === 'floor' && !background) || blocked() || (!background && !updated()))
      ) {
        const settings = p === 'configuration' || (manager() && ['balloons', 'receipts', 'devices'].includes(p))
        const view = settings ? '?view=settings' : printPage(p) || configurationPage(p) || (siteManager() && sitePage(p)) || ['center', 'sites', 'workbench', 'floor', 'lab', 'archive', 'divisions', 'audit', 'staff', 'copy', 'qualification'].includes(p) ? '?view=profile' : ''
        const state = await get('control/data' + view)
        if (gen !== seq) return
        // Do not mount the newly available feature with the previous empty payload.
        if (blocked()) updated.set(0)
        const previousSite = siteId(), previousAccess = siteAccess(), previousManager = manager()
        applyProfile(state)
        if (updated() && (sitePage(p) || p === 'sites') && (previousSite !== siteId() ||
          previousManager !== manager() || previousAccess.some(before => !siteAccess().some(now => now.id === before.id)))) {
          updated.set(0)
          unsaved.set(false)
          decision.set(null)
          seatToEdit.set(null)
          data.set({})
          if (p === 'lab') void enterLab('').catch(() => {})
        }
        if (!allowed(p)) {
          unsaved.set(false)
          go(siteManager() ? 'sites' : landing(state.jobs, rule()))
          return
        }
        if (!feature('results') && source() !== 'current') {
          source.set('current')
          board.set('all')
        }
        if (inspect) {
          const stats = await get(p === 'preflight' ? 'control/checks?view=full' : 'control/checks')
          if (gen !== seq) return
          health.set(stats)
        }
      }
      const result = await load(p, background)
      if (gen !== seq) return
      if (p === 'center' && !rows(result.labs).some(lab => lab.siteId === siteId() && lab.permissions?.pair))
        clearDeployOverview(owner)
      batch(() => {
        if (p === 'events') {
          list.set(result.contests || [])
          more.set(!!result.more)
        }
        data.set(result)
        latency.set(Date.now() - t)
        updated.set(Date.now())
        error.set('')
      })
    } catch (e) {
      if (gen === seq) {
        const onStage = p === 'resolver' || p === 'ceremony'
        const { status, message } = e as Error & { status?: number }
        const temporary = status === 0 || status === 408 || status === 429 || (status ?? 0) >= 500
        if (temporary && onStage && session()) {
          error.set('暂时无法同步，已保留当前会话，将自动重试。' + message)
          return
        }
        // Clearing updated unmounts the editor and its unsaved input. Keep it
        // only after a successful read on this page, never after access is lost.
        if (temporary && updated() && (configurationPage(p) || ['center', 'sites', 'devices', 'documents', 'jobs', 'receipts', 'seats', 'director', 'desk', 'floor', 'lab', 'copy', 'staff', 'divisions', 'archive', 'qualification'].includes(p))) {
          error.set('同步中断，当前显示上次读取的数据，请刷新后核对。' + message)
          return
        }
        error.set(message)
        if (p === 'center') {
          center.clear()
          clearDeployOverview(owner)
          if (status === 403) applyProfile({ ...profile(), manager: false })
        }
        if (p === 'lab') void enterLab('').catch(() => {})
        if (p === 'events') list.set([])
        data.set({})
        updated.set(0)
        if (onStage) closeSession()
      }
    } finally {
      if (gen === seq) loading.set(false)
    }
  }
  function navigate() {
    clear()
    recordingPage.set(1)
    if (
      user() &&
      (!printPage(page()) || owner()) &&
      page() !== 'services' &&
      groupFor(page()).key !== 'settings'
    ) {
      if (!owner() && page() !== 'events') {
        go('events')
        return
      }
      void refresh()
    }
  }
  async function perform(run: () => Promise<unknown>, message: string, reload: boolean | 'profile' = true) {
    if (busy()) return
    busy.set(true)
    error.set('')
    const gen = ++seq
    loading.set(false)
    let ok = false,
      msg = ''
    try {
      await run()
      ok = true
      if (message) notify(message)
    } catch (e) {
      msg = (e as Error).message
    } finally {
      busy.set(false)
    }
    if (gen !== seq) return false
    if (reload) await refresh(false, reload === 'profile')
    if (!ok && msg && seq === gen + Number(!!reload)) error.set(msg)
    return ok
  }
  function enableService(key: string, title: string, start = true) {
    if (!manager() || !owner() || busy() || loading() || unsaved() || feature(key)) return
    const selected = contest(), from = page(), revision = profile().services?.current?.revision
    const parent = { recording: 'capture', reactions: 'capture', archive: 'results' }[key]
    const required = parent && !feature(parent)
      ? '同时开启' + (parent === 'capture' ? '画面采集' : '成绩快照与导出') + '。'
      : ''
    const intake = key === 'print' || key === 'balloons'
    const media = ['recording', 'reactions', 'live', 'capture'].includes(key)
    const effect = intake
      ? !start ? '仅开启配置，暂不接受新任务。'
        : key === 'print' ? '允许选手申请打印。本机仍需单独接入、试打并开始接单。' : '开始配送气球，请核对小票和配送规则。'
      : media
        ? '沿用本场原有设置，请核对采集、录制和公开范围。'
        : '保留原有设置和其他功能的状态。'
    question((intake && !start ? '配置' : '开启') + title, '「' + selected?.title + '」' + required + effect, () => {
      if (contest() !== selected || page() !== from || !manager() || unsaved()) return
      void perform(async () => {
        const state = intake ? await get('control/data?view=settings') : profile()
        if (contest() !== selected || page() !== from || !manager()) throw Error('比赛或岗位已切换，请重新核对。')
        if (state.services?.current?.revision !== revision || state.services?.current?.features?.[key] !== false)
          throw Error('比赛功能已变化，请核对当前设置。')
        await post('control', payload('enable_feature', {
          feature: key, revision, _reason: '开启' + title,
          ...(intake ? { start, _versions: state.versions } : {}),
        }))
      }, intake && !start
        ? key === 'print' ? '已开启文档打印，暂不接受新申请' : '已开启气球配置，暂不配送'
        : '已开启' + title + (media ? '功能，请核对原有授权' : ''), 'profile')
    })
  }
  const rendering = (on: boolean) =>
    perform(
      async () => {
        render.set(await rpc(on ? 'renderStart' : 'renderStop', { path: owner() }))
      },
      on ? '本机已开始接收 Reaction 任务' : '本机已停止接收任务',
    )
  const act = (path: string, body: RecordData, text: string) => perform(() => post(path, body), text)
  async function exportFile(format: string, mode: string, bundle?: string) {
    const path = route(
      'results/export/' +
        format +
        '?board=' +
        encodeURIComponent(bundle ? 'all' : board()) +
        '&source=' +
        encodeURIComponent(bundle || source()) +
        '&mode=' +
        mode,
    )
    await perform(
      async () => {
        const r = await rpc('export', { path })
        file.set(r.path)
      },
      '已保存到下载目录的 HCB 文件夹',
      false,
    )
  }
  function closeSession() {
    batch(() => {
      session.set('')
      token.set('')
      award.set(null)
      if (data().scriptSession) data.set({ ...data(), script: null, scriptSession: '' })
    })
  }
  // The confirmation dialog can stay open while a different workstation
  // changes qualifications or deletes this session. Check again before going live.
  function publishAward(id: string, show: () => void) {
    const activeSession = () => !!id && session() === id && data().scriptSession === id && page() === 'ceremony'
    return perform(async () => {
      if (!activeSession()) throw Error('颁奖会话已变化，请重新选择')
      try {
        const state = await get('control/data')
        if (!activeSession()) throw Error('颁奖会话已变化，请重新选择')
        applyProfile(state)
        if (!activeSession() || !allowed('ceremony')) throw Error('当前没有颁奖权限')
        await get(stage() + '/playback?desktop=1')
      } catch (e) {
        const { status } = e as Error & { status?: number }
        if (id === session() && status && [403, 404, 410].includes(status)) closeSession()
        throw e
      }
      if (!activeSession() || !allowed('ceremony')) throw Error('颁奖会话已变化，请重新选择')
      show()
    }, '', false)
  }
  function deleteSession(item: RecordData) {
    const id = item.id
    if (!id || !allowed('resolver')) return
    const label = item.config?.rehearsal ? '彩排' : '正式滚榜'
    const title = [item.overview.title, item.overview.boardName, clock(item.createdAt)]
      .filter(Boolean)
      .join(' · ')
    question(
      '删除' + label,
      '确定删除「' + title + '」及其播放进度？已绑定的观众屏将停止播放。比赛成绩和成绩快照会保留。',
      () =>
        void perform(async () => {
          const result = await post('resolver/sessions/' + id + '/delete', { revision: item.revision })
          if (!result.deleted) throw Error('删除失败，请刷新后重试')
          if (session() === id) closeSession()
        }, '已删除' + label),
    )
  }
  async function openSession(id: string) {
    const res = runtime(await get('resolver/sessions/' + id))
    if (!res.controlToken || res.id !== id) throw Error('无法读取控制权')
    if (session() !== id) closeSession()
    session.set(id)
    token.set(res.controlToken)
  }
  async function launch(config: string) {
    const result = await post('resolver/sessions', { config })
    await openSession(result.id)
  }
  function start() {
    if (active) return
    active = true
    void Storage.getItem('hcb.lastSite')
      .then((t) => {
        if (t && !site() && !base()) {
          site.set(t.split('/d/')[0])
          domain.set(t.split('/d/')[1] || 'system')
        }
      })
      .catch(() => {})
    let ticks = 0
    const timer = setInterval(() => {
      ticks++
      if (code()) remaining.set(Math.max(0, Math.ceil((expires() - Date.now()) / 1000)))
      if (code() || ticks % 15 === 0) void checkAuth()
      if (ticks % 2 === 0) void checkOutputs()
      const p = page()
      if (p === 'center' && updated() && !busy() && !loading() && !decision() && windowState()?.visible !== false)
        void center.poll(() => refresh(true, true))
      const interval = [
        'resolver',
        'ceremony',
        'monitor',
        'desk',
        'balloons',
        'presence',
        'floor',
        'lab',
        'obs',
        'watch',
        'patrol',
      ].includes(p)
        ? 2
        : [
              'home',
              'workbench',
              'equipment',
              'alerts',
              'ranking',
              'screens',
              'switcher',
              'relay',
              'recording',
              'broadcast',
              'reactions',
              'director',
              'devices',
              'documents',
              'jobs',
              'receipts',
            ].includes(p)
          ? 6
          : 0
      if (interval && ticks % interval === 0 && user() && owner() && !blocked()) void refresh(true)
    }, 2000)
    cleanup(() => {
      clearInterval(timer)
      authId++
      center.clear()
      clearDeployOverview(owner)
      if (base()) void transport('desk.expire', '{}').catch(() => {})
    })
  }
  return {
    rpc,
    site,
    domain,
    base,
    code,
    remaining,
    copyCode,
    user,
    expires,
    contest,
    list,
    index,
    more,
    owner,
    select,
    resetContest: reset,
    openCopy,
    data,
    profile,
    center,
    health,
    latency,
    updated,
    loading,
    busy,
    error,
    decision,
    drafts,
    question,
    projection,
    award,
    board,
    source,
    file,
    session,
    stage,
    token,
    recordingPage,
    login,
    approve,
    disconnect,
    checkAuth,
    checkOutputs,
    refresh,
    page,
    blocked,
    enableService,
    manager,
    siteManager,
    siteAccess,
    siteId,
    activeSite,
    switchSite,
    rule,
    points,
    unsaved,
    roles,
    allowed,
    visible,
    station,
    stationsForUser,
    auditQuery,
    seatToEdit,
    render,
    rendering,
    feature,
    navigate,
    start,
    get,
    post,
    perform,
    act,
    exportFile,
    openSession,
    publishAward,
    closeSession,
    deleteSession,
    launch,
    lens,
  }
}
export type Desk = ReturnType<typeof workspace>
