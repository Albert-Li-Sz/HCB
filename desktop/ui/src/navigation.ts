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
      ['center', '办赛中心'],
      ['workbench', '岗位工作台'],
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
      ['sites', '考点与分区'],
      ['staff', '岗位授权'],
      ['copy', '复制比赛'],
    ],
  ],
  [
    'ranking',
    '榜单与颁奖',
    Trophy,
    [
      ['ranking', '实时榜单'],
      ['divisions', '分榜与奖项'],
      ['resolver', '滚榜控制'],
      ['ceremony', '颁奖控制'],
      ['exports', '成绩导出'],
      ['archive', '一键归档'],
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
      ['lab', '机房管理'],
      ['presence', '机位监控'],
      ['floor', '机房图'],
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
      ['qualification', '参赛资格'],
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
      ['audit', '操作审计'],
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
  archive: 'results',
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
  preflight: ['control', 'overview'],
  control: ['control'],
  ranking: ['board', 'exports'],
  resolver: ['resolver'],
  ceremony: ['ceremony'],
  exports: ['exports'],
  archive: ['exports'],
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
  lab: ['labPair', 'labRelease', 'labTerminal', 'labCommand', 'labDistribute', 'labCollect'],
  floor: ['presence'],
  seats: ['presence'],
  monitor: ['monitor'],
  desk: ['desk'],
  jury: ['jury'],
  relay: ['storage'],
  storage: ['storage'],
  diagnosis: ['control'],
}
export const configurationPage = (p: Page) => ['configuration', 'recording', 'publication'].includes(p)
const localPages: Page[] = ['lab', 'floor', 'presence', 'seats', 'devices', 'documents', 'receipts', 'jobs', 'balloons', 'watch', 'patrol', 'replay']
export const sitePage = (p: Page) => localPages.includes(p)
export const pointsRule = (rule?: string) => rule === 'ioi' || rule === 'strictioi'
const acmOnlyPages: Page[] = ['resolver', 'ceremony', 'divisions', 'balloons', 'receipts', 'archive', 'jury',
  'screens', 'displays', 'switcher', 'broadcast', 'director', 'obs', 'reactions', 'publication']
export function permittedPage(p: Page, jobs?: string[], manager = false, siteManager = false, rule?: string) {
  if (pointsRule(rule) && acmOnlyPages.includes(p)) return false
  if (p === 'center') return manager
  if (p === 'sites') return manager || siteManager
  if (siteManager && sitePage(p)) return true
  if (configurationPage(p) || ['staff', 'copy', 'divisions', 'seats', 'audit', 'qualification'].includes(p)) return manager
  if (manager && ['preflight', 'floor', 'archive', 'lab'].includes(p)) return true
  const allowed = entitlement[p]
  return (!jobs && !siteManager) || !allowed || allowed.some((k) => jobs?.includes(k))
}
export function landing(jobs?: string[], rule?: string): Page {
  return destinations.find((item) => entitlement[item.id] && permittedPage(item.id, jobs, false, false, rule))?.id || 'events'
}

// A focused view is only a navigation filter. Print intake and active outputs
// still depend on the actual contest grants, never on the selected view.
export const stations: {id: string; name: string; pages: Page[]}[] = [
  { id: 'admin', name: '赛事管理', pages: ['center', 'preflight', 'configuration', 'sites', 'staff', 'copy', 'lab', 'seats', 'floor', 'divisions', 'publication', 'recording', 'qualification', 'audit', 'archive'] },
  { id: 'control', name: '现场指挥', pages: ['home', 'center', 'equipment', 'alerts', 'preflight', 'control', 'diagnosis'] },
  { id: 'rank', name: '榜单与颁奖', pages: ['ranking', 'resolver', 'ceremony', 'exports', 'archive'] },
  { id: 'show', name: '大屏与导播', pages: ['screens', 'displays', 'switcher', 'broadcast', 'director', 'obs', 'reactions'] },
  { id: 'watch', name: '监考与回放', pages: ['watch', 'patrol', 'replay', 'relay', 'storage'] },
  { id: 'print', name: '打印与气球', pages: ['devices', 'documents', 'receipts', 'jobs', 'balloons'] },
  { id: 'venue', name: '机房值守', pages: ['sites', 'lab', 'floor', 'presence', 'seats'] },
  { id: 'jury', name: '裁判与答疑', pages: ['monitor', 'desk', 'jury', 'qualification'] },
]
export const pageNames = Object.fromEntries(destinations.map((t) => [t.id, t.name.split(' / ').pop()!])) as Record<Page, string>

// Match the words staff use on site. Results always open an existing page,
// leaving the actual action and its confirmations with that page.
export const taskTerms: Partial<Record<Page, string>> = {
  center: '全场 队伍排查 考点 机位 异常 赛场服务 装机',
  sites: '考点 分区 组队 报名 资格 授权 管理员 线上 线下 混合赛 并行赛 Web Agent CC',
  staff: '工作人员 角色 权限 分工',
  devices: '设备配对 打印机设置 添加打印机',
  documents: '打印队列 选手打印 试打 卡纸 接单 停止打印',
  receipts: '小票打印 热敏打印 小票机 小票分单',
  balloons: '发气球 补打小票 送达',
  lab: '区域 队伍 排座 座位表 机位 候赛 放行 配机 Agent 终端 SSH SFTP 分发 收取',
  floor: '换机 换座 机位图 座位图',
  seats: '机位表 座位表 机房 IP绑定 IP登录 自动登录',
  desk: '澄清 提问 回复 求助',
  jury: '争议题 暂缓公布 重测 重判 重新评测',
  monitor: '评测队列 评测机',
  displays: '分屏 投屏 外接屏',
  watch: '看屏 实时监考',
  replay: '回看 查录像',
  reactions: '反应视频',
  exports: '成绩单 CSV 快照',
  audit: '操作记录 日志',
}
export const taskSections: [Page, string, string, string][] = [
  ['center', 'cc', 'CC 版本', '提前冻结 撤销冻结 核验 备用机'],
  ['center', 'host', '服务器资源', 'CPU 内存 硬盘 磁盘 显卡 GPU 网络 流量 负载'],
  ['configuration', 'features', '比赛场景与功能', '场景 预设 XCPC 线下 网络 并行 训练 周赛'],
  ['configuration', 'schedule', '赛程与题单', '延时 补时 顺延 延长比赛 比赛时间 开赛 封榜 调整时间'],
  ['configuration', 'board', '赛制与榜单', '解封 解冻 计分 同分 公开榜单'],
  ['configuration', 'participation', '参赛方式', '参赛入口 浏览器参赛 CC客户端 Agent 命令行交题 应急交接'],
  ['configuration', 'print', '打印', '开启打印 允许选手打印 打印开关'],
  ['desk', 'announcements', '全场公告', '广播 发公告 发布公告 更正公告 撤下公告 公告送达'],
  ['recording', 'capture', '采集', '录屏 屏幕 摄像头 帧率'],
  ['recording', 'archive', '全程录制', '录像设置 全程录像'],
  ['recording', 'trial', '试录', '试录'],
  ['recording', 'relay', '中转节点', 'Relay 主备切换'],
]
export function inStation(page: Page, id: string) {
  return !id || ['workbench', 'services', 'events'].includes(page) || groupFor(page).key === 'settings' ||
    !!stations.find((item) => item.id === id)?.pages.includes(page)
}
