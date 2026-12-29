import type { CenterCheck, CenterState, CenterTeam, CenterTopic } from '../../../lib/ops-center-types'
import type { CCVersionChange, CCVersionStatus, ChannelStatus } from '../../../lib/cc-contest-version-types'
import type { CenterData } from './center-sync'
import { sitePage, type Page } from './navigation'
import type { Desk } from './workspace'

export const stateNames: Record<CenterState, string> = {
  blocked: '受阻', attention: '需跟进', unknown: '未核实', ok: '正常', off: '无需检查',
}
export const modeNames = { cc: 'CC', agent: 'Agent', web: '网页', pending: '待分区' }
export const topicNames: Record<CenterTopic, string> = {
  admission: '报名与分区', seat: '座位', device: '设备', login: '登录', print: '打印', capture: '监考', submission: '提交',
}
export const needsAttention = ({ state }: CenterCheck) => state !== 'ok' && state !== 'off'
export const venue = (team: CenterTeam) => [team.siteName || team.siteId, team.section, team.seat].filter(Boolean).join(' · ')
export const centerData = (d: Desk) => d.data() as CenterData
export const teamSite = (t: CenterTeam) => t.siteId || '_unassigned'

export function indexTeams(teams: CenterTeam[]) {
  const sites = new Map<string, string>()
  const list = teams.map(team => {
    sites.set(teamSite(team), team.siteName || team.siteId || '未分配考点')
    const issues = team.checks.filter(needsAttention)
    const words = [team.name, team.uid, team.school, team.siteId, team.siteName, team.section, team.seat,
      modeNames[team.mode], ...issues.map(c => topicNames[c.topic] + ' ' + c.detail)].join(' ').toLowerCase()
    return { team, words, issues }
  })
  return { list, sites: [...sites].map(([value, title]) => ({ value, title })) }
}

export function filterTeams(index: ReturnType<typeof indexTeams>, query: string, site: string, state: string, topic: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return index.list.filter(({ team, words, issues }) =>
    (!site || teamSite(team) === site) && (!state || state === team.state) &&
    (!topic || issues.some(check => check.topic === topic)) && terms.every(word => words.includes(word)))
}

const targets: Record<CenterTopic, Page> = {
  admission: 'sites', seat: 'lab', device: 'lab', login: 'presence', print: 'devices', capture: 'watch', submission: 'control',
}

// A site filter only narrows the list. Change the working site when opening a
// local tool, and never fall back to a different site's devices or recordings.
export function destination(d: Desk, team: CenterTeam, topic: CenterTopic) {
  const page = topic === 'device' && team.mode === 'cc' ? 'presence' : targets[topic]
  if (!d.manager() || !d.allowed(page)) return
  const local = sitePage(page) && (!!team.siteId || d.siteAccess().length > 0)
  if (local && !d.siteAccess().some(site => site.id === team.siteId)) return
  const tab = topic === 'admission' ? 'roster:' + team.uid : topic === 'seat' ? 'seats'
    : topic === 'submission' ? 'incident' : page === 'lab' ? 'devices' : ''
  return { page, tab, siteId: local ? team.siteId : '' }
}

export const channelNames = { stable: '稳定版', preview: '预览版' }
export const versionNames = {
  pending: '待核验', ready: '已核验', frozen: '已冻结', invalid: '核验失败', missing: '无开赛记录', ended: '已结束',
}
export function versionRequest(cc: CCVersionStatus, item: ChannelStatus, now: number): CCVersionChange | undefined {
  if (!cc.enabled || now >= cc.beginAt || !cc.channels.includes(item)) return
  const channel = item.channel, beginAt = cc.beginAt
  if (item.canRelease && typeof item.frozenAt === 'number' && Number.isSafeInteger(item.frozenAt))
    return { action: 'release', channel, beginAt, frozenAt: item.frozenAt }
  if (item.canFreeze && !item.canRelease && now >= cc.opensAt) return { action: 'freeze', channel, beginAt }
}
