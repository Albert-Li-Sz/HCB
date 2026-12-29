import { signal, type Signal } from 'nsh'
import { batchAtRisk } from './deploy-capacity'
import { deployProgress, deployStage, type Deployment } from './deploy-model'

export interface DeployOverviewAccess {
  now?: number
  operator?: number
  siteId?: string
  siteRevision?: number
  permissions?: { pair?: boolean }
  devices?: { id: string; machineId?: string; state?: string }[]
}

interface Workspace {
  manager: () => boolean
  base: () => string
  owner: () => string
  siteId: () => string
  page: () => string
}

interface DeployStatus {
  readonly state: string
  readonly stage: string
  readonly seenAt: number
  readonly progress: number
}

export interface DeployOverview {
  readonly updatedAt: number
  readonly total: number
  readonly done: number
  readonly installing: number
  readonly failed: number
  readonly ramShortages: number
  readonly atRiskBatches: number
  readonly byMachineId: (machineId?: string) => DeployStatus | undefined
}

interface Saved {
  scope: string
  totals: Omit<DeployOverview, 'byMachineId'>
  agents: Map<string, DeployStatus>
  live: Signal<boolean>
  timer: ReturnType<typeof setTimeout>
}

const lifetime = 120_000
const recent = new WeakMap<Workspace['owner'], Saved>()
const states = new Set(['pending', 'staged', 'approved', 'installing', 'done', 'failed', 'cancelled', 'reset'])

function authorizedScope(d: Workspace, lab: DeployOverviewAccess) {
  if (d.manager() !== true || lab.permissions?.pair !== true || !d.owner() || !d.base() || !lab.siteId || lab.siteId !== d.siteId()
    || !Number.isSafeInteger(lab.operator) || lab.operator! < 1
    || !Number.isSafeInteger(lab.siteRevision) || lab.siteRevision! < 0) return ''
  return JSON.stringify([d.base(), d.owner(), lab.siteId, lab.operator, lab.siteRevision])
}

// The PC identifier encodes a network address. Cache only the opaque Hydro
// device ID, then join it against the centre's freshly authorized roster.
function verified(lab: DeployOverviewAccess) {
  const machines = new Map<string, string>()
  const agents = new Set<string>(), ambiguous = new Set<string>()
  for (const device of lab.devices ?? []) {
    const key = device.machineId
    if (!key || !/^PC-[0-9A-F]{12}$/.test(key) || !device.id
      || device.state === 'revoked' || device.state === 'pending' || device.state === 'ended') continue
    if (agents.has(device.id)) ambiguous.add(device.id)
    agents.add(device.id)
    machines.set(key, machines.has(key) ? '' : device.id)
  }
  if (ambiguous.size) for (const [key, id] of machines) if (ambiguous.has(id)) machines.delete(key)
  return machines
}

export function clearDeployOverview(owner: Workspace['owner']) {
  const previous = recent.get(owner)
  if (previous) {
    clearTimeout(previous.timer)
    previous.agents.clear()
    recent.delete(owner)
    // Drop an already rendered summary even if the centre is offline.
    previous.live.set(false)
  }
}

function expire(owner: Workspace['owner']) {
  const timer = setTimeout(() => {
    if (recent.get(owner)?.timer === timer) clearDeployOverview(owner)
  }, lifetime)
  return timer
}

export function rememberDeployOverview(d: Workspace, lab: DeployOverviewAccess, snapshot: Deployment, now = Date.now()) {
  const scope = authorizedScope(d, lab)
  clearDeployOverview(d.owner)
  if (!scope || d.page() !== 'lab' || snapshot.batches.some(b =>
    b.server !== d.base() || b.tid !== d.owner() || b.siteId !== lab.siteId)) return
  const current = verified(lab)
  const agents = new Map<string, DeployStatus>()
  let done = 0, installing = 0, failed = 0, ramShortages = 0, atRiskBatches = 0
  for (const batch of snapshot.batches) if (batchAtRisk(batch, lab.now ?? now)) atRiskBatches++
  for (const m of snapshot.machines) {
    if (m.state === 'done') done++
    if (m.state === 'approved' || m.state === 'installing') installing++
    if (m.state === 'failed') failed++
    if ((m.ramShortfall ?? 0) > 0) ramShortages++
    const agent = current.get(m.machineId)
    if (agent && states.has(m.state)) agents.set(agent, Object.freeze({
      state: m.state, stage: deployStage(m), seenAt: m.seenAt, progress: deployProgress(m),
    }))
  }
  recent.set(d.owner, {
    scope, agents, live: signal(true), timer: expire(d.owner),
    totals: { updatedAt: now, total: snapshot.machines.length, done, installing, failed, ramShortages, atRiskBatches },
  })
}

export function deployOverview(d: Workspace, lab: DeployOverviewAccess, now = Date.now()): DeployOverview | undefined {
  const saved = recent.get(d.owner)
  if (!saved || d.page() !== 'center') return
  const age = now - saved.totals.updatedAt
  if (age < 0 || age >= lifetime || saved.scope !== authorizedScope(d, lab)) {
    clearDeployOverview(d.owner)
    return
  }
  if (!saved.live()) return
  const current = verified(lab)
  const server = d.base(), contest = d.owner(), site = d.siteId()
  return {
    ...saved.totals,
    byMachineId: machineId => {
      const id = machineId && current.get(machineId)
      if (!id || !saved.live() || d.page() !== 'center' || !d.manager()
        || d.base() !== server || d.owner() !== contest || d.siteId() !== site) return
      return saved.agents.get(id)
    },
  }
}
