import type { LabDraft, LabTeam } from './lab-model'
import { seatOrder } from './seat-order'

export const roomPackages = [
  ['windows-amd64.exe', 'Windows x64'], ['linux-amd64', 'Ubuntu x64'],
  ['windows-arm64.exe', 'Windows ARM64'], ['linux-arm64', 'Ubuntu ARM64'],
] as const

// Use the validated Desktop connection only. No server-supplied URL or
// Desktop token should ever cross into the system browser.
export function roomPackageURL(base: string, contest: string, platform: string, siteId = '') {
  if (!/^https?:\/\/[^/\\\s@?#]+\/d\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,95}$/.test(base) ||
    (siteId && !/^[a-z][a-z0-9_-]{0,31}$/.test(siteId)) ||
    !/^[a-f0-9]{24}$/.test(contest) || !roomPackages.some(([id]) => id === platform)) return ''
  return base + '/contest/' + contest + '/submit-client/' + platform + (siteId ? '?siteId=' + siteId : '')
}

export interface LabDeviceSettings {
  title: string
  english: string
  policy: 'auto' | 'mixed'
  gate: 'auto' | 'manual'
  kiosk?: boolean
  minutes: number
}

export interface LabDevice {
  id: string
  /** Present only after Hydro has verified the one-use installation ticket. */
  machineId?: string
  host: string
  os: string
  ip: string
  seat: string
  pairArea?: string
  state: 'pending' | 'revoked' | 'unbound' | 'waiting' | 'released' | 'opened' | 'ended'
  online: boolean
  guard?: 'windows' | 'ubuntu' | 'adapter' | ''
  needsKiosk?: boolean
  lastSeen: number
  override: 'hold' | 'release' | ''
  loggedIn?: boolean
  launch?: 'browser' | 'desktop' | 'failed'
  manual?: boolean
}

export interface LabDeviceLogo {
  status: 'matched' | 'missing'
  url?: string
}

export interface LabDeviceData {
  revision: number
  operator?: number
  siteRevision?: number
  needsRepublish?: boolean
  deployBatches?: LabDeployBatch[]
  siteId?: string
  siteName?: string
  agentAreas?: string[]
  enabled?: boolean
  permissions: { manage: boolean; pair: boolean; release: boolean }
  settings: LabDeviceSettings
  recoverySeats?: string[]
  pairingUntil: number
  beginAt: number
  now: number
  published: LabDraft | null
  devices: LabDevice[]
  logos: Record<string, LabDeviceLogo>
  publishedLogos?: Record<string, LabDeviceLogo>
}

export interface LabDeployBatch {
  batchId: string
  pairArea: string
  expiresAt: number
  issued: number
  remaining: number
  operator: number
}

export type LabDeviceOperation = 'approve' | 'revoke' | 'unbind' | 'hold' | 'release' | 'follow' | 'manual'

export const deviceStateLabel: Record<LabDevice['state'], string> = {
  pending: '待批准',
  revoked: '已撤销',
  unbound: '已批准，待绑定',
  waiting: '候赛中',
  released: '已放行，等待启动回报',
  opened: '已登录 Hydro',
  ended: '本场已结束',
}

export function deviceName(device: LabDevice) {
  return device.host || device.id
}

export function admissionLabel(device: LabDevice) {
  if (device.needsKiosk && activeDevice(device)) return '未进入强制候赛，请技术组重新启动'
  if (device.state === 'released') {
    if (device.launch === 'browser') return '浏览器已启动，等待 Hydro 登录'
    if (device.launch === 'desktop') return '比赛桌面已打开，等待 Hydro 登录'
    if (device.launch === 'failed') return '启动失败，请检查浏览器或会话交接'
  }
  return deviceStateLabel[device.state]
}

export function deviceStage(device: LabDevice) {
  if (!activeDevice(device)) return 'inactive'
  if (!device.online) return 'offline'
  if (device.needsKiosk) return 'unguarded'
  return device.state === 'released' ? device.launch || 'released' : device.state
}

export function scopeName(device: LabDevice) {
  return [device.seat, deviceName(device)].filter(Boolean).join(' · ')
}

export function pairingOperation(op: LabDeviceOperation) {
  return op === 'approve' || op === 'revoke' || op === 'unbind'
}

export function boundDevice(device: LabDevice) {
  return !!device.seat && (device.state === 'waiting' || device.state === 'released' || device.state === 'opened')
}

export function eligible(device: LabDevice, op: LabDeviceOperation, settings?: LabDeviceSettings) {
  if (op === 'approve') return device.state === 'pending'
  if (op === 'revoke') return device.state !== 'revoked' && device.state !== 'ended'
  if (op === 'unbind') return boundDevice(device)
  if (device.needsKiosk && op === 'release') return false
  if (!boundDevice(device) || device.state === 'opened') return false
  if (op === 'hold') return device.override !== 'hold'
  if (op === 'release') return device.state === 'waiting' || device.override === 'hold'
  if (op === 'follow') return !!device.override
  return settings?.policy === 'mixed' && !device.manual
}

export function sameDeviceTarget(a: LabDevice, b: LabDevice) {
  return a.id === b.id && a.seat === b.seat && a.state === b.state && a.override === b.override
    && a.machineId === b.machineId
    && a.manual === b.manual && a.online === b.online && a.pairArea === b.pairArea && a.launch === b.launch
    && a.guard === b.guard && a.needsKiosk === b.needsKiosk
}

export function devicesInArea(devices: LabDevice[], draft: LabDraft | null | undefined, area: string) {
  if (!area) return devices
  const seats = new Set(draft?.teams.filter(team => team.area === area && team.seat).map(team => team.seat))
  return devices.filter(device => seats.has(device.seat) || (!device.seat && device.pairArea === area))
}

export function activeDevice(device: LabDevice) {
  return device.state !== 'revoked' && device.state !== 'ended'
}

export function deviceIssue(device: LabDevice) {
  if (!activeDevice(device)) return false
  return !device.online || !!device.needsKiosk || device.state === 'pending' || device.state === 'unbound' || device.state === 'released'
    || device.override === 'hold' || (device.state === 'opened' && device.loggedIn === false)
}

export function bySeat(a: { seat: string }, b: { seat: string }) {
  if (a.seat === b.seat) return 0
  if (!a.seat) return Number(!!b.seat)
  if (!b.seat) return -1
  return seatOrder(a.seat, b.seat)
}

export function settingsValid(title: string, english: string, minutes: string) {
  return [title, english].every(name => name.trim().length <= 256 && !/[\x00-\x1f\x7f]/.test(name))
    && /^[0-9]+$/.test(minutes.trim()) && Number.isSafeInteger(Number(minutes))
}

export function releaseAt(beginAt: number | undefined, minutes: number) {
  if (!beginAt || !Number.isFinite(beginAt)) return 0
  const at = beginAt - minutes * 60_000
  return Number.isFinite(new Date(at).getTime()) ? at : 0
}

export function previewNames(settings: LabDeviceSettings, team: LabTeam) {
  return [settings.title, settings.english, team.name, team.english].map(name => name.trim())
}

export function logoDataURL(value: unknown) {
  return typeof value === 'string' && value.length <= 1_400_000 && /^data:image\/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
    ? value : ''
}
