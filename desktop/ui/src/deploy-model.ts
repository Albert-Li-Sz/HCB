import { activeDevice, admissionLabel, type LabDevice, type LabDeviceData } from './lab-devices-model'
import { shortSeat } from './lab-model'
import { batchExpired, type DeployHTTPPlan } from './deploy-capacity'

export interface DeploymentBatch {
  id: string
  server: string
  tid: string
  siteId: string
  area: string
  name: string
  state: string
  imageId: string
  httpBytesPerSecond?: number
  httpPlan?: DeployHTTPPlan
  stream?: string
  pool?: { mode: string }
  expiresAt: number
}

export interface DeploymentMachine {
  machineId: string
  batchId: string
  revision: number
  order: number
  state: string
  hostname: string
  mac: string
  cpu: string
  ram: number
  availableRam?: number
  requiredRam?: number
  ramShortfall?: number
  firmware: string
  serial?: string
  nic?: string
  source?: string
  requestedIP?: string
  requestedSeat?: string
  seat: string
  seenAt: number
  disk: { name: string; model: string; serial: string; size: number }
  network: { mode: string; address: string }
  enrollment: string
  enrollBatchId: string
  enrollmentExpires: number
  report: {
    phase: string
    ip: string
    message: string
    bytes: number
    total: number
    checks?: { name: string; ok: boolean; detail: string }[]
  }
}

export interface Deployment {
  origin: string
  session: string
  httpBytesPerSecond?: number
  batches: DeploymentBatch[]
  machines: DeploymentMachine[]
}

export interface DeploymentRow {
  machine: DeploymentMachine
  batch: DeploymentBatch
  agent?: LabDevice
  eligible: boolean
  issue: boolean
  expired: boolean
  warning: string
  verified: boolean
  search: string
}

export const deployFilters = [
  ['all', '全部'], ['eligible', '可授权'], ['installing', '进行中'], ['done', '安装完成'], ['verified', 'Agent 已核验'], ['issue', '异常'],
] as const
export type DeployFilter = typeof deployFilters[number][0]

const machinePattern = /^PC-[0-9A-F]{12}$/
const idPattern = /^[a-f0-9]{24}$/

export function controllerURL(origin: string) {
  return /^https?:\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?$/.test(origin) ? origin + '/' : ''
}

// A stale list cannot replace the current session even if it returns after a
// site change. Scope originates at Hydro, never in the controller inventory.
export function deployment(value: Partial<Deployment>, server: string, tid: string, siteId: string, session = ''): Deployment {
  const { origin, batches, machines } = value
  const invalid = () => Error('装机清单与当前站点、比赛或考点不符，请重新连接。')
  if (!siteId || !value.session || (session && value.session !== session) || !origin || !controllerURL(origin)
    || !Array.isArray(batches) || !Array.isArray(machines)) throw invalid()
  const assigned = new Set<string>()
  for (const b of batches) {
    if (!idPattern.test(b.id) || assigned.has(b.id) || b.server !== server || b.tid !== tid || b.siteId !== siteId) throw invalid()
    assigned.add(b.id)
  }
  const seen = new Set<string>()
  for (const m of machines) {
    if (!machinePattern.test(m.machineId) || seen.has(m.machineId) || !assigned.has(m.batchId) ||
      !Number.isSafeInteger(m.revision) || m.revision < 1) throw invalid()
    seen.add(m.machineId)
  }
  return { origin, session: value.session, machines, batches, httpBytesPerSecond: value.httpBytesPerSecond }
}

export function deploymentRows(snapshot: Deployment, lab: Partial<LabDeviceData>) {
  const batches = new Map(snapshot.batches.map(b => [b.id, b]))
  const agents = new Map<string, LabDevice | null>()
  for (const device of lab.devices ?? []) {
    const key = device.machineId
    if (!key || !machinePattern.test(key) || !activeDevice(device)) continue
    // IPs can change after installation or be shared behind a gateway.
    // Only a unique Hydro-verified machine ID may link the two records.
    agents.set(key, agents.has(key) ? null : device)
  }
  const now = lab.now ?? 0
  const windowsOpen = !!lab.enabled && !!lab.permissions?.pair && !!lab.operator && !lab.needsRepublish
    && now > 0 && (lab.pairingUntil ?? 0) > now
  const published = new Set(lab.published?.areas.map(area => area.code))
  const allowed = new Set(lab.agentAreas?.filter(code => published.has(code)))
  const grants = new Set(lab.deployBatches?.map(batch => batch.batchId))
  return snapshot.machines.map((machine): DeploymentRow => {
    const batch = batches.get(machine.batchId)!
    const matched = agents.get(machine.machineId)
    const agent = matched || undefined
    const planned = machine.network.address?.split('/')[0]
    const reported = machine.report.ip
    const pending = !!machine.enrollBatchId && machine.enrollmentExpires > now
    const expired = !agent && !!machine.enrollBatchId && !pending
    const reportedProblem = machine.report.checks?.some(check => !check.ok)
    const warning = matched === null ? '同一机器有多条 Agent 记录，请核实'
      : agent?.pairArea && agent.pairArea !== batch.area ? 'Agent 分区与装机分区不同'
      : machine.requestedIP ? '座位 ' + shortSeat(machine.requestedSeat) + ' 已预留 ' + machine.requestedIP + '，等待新地址确认'
      : agent?.seat && machine.seat && shortSeat(agent.seat) !== shortSeat(machine.seat) ? 'Agent 实际座位与装机计划不同'
      : planned && reported && planned !== reported ? '安装回报 IP 与计划不同'
      : machine.state === 'failed' || machine.report.phase === 'failed' ? '安装失败'
      : machine.state === 'approved' && batchExpired(batch, now) ? '安装授权已过期，请核对装机批次'
      : machine.state === 'installing' && machine.seenAt > 0 && now - machine.seenAt >= 600_000 ? '安装超过 10 分钟无回报，请现场核对'
      : reportedProblem ? '环境检查未通过'
      : agent && !agent.online ? 'Agent 离线'
      : !agent && pending && !grants.has(machine.enrollBatchId) ? 'Hydro 未列出该授权，请核对批次'
      : expired ? '配机授权已过期'
      : machine.state === 'done' && !agent ? '安装完成，等待核验 Agent' : ''
    const eligible = windowsOpen && batch.siteId === lab.siteId && allowed.has(batch.area) && batch.state === 'draft'
      && !agents.has(machine.machineId) && machine.state === 'staged' && !pending
    const search = [machine.machineId, machine.mac, machine.hostname, planned, reported, machine.seat, batch.name, batch.area,
      machine.source, machine.requestedSeat, machine.requestedIP, machine.serial, machine.disk.serial,
      agent?.host, agent?.ip, agent?.seat, agent?.id].join(' ').toLowerCase()
    return { machine, batch, agent, eligible, expired, verified: !!agent, warning, issue: !!warning || (machine.ramShortfall ?? 0) > 0, search }
  })
}

export function deploymentFilter(rows: DeploymentRow[], batch: string, query: string, filter: DeployFilter) {
  const counts = { all: 0, eligible: 0, installing: 0, done: 0, verified: 0, issue: 0 }
  const visible: DeploymentRow[] = []
  const eligible: DeploymentRow[] = []
  const needle = query.trim().toLowerCase()
  for (const row of rows) {
    const { machine } = row
    if ((batch && machine.batchId !== batch) || (needle && !row.search.includes(needle))) continue
    counts.all++
    if (row.eligible) counts.eligible++
    if (row.verified) counts.verified++
    if (row.issue) counts.issue++
    const installing = machine.state === 'approved' || machine.state === 'installing'
    const done = machine.state === 'done'
    if (installing) counts.installing++
    if (done) counts.done++
    if (filter !== 'all' && !(filter === 'installing' ? installing : filter === 'done' ? done : row[filter])) continue
    visible.push(row)
    if (row.eligible) eligible.push(row)
  }
  return { visible, eligible, counts }
}

export function deploymentBlock(lab: Partial<LabDeviceData>, batch?: DeploymentBatch) {
  if (!lab.permissions?.pair || !lab.siteId || !lab.operator || !lab.enabled) return '需要本考点的配机权限。'
  if (!batch) return '选择一个装机批次，即可为其中的设备授权。'
  if (batch.siteId !== lab.siteId || !lab.agentAreas?.includes(batch.area)) return '该批次不属于本考点的 Agent 分区。'
  if (batch.state !== 'draft') return '批次已启动或已结束，无法再添加授权。'
  if (lab.needsRepublish || !lab.published?.areas.some(area => area.code === batch.area)) return '请先发布包含 ' + batch.area + ' 区的最新座位表。'
  if (!lab.now || !lab.pairingUntil || lab.pairingUntil <= lab.now) return '请先在上方开启配机窗口。'
  return ''
}

const stages: Record<string, string> = {
  pending: '待编入批次', staged: '等待启动', approved: '获准下载', installing: '正在安装', done: '安装完成', failed: '安装失败',
  cancelled: '已取消', joined: '等待多播', multicast: '多播接收', unicast: 'HTTP 单播', repair: '补齐缺块', verify: '校验镜像',
  rebooting: '等待重启', ready: '系统就绪',
}
const batches: Record<string, string> = { draft: '草稿', active: '执行中', paused: '已暂停', completed: '已完成', cancelled: '已取消' }
const streams: Record<string, string> = { waiting: '等待多播', sending: '多播发送中', sent: '多播已结束', fallback: 'HTTP 回退' }

export function batchLabel(b: DeploymentBatch) {
  return [b.name, b.area + ' 区', batches[b.state] || b.state, b.id.slice(-6)].join(' · ')
}

export function batchStream(b: DeploymentBatch) {
  return b.stream ? streams[b.stream] || b.stream : ''
}

export function deployStage(machine: DeploymentMachine) {
  const phase = machine.state === 'approved' || machine.state === 'installing' ? machine.report.phase : ''
  if (Object.hasOwn(stages, phase)) return stages[phase]
  return Object.hasOwn(stages, machine.state) ? stages[machine.state] : '未报告'
}

export function deployProgress(machine: DeploymentMachine) {
  const { bytes, total } = machine.report
  if (machine.state === 'done') return 100
  if (total <= 0 || !Number.isFinite(bytes / total)) return -1
  return Math.max(0, Math.min(100, Math.floor(bytes / total * 100)))
}

export function deployIP(m: DeploymentMachine) {
  return m.report.ip || m.network.address || (m.network.mode === 'dhcp' ? 'DHCP' : '保留网络')
}

export function deployAgent(row: DeploymentRow) {
  if (row.agent) return ['Agent 已核验', shortSeat(row.agent.seat), admissionLabel(row.agent)].filter(Boolean).join(' · ')
  if (row.expired) return row.eligible ? '可重新授权' : 'Agent 未核验'
  if (row.machine.enrollment === 'delivered') return '已交付凭据，等待 Agent 注册'
  if (row.machine.enrollment === 'pending') return '授权待领取'
  return row.eligible ? '可授权' : 'Agent 未核验'
}
