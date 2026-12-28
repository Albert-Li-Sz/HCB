export type Source = { sheet?: string; row: number }
export type Area = {
  code: string
  name: string
  start: number
  count: number
  reserved: string[]
  disabled: string[]
}
export type ImportedArea = Area & Source
export type RosterFields = {
  name: string
  english: string
  school: string
  username: string
  account: string
  rank: string
  area: string
  seat: string
  members: string[]
  coach: string
}
export type ImportedTeam = Source & {
  id: string
  fields: RosterFields
  corrected?: boolean
}
export type Team = Pick<RosterFields, 'name' | 'english' | 'school' | 'username' | 'area' | 'seat'> & {
  id: string
  uid: number
  members?: string[]
  coach?: string
}
export type ImportIssue = Source & { code: string; severity: string; message: string }
export type ImportData = { areas?: ImportedArea[]; teams?: (RosterFields & Source)[]; issues?: ImportIssue[]; canceled?: boolean }
export type RosterAction = 'associate' | 'register' | 'create' | 'conflict'
export type PreviewRow = { line: number; action: RosterAction; row: RosterFields; message?: string }
export type AppliedRow = PreviewRow & { status: 'applied' | 'conflict' | 'failed'; credential?: 'delivered' | 'reset-required' }
export type Preview = {
  revision: number
  token: string
  teams: ImportedTeam[]
  rows: PreviewRow[]
}
export type Logo = { status: 'matched' | 'missing'; url?: string; custom?: boolean }

export const rosterPath = 'workstations/lab'
export const maxPreviewRows = 500
export const actions: Record<RosterAction, string> = {
  associate: '直接关联', register: '需要报名', create: '新建并报名', conflict: '冲突',
}
export const emptyFields: RosterFields = {
  name: '', english: '', school: '', username: '', account: '', rank: '', area: '', seat: '', members: [], coach: '',
}
export const sourceId = (source: Source) => JSON.stringify([source.sheet || '', source.row])
export const lineLabel = (source: Source) => [source.sheet, `第 ${source.row} 行`].filter(Boolean).join(' · ')
export const wantsCreate = (item: ImportedTeam) => ['create', '新建并报名'].includes(item.fields.account.trim())

export function makeImport(result: ImportData) {
  const areas = result.areas ?? []
  const teams: ImportedTeam[] = (result.teams ?? []).map(({ sheet, row, ...fields }, index) => ({
    id: `import-${index}`, sheet, row, fields: { ...emptyFields, ...fields, members: fields.members ?? [] },
  }))
  const teamSources = new Set(teams.map(sourceId))
  const duplicateCodes = new Set(['duplicate_username', 'duplicate_name', 'duplicate_seat'])
  const issues = (result.issues ?? []).filter(v => !teamSources.has(sourceId(v)) || !duplicateCodes.has(v.code))
  // Preserve header errors even after editing individual rows.
  const sources = new Set([...areas, ...teams].map(sourceId))
  const isHeader = (issue: ImportIssue) => issue.code === 'issue_limit' || !sources.has(sourceId(issue))
  const headerIssues = issues.filter(isHeader)
  const rowIssues = new Map<string, ImportIssue[]>()
  for (const issue of issues) {
    if (isHeader(issue)) continue
    const key = sourceId(issue)
    const group = rowIssues.get(key) ?? []
    group.push(issue)
    rowIssues.set(key, group)
  }
  return { areas, teams, issues, headerIssues, rowIssues }
}

export function duplicateTeamIssues(teams: ImportedTeam[]) {
  const result = new Map<string, string[]>()
  for (const [field, label] of [['username', '参赛账号'], ['name', '中文队名'], ['seat', '指定座位号']] as const) {
    const groups = new Map<string, ImportedTeam[]>()
    for (const team of teams) {
      const value = team.fields[field].trim().toLowerCase()
      if (!value) continue
      const group = groups.get(value) ?? []
      group.push(team)
      groups.set(value, group)
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue
      const display = group.slice(0, 5).map(lineLabel).join('、')
      const message = `${label}重复，涉及 ${display}${group.length > 5 ? ` 等 ${group.length} 行` : ''}。`
      for (const { id } of group) result.set(id, [...(result.get(id) ?? []), message])
    }
  }
  return result
}

export function setupArea(area: Area): Area {
  return { code: area.code, name: area.name, start: area.start, count: area.count,
    reserved: [...(area.reserved ?? [])].sort(), disabled: [...(area.disabled ?? [])].sort() }
}

export const manualSeat = (text: string) => text.trim().toUpperCase().replace(
  /^([A-Z]{1,64})([1-9][0-9]{0,15})$/, (_, code, n) => code + '-' + n.padStart(2, '0'))

export function seatIssue(team: RosterFields, areas: Map<string, Area>) {
  const seat = manualSeat(team.seat)
  const value = /^([A-Z0-9]{1,64})-(0[1-9]|[1-9]\d{1,15})$/.exec(seat)
  if (seat && (!value || !Number.isSafeInteger(Number(value[2])))) return '请填写完整座位号，例如 A-01'
  const area = team.area.trim().toUpperCase() || value?.[1]
  if (!area) return ''
  if (value && value[1] !== area) return '指定座位号的前缀与区域编号不符'
  const existing = areas.get(area)
  if (!existing) return `区域 ${area} 尚未保存`
  if (!value) return ''
  const sequence = Number(value[2])
  if (sequence < existing.start || sequence - existing.start >= existing.count) return '座位不在区域范围内'
  if (existing.reserved?.includes(seat) || existing.disabled?.includes(seat)) return '座位已标为备用或停用'
  return ''
}
