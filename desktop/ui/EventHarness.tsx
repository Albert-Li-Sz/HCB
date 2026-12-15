// Native test entry only. The production app does not import this fixture.
import { mount } from 'nsh'
import { blank, createStore } from './src/model'
import { Shell } from './src/shell'
import type { RecordData } from './src/workspace'

const contest = {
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
    contests: [contest, { ...contest, id: 'b'.repeat(24), title: '监考岗位演练', jobs: ['watch'] }],
  },
  'live/api/admin/workstation': {
    widgets: { scoreboard: { shown: true }, queue: { shown: true } },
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
  station: { roles: ['documents', 'receipts'], waiting: [], review: [] },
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
    sessions: [{ id: 'show', config: { rehearsal: true }, overview: { title: '主榜彩排' } }],
  },
  'resolver/sessions/show': { id: 'show', controlToken: 'fixture' },
  'resolver/sessions/show/script': {
    script: { segments: [{ citation: '金奖', teams: [{ name: '云帆', school: '东城中学', extras: [] }] }] },
  },
  screens: { types: ['scoreboard', 'resolver'], labels: { scoreboard: '实时榜单', resolver: '滚榜' }, boards },
  'screens/devices': { devices: [{ id: 'hall', name: '礼堂主屏', online: true, type: 'scoreboard' }] },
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
  const s = createStore(
    async () => JSON.stringify({ View: blank() }),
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
      if (key === 'resolver/sessions/show/playback') {
        if (p.control !== 'fixture') return JSON.stringify({ error: '未获得滚榜控制权' })
        if (p.body) step = [0, 4, 8].indexOf(p.body.index)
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
