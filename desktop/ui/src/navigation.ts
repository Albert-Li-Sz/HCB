import {
  LayoutDashboard,
  CalendarDays,
  Trophy,
  MonitorPlay,
  Radio,
  Camera,
  Printer,
  Gavel,
  Server,
  Settings2,
} from 'nsh-icon-lucide'
export const groups = [
  [
    'home',
    '首页',
    LayoutDashboard,
    [
      ['home', '赛事总览'],
      ['equipment', '设备状态'],
      ['alerts', '异常告警'],
    ],
  ],
  [
    'events',
    '赛事管理',
    CalendarDays,
    [
      ['events', '比赛列表'],
      ['preflight', '赛前检查'],
      ['control', '现场控制'],
      ['configuration', '比赛配置'],
    ],
  ],
  [
    'ranking',
    '榜单与颁奖',
    Trophy,
    [
      ['ranking', '实时榜单'],
      ['resolver', '滚榜控制'],
      ['ceremony', '颁奖控制'],
      ['exports', '成绩导出'],
    ],
  ],
  [
    'screens',
    '大屏控制',
    MonitorPlay,
    [
      ['screens', '多屏管理'],
      ['displays', '本机显示器输出'],
      ['switcher', '远程画面切换'],
    ],
  ],
  [
    'broadcast',
    '直播导播',
    Radio,
    [
      ['broadcast', '视频源'],
      ['director', '导播工作台'],
      ['obs', 'OBS 控制'],
      ['reactions', 'Reaction'],
      ['publication', '公开设置'],
    ],
  ],
  [
    'watch',
    '视频监考',
    Camera,
    [
      ['watch', '多路监看'],
      ['patrol', '自动轮巡'],
      ['replay', '录像回放'],
      ['recording', '采集与录像'],
    ],
  ],
  [
    'onsite',
    '现场服务',
    Printer,
    [
      ['devices', '打印机管理'],
      ['documents', '文档打印'],
      ['receipts', '气球小票'],
      ['balloons', '气球配送'],
      ['presence', '机位监控'],
      ['seats', '机位分配'],
    ],
  ],
  [
    'jury',
    '裁判工作台',
    Gavel,
    [
      ['monitor', '评测监控'],
      ['desk', '答疑与公告'],
      ['jury', '异常处理'],
    ],
  ],
  [
    'services',
    '服务管理',
    Server,
    [
      ['services', 'Hydro 连接'],
      ['relay', 'Relay 状态'],
      ['storage', '存储管理'],
      ['diagnosis', '服务诊断'],
    ],
  ],
  [
    'settings',
    '设置',
    Settings2,
    [
      ['settings', '外观'],
      ['background', '启动与后台'],
      ['keys', '快捷键'],
      ['updates', '版本与更新'],
    ],
  ],
] as const
export type Page = (typeof groups)[number][3][number][0] | 'jobs'
export interface Section {
  key: string
  title: string
  icon: string
  tabs: { id: Page; name: string }[]
}
export const nav: Section[] = groups.map(([key, title, icon, pages]) => ({
  key,
  title,
  icon,
  tabs: pages.map(([id, name]) => ({ id, name })),
}))
export const groupFor = (id: Page) => nav.find((g) => g.tabs.some((t) => t.id === id)) || nav[6]
export const printPage = (id: Page) => ['devices', 'jobs', 'documents', 'receipts'].includes(id)
export const needs: Partial<Record<Page, string>> = {
  ranking: 'board',
  resolver: 'resolver',
  ceremony: 'resolver',
  exports: 'results',
  screens: 'screens',
  displays: 'screens',
  switcher: 'screens',
  broadcast: 'live',
  director: 'live',
  obs: 'live',
  reactions: 'reactions',
  watch: 'capture',
  patrol: 'capture',
  replay: 'capture',
  recording: 'capture',
  publication: 'reactions',
  storage: 'capture',
  relay: 'capture',
  balloons: 'balloons',
  presence: 'presence',
  monitor: 'monitor',
  desk: 'desk',
  jury: 'jury',
}

export const defaultKeys: Page[] = [
  'home',
  'devices',
  'jobs',
  'settings',
  'events',
  'ranking',
  'screens',
  'director',
  'watch',
  'monitor',
]
export const destinations: { id: Page; name: string }[] = [
  ...nav.flatMap((g) => g.tabs.map((t) => ({ id: t.id, name: g.title + ' / ' + t.name }))),
  { id: 'jobs', name: '现场服务 / 全部打印任务' },
]
export function validKeys(value: unknown): value is Page[] {
  return (
    Array.isArray(value) &&
    value.length === defaultKeys.length &&
    new Set(value).size === value.length &&
    value.every((key) => destinations.some((d) => d.id === key))
  )
}
export function rebindKeys(before: Page[], slot: number, key: Page) {
  const keys = before.slice()
  const old = keys.indexOf(key)
  if (old >= 0) keys[old] = before[slot]
  keys[slot] = key
  return validKeys(keys) ? keys : before
}

const entitlement: Partial<Record<Page, string[]>> = {
  home: ['overview'],
  equipment: ['overview'],
  alerts: ['overview'],
  preflight: ['control'],
  control: ['control'],
  ranking: ['board', 'exports'],
  resolver: ['resolver'],
  ceremony: ['ceremony'],
  exports: ['exports'],
  screens: ['screens'],
  displays: ['screens'],
  switcher: ['screens'],
  broadcast: ['director'],
  director: ['director'],
  obs: ['director'],
  reactions: ['render'],
  watch: ['watch'],
  patrol: ['watch'],
  replay: ['replay'],
  devices: ['documents', 'receipts'],
  jobs: ['documents', 'receipts'],
  documents: ['documents'],
  receipts: ['receipts'],
  balloons: ['balloons'],
  presence: ['presence'],
  seats: ['presence'],
  monitor: ['monitor'],
  desk: ['desk'],
  jury: ['jury'],
  relay: ['storage'],
  storage: ['storage'],
  diagnosis: ['control'],
}
export const configurationPage = (p: Page) => ['configuration', 'recording', 'publication'].includes(p)
export function permittedPage(p: Page, jobs?: string[], manager = false) {
  if (configurationPage(p)) return manager
  const allowed = entitlement[p]
  return !jobs || !allowed || allowed.some((k) => jobs.includes(k))
}
export function landing(jobs?: string[]): Page {
  return destinations.find((item) => entitlement[item.id] && permittedPage(item.id, jobs))?.id || 'events'
}
