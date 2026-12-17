// Native test entry only. The production app does not import this fixture.
import { mount } from 'nsh'
import { blank, createStore } from './src/model'
import { Shell } from './src/shell'
import type { RecordData } from './src/workspace'

const contest = {
  manager: true,
  id: 'a'.repeat(24),
  title: '程序设计竞赛 · 校园邀请赛',
  beginAt: '2026-12-14T01:00:00Z',
  endAt: '2026-12-14T06:00:00Z',
  count: 128,
}
const base = 'https://example.invalid/d/test'
const boards = [
  { id: 'all', name: '主榜' },
  { id: 'junior', name: '新生组' },
]
const control = {
  contest,
  versions: {},
  capture: { archive: true },
  services: {
    current: {
      kind: 'onsite',
      features: { board: true, capture: true, live: true, recording: true, print: true },
      revision: 1,
    },
    kinds: { onsite: '线下赛' },
    names: {
      board: 'XCPCIO 榜单',
      capture: '实时画面采集',
      live: '直播导播与 OBS',
      recording: '全程录制',
      print: '现场打印',
    },
    builtins: [
      { id: 'onsite', kind: 'onsite', name: '线下赛', features: { board: true, capture: true, print: true } },
    ],
    prerequisites: { recording: 'capture' },
  },
}
const routes: RecordData = {
  '/hcb-desktop/contests': {
    contests: [
      contest,
      { ...contest, id: 'b'.repeat(24), title: '监考岗位演练', manager: false, jobs: ['watch'] },
    ],
  },
  'workstations/seats': {
    policy: 'manual',
    revision: 3,
    seats: [{ uid: 83, host: 'PC-01', room: '实验楼', seat: 'A01', zone: '西区', ip: '192.0.2.5' }],
  },
  'live/api/admin/workstation/catalog': {
    teams: [
      { id: 'A07', name: '云帆', media: ['screen', 'camera'] },
      { id: 'B15', name: '星火', media: [] },
    ],
    media: ['team.svg'],
  },
  'live/api/admin/workstation': {
    layoutRevision: 'first',
    positionRevisions: { SINGLE: 'single-A07' },
    presets: {
      tickerMessage: [
        {
          id: 0,
          revision: 'original',
          expiresAt: Date.now() + 300000,
          shown: true,
          settings: { type: 'text', part: 'short', text: '直播中', periodMs: 10000 },
        },
      ],
    },
    widgets: {
      scoreboard: { shown: true },
      queue: { shown: true, revision: 'queue', settings: { horizontal: false } },
    },
    positions: { SINGLE: { shown: true, settings: { teamId: 'A07' } } },
  },
  'balloons/dispatch': {
    versions: { tickets: 'rev' },
    tickets: { enabled: true, solvedList: true, rules: [] },
    problems: [
      { pid: 1, label: 'A' },
      { pid: 2, label: 'B' },
    ],
    printers: [{ server: 'demo', serverName: '东区', printer: 'Thermal', usable: true }],
  },
  station: {
    roles: ['documents', 'receipts'],
    waiting: [],
    review: [],
    manager: true,
    hosts: [
      {
        name: '西区打印服务',
        host: 'PC-02',
        id: 'west',
        revision: 1,
        tests: [
          { id: 'waiting', printer: 'A4', state: 'queued' },
          { id: 'lost', printer: '小票机', state: 'review' },
        ],
        enabled: true,
        online: true,
        jobs: ['documents', 'receipts'],
        prefixes: ['*'],
        printers: [
          {
            name: 'A4',
            kind: 'document',
            status: 'idle',
            enabled: true,
            queue: 0,
            weight: 1,
            receipt: { mode: 'driver', width: 80, cut: false },
          },
        ],
      },
    ],
  },
  'reactions/manage/data': { videos: [], paging: { pages: 1 } },
  'control/data': control,
  'control/checks': {
    roster: { count: 128, missing: 0 },
    judges: { online: 4, total: 4 },
    printers: 2,
    screens: { online: 2, total: 3 },
    capture: { online: 126, total: 128 },
    review: { pending: 0, holds: 0 },
    recording: { gaps: 0, missing: 0 },
    capacity: { free: 40000000, low: false },
    storage: 'passed',
    snapshots: { afterEnd: 1 },
  },
  'overview/data': { teams: 128, submissions: 1423, accepted: 412, pending: 0 },
  results: {
    isFinal: true,
    boards,
    options: [{ id: 'current', name: '当前成绩' }],
    canArchive: true,
    awards: [{}],
    rows: ['云帆', '远航', '星火', '拾光', '山海'].map((name, i) => ({
      id: String(i),
      name,
      school: ['东城中学', '海滨大学', '江南大学', '理工学院', '西山中学'][i],
      rank: i + 1,
      solved: 11 - i,
      penalty: 682 + i * 31,
      medals: [i < 2 ? '金奖' : '银奖'],
    })),
  },
  resolver: { boards, ended: true, durationSeconds: 18000 },
  'resolver/sessions': {
    sessions: [
      {
        id: 'show',
        revision: 0,
        createdAt: contest.beginAt,
        config: { rehearsal: true },
        overview: { title: '主榜彩排' },
      },
    ],
  },
  'resolver/sessions/show': { id: 'show', controlToken: 'fixture' },
  'resolver/sessions/show/script': {
    script: { segments: [{ citation: '金奖', teams: [{ name: '云帆', school: '东城中学', extras: [] }] }] },
  },
  screens: {
    types: [
      'scoreboard',
      'resolver',
      'clock',
      'leaders',
      'tiles',
      'queue',
      'problem-stats',
      'message',
      'announce',
      'poster',
    ],
    labels: {
      scoreboard: '实时榜单',
      resolver: '滚榜',
      clock: '比赛时钟',
      leaders: '领先队伍',
      tiles: '队伍卡片',
      queue: '评测队列',
      'problem-stats': '题目通过统计',
      message: '自定义文字',
      announce: '颁奖公告',
      poster: '海报',
    },
    boards,
    standingsTypes: ['scoreboard'],
  },
  'live/capture/data': {
    devices: [{ id: 'one', seat: 'A-07', team: { name: '云帆' }, online: true, streams: ['screen'] }],
    relay: { enabled: true, online: true, publishers: 42, viewers: 2 },
  },
  'live/api/admin/capture': { devices: [], available: true },
  'live/overlays': { overlays: [{ id: 'obs', number: 1, online: true }] },
  'monitor/data': {
    summary: {
      accepted: 412,
      total: 1423,
      oldestPendingSeconds: 0,
      judgesOnline: 4,
      queueLength: 0,
      pending: 0,
      systemErrors: 0,
    },
  },
}
function TestApp() {
  let step = 0
  // Local pairing, the server hold and the two pending documents are all simulated.
  let paired = false, paused = true, hostPaused = false, taken = ''
  const printers = ['A4 · 西区', 'Thermal'].map((name, i) => ({
    ...routes.station.hosts[0].printers[0], name, enabled: !i,
  }))
  let sessions = routes['resolver/sessions'].sessions
  let devices = [
    { id: 'hall', name: '礼堂主屏', online: true, type: 'scoreboard', boardId: null },
    { id: 'other', name: '候场区', online: false, type: 'scoreboard', boardId: 'junior' },
  ]
  const desk: RecordData = {
    pending: ['云帆', '星火'].map((name, i) => ({
      id: 'q' + (i + 1),
      team: { name, seat: 'A0' + (i + 1) },
      at: contest.beginAt,
      label: '题目 A',
      text: '样例中 **n** 的范围是多少？',
    })),
    announcements: [],
    answered: [],
  }
  const s = createStore(
    async (action) => {
      if (action === 'pair') paired = true
      if (action === 'pause' || action === 'resume') paused = action === 'pause'
      return JSON.stringify({
        View: {
          ...blank(),
          connected: paired, online: paired, paused, enabled: paired && !hostPaused,
          stationId: paired ? 'here' : '', name: paired ? '本机' : '', host: 'example.invalid', prefixes: ['*'],
          devices: printers.map((p, i) => ({
            name: p.name, status: 'idle', enabled: paired && !hostPaused && p.enabled, receipt: p.kind === 'receipt',
            width: p.receipt.width, mode: p.receipt.mode, queue: 0, isDefault: !i,
          })),
        },
      })
    },
    undefined,
    async (action, arg) => {
      const p = JSON.parse(arg)
      const key = (p.path || '').replace('/contest/' + contest.id + '/', '').split('?')[0]
      if (action === 'desk.renderState')
        return JSON.stringify({ data: { status: 'idle', active: true, encoder: 'apple', queue: 0 } })
      if (key.startsWith('/contest/' + 'b'.repeat(24))) {
        const route = key.split('/').slice(3).join('/')
        return JSON.stringify({ data: { ...(routes[route] || {}), jobs: ['watch'] } })
      }
      if (key === 'station') {
        if (p.body?.action === 'connect') return JSON.stringify({ data: { code: 'fixture' } })
        if (paired) {
          if (p.body?.action === 'configure') hostPaused = p.body.paused
          if (p.body?.action === 'printer') {
            const printer = printers.find(device => device.name === p.body.printer)
            if (!printer || p.body.id !== 'here' || p.body.revision !== 1)
              return JSON.stringify({ error: '请刷新主机列表' })
            Object.assign(printer, p.body.preference)
          }
          if (p.body?.action === 'take') {
            if (paused || hostPaused) return JSON.stringify({ error: '暂停期间不允许接管' })
            taken = p.body.id
          }
          const station = {
            ...routes.station.hosts[0], name: '本机', host: 'Mac', id: 'here', mine: true, paused: hostPaused, tests: [],
            printers: printers.map(p => ({ ...p, status: paused ? 'paused' : 'idle' })),
          }
          return JSON.stringify({ data: {
            ...routes.station, activeRoles: ['documents'], station, hosts: [station, ...routes.station.hosts],
            waiting: ['paper1', 'paper2'].map(id => ({ kind: 'documents', uid: 4, id, target: taken === id ? 'here' : '' })),
          } })
        }
      }
      if (key === 'live/api/admin/teamView/SINGLE/hide' && p.body?.revision !== 'single-A07')
        return JSON.stringify({ error: 'Incorrect position revision' })
      if (key === 'live/api/admin/workstation/layout' && p.body) {
        if (
          p.body.group !== 'teamPVP' ||
          p.body.revision !== 'first' ||
          p.body.slots?.[0]?.teamId !== 'A07' ||
          p.body.slots?.[1]?.teamId !== 'B15'
        )
          return JSON.stringify({ error: 'Incorrect layout' })
      }
      if (key === 'workstations/seats' && p.body) {
        if (
          p.body.action !== 'assign' ||
          p.body.login !== 'ip' ||
          p.body.originalUid !== 83 ||
          p.body.revision !== 3
        )
          return JSON.stringify({ error: 'Incorrect seat request' })
      }
      if (key === 'live/api/admin/tickerMessage/0/edit' && p.body) {
        if (
          p.body.revision !== 'original' ||
          p.body.settings.part !== 'short' ||
          p.body.settings.text !== '直播中'
        )
          return JSON.stringify({ error: 'Incorrect ticker update' })
      }
      if (key === 'clarification-desk/data') {
        if (p.body) {
          const { action, id, text } = JSON.parse(p.body.payload)
          if (action === 'announce') desk.announcements.push({ id: 'notice', text, at: contest.beginAt })
          if (action === 'reply') {
            const q = desk.pending.find((item: RecordData) => item.id === id)
            desk.answered.push({ ...q, reply: { text, at: contest.beginAt } })
            desk.pending = desk.pending.filter((item: RecordData) => item.id !== id)
          }
        }
        return JSON.stringify({ data: desk })
      }
      if (key === 'screens/devices') {
        if (p.body) {
          const { id, action, previous, ...patch } = JSON.parse(p.body.payload)
          const screen = devices.find((item) => item.id === id)
          if (!screen || previous.type !== screen.type || previous.boardId !== screen.boardId)
            return JSON.stringify({ error: '大屏画面已变化' })
          if (action === 'edit') Object.assign(screen, patch)
          if (action === 'delete') devices = devices.filter((item) => item.id !== id)
        }
        return JSON.stringify({ data: { devices } })
      }
      if (key === 'resolver/sessions') return JSON.stringify({ data: { sessions } })
      if (key === 'resolver/sessions/show/delete' && p.body?.revision === step) {
        sessions = []
        return JSON.stringify({ data: { deleted: true } })
      }
      if (key === 'resolver/sessions/show/playback') {
        if (p.control !== 'fixture') return JSON.stringify({ error: '未获得滚榜控制权' })
        if (p.body) {
          step = [0, 4, 8].indexOf(p.body.index)
          sessions = sessions.map((x: RecordData) => ({ ...x, revision: step }))
        }
        return JSON.stringify({
          data: { playback: { revision: step, currentAction: step + 1, totalActions: 3 }, actions: [0, 4, 8] },
        })
      }
      return JSON.stringify({ data: routes[key] || {} })
    },
  )
  void s.send('boot')
  s.d.user.set('赛事管理员')
  s.d.expires.set(Date.now() + 28800000)
  s.d.base.set(base)
  s.go('events')
  return <Shell s={s} />
}
mount(TestApp)
