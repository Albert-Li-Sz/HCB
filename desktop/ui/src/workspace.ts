import { batch, cleanup, computed, openUrl, signal, Storage } from 'nsh'
import { groupFor, needs, printPage, type Page } from './navigation'

export type RecordData = Record<string, any>
export interface Contest {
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
export function groupFeeds(devices: RecordData[], stream: string, prefix: string, group: number, limit: number) {
  const live = devices.filter(
    (x) =>
      x.online &&
      x.streams?.includes(stream) &&
      String(x.seat || '')
        .toLowerCase()
        .startsWith(prefix.trim().toLowerCase()),
  )
  const count = Math.max(1, Math.ceil(live.length / limit)),
    start = (group % count) * limit
  return {
    count,
    total: live.length,
    feeds: live
      .slice(start, start + limit)
      .map((x) => ({ id: x.id, name: [x.seat, x.team?.name || x.name].filter(Boolean).join(' '), stream })),
  }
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
]

export function workspace(
  transport: Request,
  page: () => Page,
  go: (p: Page) => void,
  notify: (text: string) => void,
) {
  const site = signal(''),
    domain = signal('system'),
    base = signal(''),
    code = signal(''),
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
    decision = signal<{ title: string; detail: string; run: () => void } | null>(null)
  const award = signal<{ display: string; title: string; name: string; school: string; extras: string } | null>(
    null,
  )
  const projection = signal<{ display: string; src: string; name: string }[]>([])
  const feature = (k: string) => profile().services?.current?.features?.[k] !== false
  const blocked = computed(() => {
    if ((page() === 'storage' || page() === 'replay') && !feature('recording') && !feature('reactions'))
      return true
    const key = needs[page()]
    return !!key && profile().services?.current?.features?.[key] === false
  })
  const owner = computed(() => contest()?.id || '')
  let seq = 0,
    authId = 0,
    polling = false,
    active = false
  const clear = () => {
    seq++
    data.set({})
    error.set('')
    updated.set(0)
    decision.set(null)
    loading.set(false)
    file.set('')
  }
  const reset = () =>
    batch(() => {
      clear()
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
    user.set('')
    base.set('')
    expires.set(0)
    list.set([])
    more.set(false)
    index.set(1)
  }
  async function rpc(action: string, input: RecordData = {}) {
    const rev = authId
    const ans = JSON.parse(await transport('desk.' + action, JSON.stringify(input)))
    if (rev !== authId) throw Error('连接已切换')
    if (ans.error || ans.Error) {
      if ((ans.code === 401 || (ans.code === 403 && action === 'poll')) && action !== 'end') void disconnect()
      throw Error(ans.error || ans.Error)
    }
    if (ans.data === undefined) throw Error('无法读取桌面端接口，请检查插件版本')
    return ans.data as RecordData
  }
  const route = (path: string) => '/contest/' + owner() + '/' + path
  const get = (path: string) => rpc('api', { path: route(path), control: token() })
  const post = (path: string, body: RecordData) => rpc('api', { path: route(path), body, control: token() })
  const lens = () => rpc('lens', { path: owner() })
  async function login() {
    if (busy() || base()) return
    busy.set(true)
    error.set('')
    try {
      const r = await rpc('start', { site: site().trim(), domain: domain().trim() })
      if (!/^\d{8}$/.test(r.code)) throw Error('未收到八位授权码，请检查站点')
      batch(() => {
        base.set(r.base)
        code.set(r.code)
        expires.set(r.expires)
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
  async function disconnect(reason = '') {
    invalidate()
    go('services')
    try {
      await rpc('end')
    } catch {
      notify('本机已断开。可在浏览器授权页再次核对撤销状态。')
    }
    if (reason) error.set(reason)
  }
  async function checkAuth() {
    if (!base() || polling || busy()) return
    if (expires() <= Date.now()) {
      void disconnect('授权已到期，请重新连接')
      return
    }
    polling = true
    const initial = !!code()
    try {
      const r = await rpc('poll')
      if (initial && r.active) {
        batch(() => {
          code.set('')
          user.set(r.user)
          expires.set(r.expires)
          error.set('')
        })
        go('events')
      }
    } catch (e) {
      if (base()) error.set((e as Error).message)
    } finally {
      polling = false
    }
  }
  function select(item: Contest) {
    if (busy()) return
    if (item.id === owner()) {
      go('home')
      return
    }
    const change = () => {
      reset()
      contest.set(item)
      go('home')
    }
    if (projection().length || award())
      question('切换比赛', '将停止当前比赛的本机投屏和颁奖画面，再进入「' + item.title + '」。', change)
    else change()
  }
  function question(title: string, detail: string, run: () => void) {
    if (!busy()) decision.set({ title, detail, run })
  }
  const stage = () => (session() ? 'resolver/sessions/' + session() : '')
  async function load(p: Page): Promise<RecordData> {
    if (p === 'events') {
      return rpc('api', { path: '/hcb-desktop/contests?page=' + index() })
    }
    if (!owner() || blocked()) return {}
    switch (p) {
      case 'home':
        return feature('overview') ? get('overview/data') : {}
      case 'preflight':
      case 'alerts':
      case 'equipment':
      case 'diagnosis':
        return {}
      case 'control':
        return get('control/history')
      case 'ranking':
      case 'exports':
        if (p === 'ranking' && !feature('results')) {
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
        const progress = await get(stage() + '/playback?desktop=1')
        const script = p === 'ceremony' ? data().script || (await get(stage() + '/script')).script : null
        return { ...res, ...progress, script }
      }
      case 'screens':
      case 'switcher':
      case 'displays': {
        const config = runtime(await get('screens'))
        return { ...config, ...(p === 'displays' ? {} : await get('screens/devices')) }
      }
      case 'balloons':
        return get('balloons/data')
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
      case 'relay':
        return get('live/capture/data')
      case 'replay':
      case 'storage':
        return get('live/capture/recordings/data?teamPage=' + recordingPage())
      case 'broadcast':
        return get('live/api/admin/capture')
      case 'obs':
        return { ...runtime(await get('live')), ...(await get('live/overlays')) }
      case 'director': {
        const widgets: RecordData[] = []
        for (const [id, name] of broadcastWidgets) {
          const status = await get('live/api/admin/' + id)
          widgets.push({ id, name, shown: status.shown })
        }
        return { widgets, ...runtime(await get('live')) }
      }
      case 'reactions':
        return get('reactions/manage/data?page=' + recordingPage())
      default:
        return {}
    }
  }
  async function refresh(background = false) {
    if (printPage(page()) || groupFor(page()).key === 'settings' || page() === 'services') return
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
        (!profile().contest || inspect || blocked() || (!background && !updated()))
      ) {
        const state = await get('control/data')
        if (gen !== seq) return
        profile.set(state)
        if (!feature('results') && source() !== 'current') {
          source.set('current')
          board.set('all')
        }
        if (!feature('screens')) projection.set([])
        if (!feature('resolver')) {
          award.set(null)
          token.set('')
          session.set('')
        }
        if (inspect) {
          const stats = await get('control/checks')
          if (gen !== seq) return
          health.set(stats)
        }
      }
      const result = await load(p)
      if (gen !== seq) return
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
        error.set((e as Error).message)
        if (p === 'events') list.set([])
        data.set({})
        updated.set(0)
        if (p === 'resolver' || p === 'ceremony') {
          token.set('')
          session.set('')
        }
      }
    } finally {
      if (gen === seq) loading.set(false)
    }
  }
  function navigate() {
    clear()
    recordingPage.set(1)
    if (user() && !printPage(page()) && page() !== 'services' && groupFor(page()).key !== 'settings') {
      if (!owner() && page() !== 'events') {
        go('events')
        return
      }
      void refresh()
    }
  }
  async function perform(run: () => Promise<unknown>, message: string, reload = true) {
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
    if (reload) await refresh()
    if (!ok && msg && seq === gen + Number(reload)) error.set(msg)
    return ok
  }
  const act = (path: string, body: RecordData, text: string) => perform(() => post(path, body), text)
  async function exportFile(format: string, mode: string) {
    const path = route(
      'results/export/' +
        format +
        '?board=' +
        encodeURIComponent(board()) +
        '&source=' +
        encodeURIComponent(source()) +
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
  async function openSession(id: string) {
    const res = runtime(await get('resolver/sessions/' + id))
    if (!res.controlToken || res.id !== id) throw Error('无法读取控制权')
    session.set(id)
    token.set(res.controlToken)
  }
  async function launch(config: string) {
    const preview = await post('resolver/preview', { config })
    const result = await post('resolver/sessions', { config, version: preview.version })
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
      if (code() || ticks % 15 === 0) void checkAuth()
      const p = page()
      const interval = [
        'resolver',
        'ceremony',
        'monitor',
        'desk',
        'balloons',
        'presence',
        'obs',
        'watch',
        'patrol',
      ].includes(p)
        ? 2
        : [
              'home',
              'equipment',
              'alerts',
              'ranking',
              'screens',
              'switcher',
              'relay',
              'broadcast',
              'reactions',
              'director',
            ].includes(p)
          ? 6
          : 0
      if (interval && ticks % interval === 0 && user() && owner() && !blocked()) void refresh(true)
    }, 2000)
    cleanup(() => {
      clearInterval(timer)
      authId++
      if (base()) void transport('desk.end', '{}').catch(() => {})
    })
  }
  return {
    site,
    domain,
    base,
    code,
    user,
    expires,
    contest,
    list,
    index,
    more,
    owner,
    select,
    data,
    profile,
    health,
    latency,
    updated,
    loading,
    busy,
    error,
    decision,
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
    refresh,
    blocked,
    feature,
    navigate,
    start,
    get,
    post,
    perform,
    act,
    exportFile,
    openSession,
    launch,
    lens,
  }
}
export type Desk = ReturnType<typeof workspace>
