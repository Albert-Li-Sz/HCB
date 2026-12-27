import type { ContestSite, SiteAction, SiteData, SiteRosterRow, SiteSection, SiteTemplate } from '../../../lib/contest-site-types'

export type { ContestSite, SiteAction, SiteData, SiteRosterRow, SiteSection, SiteTemplate }

export const entryOptions = [
  { value: 'web', title: '线下 · Web' },
  { value: 'agent', title: '线下 · Web + Agent' },
  { value: 'cc', title: '线下 · CC' },
  { value: 'online', title: '线上 · CC' },
]

export const entryValue = (section: SiteSection) => section.kind === 'online' ? 'online' : section.policy
export const entryTitle = (section: SiteSection) => entryOptions.find(item => item.value === entryValue(section))?.title || ''
export const siteCapacity = (site: ContestSite) => site.sections.reduce((sum, section) => sum + section.capacity, 0)

export function changeEntry(section: SiteSection, value: string): SiteSection {
  const { rear, ...shared } = section
  if (value === 'online' || value === 'cc') {
    return { ...shared, kind: value === 'online' ? 'online' : 'onsite', policy: 'cc', ...(rear ? { rear } : {}) }
  }
  return { ...shared, kind: 'onsite', policy: value === 'agent' ? 'agent' : 'web' }
}

export function nextSection(sections: SiteSection[], source?: SiteSection): SiteSection {
  const used = new Set(sections.map(section => section.code))
  let i = 0
  const codeAt = () => i < 26 ? String.fromCharCode(65 + i) : 'A' + (i - 25)
  while (used.has(codeAt())) i++
  const code = codeAt()
  const defaults = source ?? { kind: 'onsite', policy: 'web', capacity: 40 }
  return { ...defaults, code, name: code + (defaults.kind === 'online' ? ' 线上区' : ' 机房') }
}

export function newSite(existing: ContestSite[], source?: SiteTemplate['sites'][number]): ContestSite {
  // Local temporary identifiers are not credentials. Keep them stable through
  // preview and the server's first save so the selected site remains visible.
  const names = new Set(existing.map(site => site.name))
  let n = existing.length + 1
  const name = () => source ? source.name + ' ' + n : '考点 ' + n
  while (names.has(name())) n++
  const id = existing.length ? 's' + Math.floor(Math.random() * 2 ** 48).toString(16).padStart(12, '0') : 'main'
  return {
    id, name: source && !names.has(source.name) ? source.name : name(), groups: [], admins: [],
    sections: source ? source.sections.map(section => ({ ...section })) : [nextSection([])],
  }
}

export function applyTemplate(sites: ContestSite[], template: SiteTemplate) {
  const result = sites.slice()
  for (const site of template.sites) result.push(newSite(result, site))
  return result
}

export function adminIds(text: string) {
  const values = text.trim().split(/[,，、;；\s]+/).filter(Boolean)
  if (values.some(value => !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))))
    throw Error('管理员请填写有效的 Hydro 用户 UID，多个 UID 用逗号隔开。')
  return [...new Set(values.map(Number))]
}

export function parseOnlineUids(text: string) {
  const values = text.split(/[,，、;；\s]+/).filter(Boolean)
  const found = new Set<number>()
  let error = ''
  for (const [index, token] of values.entries()) {
    const uid = Number(token)
    if (!/^[1-9]\d*$/.test(token) || !Number.isSafeInteger(uid) || uid < 2) {
      error = '第 ' + (index + 1) + ' 项「' + token.slice(0, 24) + '」无效，请填写不小于 2 的 Hydro UID。'
      break
    }
    found.add(uid)
    if (found.size > 50000) {
      error = '线上 UID 名单去重后最多 50000 人，请缩减名单或改用 Hydro 用户组。'
      break
    }
  }
  return { uids: [...found], duplicates: error ? 0 : values.length - found.size, error }
}

export type SiteDraft = {
  revision: number
  admins: string
  localAdmins: Record<string, string>
  onlineGroups: string[]
  onlineUidText?: string
  sites: ContestSite[]
}
export function siteDraft(data: SiteData): SiteDraft {
  return {
    revision: data.revision, admins: data.admins.join(', '), onlineGroups: data.onlineGroups,
    sites: data.sites, localAdmins: Object.fromEntries(data.sites.map(site => [site.id, site.admins.join(', ')])),
  }
}

export function saveSites(draft: SiteDraft, data: SiteData): Extract<SiteAction, { action: 'save' }> {
  if (draft.revision !== data.revision) throw Error('考点设置已变化，请还原并核对最新数据。')
  if (!draft.sites.length) throw Error('至少保留一个考点。')
  // An untouched editor preserves the saved list. An explicit blank removes it.
  const online = data.scope.contest && draft.onlineUidText !== undefined ? parseOnlineUids(draft.onlineUidText) : null
  if (online?.error) throw Error(online.error)
  const known = new Set<string>()
  const sites = draft.sites.map(site => {
    const name = site.name.trim()
    if (!name || known.has(name.toLowerCase())) throw Error('请填写考点名称，同场考点不能重名。')
    known.add(name.toLowerCase())
    if (!data.scope.contest && !data.scope.siteIds.includes(site.id)) throw Error('只能修改已授权的考点。')
    const codes = new Set<string>()
    if (!site.sections.length) throw Error('请为「' + name + '」添加分区。')
    const sections = site.sections.map(section => {
      const code = section.code.trim().toUpperCase()
      if (!/^[A-Z0-9]{1,64}$/.test(code) || codes.has(code)) throw Error('「' + name + '」的分区编号需为不重复的字母或数字。')
      codes.add(code)
      if (!section.name.trim()) throw Error('请填写「' + name + '」' + code + ' 区的名称。')
      if (!Number.isInteger(section.capacity) || section.capacity < 1 || section.capacity > 5000)
        throw Error('请将「' + name + '」' + code + ' 区的名额设为 1 至 5000。')
      return { ...section, code, name: section.name.trim() }
    })
    if (sections.filter(s => s.kind === 'onsite').reduce((sum, s) => sum + s.capacity, 0) > 5000)
      throw Error('「' + name + '」的线下分区合计最多容纳 5000 队。')
    const admins = data.scope.contest ? adminIds(draft.localAdmins[site.id] || '') : site.admins
    return { ...site, name, admins, sections }
  })
  return { action: 'save', revision: data.revision, sites,
    ...(data.scope.contest ? {
      admins: adminIds(draft.admins), onlineGroups: draft.onlineGroups, onlineUids: online?.uids ?? data.onlineUids,
    } : {}),
  }
}

export function siteChanges(next: ReturnType<typeof saveSites>, data: SiteData) {
  const details: string[] = []
  const members = (label: string, before: number[], after: number[]) => {
    const added = after.filter(id => !before.includes(id)), removed = before.filter(id => !after.includes(id))
    if (added.length) details.push(label + ' · 新增 UID ' + added.join('、'))
    if (removed.length) details.push(label + ' · 移除 UID ' + removed.join('、'))
  }
  if (next.admins) members('比赛管理员', data.admins, next.admins)
  if (next.onlineGroups && JSON.stringify(next.onlineGroups) !== JSON.stringify(data.onlineGroups))
    details.push('线上用户组 · ' + (next.onlineGroups.join('、') || '已清空'))
  if (next.onlineUids) {
    const before = new Set(data.onlineUids), after = new Set(next.onlineUids)
    let added = 0, removed = 0
    for (const uid of after) if (!before.has(uid)) added++
    for (const uid of before) if (!after.has(uid)) removed++
    if (added || removed) details.push((after.size ? '线上 UID 名单 ' + after.size + ' 人' : '清空线上 UID 名单') +
      ' · 新增 ' + added + ' 人，移除 ' + removed + ' 人')
  }
  const previous = new Map(data.sites.map(site => [site.id, site]))
  for (const site of next.sites) {
    const old = previous.get(site.id)
    previous.delete(site.id)
    members(site.name + '管理员', old?.admins ?? [], site.admins)
    const entries = new Map(old?.sections.map(s => [s.code, s]))
    for (const s of site.sections) {
      const last = entries.get(s.code)
      if (last && (entryValue(s) !== entryValue(last) || !!last.rear !== !!s.rear))
        details.push(site.name + ' ' + s.code + ' 区 · ' + entryTitle(s) + (s.rear ? ' · 后置机位' : ''))
    }
  }
  for (const site of previous.values()) details.push('移除考点 · ' + site.name)
  const first = next.sites.length + ' 个考点 · ' + next.sites.reduce((sum, s) => sum + s.sections.length, 0) +
    ' 个分区 · 共 ' + next.sites.reduce((sum, s) => sum + siteCapacity(s), 0) + ' 队'
  return [first, ...details]
}

export function assignmentPlan(data: SiteData, selected: SiteRosterRow[], site: ContestSite, section?: SiteSection) {
  if (!selected.length) throw Error('请先选择报名队伍。')
  if (!data.scope.contest && (!data.scope.siteIds.includes(site.id) || selected.some(member => member.siteId !== site.id)))
    throw Error('跨考点调整需由比赛管理员办理。')
  if (selected.some(member => member.entered)) throw Error('已入场队伍不能直接调区。')
  if (!section && selected.some(member => member.siteId !== site.id || !member.section))
    throw Error('仅能撤销已分入本考点的队伍分区。')
  if (section) {
    if (selected.some(member => member.kind && member.kind !== section.kind))
      throw Error('所选队伍的参赛资格与目标分区不符。')
    const inSection = (member: SiteRosterRow) => member.siteId === site.id && member.section === section.code
    const count = data.roster.filter(inSection).length + selected.filter(member => !inSection(member)).length
    if (count > section.capacity) throw Error('目标分区还差 ' + (count - section.capacity) + ' 个名额。')
  }
  return { action: 'assign' as const, revision: data.revision, uids: selected.map(member => member.uid), siteId: site.id, section: section?.code || '' }
}

export function transferTargets(data: SiteData, uid: number) {
  const team = data.roster.find(row => row.uid === uid)
  if (!team?.entered || !team.section || !team.kind ||
    (!data.scope.contest && !data.scope.siteIds.includes(team.siteId))) return []
  const from = data.sites.find(site => site.id === team.siteId)?.sections.find(section => section.code === team.section)
  if (!from || from.kind !== team.kind) return []
  const used = new Map<string, number>()
  for (const row of data.roster) {
    if (row.kind !== team.kind) continue
    used.set(row.siteId, (used.get(row.siteId) ?? 0) + 1)
    const key = row.siteId + '/' + row.section
    used.set(key, (used.get(key) ?? 0) + 1)
  }
  return data.sites.flatMap(site => {
    const local = site.id === team.siteId
    if (!data.scope.contest && !local) return []
    const sections = site.sections.filter(section => section.kind === team.kind)
    // A team waiting for a section still counts against its site's capacity.
    if (!local && (used.get(site.id) || 0) >= sections.reduce((sum, section) => sum + section.capacity, 0)) return []
    return sections.flatMap(section => {
      if (local && section.code === team.section) return []
      const value = site.id + '/' + section.code
      const remaining = section.capacity - (used.get(value) || 0)
      if (remaining < 1) return []
      const title = [site.name, section.code + ' 区', section.name, entryTitle(section)].join(' · ')
      return [{ value, title, siteId: site.id, section: section.code, remaining }]
    })
  })
}

export function validTransferReason(value: string) {
  return !!value.trim() && value.trim().length <= 160 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value) &&
    !!value.replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, '')
}

export type TransferQuery = Extract<SiteAction, { action: 'preview-transfer' }>
export type TransferImpact = NonNullable<SiteData['transfer']>

export function matchesTransfer(data: SiteData, request: TransferQuery, now: number) {
  const info = data.transfer
  if (!info || data.revision !== request.revision || info.uid !== request.uid || info.siteId !== request.siteId ||
    info.section !== request.section || !Number.isSafeInteger(info.expires) || info.expires <= now ||
    typeof info.version !== 'string' || !/^[0-9a-f]{64}$/.test(info.version) ||
    typeof info.from !== 'string' || !info.from || typeof info.to !== 'string' || !info.to ||
    ![info.pending, info.machines, info.agents, info.cameras, info.backlog].every(n => Number.isSafeInteger(n) && n >= 0))
    return false
  return transferTargets(data, request.uid).some(row => row.siteId === request.siteId && row.section === request.section)
}
