import { mount, Storage } from 'nsh'
import { createStore, blank } from './model'
import { Shell } from './shell'
import type { ContestSite, SiteAction, SiteData } from './sites-model'

const sites: ContestSite[] = [
  { id: 'main', name: '东校区', admins: [11], groups: [], sections: [
    { code: 'A', name: '东楼 201', kind: 'onsite', policy: 'agent', capacity: 8 },
    { code: 'B', name: '东楼 301', kind: 'onsite', policy: 'agent', capacity: 4 },
  ] },
  { id: 'west', name: '西校区', admins: [12], groups: [], sections: [
    { code: 'A', name: '西楼 503', kind: 'onsite', policy: 'web', capacity: 4 },
    { code: 'B', name: '西楼 505', kind: 'onsite', policy: 'web', capacity: 4 },
  ] },
  { id: 'remote', cc: { warmup: 100 }, name: '网络考点', admins: [], groups: [], sections: [
    { code: 'R', name: '线上区', kind: 'online', policy: 'cc', capacity: 8 },
  ] },
]
const ok = (data: unknown) => JSON.stringify({ data })
const fail = (error: string) => JSON.stringify({ error, code: 403 })

function TestApp() {
  const contest = { title: '校园邀请赛', id: 'a'.repeat(24), manager: true, count: 5, beginAt: '', endAt: '', jobs: [] }
  const local = { ...contest, title: '西校区考点管理员', id: 'b'.repeat(24), manager: false, siteManager: true }
  const results = ['ioi', 'strictioi'].map((rule, i) => ({
    ...contest, title: rule + ' 得分赛', id: (i ? 'd' : 'c').repeat(24), rule, jobs: ['board', 'exports', 'resolver', 'jury'],
  }))
  const prefix = (id: string) => '/contest/' + id + '/'
  let current: SiteData = {
    title: contest.title, sites, enabled: true, allowTeam: false, revision: 1, rule: 'acm', locked: false,
    scope: { contest: true, siteIds: sites.map(site => site.id) }, groups: ['线上名单', '本校队伍'],
    onlineGroups: ['线上名单'], onlineUids: [32, 33],
    admins: [10], templates: [{ id: 't1', name: '校级比赛', sites: [sites[0]], canRemove: false }], roster: [
      { uid: -21, name: '星河队', siteId: 'main', section: '', kind: 'onsite' },
      { uid: -23, name: '光年队', siteId: 'west', section: 'A', kind: 'onsite' },
      { uid: -25, name: '晨光队', siteId: 'remote', section: 'R', kind: 'online', entered: true },
      { uid: -27, name: '青山队', siteId: 'main', section: 'A', kind: 'onsite', entered: true },
      { uid: -29, name: '蓝天队', siteId: 'west', section: 'A', kind: 'onsite', entered: true },
    ],
  }
  let accessEnded = false
  let labScope = ''
  let sequence = 0, preview: SiteData['transfer']
  const s = createStore(async () => JSON.stringify({ View: blank() }), undefined, async (action, raw) => {
    const { path, siteId, body } = JSON.parse(raw)
    if (action === 'desk.labScope') { labScope = siteId || ''; return ok({}) }
    const points = results.find(item => path?.startsWith(prefix(item.id)))
    if (action === 'desk.export' && points && path === prefix(points.id) + 'results/export/standings?board=all&source=current&mode=all')
      return ok({ path: points.rule + '.csv' })
    if (action !== 'desk.api') return fail('未知操作')
    if (path === '/hcb-desktop/contests?page=1') return ok({ contests: accessEnded ? [local, ...results] : [contest, local, ...results] })
    const restricted = path.startsWith(prefix(local.id))
    const event = points || (restricted ? local : contest)
    const allowed = restricted ? current.sites.filter(site => site.id === 'west') : current.sites
    const scoped = restricted ? { ...current, sites: allowed, scope: { contest: false, siteIds: ['west'] }, admins: [],
      onlineGroups: [], onlineUids: [], roster: current.roster.filter(team => team.siteId === 'west') } : current
    const endpoint = path.slice(prefix(event.id).length)
    if (endpoint === 'control/data?view=profile' || endpoint === 'control/data') return ok({
      contest: event, manager: event.manager, siteManager: restricted, jobs: event.jobs, rule: points?.rule,
      siteAccess: allowed.map(({ id, name }) => ({ id, name })),
    })
    if (points && ['desktop-board?board=all', 'results?desktop=1'].includes(endpoint)) return ok({
      rule: points.rule, title: points.title, locked: false, publicVisible: true,
      points: { labels: ['A', 'B'], rows: [{ rank: '1', name: '甲队', score: '180', points: ['100', '80'] }] },
    })
    if (endpoint === 'control/copy') return ok({ source: event, blocked: '请在考点与分区复用模板。', targets: [], canCreate: false })
    if (endpoint.startsWith('sites/data?profile=')) {
      const uid = Number(endpoint.split('=')[1])
      if (!scoped.canViewProfiles || !scoped.roster.some(row => row.uid === uid) || uid === -29) return fail('失权')
      return ok({ profiles: [{ uid: 43, uname: 'user43', displayName: '选手甲', gender: 0,
        school: null, major: null, enrollmentYear: '2026', studentId: '学号样例' + uid }] })
    }
    if (endpoint === 'sites/data') {
      const scenario = await Storage.getItem('site-test-scenario')
      if (scenario === 'admission' && !restricted) {
        current = { ...current, allowTeam: true, invitedTeams: [-31], admissionUntil: Date.now() + 7200000 }
        return ok(current)
      }
      if (scenario === 'profiles') {
        scoped.canViewProfiles = true
        current.canViewProfiles = true
      }
      if (scenario === 'mixed' && current.revision === 1) {
        const [a, b] = sites[0].sections
        current = { ...current, sites: [{ ...sites[0], sections: [a, { ...b, policy: 'cc' }] }, ...sites.slice(1)] }
        return ok(current)
      }
      if (scenario === 'unscoped' || scenario === 'locked') {
        current = { ...current, sites: [sites[0]], enabled: false, locked: scenario === 'locked', roster: [], onlineGroups: [], onlineUids: [] }
        return ok(current)
      }
      return ok(scoped)
    }
    if (endpoint === 'sites') {
      const request = body as SiteAction
      if (request.revision !== current.revision) return fail('意外的版本')
      if (request.action === 'preview-transfer' || request.action === 'transfer') {
        const { uid, siteId, section } = request
        const member = scoped.roster.find(team => team.uid === uid && team.entered)
        const destination = allowed.find(site => site.id === siteId)?.sections.find(item => item.code === section)
        if (!member || !destination || destination.kind !== member.kind ||
          (member.siteId === siteId && member.section === section) || (restricted && member.siteId !== siteId))
          return fail('错误的调区范围')
        const scenario = await Storage.getItem('site-test-scenario')
        if (request.action === 'preview-transfer') {
          if ('version' in request || 'reason' in request || 'confirm' in request) return fail('预览不能直接调区')
          sequence++
          preview = {
            uid, siteId, section, from: member.siteId + '/' + member.section, to: destination.name,
            version: sequence.toString(16).padStart(64, '0'), expires: Date.now() + (scenario === 'expires' ? 2200 : 180000),
            pending: scenario === 'pending' && sequence === 1 ? 2 : 0, backlog: 1, agents: 1, machines: 2, cameras: 1,
          }
          return ok({ ...scoped, transfer: preview })
        }
        if (!preview || preview.pending || !request.confirm || request.reason !== '机房停电' || request.version !== preview.version ||
          request.expires !== preview.expires || request.uid !== preview.uid || request.siteId !== preview.siteId ||
          request.section !== preview.section || request.expires <= Date.now()) return fail('无效的调区确认')
        preview = undefined
        current = { ...current, revision: current.revision + 1 }
        if (scenario === 'conflict' && sequence === 1) return JSON.stringify({ error: '机位状态已经变化', code: 409 })
        current = { ...current, roster: current.roster.map(team => team.uid === uid ? { ...team, siteId, section, entered: false } : team) }
        return ok({ ...scoped, revision: current.revision, warning: '请核对迁移前的录像',
          roster: current.roster.filter(team => !restricted || team.siteId === 'west') })
      }
      if (restricted) return fail('意外的变更')
      if (request.action === 'preview-admission') {
        if (request.uid !== -31 || !current.admissionUntil) return fail('错误的预览队伍')
        return ok({ ...current, admission: { uid: -31, name: '春雨队', memberCount: 2, version: 'a'.repeat(64),
          sites: [{ id: 'main', name: '东校区', section: '', remaining: 2 }] } })
      }
      if (request.action === 'reserve-team' || request.action === 'admit-team') {
        if (!request.confirm || request.reason !== '赛务核对' || request.uid !== -31 || request.siteId !== 'main'
          || request.version !== 'a'.repeat(64) || !current.admissionUntil) return fail('错误的补录或预留请求')
        const team = { uid: request.uid, siteId: request.siteId, kind: 'onsite' as const, name: '春雨队' }
        if (request.action === 'reserve-team') {
          if (request.expires <= Date.now() || request.expires > current.admissionUntil) return fail('错误的到期时间')
          current = { ...current, revision: current.revision + 1, reservations: [{ ...team, id: 'hold', expires: request.expires }],
            reserved: [{ siteId: 'main', kind: 'onsite', count: 1 }] }
        } else current = { ...current, revision: current.revision + 1, reservations: [], reserved: [],
          roster: [...current.roster, { ...team, section: '' }] }
        return ok(current)
      }
      if (request.action === 'enableTeam') {
        if (current.allowTeam) return fail('重复开启团队报名')
        current = { ...current, allowTeam: true }
        return ok(current)
      } else if (request.action === 'save') {
        if (await Storage.getItem('site-test-scenario') === 'revoke' && !request.admins?.includes(10)) {
          accessEnded = true
          return ok({ accessEnded, revision: current.revision + 1 })
        }
        current = { ...current, sites: request.sites, ccDefaults: request.ccDefaults ?? current.ccDefaults, admins: request.admins || [],
          onlineGroups: request.onlineGroups || [], onlineUids: request.onlineUids ?? current.onlineUids }
      } else if (request.action === 'auto') {
        current = { ...current, roster: current.roster.map(row => row.section ? row : { ...row, section: 'A' }) }
      } else if (request.action === 'assign') {
        current = { ...current, roster: current.roster.map(team => request.uids.includes(team.uid)
          ? { ...team, siteId: request.siteId, section: request.section } : team) }
      } else return fail('未处理的请求')
      current = { ...current, revision: current.revision + 1 }
      return ok(current)
    }
    if (endpoint === 'workstations/lab' && body?.action === 'sync' && body.siteId === labScope && body.siteRevision === current.revision)
      return ok({})
    if (endpoint === 'workstations/lab?siteId=' + labScope && allowed.some(site => site.id === labScope)) {
      const selected = allowed.find(site => site.id === labScope)!
      return ok({
        siteId: selected.id, siteName: selected.name, managedAreas: true, enabled: true, mode: 'web', canImport: !restricted,
        revision: 1, siteRevision: current.revision, permissions: { manage: true, pair: true, release: true },
        agentAreas: selected.sections.filter(item => item.policy === 'agent').map(item => item.code),
        draft: { areas: selected.sections.map(item => ({ ...item, count: item.capacity, start: 1, reserved: [], disabled: [] })), teams: [] },
        devices: [], published: null,
      })
    }
    return fail('意外的考点接口 ' + endpoint)
  })
  void s.send('boot')
  s.d.base.set('https://example.invalid/d/test')
  s.d.expires.set(Date.now() + 60000)
  s.d.user.set('赛事管理员')
  s.d.contest.set(contest)
  s.go('sites')
  return <Shell s={s} />
}
mount(TestApp)
