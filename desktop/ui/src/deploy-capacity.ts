import type { Deployment, DeploymentBatch, DeploymentMachine } from './deploy-model'

// A server estimate, already adjusted for concurrent batches. Dividing the
// venue-wide budget again would overstate the time needed for the transfer.
export interface DeployHTTPPlan {
  bytesPerSecond: number
  remainingBytes: number
  seconds: number
  machines: number
  suggestedMachines: number
  expiresAt: number
  atRisk: boolean
  fallback: boolean
}

const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
export function capacityBytes(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) return '—'
  let unit = 0
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024
    unit++
  }
  return Number(bytes.toFixed(1)) + ' ' + units[unit]
}

export function deployMemory(m: DeploymentMachine) {
  if (m.availableRam === undefined && !m.requiredRam && !m.ramShortfall) return ''
  const available = m.availableRam !== undefined ? '可用内存 ' + capacityBytes(m.availableRam)
    : m.ram ? '未上报可用内存，按总内存 ' + capacityBytes(m.ram) + ' 估算' : '可用内存未上报'
  const availabilityGap = Math.max(0, (m.requiredRam ?? 0) - (m.availableRam ?? m.ram))
  return [available, m.requiredRam && '需要 ' + capacityBytes(m.requiredRam),
    m.ramShortfall && '缺少 ' + capacityBytes(m.ramShortfall),
    (m.ramShortfall ?? 0) > availabilityGap && '缺口已计入物理内存预留'].filter(Boolean).join(' · ')
}

function duration(seconds: number) {
  if (!Number.isSafeInteger(seconds) || seconds < 0) return '—'
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60
  return [h && h + ' 小时', m && m + ' 分', s && s + ' 秒'].filter(Boolean).join(' ') || '不足 1 秒'
}

export function batchExpired(b: DeploymentBatch, now: number) {
  return (b.state === 'active' || b.state === 'paused') && b.expiresAt > 0 && b.expiresAt <= now
}

function planExpired(b: DeploymentBatch, now: number) {
  const earliest = b.httpPlan?.expiresAt ?? 0
  return earliest > 0 && earliest <= now
}

export function batchAtRisk(b: DeploymentBatch, now: number) {
  return batchExpired(b, now) || planExpired(b, now) || !!b.httpPlan?.atRisk
}

function batchWarning(b: DeploymentBatch, now: number) {
  if (batchExpired(b, now)) return '本批安装授权已过期。请在 Deploy 核对未完成的设备并重新安排装机。'
  if (planExpired(b, now)) return '最早一份授权已到期。请核对安装和配机授权，更新后重新估算。'
  const p = b.httpPlan
  if (!p?.atRisk) return ''
  const risk = p.fallback ? '若多播余量全部改走 HTTP，预计会超时。' : '预计无法在最早授权到期前完成传输。'
  if (p.suggestedMachines === 0)
    return risk + '剩余时间不足以传完一份完整镜像。请延长授权或调整带宽，已接收部分数据的机器可单独核对。'
  if (p.suggestedMachines > 0 && p.suggestedMachines < p.machines)
    return risk + '建议每批最多 ' + p.suggestedMachines + ' 台，后续批次请分开授权。'
  return risk + '请核对剩余授权时间和 HTTP 带宽。'
}

export function deploymentCapacity(snapshot: Deployment, selected: DeploymentBatch | undefined, now: number) {
  const global = snapshot.httpBytesPerSecond
  const rate = selected?.httpBytesPerSecond
  const budget = [global && '全场 HTTP 预算 ' + capacityBytes(global) + '/s',
    rate ? '本批上限 ' + capacityBytes(rate) + '/s' : selected && global && '本批沿用全场预算'].filter(Boolean).join(' · ')
  const p = selected?.httpPlan
  const estimate = p ? [
    p.fallback ? '按多播余量全部转 HTTP 估算' : 'HTTP 传输估算', p.machines + ' 台', '剩余 ' + capacityBytes(p.remainingBytes),
    '预计速率 ' + capacityBytes(p.bytesPerSecond) + '/s', '约需 ' + duration(p.seconds),
  ].join(' · ') : ''
  let shortages = 0
  for (const m of snapshot.machines) {
    if ((!selected || m.batchId === selected.id) && (m.ramShortfall ?? 0) > 0) shortages++
  }
  const risks = selected ? [] : snapshot.batches.filter(b => batchAtRisk(b, now))
  const warning = selected ? batchWarning(selected, now) : risks.length
    ? '有 ' + risks.length + ' 个批次可能超时或授权已到期。请选择'
      + risks.slice(0, 3).map(b => '「' + b.name + '」').join('、') + (risks.length > 3 ? '等批次' : '') + '查看建议。' : ''
  const deadline = p?.expiresAt || 0
  const remaining = deadline > now && now > 0 ? '还剩 ' + duration(Math.floor((deadline - now) / 1000)) : ''
  return { budget, estimate, warning, shortages, deadline, remaining }
}
