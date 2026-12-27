export type LabOS = 'windows' | 'linux'
export type LabRemoteKind = 'connect' | 'terminal' | 'command' | 'upload' | 'download'

export interface LabAsset {
  id: string
  host: string
  port: number
  user: string
  os: LabOS
  room: string
  zone: string
  seat: string
}

export type LabPermissions = Partial<Record<'terminal' | 'command' | 'distribute' | 'collect' | 'manage', boolean>>

export interface LabBatch {
  kind: Exclude<LabRemoteKind, 'terminal'>
  targets: LabAsset[]
  concurrency: number
  timeoutSeconds: number
  os?: LabOS
  command?: string
  localToken?: string
  localName?: string
  remotePath?: string
  overwrite?: boolean
}

export interface LabResult {
  assetId: string
  status: string
  code: string
  message: string
  exitCode?: number
  stdout?: string
  stderr?: string
  truncated?: boolean
  localPath?: string
  remotePath?: string
  bytes?: number
}

export interface LabBatchStatus {
  id: string
  state: 'running' | 'done' | 'canceled'
  results?: LabResult[]
  error?: string
  cancelRequested?: boolean
}

export const labOperation: Record<LabRemoteKind, string> = {
  connect: '检查连接', terminal: '打开终端', command: '执行命令', upload: '分发文件', download: '收取文件',
}

export const labRpcByKind = {
  connect: 'labRemoteConnect', command: 'labRemoteCommand', upload: 'labRemoteTransfer', download: 'labRemoteTransfer',
} as const

export const maxLabTargets = 512

export function canRunLab(kind: LabRemoteKind, permissions?: LabPermissions) {
  const key = kind === 'connect' ? 'terminal' : kind === 'upload' ? 'distribute' : kind === 'download' ? 'collect' : kind
  return permissions?.[key] === true
}

export function labOSLabel(os: LabOS) {
  return os === 'windows' ? 'Windows' : 'Linux'
}

export function labAssetAddress(asset: LabAsset) {
  const host = asset.host.includes(':') ? '[' + asset.host + ']' : asset.host
  return asset.user + '@' + host + ':' + asset.port
}

export function labAssetLocation(asset: LabAsset) {
  return [asset.room, asset.zone, asset.seat].filter(Boolean).join(' · ')
}

export function labAssetSummary(asset: LabAsset) {
  return [asset.id, labAssetLocation(asset), labOSLabel(asset.os), labAssetAddress(asset)].filter(Boolean).join(' · ')
}

function sameAsset(a: LabAsset, b: LabAsset) {
  return a.id === b.id && a.host === b.host && a.port === b.port && a.user === b.user && a.os === b.os
    && a.room === b.room && a.zone === b.zone && a.seat === b.seat
}

export function labTargetsCurrent(targets: readonly LabAsset[], inventory: readonly LabAsset[]) {
  if (!targets.length || targets.length > maxLabTargets) return false
  const active = new Map(inventory.map((asset) => [asset.id, asset]))
  const ids = new Set<string>()
  return targets.every((asset) => {
    const id = asset.id.toLowerCase()
    if (ids.has(id)) return false
    ids.add(id)
    const current = active.get(asset.id)
    return !!current && sameAsset(asset, current)
  })
}

export function labBatchBody(batch: LabBatch) {
  const common = {
    targets: batch.targets.map((asset) => asset.id),
    expectedTargets: batch.targets.map(labExpectedTarget),
    concurrency: batch.concurrency,
    timeoutSeconds: batch.timeoutSeconds,
  }
  if (batch.kind === 'command') return { ...common, os: batch.os, command: batch.command }
  if (batch.kind === 'upload' || batch.kind === 'download') return {
    ...common, direction: batch.kind, localToken: batch.localToken, remotePath: batch.remotePath,
    overwrite: batch.kind === 'upload' && batch.overwrite === true,
  }
  return common
}

export function labExpectedTarget({ id, host, port, user, os, room, zone, seat }: LabAsset) {
  return { id, host, port, user, os, room, zone, seat }
}

export function validateLabAsset(asset: LabAsset, inventory: readonly LabAsset[], editing?: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(asset.id) || asset.id.endsWith('.')) return '资产编号格式无效'
  if (inventory.some((item) => item.id !== editing && item.id.toLowerCase() === asset.id.toLowerCase())) return '资产编号已存在'
  if (!asset.host || asset.host.length > 253 || !/^[A-Za-z0-9:.-]+$/.test(asset.host)) return '请输入主机名或 IP 地址，端口另填'
  if (!Number.isInteger(asset.port) || asset.port < 1 || asset.port > 65535) return 'SSH 端口应为 1 至 65535'
  if (!asset.user || new TextEncoder().encode(asset.user).length > 128 || /[\s\u0000-\u001f\u007f-\u009f]/.test(asset.user)) return '请输入有效的远端账号'
  return ''
}

export function isLabRemoteSuccess(result: LabResult) {
  return result.status === 'ok' || result.status === 'success' || result.status === 'connected'
}

export function labTerminalOutput() {
  let escape = false
  let controlString = false
  return (chunk: string) => {
    let screen = ''
    for (const character of chunk) {
      if (controlString) {
        // OSC and other terminal control strings can encode clipboard or hyperlink requests.
        if (character === '\x07' || character === '\x9c' || (escape && character === '\\')) {
          controlString = false
          escape = false
        } else escape = character === '\x1b'
        continue
      }
      if (escape) {
        escape = false
        if (']P^_X'.includes(character)) {
          controlString = true
          continue
        }
        screen += '\x1b'
      }
      if (character === '\x1b') escape = true
      else if ('\x90\x98\x9d\x9e\x9f'.includes(character)) controlString = true
      else screen += character
    }
    return screen
  }
}
