// Native test entry only. The production app does not import this fixture.
import { mount } from 'nsh'
import { blank, createStore } from './src/model'
import { Shell } from './src/shell'
import type { Scenario, ScenarioOptions } from './src/contest-scenarios'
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
const scenarios: Scenario[] = [
  { id: 'xcpc-onsite', name: 'XCPC 现场赛', entry: 'web', participants: 'Web + Agent，支持本地 IDE',
    staff: 'Desktop', media: '座位匹配、候赛、监看。Relay 可选' },
  { id: 'xcpc-online', name: '网络赛', entry: 'cc', participants: 'CC 页面提交和打印',
    staff: 'Desktop', media: '授权采集。录像需要 Relay' },
  { id: 'mixed', name: '线上线下并行赛', entry: 'web', participants: '线上用 CC，现场按分区用网页或 CC',
    staff: '下一步设置线上资格和现场机房', media: '分区管理' },
  { id: 'daily-onsite', name: '日常训练赛', entry: 'web', participants: 'Web',
    staff: 'Desktop', media: '默认无需额外设备' },
  { id: 'casual', name: '普通周赛', entry: 'web', participants: 'Web',
    staff: 'Web', media: '只部署 Hydro 和 HCB 插件' },
]
const control = {
  contest,
  canGrant:true,
  versions: { print: { allowPrint: 'v1' }, balloons: { enabled: 'v1' } },
  capture: { archive: true },
  participation: { mode: 'web', revision: 0, locked: false, canSwitch: false },
  schedule: {...contest,pids:[],lockAt:null,staged:true,restricted:true,locked:'',version:'future-1'},
  board: { tieBreak: 'hydro', ccpcBoard: { enabled: false, revealBasis: 'count', reveal: 50, revealPercent: 20 },
    honors: { enabled: false, highest: 25, high: 50, standard: 100 }, unfreezePolicy: 'scheduled',
    medalBasis: 'count', medalRanking: 'team', medals: { gold: 1, silver: 2, bronze: 3 },
    podiumEnabled: true, podiumNames: ['冠军', '亚军', '季军'], podiumCounts: [1, 1, 1], podiumBasis: 'team', podiumTie: 'shared' },
  presets: [{ id: 'icpc', name: 'ICPC 区域赛', changes: [{ label: '同分规则', before: 'Hydro', after: 'ICPC' }] }],
  balloons: { enabled: true, first: { style: 'problem' }, afterFreeze: 'hold', tickets: false },

  services: {
    current: {
      kind: 'onsite',
      features: { board: true, capture: true, live: true, recording: true, print: true, reactions: true, balloons: true,
        monitor: true, resolver: true, screens: true, results: true, presence: true, desk: true, jury: true },
      revision: 1,
    },
    kinds: { online: '线上赛', onsite: '线下赛', training: '训练赛' },
    canManage: true,
    scenarios: {
      current: null,
      canApply: true,
      version: 'scenario-1',
      presets: scenarios.map((item) => ({ ...item, changes: [], blockers: [], warnings: [] })),
    } as ScenarioOptions,
    names: {
      board: 'XCPCIO 榜单',
      resolver: '滚榜与颁奖',
      screens: '场馆大屏',
      results: '成绩快照与导出',
      archive: '比赛代码归档',
      overview: '赛况总览',
      reactions: 'Reaction',
      monitor: '评测队列与监控',
      jury: '裁判操作',
      desk: '答疑与公告',
      perspective: '选手视角',
      submit: '命令行 Submit',
      balloons: '气球配送',
      presence: '机位与在线状态',
      capture: '实时画面采集',
      live: '直播导播与 OBS',
      recording: '全程录制',
      print: '现场打印',
    },
    builtins: [
      { id: 'online', kind: 'online', name: '线上赛', features: { board: true, capture: true, print: false } },
      { id: 'onsite', kind: 'onsite', name: '线下赛', features: { board: true, capture: true, print: true } },
    ],
    prerequisites: { recording: 'capture', reactions: 'capture', archive: 'results' },
  },
}
const routes: RecordData = {
  '/hcb-desktop/contests': {
    canCreate: true,
    scenarios,
    contests: [
      contest,
      { ...contest, id: 'b'.repeat(24), title: '监考岗位演练', manager: false, jobs: ['watch'] },
      { ...contest, id: 'd'.repeat(24), title: '单项启用演练' },
      { ...contest, id: 'e'.repeat(24), title: '未开采集的监考岗位', manager: false, jobs: ['watch'] },
    ],
  },
  'workstations/staff':{ revision:3, jobs:{desk:'答疑公告',watch:'实时监考',replay:'录像回放',documents:'文档打印'},
    staff:[{name:'工作人员',uid:84,jobs:['desk']}] },
  'workstations/map': {revision:3,positions:[
    {room:'东楼',zone:'一区',seat:'B01',row:1,column:1},
    {room:'实验楼',zone:'西区',seat:'A01',row:1,column:1,uid:83,
      assignment:{uid:83,room:'实验楼',zone:'西区',seat:'A01',ip:'192.0.2.5',host:'PC-01'}},
    ...Array.from({length:47},(_,i) => ({room:'实验楼',zone:'西区',seat:'A'+String(i+2).padStart(2,'0'),
      row:1+Math.floor((i+1)/8),column:1+(i+1)%8,uid:100+i})),
    {room:'实验楼',zone:'西区',seat:'A49',row:7,column:1},
  ]},
  'presence/data':{zones:[{teams:[{seatUid:83,uid:9,name:'云帆',state:'online',agentOnline:true,ip:'192.0.2.5'},
    ...Array.from({length:47},(_,i) => ({uid:100+i,name:'选手'+i,state:i%3 ? 'online' : 'offline'}))]}]},
  qualification: { revision: 0, decisions: {}, teams: [
    { id: '83', name: '云帆', username: 'alpha', organization: '东城中学' },
    { id: '84', name: '蓝鲸', username: 'azure', organization: '海城中学' },
  ] },
  'control/divisions':{ version:'b:1',manualBoards:[{id:'new',name:'新生组',teamIds:['83']}],
    boardAwards:{'manual-new':{...control.board,firstSolve:false,medals:{gold:0,silver:0,bronze:0},podiumEnabled:false}},
    specialAwards:[{id:'champ',name:'新人奖',board:'manual-new',kind:'manual',teamIds:['83']}],
    teams:[{id:'83',name:'云帆',organization:'东城中学',group:['official']},{id:'84',name:'蓝鲸',organization:'海城中学',group:['unofficial']}]},
  'control/copy':{canCreate:true,next:'more',source:{...contest,problems:2},targets:[{id:'target1',title:'空比赛',problems:0,beginAt:contest.beginAt},
    {id:'target2',title:'保留题单',problems:5,beginAt:contest.beginAt}]},
  'control/audit':{ entries:[{id:'1',uid:82,at:contest.beginAt,device:'Desktop 2cdf',scope:'seats',action:'分配机位',status:200,outcome:'ok'}],
    scopes:{seats:'机房与机位',video:'录像与中转'},next:'' },
  'results/reconcile': { contest: contest.id, at: Date.now(), teams: 128, ended: true, issues: [{ area: 'CC', team: 21, problem: '待查收，未绑定记录' }],
    cc: { matched: 179, total: 180, recoverable: 0, rejected: 0, other: 2 }, grades: { total: 181, matched: 181, outside: 0 },
    print: { total: 12, printed: 12, receipts: 9, matched: 9, other: 3, pending: [] }, recording: { missing: 1, tracks: [{ teamUid: 21, stream: 'screen', missingMs: 4500, restoredMs: 2500 }] },
    activity: [], reports: [] },
  'results/bundle':{rights:{code:true,dq:true,recordings:false},labels:{code:'比赛源代码',dq:'取消资格的原因与处理人',recordings:'录像索引和完整性报告'},
    options:[{id:'current',name:'当前成绩'}]},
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
      scoreboard: { shown: true, revision: 'board' },
      queue: { shown: true, revision: 'queue', settings: { horizontal: false } },
      fullScreenClock: { revision: 'clock' },
      medalCutoff: { revision: 'medal' },
      teamLocator: { revision: 'team' },
      problemFocus: { revision: 'problem' },
      overview: { revision: 'overview' },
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
  'reactions/manage/data': {
    videos: [
      { id: 'r1', team: '云帆', problem: 'B', layoutName: '赛场横版', state: 'rendering' },
      { id: 'r2', team: '星火', problem: 'C', layoutName: '赛场横版', state: 'ready', url: '/video/r2', durationMs: 12500 },
      { id: 'r3', team: '远山', problem: 'A', layoutName: '赛场横版', state: 'failed', error: '片段未收齐' },
    ], paging: { pages: 1 },
  },
  'control/data': control,
  'control/checks': {
    report:{checkedAt:contest.beginAt,counts:{blocked:2,attention:2,unknown:0,ok:1,off:1},items:[
      {title:'题目可用性',detail:'请先添加比赛题目',state:'blocked',page:'configuration',section:'schedule'},
      {title:'主备状态',detail:'备用节点离线',state:'attention',page:'recording',section:'relay'},
      {title:'参赛入口',detail:'Web 与 Agent',state:'ok',page:'configuration'},
      {title:'参赛名单',detail:'未就绪',state:'attention',page:'presence'},
      {title:'岗位分配',detail:'请添加工作人员',state:'blocked',page:'staff'},
      {title:'视频采集',detail:'本场未启用',state:'off',page:'recording'},
    ]},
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
    wallSupport: true,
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
  'live/capture/data?view=settings': {
    settings: {
      enabled: true, screenHeight: 1080, screenFps: 15, webcam: true, webcamAudio: false, prompt: true,
      monitorOnly: false, allowBroadcast: true, screenDuringContest: false, webcamHeight: 720, webcamFps: 30,
      recording: {
        archive: { enabled: false, screen: { preset: 'standard', height: 480, fps: 1, kbps: 100 }, webcam: null },
        clips: { enabled: true, scope: 'accepted', beforeSeconds: 20, afterAcceptedSeconds: 40, afterOtherSeconds: 10,
          screen: { preset: 'standard', height: 720, fps: 10, kbps: 1000 }, webcam: { preset: 'standard', height: 480, fps: 15, kbps: 500 } },
        planning: { uplinkMbps: 1000, submissionsPerTeam: 40, acceptedPerTeam: 10, peakFactor: 3,
          venue: { people: 150, stations: 128, screens: 6, fronts: 4, rears: 0, viewers: 1, reserve: 20,
            screenKbps: 1500, frontKbps: 600, rearKbps: 600, relayOutMbps: 1000 } },
      },
    },
    versions: { recording: 'original' }, networkCount: 1,
    presets: {
      archiveScreen: { low: [480, 0.5, 50], standard: [480, 1, 100], high: [720, 2, 250], archiveHd: [720, 24, 1200] },
      archiveWebcam: { low: [240, 1, 30], standard: [360, 2, 60], high: [480, 5, 150], archiveHd: [720, 24, 1200] },
      clipScreen: { low: [720, 5, 500], standard: [720, 10, 1000], high: [1080, 15, 2500] },
      clipWebcam: { low: [360, 15, 300], standard: [480, 15, 500], high: [720, 30, 1200] },
    },
    relay: { online: true, enabled: true, selected: 'east',
      plan: { revision: 1, primary: 'east', standby: '', automatic: false, primaryOnline: true, standbyOnline: true },
      nodes: [{ id: 'east', name: '东楼中转' }, { id: 'west', name: '西楼中转' }] },
  },
  'live/capture/tests': { devices: [{ id: 'camera1', name: '东楼 201', seat: 'A-07' }], tests: [] },
  'reactions/manage/data?view=settings': {
    config: { scope: 'accepted', timing: 'unlock', screen: 'none', school: 'board', layoutId: 'portrait', enabled: false, download: false },
    versions: { scope: 'first' }, layouts: [{ id: 'portrait', name: '竖屏' }, { id: 'wide', name: '横屏' }],
  },
  'live/capture/data': {
    devices: [{ id: 'one', seat: 'A-07', team: { name: '云帆' }, online: true, streams: ['screen'] }],
    relay: { enabled: true, online: true, publishers: 42, viewers: 2 },
  },
  'live/api/admin/capture': { devices: [], available: true },
  live: { runtimeJson: JSON.stringify({ overlay: '/d/test/contest/' + contest.id + '/live-overlay/fixture-only' }) },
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
  let submissions = 0
  let rendering = true
  let trial: RecordData = { state: 'idle', text: '尚未提交测试程序' }
  const off: RecordData = JSON.parse(JSON.stringify(control))
  off.contest.allowPrint = off.balloons.enabled = false
  off.services.current.features = Object.fromEntries(Object.keys(off.services.names).map(k => [k, false]))
  let step = 0
  // Local pairing, the server hold and the two pending documents are all simulated.
  let paired = false, paused = true, hostPaused = false, taken = ''
  const printers = ['A4 · 西区', 'Thermal'].map((name, i) => ({
    ...routes.station.hosts[0].printers[0], name, enabled: !i,
  }))
  let sessions = routes['resolver/sessions'].sessions
  let devices: RecordData[] = [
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
          checkedSample: true, connected: paired, online: paired, paused, enabled: paired && !hostPaused,
          stationId: paired ? 'here' : '', name: paired ? '本机' : '', host: 'example.invalid', prefixes: ['*'],
          jobs: paired ? ['document', 'receipt'].map((kind, i) => ({
            id: 'local-' + kind, title: i ? '小票复核' : '文档复核', kind, state: 'review', at: Date.now(),
            printer: printers[i].name, detail: '请核对纸张',
          })) : [],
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
      const copiedId = 'c'.repeat(24)
      if (p.path === '/hcb-desktop/contests?tid=' + copiedId)
        return JSON.stringify({ data: { contests: [{ ...contest, id: copiedId, title: '复赛' }] } })
      const key = (p.path || '').replace('/contest/' + contest.id + '/', '').replace('/contest/' + copiedId + '/', '')
        .replace(/^\/contest\/[de]{24}\//, '').split('?')[0]
      const quick = p.path?.startsWith('/contest/' + 'd'.repeat(24) + '/')
      const restricted = p.path?.startsWith('/contest/' + 'e'.repeat(24) + '/')
      if ((quick || restricted) && key === 'control/data')
        return JSON.stringify({ data: { ...off, manager: !restricted, canGrant: !restricted, ...(restricted ? { jobs: ['watch'] } : {}) } })
      if (quick && key === 'control/checks' && p.path.endsWith('?view=full') && off.services.current.features.print && !off.contest.allowPrint)
        return JSON.stringify({ data: { report: { checkedAt: contest.beginAt, counts: { blocked: 0, attention: 0, unknown: 0, ok: 0, off: 1 },
          items: [{ title: '文档打印', detail: '已开启文档打印，暂不接受新申请', state: 'off', page: 'devices', paused: true }] } } })
      if (quick && key === 'control' && p.body) {
        const { operation, payload } = p.body
        const patch = JSON.parse(payload)
        const model = off.services.current
        if (operation === 'enable_feature') {
          const k = patch.feature
          if (patch.revision !== model.revision || model.features[k] !== false || patch.features !== undefined)
            return JSON.stringify({ error: 'Invalid feature revision' })
          if (k === 'balloons' || k === 'print') {
            if (!patch._versions?.[k] || typeof patch.start !== 'boolean') return JSON.stringify({ error: 'Missing start state' })
            if (k === 'print') off.contest.allowPrint = patch.start
            else off.balloons.enabled = patch.start
          }
          model.revision++
          model.features[k] = true
          const parent = off.services.prerequisites[k]
          if (parent) model.features[parent] = true
        } else if (operation === 'balloons' && patch._versions?.balloons) {
          if (patch.tickets) off.balloons.tickets = patch.tickets.enabled
          if (patch.enabled !== undefined) off.balloons.enabled = patch.enabled
        } else if (operation === 'print' && patch._versions?.print) off.contest.allowPrint = patch.allowPrint
        else return JSON.stringify({ error: 'Must use a single operation' })
        return JSON.stringify({ data: { ok: true, revision: model.revision } })
      }
      if (key === 'control/checks' && (p.body || /[?]view=(trial|full)$/.test(p.path))) {
        if (p.body) {
          const pid = p.body.pid
          if (typeof pid !== 'number' || Object.keys(p.body).length !== 1)
            return JSON.stringify({ error: '只允许提供题号' })
          if (pid === 42) return JSON.stringify({ code: 400, error: '该题属于正式题单' })
          submissions++
          trial = pid === 17 ? { pid, state: 'pending', text: '等待独立判题', rid: 'record1' }
            : { pid, state: 'failed', text: '自测输出不符' }
        } else if (p.path.endsWith('?view=trial') && trial.state === 'pending')
          trial = { ...trial, state: 'passed', text: '评测通过，试交次数 ' + submissions }
        return JSON.stringify({ data: { ...(p.path.endsWith('?view=full') ? routes[key] : {}),
          judgeTrial: { ...trial, available: true, warmup: quick ? undefined : 17 } } })
      }
      if (key === 'control/checks' && p.path.endsWith('?view=incident')) return JSON.stringify({ data: {
        contest: contest.id, at: Date.parse(contest.beginAt) + 3600000, begin: Date.parse(contest.beginAt),
        end: Date.parse(contest.endAt), mode: 'cc', stations: 60, synced: 58, waiting: 1, offline: 1,
        received: 42, pending: 2, attention: [
          { team: 17, offline: true, seen: Date.parse(contest.beginAt) + 3450000 },
          { team: 44, offline: false, seen: Date.parse(contest.beginAt) + 3592000 },
        ],
      } })
      if (key === 'control/copy' && p.path.endsWith('?after=more')) return JSON.stringify({data:{
        targets:[{id:'target3',title:'另一场测试赛',problems:0,beginAt:contest.beginAt}], next:''}})
      if (action === 'desk.renderStart') rendering = true
      if (action === 'desk.renderStop') rendering = false
      if (['desk.renderState', 'desk.renderStart', 'desk.renderStop'].includes(action)) {
        return JSON.stringify({ data: rendering
          ? { status: 'rendering', stage: 'composing', contest: contest.id, active: true, encoder: 'apple',
            queue: 3, queueMore: true, backoff: 2, failed: 1, run: '0182' }
          : { status: 'stopped', active: false } })
      }
      if (key.startsWith('/contest/' + 'b'.repeat(24))) {
        const route = key.split('/').slice(3).join('/')
        return JSON.stringify({ data: { ...(routes[route] || {}), jobs: ['watch'],manager:false,canGrant:false } })
      }
      if (p.path?.endsWith('?view=settings') && routes[key + '?view=settings'])
        return JSON.stringify({ data: routes[key + '?view=settings'] })
      if (key === 'results/reconcile' && p.body?.action === 'report') {
        routes[key].reports = [{ ...p.body, id: 'review1', version: 1 }]
        return JSON.stringify({data: {saved:true}})
      }
      if (action === 'desk.export') {
        if (key === 'results/export/reconcile') return JSON.stringify({data:{path:'Downloads/HCB/核对报告.json'}})
        if (!p.path?.includes('results/export/bundle?board=all&source=preview-id')) return JSON.stringify({error:'归档来源错误'})
        return JSON.stringify({data:{path:'Downloads/HCB/备份.zip'}})
      }
      if (key === 'results/bundle' && p.body) {
        if (typeof p.body.choice.code !== 'boolean' || typeof p.body.choice.dq !== 'boolean' || p.body.choice.recordings !== false) return JSON.stringify({error:'未应用选择'})
        return JSON.stringify({data:{id:'preview-id',expires:Date.now()+600000,at:contest.beginAt,teams:128,boards:2,final:true,
          included:[p.body.choice.code && '全部提交源代码',p.body.choice.dq && '处罚原因'].filter(Boolean),
          omitted:[!p.body.choice.code && '全部提交源代码', !p.body.choice.dq && '处罚原因','录像索引'].filter(Boolean)}})
      }
      if (key === 'qualification' && p.body) {
        const { revision, uid, action, reason } = p.body
        const data = routes.qualification
        if (revision !== data.revision || uid !== 83) return JSON.stringify({ error: '选手已变更' })
        if (action === 'disqualify' && reason) data.decisions[uid] = { reason, by: 82, at: contest.beginAt }
        else if (action === 'restore' && data.decisions[uid]) delete data.decisions[uid]
        else return JSON.stringify({ error: '操作无效' })
        return JSON.stringify({ data: { revision: ++data.revision, dq: !!data.decisions[uid] } })
      }
      if (key === 'control/copy' && p.body) {
        const b = p.body
        if (b.action === 'preview') return JSON.stringify({data:{version:'digest',preview:{...contest,title:'复赛',existing:b.mode==='existing',
          problems:b.problems?2:0,reused:b.problems,seats:49,rooms:2,boards:1,awards:1,omitted:0,visible:b.visible}}})
        if (b.version !== 'digest' || b.visible || b.problems || b.mode!=='create') return JSON.stringify({error:'复制选项错误'})
        return JSON.stringify({data:{id:copiedId,title:'复赛'}})
      }
      if (key === 'workstations/staff' && p.body && (p.body.uid!==84 || p.body.revision!==3 || p.body.jobs.includes('documents')))
        return JSON.stringify({error:'错误的授权'})
      if (key === 'workstations/map' && p.body && (p.body.mode!=='move' || p.body.revision!==3 || p.body.seat!=='B01'))
        return JSON.stringify({error:'错误的机位变更'})
      if (key === 'control' && p.body?.operation === 'participation') {
        const body = JSON.parse(p.body.payload)
        if (body.mode !== 'cc' || body.revision !== 0 || 'contact' in body || 'cliSubmit' in body || 'cliPrint' in body)
          return JSON.stringify({ error: '参赛方式已变化' })
        Object.assign(control.participation, { mode: body.mode, locked: true, canSwitch: true, revision: 1 })
        return JSON.stringify({ data: { ok: true } })
      }
      if (key === 'control/data') {
        const settings = control.services.scenarios, entry = control.participation
        settings.presets = scenarios.map((item) => ({
          ...item,
          changes: item.id === settings.current ? [] : [
            { label: '比赛设备', before: '当前配置', after: item.media },
            { label: '工作人员', before: '当前配置', after: item.staff },
          ],
          warnings: item.id === 'xcpc-online' ? ['连接 Relay 后才能开始录像'] : [],
          blockers: entry.locked && item.entry !== entry.mode ? ['已有队伍入场，改入口需应急交接。'] : [],
        }))
      }
      if (key === 'control' && p.body?.operation === 'contest_scenario') {
        const body = JSON.parse(p.body.payload), settings = control.services.scenarios, entry = control.participation
        const selected = settings.presets.find((item) => item.id === body.id)
        if (!selected || body.version !== settings.version || selected.blockers.length)
          return JSON.stringify({ error: '比赛场景或权限变化，请重新预览' })
        settings.current = selected.id
        settings.version = 'scenario-2'
        entry.mode = selected.entry
        return JSON.stringify({ data: { ok: true } })
      }
      if (key === 'control' && p.body?.operation === 'emergency') {
        const body = JSON.parse(p.body.payload), entry = control.participation
        if (body.mode === entry.mode || body.revision !== entry.revision || 'cliSubmit' in body || 'cliPrint' in body)
          return JSON.stringify({ error: '入口已变化' })
        const version = JSON.stringify([body.mode, body.revision, !!body.rear])
        if (body.preview) return JSON.stringify({ data: {
          ...body, version, expires: Date.now() + 180000, attend: 128, machines: 115, agents: 3, cameras: 50, pending: 2, backlog: 5,
        } })
        if (!body._reason || !body.confirm || body.version !== version || (body.mode === 'cc' && !body.rear))
          return JSON.stringify({ error: '请重新预览后置机位设置' })
        Object.assign(entry, { mode: body.mode, revision: entry.revision + 1 })
        return JSON.stringify({ data: { ok: true } })
      }
      if (key === 'control' && p.body?.operation==='schedule') {
        const body = JSON.parse(p.body.payload)
        if (body.version !== control.schedule.version || body.pids.join(',') !== '3,2,1' || !body.open ||
            body.beginAt !== contest.beginAt || body.endAt !== contest.endAt)
          return JSON.stringify({error:'错误的赛程变更'})
        Object.assign(control.schedule,{pids:body.pids,staged:false,restricted:false,version:'future-2'})
        return JSON.stringify({data:{ok:true}})
      }
      if (key === 'control' && p.body?.operation==='divisions') {
        const b=JSON.parse(p.body.payload)
        if (b.version !== 'b:1' || (b.action==='create' && b.teamIds.join(',')!=='83') || (b.action==='awards' && !b.rules.firstSolve))
          return JSON.stringify({error:'错误的分榜规则'})
        return JSON.stringify({data:{ok:true}})
      }
      if (key === 'live/capture' && p.body) {
        const input = JSON.parse(p.body.payload)
        const config = routes['live/capture/data?view=settings']
        if (p.body.operation === 'settings' && input.versions?.recording === config.versions.recording) {
          config.settings = { ...config.settings, ...input.settings }
          config.versions = { recording: 'after-save' }
        } else if (p.body.operation === 'relay' && input.previous === config.relay.selected && input.revision === config.relay.plan.revision) {
          const relay = config.relay
          const next = input.plan || relay.plan
          if (![next.primary, next.standby].includes(input.id) || next.primary === next.standby || (!next.standby && next.automatic))
            return JSON.stringify({ error: '无效的主备计划' })
          relay.selected = input.id
          relay.plan = { ...relay.plan, ...next, revision: input.revision + 1, onStandby: input.id === next.standby }
        } else return JSON.stringify({ error: '错误的采集请求' })
        return JSON.stringify({ data: { ok: true } })
      }
      if (key === 'live/capture/recordings' && p.body?.operation === 'estimate')
        return JSON.stringify({ data: { stats: { teams: 128, seconds: 18000 }, freeBytes: 214748364800,
          venue: { people: 150, stations: 128, sources: 10, viewers: 1, reserve: 20, relay: true, liveMbps: 11.4,
            requiredMbps: 182.88, relayOutMbps: 13.68, diskBytes: 130996502528, utilization: 0.18288, warnings: [] },
          estimate: { storageBytes: 107374182400, averageMbps: 47, peakMbps: 141, utilization: 0.141 } } })
      if (key === 'live/capture/tests' && p.body) {
        const input = JSON.parse(p.body.payload)
        if (p.body.operation === 'storage') return JSON.stringify({data:{relayId:input.relayId,
          storage:{writeMBps:143.2,readMBps:246.3,bytes:52428800,at:Date.now()}}})
        if (input.deviceIds?.join(',') !== 'camera1' || input.kind !== 'device')
          return JSON.stringify({ error: '试录目标不正确' })
        routes[key].tests = [{ id: 'trial', kind: 'device', startedAt: Date.now(), durationSeconds: 30, count: 1 }]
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
        if (p.body.action === 'preview_seats') return JSON.stringify({data:{preview:true,total:1,added:1,removed:1,affected:2}})
        if (p.body.action === 'venue' && p.body.seats === '84,东楼,B,B01' && p.body.revision === 3) return JSON.stringify({data:{ok:true}})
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
          const { action, id, text, important, previous, version } = JSON.parse(p.body.payload)
          if (action === 'announce') desk.announcements.push({
            id: 'notice', text, at: contest.beginAt,
            delivery: important ? { version: 'rev1', total: 2, confirmed: 1, missing: [{ seat: 'A02', name: '星火' }] } : undefined,
          })
          if (action === 'announcement-edit') {
            const notice = desk.announcements.find((item: RecordData) => item.id === id)
            if (!notice || notice.text !== previous || !text || notice.text === text ||
              version !== notice.delivery?.version) return JSON.stringify({ error: '请核对公告内容和版本' })
            notice.text = text
          }
          if (action === 'announcement-remind') {
            const notice = desk.announcements.find((item: RecordData) => item.id === id)
            if (!notice?.delivery || version !== notice.delivery.version) return JSON.stringify({ error: '公告版本已变化' })
            return JSON.stringify({ data: { count: notice.delivery.missing.length } })
          }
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
          if (action === 'key' && screen?.wall && screen.wall.revision === patch.revision) {
            screen.ack = { pane: patch.pane, message: '已执行', ok: true }
            return JSON.stringify({ data: { devices } })
          }
          if (!screen || previous.type !== screen.type || previous.boardId !== screen.boardId)
            return JSON.stringify({ error: '大屏画面已变化' })
          if (action === 'layout') {
            const count = patch.panes.length
            screen.wall = { count, revision: patch.revision + 1, layouts: { ...screen.wall?.layouts, [count]: patch.panes } }
            screen.type = patch.panes[0].type
            screen.boardId = patch.panes[0].options.boardId || null
          }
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
