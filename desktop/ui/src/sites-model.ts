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
export function siteEntry(site: ContestSite) {
  const first = site.sections[0]
  return first && site.sections.every(s => s.kind === first.kind && s.policy === first.policy) ? entryValue(first) : ''
}

export function ordinaryDesks(section: SiteSection) {
  const desks = section.desks
  return desks ? Math.max(0, desks.count - desks.reserved.length - desks.disabled.length) : section.capacity
}

export const sectionCapacity = (s: SiteSection) => s.kind === 'onsite' ? Math.min(s.capacity, ordinaryDesks(s)) : s.capacity
export const siteCapacity = (site: ContestSite) => site.sections.reduce((sum, section) => sum + (sectionCapacity(section) || 0), 0)

export type CCSettings = NonNullable<ContestSite['cc']>
function readCC(cc: CCSettings, label: string) {
  const { warmup, retention } = cc
  if (warmup !== undefined && (!Number.isSafeInteger(warmup) || warmup < 1))
    throw Error(label + '的公开自测题号应为正整数。')
  if (retention && (retention.length > 160 || /[\x00-\x1f]/.test(retention)))
    throw Error(label + '的录像保留期限须为单行，最多 160 字。')
  return { ...(warmup ? { warmup } : {}), ...(retention?.trim() ? { retention: retention.trim() } : {}) }
}

function equalCC(a?: CCSettings, b?: CCSettings) {
  return a?.warmup === b?.warmup && a?.retention === b?.retention
}

function effectiveCC(site: ContestSite, defaults?: CCSettings) {
  return { warmup: site.cc?.warmup ?? defaults?.warmup, retention: site.cc?.retention || defaults?.retention }
}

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
  const defaults = source ?? { kind: sections[0]?.kind ?? 'onsite', policy: sections[0]?.policy ?? 'web', capacity: 40 }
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
    sections: source ? source.sections.map(section => ({ ...section, capacity: sectionCapacity(section) })) : [nextSection([])],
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

export const recordingOptions = [
  { value: 'inherit', title: '沿用全场设置' }, { value: 'off', title: '不录像' },
  { value: 'accepted', title: '仅通过片段' }, { value: 'archive', title: '仅全程录像' },
  { value: 'both', title: '全程录像和通过片段' },
]

export function localTime(ms?: number) {
  if (!ms) return ''
  const time = new Date(ms)
  return new Date(ms - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ')
}

export type SiteDraft = {
  deadline?: string
  invitations?: string
  revision: number
  settingsKey?: string
  admins: string
  localAdmins: Record<string, string>
  onlineGroups: string[]
  ccDefaults?: CCSettings
  onlineUidText?: string
  sites: ContestSite[]
}
export function siteDraft(data: SiteData): SiteDraft {
  return {
    deadline: localTime(data.registrationDeadline), invitations: (data.invitedTeams || []).join(', '),
    revision: data.revision, settingsKey: data.settingsKey, ccDefaults: data.ccDefaults, admins: data.admins.join(', '), onlineGroups: data.onlineGroups,
    sites: data.sites, localAdmins: Object.fromEntries(data.sites.map(site => [site.id, site.admins.join(', ')])),
  }
}

// A background roster refresh can leave a name edit valid. Keep the original
// revision on the request so the server makes the final decision.
export function staleSiteDraft(draft: SiteDraft, data: SiteData) {
  if (draft.revision === data.revision) return false
  if (!draft.settingsKey || draft.settingsKey !== data.settingsKey || draft.revision > data.revision) return true
  const original = siteDraft(data)
  let renamed = false
  const sites = original.sites.map((site, i) => {
    const edited = draft.sites[i]
    if (site.name !== edited?.name) renamed = true
    return { ...site, name: edited?.name, sections: site.sections.map((section, j) => {
      const name = edited?.sections[j]?.name
      if (section.name !== name) renamed = true
      return { ...section, name }
    }) }
  })
  return !renamed || JSON.stringify({ ...original, sites, revision: draft.revision }) !== JSON.stringify(draft)
}

export function saveSites(draft: SiteDraft, data: SiteData): Extract<SiteAction, { action: 'save' }> {
  if (staleSiteDraft(draft, data)) throw Error('考点设置已变化，请还原并核对最新数据。')
  if (!draft.sites.length) throw Error('至少保留一个考点。')
  // An untouched editor preserves the saved list. An explicit blank removes it.
  const online = data.scope.contest && draft.onlineUidText !== undefined ? parseOnlineUids(draft.onlineUidText) : null
  if (online?.error) throw Error(online.error)
  const ccDefaults = data.scope.contest && draft.ccDefaults ? readCC(draft.ccDefaults, '全场') : data.ccDefaults
  const before = new Map(data.sites.map(site => [site.id, site]))
  const known = new Set<string>()
  const sites = draft.sites.map(site => {
    const name = site.name.trim()
    if (!name || known.has(name.toLowerCase())) throw Error('请填写考点名称，同场考点不能重名。')
    known.add(name.toLowerCase())
    if (!data.scope.contest && !data.scope.siteIds.includes(site.id)) throw Error('只能修改已授权的考点。')
    const codes = new Set<string>()
    if (!site.sections.length) throw Error('请为「' + name + '」添加分区。')
    if (!siteEntry(site)) throw Error('「' + name + '」各分区的参赛方式不同，请先统一或拆分考点。')
    const sections = site.sections.map(section => {
      const code = section.code.trim().toUpperCase()
      if (!/^[A-Z0-9]{1,64}$/.test(code) || codes.has(code)) throw Error('「' + name + '」的分区编号需为不重复的字母或数字。')
      codes.add(code)
      if (!section.name.trim()) throw Error('请填写「' + name + '」' + code + ' 区的名称。')
      const minimum = section.kind === 'onsite' && section.desks ? 0 : 1
      if (!Number.isInteger(section.capacity) || section.capacity < minimum || section.capacity > 5000)
        throw Error('请将「' + name + '」' + code + ' 区的名额设为 ' + minimum + ' 至 5000。')
      if (section.capacity > sectionCapacity(section)) {
        const old = before.get(site.id)?.sections.find(item => item.code === code)
        if (!old || section.capacity !== old.capacity || sectionCapacity(section) !== sectionCapacity(old))
          throw Error('「' + name + '」' + code + ' 区仅有 ' + ordinaryDesks(section) + ' 个普通机位，请减少名额或调整机位。')
      }
      return { ...section, code, name: section.name.trim() }
    })
    if (sections.filter(s => s.kind === 'onsite').reduce((sum, s) => sum + s.capacity, 0) > 5000)
      throw Error('「' + name + '」的线下分区合计最多容纳 5000 队。')
    const admins = data.scope.contest ? adminIds(draft.localAdmins[site.id] || '') : site.admins
    const { cc, printEnabled, ...shared } = site
    return { ...shared, name, admins, sections,
      ...(cc && sections[0].policy === 'cc' ? { cc: readCC(cc, name) } : {}),
      ...(sections[0].kind === 'onsite' && printEnabled !== undefined ? { printEnabled } : {}),
    }
  })
  const after = new Map(sites.map(site => [site.id, site]))
  for (const team of data.roster) {
    if (!team.siteId) continue
    const old = before.get(team.siteId), next = after.get(team.siteId)
    if (!next || (team.kind && next.sections[0].kind !== team.kind))
      throw Error('已有报名队伍，请先在「报名分配」调整考点，再更改线上或线下类别。')
    if (!team.entered || !old) continue
    const previous = old.sections.find(s => s.code === team.section)
    const current = next.sections.find(s => s.code === team.section)
    if (!previous || !current || entryValue(previous) !== entryValue(current) || !!previous.rear !== !!current.rear ||
      (current.policy === 'cc' && !equalCC(effectiveCC(old, data.ccDefaults), effectiveCC(next, ccDefaults))))
      throw Error('「' + next.name + '」已有队伍入场，不能修改其参赛方式、后置机位或生效的 CC 设置。')
  }
  const registration: Pick<SiteData, 'registrationDeadline' | 'invitedTeams'> = {}
  if (data.scope.contest && draft.deadline !== undefined && draft.deadline.trim() !== localTime(data.registrationDeadline)) {
    const text = draft.deadline.trim()
    const time = text ? new Date(text.replace(' ', 'T')).getTime() : 0
    if (!Number.isSafeInteger(time) || time < 0 || localTime(time) !== text) throw Error('请按 YYYY-MM-DD HH:mm 填写本地截止时间。')
    registration.registrationDeadline = time
  }
  if (data.scope.contest && data.allowTeam && draft.invitations !== undefined && draft.invitations !== (data.invitedTeams || []).join(', ')) {
    const values = draft.invitations.split(/[\s,，、;；]+/).filter(Boolean)
    if (values.some(s => !/^-[1-9][0-9]*$/.test(s) || !Number.isSafeInteger(Number(s)))) throw Error('请填写 Hydro 队伍的负数 ID。')
    registration.invitedTeams = [...new Set(values.map(Number))]
  }
  return { action: 'save', revision: draft.revision, sites, ...registration,
    ...(draft.settingsKey ? { settingsKey: draft.settingsKey } : {}),
    ...(data.scope.contest ? {
      ...(ccDefaults && !equalCC(ccDefaults, data.ccDefaults) ? { ccDefaults } : {}),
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
  if (next.registrationDeadline !== undefined) details.push('报名截止 · ' + (localTime(next.registrationDeadline) || '已取消'))
  if (next.invitedTeams) members('受邀队伍', data.invitedTeams || [], next.invitedTeams)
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
  if (next.ccDefaults && !equalCC(next.ccDefaults, data.ccDefaults)) details.push('修改全场 CC 默认设置，未覆盖的考点将同步生效。')
  const previous = new Map(data.sites.map(site => [site.id, site]))
  for (const site of next.sites) {
    const old = previous.get(site.id)
    previous.delete(site.id)
    if (old && old.name !== site.name) details.push('考点名称 · ' + old.name + ' → ' + site.name)
    if ((old?.recording || 'inherit') !== (site.recording || 'inherit'))
      details.push(site.name + ' · ' + recordingOptions.find(item => item.value === (site.recording || 'inherit'))?.title)
    if (site.sections[0].kind === 'onsite' && (old?.printEnabled === false) !== (site.printEnabled === false))
      details.push(site.name + (site.printEnabled === false ? ' · 关闭打印' : ' · 开启打印'))
    if (!equalCC(old?.cc, site.cc)) details.push(site.name + (site.cc?.warmup || site.cc?.retention ? ' · 修改 CC 设置' : ' · 清除 CC 覆盖设置'))
    members(site.name + '管理员', old?.admins ?? [], site.admins)
    const entries = new Map(old?.sections.map(s => [s.code, s]))
    for (const s of site.sections) {
      const last = entries.get(s.code)
      if (last && last.name !== s.name) details.push(site.name + ' ' + s.code + ' 区 · ' + last.name + ' → ' + s.name)
      if (last && last.capacity !== s.capacity)
        details.push(site.name + ' ' + s.code + ' 区 · 名额 ' + last.capacity + ' → ' + (s.capacity || '停止报名'))
      if (last && (entryValue(s) !== entryValue(last) || !!last.rear !== !!s.rear))
        details.push(site.name + ' ' + s.code + ' 区 · ' + entryTitle(last) + ' → ' + entryTitle(s) + (s.rear ? ' · 后置机位' : ''))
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
    const reserved = data.reserved?.find(row => row.siteId === site.id && row.kind === section.kind)?.count || 0
    const selectedIds = new Set(selected.map(row => row.uid))
    const own = data.reservations?.filter(hold => selectedIds.has(hold.uid)) || []
    if (own.some(row => row.siteId !== site.id || row.kind !== section.kind)) throw Error('请为该队选择预留考点或先取消预留。')
    const taken = data.roster.filter(row => row.siteId === site.id && row.kind === section.kind).length + reserved - own.length
    const incoming = selected.filter(row => row.siteId !== site.id).length
    const capacity = site.sections.filter(s => s.kind === section.kind).reduce((n, s) => n + sectionCapacity(s), 0)
    if (taken + incoming > capacity) throw Error('目标考点名额不足，待分区和已预留队伍也占用报名名额。')
    const inSection = (member: SiteRosterRow) => member.siteId === site.id && member.section === section.code
    const count = data.roster.filter(inSection).length + selected.filter(member => !inSection(member)).length
    if (count > sectionCapacity(section)) throw Error('目标分区还差 ' + (count - sectionCapacity(section)) + ' 个名额。')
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
  for (const row of data.reserved || []) if (row.kind === team.kind) used.set(row.siteId, row.count)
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
    if (!local && (used.get(site.id) || 0) >= sections.reduce((sum, section) => sum + (sectionCapacity(section) || 0), 0)) return []
    return sections.flatMap(section => {
      if (local && section.code === team.section) return []
      const value = site.id + '/' + section.code
      const remaining = sectionCapacity(section) - (used.get(value) || 0)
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
