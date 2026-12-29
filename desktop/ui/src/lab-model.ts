import type { LabArea, LabDraft, LabTeam } from '../../../lib/lab-seating-types'
import type { Desk } from './workspace'

export type { LabArea, LabDraft, LabTeam }

type LabPermission = 'manage' | 'pair' | 'release' | 'terminal' | 'command' | 'distribute' | 'collect'

export interface LabLegacyLabel {
  seat: string
  room: string
  zone: string
}

export interface LabData {
  revision: number
  managedAreas?: boolean
  needsRepublish?: boolean
  agentAreas?: string[]
  siteId?: string
  siteRevision?: number
  siteName?: string
  enabled: boolean
  mode: 'web' | 'cc'
  previousSeats: number
  legacyLabels?: LabLegacyLabel[]
  permissions: Record<LabPermission, boolean>
  draft: LabDraft
  published: LabDraft | null
  devices?: { id: string; seat?: string; state?: string; online?: boolean }[]
  canUndo?: boolean
  publishedVersion?: number
  settings?: { title: string; english: string }
}

export const labPath = 'workstations/lab'
export const labData = (desk: Desk) => desk.data() as Partial<LabData>
export const completeSeat = /^[A-Z0-9]{1,64}-(?:0[1-9]|[1-9][0-9]{1,15})$/
export const shortSeat = (seat = '') => seat.replace(/^([A-Z]+)-0?([1-9][0-9]*)$/, '$1$2')
export const seatLabel = (code: string, number: number) => code + '-' + String(number).padStart(2, '0')
export const seatsIn = (area: LabArea) =>
  Array.from({ length: area.count }, (_, index) => seatLabel(area.code, area.start + index))

export const teamLabel = (team: LabTeam) => team.name || team.english || team.username || team.id
export const available = (area: LabArea) => area.count - area.reserved.length - area.disabled.length
export const areaName = (area: LabArea) => area.code + ' · ' + area.name
export const boundDevices = (data: Partial<LabData>) =>
  (data.devices ?? []).filter(device => !!device.seat && device.state !== 'revoked' && device.state !== 'ended')

export function confirmLab(d: Desk, revision: number, title: string, message: string, update: () => void) {
  const owner = d.owner(), siteId = d.data().siteId, siteRevision = d.data().siteRevision
  d.question(title, message, () => {
    if (d.owner() !== owner || d.data().siteId !== siteId || d.data().siteRevision !== siteRevision || d.data().revision !== revision) {
      d.error.set('比赛或机房草稿已更新，请重新核对。')
      return
    }
    update()
  })
}

// A published siteVersion records when the row was issued. It is not a
// user-editable part of a team's seat or identity.
function sameTeam(a: LabTeam, b: LabTeam) {
  return a.area === b.area && a.seat === b.seat && a.fixed === b.fixed &&
    a.name === b.name && a.english === b.english && a.school === b.school &&
    a.uid === b.uid && a.team === b.team && a.username === b.username &&
    a.coach === b.coach && a.emblem === b.emblem &&
    (a.members === b.members || (a.members?.length === b.members?.length &&
      a.members?.every((name, i) => name === b.members?.[i])))
}

// One comparison feeds both summary counts and per-team change labels.
// Switching between the draft and published views reuses the same result.
export function compareSeating(draft?: LabDraft, published?: LabDraft | null) {
  const oldTeams = new Map<string, LabTeam>()
  const currentTeams = new Map<string, LabTeam>()
  const changes = new Set<string>()
  let added = 0, assigned = 0
  for (const team of published?.teams ?? []) oldTeams.set(team.id, team)
  for (const team of draft?.teams ?? []) {
    currentTeams.set(team.id, team)
    if (team.seat) assigned++
    const old = oldTeams.get(team.id)
    if (!old) added++
    else if (!sameTeam(old, team)) changes.add(team.id)
  }
  const removed = oldTeams.size - (currentTeams.size - added)
  const areaChanges = JSON.stringify(draft?.areas) !== JSON.stringify(published?.areas)
  return { oldTeams, currentTeams, added, assigned, removed, changes, changed: changes.size, areaChanges }
}
