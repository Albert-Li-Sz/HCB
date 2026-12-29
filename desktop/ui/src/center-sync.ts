import { batch, signal } from 'nsh'
import type { CenterHost, CenterSnapshot } from '../../../lib/ops-center-types'
import type { HostStats } from '../../../lib/ops-host-types'
import type { RecordData } from './workspace'

export const historySize = 20
export const hostInterval = 4000
export const centerInterval = 16000

// The full response includes the first host reading. Keep it out of the roster
// so a host-only 403 can discard every copy without interrupting team triage.
export type CenterData = Omit<CenterSnapshot, keyof CenterHost>

export function centerSync(get: (path: string) => Promise<RecordData>, active: () => boolean, clock = Date.now) {
  const permitted = signal(false), reason = signal(''), history = signal<HostStats[]>([])
  const now = signal(0)
  let epoch = 0, checked = 0, sampled = 0
  let pending: Promise<RecordData> | undefined

  function clear() {
    epoch++
    checked = sampled = 0
    batch(() => {
      now.set(0)
      permitted.set(false)
      history.set([])
      reason.set('')
    })
  }

  function accept({ systemAdmin, host, hostReason }: CenterHost) {
    permitted.set(systemAdmin === true)
    if (!permitted() || !host || !Number.isFinite(host.sampledAt) || !host.cpu || !host.memory ||
      !host.disk || !host.network || !Array.isArray(host.gpus)) {
      history.set([])
      reason.set(hostReason || (permitted() ? '服务器暂时没有返回资源数据。' : '服务器资源仅系统管理员可见。'))
      return
    }
    reason.set(hostReason || '')
    const previous = history(), last = previous.at(-1)
    const sameNode = last && last.nodeLabel === host.nodeLabel && last.scope === host.scope && last.platform === host.platform
    if (sameNode && last.sampledAt === host.sampledAt) return
    // A suspended window or a server change must not imply continuous readings.
    const same = sameNode &&
      host.sampledAt > last.sampledAt && host.sampledAt - last.sampledAt <= hostInterval * 3
    history.set(same ? [...previous.slice(1 - historySize), host] : [host])
  }

  // Both endpoints sample the same host. A manual/full refresh waits for an
  // outstanding lightweight request, including one from a previous page.
  async function read(light: boolean, generation: number) {
    while (pending && generation === epoch) await pending.catch(() => {})
    if (generation !== epoch || !active()) return
    sampled = clock()
    now.set(sampled)
    if (!light) checked = sampled
    pending = get(light ? 'control/center?view=host' : 'control/center')
    try {
      const response = await pending
      if (generation === epoch && active()) return response as CenterSnapshot
    } finally {
      pending = undefined
    }
  }

  async function snapshot() {
    const generation = ++epoch
    const data = await read(false, generation)
    if (!data || generation !== epoch || !active()) return {}
    if (!data.contest || !data.summary || !data.services || !Array.isArray(data.teams) ||
      !data.teams.every(t => t && Array.isArray(t.checks)) || (data.cc && !Array.isArray(data.cc.channels)) ||
      !Array.isArray(data.warnings) || !Array.isArray(data.labs) || !Array.isArray(data.services.relays))
      throw Error('未收到完整的办赛数据，请核对服务器插件版本后刷新。')
    const { host, hostReason, systemAdmin, ...business } = data
    batch(() => accept({ host, hostReason, systemAdmin }))
    return business
  }

  async function poll(refresh: () => Promise<void>) {
    if (!active() || pending) return
    const at = clock()
    now.set(at)
    if (at - checked >= centerInterval || at < checked) {
      checked = at
      return refresh()
    }
    if (!permitted() || (at >= sampled && at - sampled < hostInterval)) return
    const generation = epoch
    try {
      const result = await read(true, generation)
      if (result && generation === epoch && active()) batch(() => accept(result))
    } catch (error) {
      if (generation !== epoch || !active()) return
      const { status, message } = error as Error & { status?: number }
      const denied = status === 401 || status === 403
      batch(() => {
        if (denied) permitted.set(false)
        history.set([])
        reason.set(denied ? '服务器资源仅系统管理员可见。' : '服务器采样中断，将自动重试。' + message)
      })
    }
  }

  return { clear, snapshot, poll, history, reason, permitted, now }
}
