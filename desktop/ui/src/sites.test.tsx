import { expect, open, test } from 'nsh/test'
import { permittedPage } from './navigation'
import {
  applyTemplate, assignmentPlan, changeEntry, matchesTransfer, nextSection, parseOnlineUids,
  saveSites, siteCapacity, siteChanges, siteDraft, staleSiteDraft, transferTargets, validTransferReason, type SiteData,
} from './sites-model'
import { scopedBody, scopedPath } from './site-scope'
import { deliveryTitle, webPending } from './operations'

const fixture = './sites-harness.tsx'
const scoped: SiteData = {
  title: 'Training', enabled: true, locked: false, revision: 1, rule: 'ioi', templates: [], admins: [], groups: [], onlineGroups: [],
  scope: { contest: false, siteIds: ['main'] },
  sites: [{ id: 'main', name: '东校区', admins: [5], groups: [], sections: [nextSection([])] }],
  roster: [{ name: 'East', siteId: 'main', uid: -100, section: '', kind: 'onsite' }],
}

test('keeps a label draft through signups without silently refreshing sensitive edits', () => {
  const data = { ...scoped, settingsKey: 'scope-one' }
  const draft = siteDraft(data)
  draft.sites = draft.sites.map(site => ({ ...site, name: '东区', sections: site.sections.map(s => ({ ...s, name: '大礼堂' })) }))
  const enrolled = { ...data, revision: 3, roster: [...data.roster, { ...data.roster[0], uid: -101 }] }
  expect(staleSiteDraft(draft, enrolled)).toBe(false)
  const request = saveSites(draft, enrolled)
  expect(request.revision).toBe(1)
  expect(request.settingsKey).toBe('scope-one')
  expect(request.sites[0].sections[0].name).toBe('大礼堂')
  expect(siteChanges(request, enrolled)).toContain('考点名称 · 东校区 → 东区')
  expect(staleSiteDraft(draft, { ...enrolled, settingsKey: 'changed' })).toBe(true)
  expect(staleSiteDraft({ ...draft, admins: '7' }, enrolled)).toBe(true)
  draft.sites[0].sections[0].capacity++
  expect(staleSiteDraft(draft, enrolled)).toBe(true)
})

test('keeps local deadlines, invited teams and site recordings separate from the online roster', () => {
  const data = { ...scoped, allowTeam: true, scope: { ...scoped.scope, contest: true }, onlineUids: [41] }
  const draft = siteDraft(data)
  const deadline = '2027-05-20 14:45'
  const saved = saveSites({ ...draft, deadline, invitations: '-31，-32 -31',
    sites: draft.sites.map(site => ({ ...site, recording: 'accepted' })) }, data)
  expect(saved.invitedTeams?.join()).toBe('-31,-32')
  expect(saved.onlineUids?.join()).toBe('41')
  expect(saved.sites[0].recording).toBe('accepted')
  expect(siteDraft({ ...data, ...saved }).deadline).toBe(deadline)
  const limited = saveSites({ ...siteDraft(scoped), deadline, invitations: '-33' }, scoped)
  expect(limited.registrationDeadline).toBe(undefined)
  expect(limited.invitedTeams).toBe(undefined)
})

test('only the matching late signup can redeem a reserved final place', () => {
  const [site] = scoped.sites, section = { ...site.sections[0], capacity: 1 }
  const target = { ...site, sections: [section] }
  const team = { name: '邀请队', uid: -42, siteId: '', section: '' }
  const data: SiteData = { ...scoped, sites: [target], scope: { ...scoped.scope, contest: true }, roster: [team],
    reserved: [{ siteId: target.id, kind: 'onsite', count: 1 }],
    reservations: [{ uid: team.uid, name: team.name, siteId: target.id, kind: 'onsite', id: 'hold', expires: Date.now() + 60000 }] }
  expect(assignmentPlan(data, [team], target, section).uids[0]).toBe(-42)
  let blocked = 0
  for (const [candidate, destination] of [[{ ...team, uid: -43 }, target], [team, { ...target, id: 'other' }]] as const) {
    try { assignmentPlan(data, [candidate], destination, section) } catch { blocked++ }
  }
  expect(blocked).toBe(2)
})

test('local operators can change a section without promoting themselves or crossing sites', () => {
  const saved = saveSites({ ...siteDraft(scoped), admins: '4, 5', onlineUidText: '123', localAdmins: { main: '20' } }, scoped)
  if (saved.action !== 'save') throw Error('wrong settings request')
  expect(saved.admins).toBe(undefined)
  expect(saved.onlineGroups).toBe(undefined)
  expect(saved.onlineUids).toBe(undefined)
  expect(saved.sites[0].admins.join()).toBe('5')
  const site = scoped.sites[0]
  const first = site.sections[0], online = changeEntry(first, 'online')
  expect(online.policy).toBe('cc')
  expect(online.kind).toBe('online')
  expect(changeEntry({ ...online, rear: true }, 'agent').rear).toBe(undefined)
  expect(assignmentPlan(scoped, scoped.roster, site, first).uids[0]).toBe(-100)
  for (const attempt of [
    () => assignmentPlan(scoped, scoped.roster, site, online),
    () => assignmentPlan(scoped, scoped.roster, { ...site, id: 'other' }, first),
    () => saveSites({ ...siteDraft(scoped), revision: 0 }, scoped),
  ]) {
    let failed = false
    try { attempt() } catch { failed = true }
    expect(failed).toBe(true)
  }
  for (const page of ['lab', 'seats', 'sites', 'presence', 'replay', 'documents'] as const)
    expect(permittedPage(page, [], false, true)).toBe(true)
  for (const page of ['configuration', 'staff', 'recording', 'storage', 'divisions'] as const)
    expect(permittedPage(page, [], false, true)).toBe(false)
  expect(permittedPage('sites', ['labPair'])).toBe(false)
  for (const page of ['receipts', 'balloons', 'resolver', 'ceremony', 'jury', 'publication', 'reactions'] as const)
    expect(permittedPage(page, ['receipts', 'balloons', 'resolver', 'ceremony', 'jury', 'render'], true, false, 'strictioi')).toBe(false)
})

test('mixed entry preserves existing online accounts, reports differences and validates the deduplicated limit', () => {
  const data = { ...scoped, scope: { ...scoped.scope, contest: true }, onlineUids: [5, 7], onlineGroups: ['学生'] }
  const draft = siteDraft(data)
  expect(saveSites(draft, data).onlineUids?.join()).toBe('5,7')
  const saved = saveSites({ ...draft, onlineUidText: '2，3、5；3\t2\n  6' }, data)
  expect(saved.onlineUids?.join()).toBe('2,3,5,6')
  expect(saved.onlineGroups?.join()).toBe('学生')
  expect(siteChanges(saved, data)).toContain('线上 UID 名单 4 人 · 新增 3 人，移除 1 人')
  expect(saveSites({ ...draft, onlineUidText: '   ' }, data).onlineUids?.length).toBe(0)
  for (const text of ['1', '0', '-2', '2.5', '2e2', '3,UID', '9007199254740992']) {
    let failed = false
    try { saveSites({ ...draft, onlineUidText: text }, data) } catch { failed = true }
    expect(failed).toBe(true)
  }
  const full = Array.from({ length: 50000 }, (_, i) => i + 2).join(',')
  const result = parseOnlineUids(full + ',2')
  expect(result.error).toBe('')
  expect(result.uids.length).toBe(50000)
  expect(result.duplicates).toBe(1)
  expect(parseOnlineUids(full + ',50002').error.includes('50000')).toBe(true)
})

test('a template keeps entry policies and omits staff, and access changes appear in the confirmation', () => {
  const [result] = applyTemplate([], { id: 'room', name: '本校', sites: scoped.sites })
  expect(result.id).toBe('main')
  expect(result.admins.length).toBe(0)
  expect(result.sections[0].policy).toBe('web')
  const next = saveSites({ ...siteDraft(scoped), admins: '34', localAdmins: { main: '12' } },
    { ...scoped, scope: { ...scoped.scope, contest: true } })
  const message = siteChanges(next, scoped)
  expect(message).toContain('比赛管理员 · 新增 UID 34')
  expect(message).toContain('东校区管理员 · 移除 UID 5')
})

test('mixed announcements distinguish delivery channels and only Web teams can be reminded', () => {
  const channels = { web: 3, webConfirmed: 2, cc: 4, ccDelivered: 3, waiting: 2 }
  expect(deliveryTitle({ channels })).toBe('网页确认 2/3 · CC 送达 3/4 · 待分区 2 队')
  expect(webPending({ channels })).toBe(1)
  expect(webPending({ channels: { ...channels, webConfirmed: 3 } })).toBe(0)
  expect(webPending({ missing: [{}], delivered: 0 })).toBe(0)
})

test('emergency transfers require an entered team, available capacity and a matching unexpired preview', () => {
  const site = scoped.sites[0], first = site.sections[0]
  const current = { ...scoped.roster[0], section: first.code, entered: true }
  const data: SiteData = { ...scoped, roster: [current], scope: { contest: false, siteIds: ['main', 'west'] },
    sites: [
      { ...site, sections: [first, { ...first, code: 'B' }, { ...changeEntry(first, 'online'), code: 'C' }] },
      { ...site, id: 'west', sections: [{ ...first, capacity: 1 }] },
    ],
  }
  expect(transferTargets(data, current.uid).map(item => item.value).join()).toBe('main/B')
  expect(transferTargets({ ...data, roster: [{ ...current, entered: false }] }, current.uid).length).toBe(0)
  const full = { ...data, scope: { ...data.scope, contest: true } }
  expect(transferTargets(full, current.uid).map(item => item.value).join()).toBe('main/B,west/A')
  const waiting = { ...current, uid: -101, siteId: 'west', section: '', entered: false }
  expect(transferTargets({ ...full, roster: [current, waiting] }, current.uid).length).toBe(1)
  const request = { action: 'preview-transfer' as const, revision: 1, uid: current.uid, siteId: 'west', section: 'A' }
  const approved = { ...full, transfer: { uid: request.uid, siteId: 'west', section: 'A', from: '东校区', to: '西校区',
    version: 'a'.repeat(64), expires: 105, pending: 0, agents: 0, machines: 1, cameras: 0, backlog: 0 } }
  expect(matchesTransfer(approved, request, 104)).toBe(true)
  expect(matchesTransfer(approved, request, 105)).toBe(false)
  expect(matchesTransfer({ ...approved, transfer: { ...approved.transfer, version: 'bad' } }, request, 104)).toBe(false)
  for (const patch of [{ uid: -98 }, { revision: 2 }, { siteId: 'main' }, { section: 'B' }])
    expect(matchesTransfer(approved, { ...request, ...patch }, 104)).toBe(false)
  for (const reason of ['', '  ', '\u200b', '换区\n原因', 'x'.repeat(161)]) expect(validTransferReason(reason)).toBe(false)
  expect(validTransferReason('理'.repeat(160))).toBe(true)
  let blocked = false
  try { assignmentPlan(full, [current], full.sites[1], full.sites[1].sections[0]) } catch { blocked = true }
  expect(blocked).toBe(true)
})

test('site scoping preserves existing query parameters and unscoped contest operations', () => {
  expect(scopedPath('workstations/map?layout=m-main-1-2', 'main')).toBe('workstations/map?layout=m-main-1-2&siteId=main')
  expect(scopedPath('live/capture/data?view=watch&since=0', 'west')).toBe('live/capture/data?view=watch&since=0&siteId=west')
  expect(scopedPath('live/capture/data?view=settings', 'west')).toBe('live/capture/data?view=settings')
  expect(scopedPath('workstations/lab', '')).toBe('workstations/lab')
  expect(scopedPath('workstations/staff', 'west')).toBe('workstations/staff')
  expect(scopedBody('balloons', { operation: 'deliver', siteId: 'wrong' }, 'west').siteId).toBe('west')
  expect(scopedBody('workstations/lab', { action: 'sync' }, 'main').siteId).toBe('main')
  expect(scopedBody('control', { operation: 'features' }, 'west').siteId).toBe(undefined)
})

for (const width of [820, 1200]) {
  test('organizer edits sections, saves the whole draft and assigns Hydro teams at ' + width, async () => {
    const app = await open(fixture, { width, height: 720 })
    await app.waitFor('id:section-copy-0')
    await app.press('id:section-copy-0')
    await app.waitFor('id:section-name-2')
    await app.press('id:sites-access')
    await app.waitFor('id:site-admins')
    await app.press('id:sites-save')
    await app.waitFor('id:do-action')
    await app.press('id:do-action')
    await app.waitFor('id:sites-save', { state: 'gone' })
    await app.press('id:sites-settings')
    await app.waitFor('id:section-name-2')
    await app.press('id:site-next')
    await app.waitFor('id:roster-auto')
    expect(app.enabled('id:roster-auto')).toBe(true)
    await app.press('id:roster-auto')
    await app.press('id:do-action')
    await app.waitFor('id:roster-choose--23')
    expect(app.shows('id:roster-choose--25')).toBe(false)
    expect(app.enabled('id:roster-auto')).toBe(false)
  })
}

test('a site manager lands in local management and opens only the scoped lab', async () => {
  const app = await open(fixture, { width: 820, height: 700 })
  await app.waitFor('id:sites-access')
  await app.press('id:page-events')
  const other = 'id:event-' + 'b'.repeat(24)
  await app.waitFor(other)
  await app.press(other)
  await app.waitFor('id:site-lab')
  expect(app.shows('id:site-add')).toBe(false)
  expect(app.shows('id:site-team-enable')).toBe(false)
  expect(app.shows('id:online-uids-toggle')).toBe(false)
  expect(app.shows('id:sites-access')).toBe(false)
  expect(app.shows('id:sites-templates')).toBe(false)
  expect(app.shows('id:page-configuration')).toBe(false)
  await app.press('id:site-lab')
  await app.waitFor('id:lab-area-edit-A')
  expect(app.shows('id:lab-tab-remote')).toBe(false)
  expect(app.shows('id:lab-tab-devices')).toBe(false)
  expect(app.shows('id:lab-area-new')).toBe(false)
  await app.press('id:lab-tab-roster')
  await app.waitFor('id:lab-roster-sync')
  expect(app.shows('id:lab-roster-file')).toBe(false)
  expect(app.shows('id:lab-roster-manual')).toBe(false)
})

test('team registration has its own irreversible confirmation and does not activate sections', async () => {
  const app = await open(fixture, { width: 820, height: 720, storage: { 'site-test-scenario': 'unscoped' } })
  await app.waitFor('id:site-team-enable')
  expect(app.shows('id:online-uids-toggle')).toBe(false)
  await app.press('id:site-team-enable')
  await app.waitFor('id:cancel-action')
  expect(app.texts().some(text => text.includes('开启后无法关闭') && text.includes('不会启用分区参赛'))).toBe(true)
  await app.press('id:cancel-action')
  await app.press('id:site-team-enable')
  await app.press('id:do-action')
  await app.waitFor('团队报名已开启')
  expect(app.shows('id:site-team-enable')).toBe(false)
  expect(app.shows('id:sites-save')).toBe(true)
  expect(app.shows('id:site-lab')).toBe(false)
})

test('a manager can paste online accounts, keep a draft through tabs and explicitly clear the list', async () => {
  const app = await open(fixture, { width: 820, height: 760 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await app.waitFor('名单 2 人')
  expect(app.shows('id:online-uids')).toBe(false)
  await click('online-uids-toggle')
  await click('online-uids-clear')
  await app.type('id:online-uids', '512，513、512；514\n515')
  await app.waitFor('名单 4 人 · 已去重 1 项')
  await click('sites-access')
  await click('sites-settings')
  await app.waitFor('名单 4 人 · 已去重 1 项')
  await click('sites-save')
  await app.waitFor('id:do-action')
  expect(app.texts().some(text => text.includes('线上 UID 名单 4 人 · 新增 4 人，移除 2 人'))).toBe(true)
  await click('do-action')
  await app.waitFor('名单 4 人')
  await click('online-uids-toggle')
  await click('online-uids-clear')
  await app.press('text:线上名单 ×')
  await app.waitFor('线上用户组和 UID 名单均为空，只开放线下报名。')
  await click('sites-save')
  await app.waitFor('id:do-action')
  expect(app.texts().some(text => text.includes('清空线上 UID 名单') && text.includes('只开放线下报名'))).toBe(true)
  await click('cancel-action')
  await click('sites-reset')
  await click('do-action')
  await app.waitFor('名单 4 人')
})

test('a contest manager verifies a team, reserves a place and enrolls it in Hydro', async () => {
  const app = await open(fixture, { width: 820, height: 780, storage: { 'site-test-scenario': 'admission' } })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('sites-roster')
  await click('admission-toggle')
  await app.type('id:admission-uid', '-31')
  await click('admission-preview')
  await click('admission-reserve')
  const date = new Date(Date.now() + 3600000)
  await app.type('id:admission-until', new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' '))
  await app.type('id:admission-reason', '赛务核对')
  await click('admission-confirm')
  await click('do-action')
  await click('admission-use--31')
  await app.waitFor('id:admission-reason')
  expect(app.shows('id:admission-reserve')).toBe(false)
  await app.type('id:admission-reason', '赛务核对')
  await click('admission-confirm')
  await click('do-action')
  await app.waitFor('id:roster-choose--31')
  expect(app.shows('id:admission-cancel--31')).toBe(false)
})

test('manual assignment, switching physical sites and reusing a shared template', async () => {
  const app = await open(fixture, { width: 820, height: 760 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('sites-roster')
  await click('roster-choose--21')
  await click('assignment-section')
  await app.waitFor('text:B 区 · 东楼 301 · 线下 · Web + Agent · 0/4')
  await app.press('text:B 区 · 东楼 301 · 线下 · Web + Agent · 0/4')
  await click('assignment-apply')
  await app.waitUntil(() => app.texts().some(text => text.includes('东校区 · B 区 · 东楼 301 · 线下 · Web + Agent')))
  await click('do-action')
  await app.waitFor('id:roster-choose--23')
  await click('sites-settings')
  await click('site-lab')
  await app.waitFor('id:lab-tab-devices')
  await click('active-site')
  await app.waitFor('text:西校区')
  await app.press('text:西校区')
  await click('do-action')
  await app.waitFor('id:lab-area-edit-A')
  expect(app.shows('id:lab-tab-devices')).toBe(false)
  await click('local-sites')
  await click('page-copy')
  await click('copy-template')
  await click('template-select')
  await app.waitFor('text:校级比赛')
  await app.press('text:校级比赛')
  await app.waitFor('id:template-apply')
  expect(app.shows('id:template-remove')).toBe(false)
})

for (const key of ['c', 'd']) {
  test('IOI grade table and CSV follow Hydro for ' + (key === 'd' ? 'strictioi' : 'ioi'), async () => {
    const app = await open(fixture, { width: 820, height: 690 })
    await app.waitFor('id:sites-access')
    await app.press('id:page-events')
    const event = 'id:event-' + key.repeat(24)
    await app.waitFor(event)
    await app.press(event)
    await app.waitFor('id:points-board')
    expect(app.texts()).toContain('180 分')
    expect(app.shows('id:page-resolver')).toBe(false)
    expect(app.shows('id:page-ceremony')).toBe(false)
    await app.press('id:page-exports')
    await app.waitFor('id:points-csv')
    await app.press('id:points-csv')
    await app.waitFor('已保存到 ' + (key === 'd' ? 'strictioi' : 'ioi') + '.csv')
  })
}

async function emergency(scenario: string, local = false) {
  const app = await open(fixture, { width: 820, height: 760, storage: { 'site-test-scenario': scenario } })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  if (local) {
    await click('page-events')
    await click('event-' + 'b'.repeat(24))
  }
  await click('sites-roster')
  await click('roster-entered')
  const id = local ? '-29' : '-27'
  expect(app.shows('id:roster-choose-' + id)).toBe(false)
  await click('roster-emergency-' + id)
  await click('transfer-target')
  await app.waitFor('text:西校区 · B 区 · 西楼 505 · 线下 · Web')
  await app.press('text:西校区 · B 区 · 西楼 505 · 线下 · Web')
  expect(app.enabled('id:transfer-preview')).toBe(false)
  await app.type('id:transfer-reason', '机房停电')
  await click('transfer-preview')
  return { app, click }
}

test('editing transfer reason or destination invalidates the previous approval', async () => {
  const { app, click } = await emergency('edit')
  await app.waitFor('id:transfer-confirm')
  await app.type('id:transfer-reason', '设备损坏')
  await app.waitFor('id:transfer-confirm', { state: 'gone' })
  await click('transfer-preview')
  await app.waitFor('id:transfer-confirm')
  await click('transfer-target')
  await app.waitFor('text:西校区 · A 区 · 西楼 503 · 线下 · Web')
  await app.press('text:西校区 · A 区 · 西楼 503 · 线下 · Web')
  await app.waitFor('id:transfer-confirm', { state: 'gone' })
})

test('site admin sees blocked receipts, previews again and confirms a single local transfer', async () => {
  const { app, click } = await emergency('pending', true)
  await app.waitFor('仍有未决提交回执，暂不能调区。请先核对提交状态，再重新预览。')
  expect(app.shows('id:transfer-confirm')).toBe(false)
  expect(app.texts().some(text => text.includes('1 个机位仍有录像待上传'))).toBe(true)
  await click('transfer-preview')
  await click('transfer-confirm')
  await app.waitFor('id:do-action')
  expect(app.texts().some(text => text.includes('原参赛授权将失效') && text.includes('机房停电'))).toBe(true)
  await click('do-action')
  await app.waitFor('id:roster-choose--29')
  await app.waitFor('请核对迁移前的录像')
  expect(app.shows('id:roster-emergency--29')).toBe(false)
})

test('a 409 invalidates the cross-site preview and requires a new explicit confirmation', async () => {
  const { app, click } = await emergency('conflict')
  await click('transfer-confirm')
  await click('do-action')
  await app.waitUntil(() => app.texts().some(text => text.includes('机位状态已经变化') && text.includes('重新预览')))
  expect(app.shows('id:transfer-confirm')).toBe(false)
  await click('transfer-preview')
  await click('transfer-confirm')
  await click('do-action')
  await app.waitFor('id:roster-choose--27')
})

test('a transfer preview expiring while its confirmation is open also dismisses the dialog', async () => {
  const { app, click } = await emergency('expires')
  await click('transfer-confirm')
  await app.waitFor('id:do-action')
  await app.waitFor('预览已过期，请重新预览。')
  expect(app.shows('id:do-action')).toBe(false)
  expect(app.shows('id:transfer-confirm')).toBe(false)
})

test('an unassigned team and a temporary duplicate never lock a draft code', async () => {
  const app = await open(fixture, { width: 820, height: 760 })
  await app.waitFor('id:section-code-1')
  expect(app.shows('id:section-code-0')).toBe(false)
  await app.clear('id:section-code-1')
  await app.type('id:section-code-1', 'A')
  await app.press('id:sites-save')
  await app.waitUntil(() => app.texts().some(text => text.includes('分区编号需为不重复')))
  expect(app.shows('id:section-code-0')).toBe(false)
  await app.clear('id:section-code-1')
  await app.type('id:section-code-1', 'C')
  await app.press('id:sites-save')
  await app.waitFor('id:do-action')
  await app.press('id:do-action')
  await app.waitFor('id:sites-save', { state: 'gone' })
  expect(app.shows('id:section-code-0')).toBe(false)
  expect(app.shows('id:section-code-1')).toBe(true)
})

test('locked legacy contests explain why editing and templates are unavailable', async () => {
  const app = await open(fixture, { width: 820, height: 720, storage: { 'site-test-scenario': 'locked' } })
  await app.waitFor('id:site-team-enable')
  expect(app.texts().some(text => text.includes('无法编辑考点与分区或套用模板'))).toBe(true)
  for (const id of ['sites-save', 'site-name', 'section-add', 'sites-access', 'sites-templates', 'template-apply'])
    expect(app.shows('id:' + id)).toBe(false)
})

test('revoking the final grant clears the contest and confirms the successful save', async () => {
  const app = await open(fixture, { width: 820, height: 720, storage: { 'site-test-scenario': 'revoke' } })
  await app.waitFor('id:sites-access')
  await app.press('id:sites-access')
  await app.waitFor('id:contest-admins')
  await app.clear('id:contest-admins')
  await app.press('id:sites-save')
  await app.waitFor('id:do-action')
  await app.press('id:do-action')
  await app.waitFor('已保存考点与分区，你已无本场管理权限。')
  await app.waitFor('id:event-' + 'b'.repeat(24))
  expect(app.shows('id:event-' + 'a'.repeat(24))).toBe(false)
  expect(app.shows('id:contest-admins')).toBe(false)
  expect(app.shows('id:page-configuration')).toBe(false)
  expect(app.texts().some(text => text.includes('校园邀请赛'))).toBe(false)
})


test('physical templates deduct unavailable desks without changing source data or increasing a lower quota', () => {
  const site = scoped.sites[0]
  const desks = { start: 1, count: 10, disabled: [3, 5], reserved: [9] }
  const section = { ...changeEntry(site.sections[0], 'agent'), desks }
  const source = { ...site, sections: [section, { ...section, code: 'B', capacity: 2 }] }
  const [copy] = applyTemplate([], { id: 'layout', name: '机房', sites: [source] })
  expect(copy.sections[0].capacity).toBe(7)
  expect(copy.sections[1].capacity).toBe(2)
  expect(siteCapacity(source)).toBe(9)
  expect(section.capacity).toBe(40)
  const empty = { ...site, sections: [{ ...section, capacity: 0 }] }
  expect(saveSites({ ...siteDraft(scoped), sites: [empty] }, { ...scoped, roster: [] }).sites[0].sections[0].capacity).toBe(0)
  expect(siteCapacity(empty)).toBe(0)
  expect(nextSection(copy.sections).policy).toBe('agent')
  expect(nextSection([changeEntry(section, 'online')]).kind).toBe('online')
  let error = ''
  try { saveSites({ ...siteDraft(scoped), sites: [source] }, scoped) } catch (e) { error = (e as Error).message }
  expect(error.includes('7 个普通机位')).toBe(true)
})

test('CC defaults, site overrides and locks respect scope, field inheritance and explicit clearing', () => {
  const base = scoped.sites[0]
  const site = { ...base, cc: { warmup: 88 }, sections: [changeEntry(base.sections[0], 'cc')] }
  const data = { ...scoped, sites: [site], ccDefaults: { retention: '七天', warmup: 11 },
    roster: [{ ...scoped.roster[0], section: 'A', entered: true }] }
  const draft = siteDraft(data)
  expect(saveSites({ ...draft, ccDefaults: {} }, data).ccDefaults).toBe(undefined)
  const full = { ...data, scope: { ...data.scope, contest: true } }
  expect(saveSites({ ...draft, ccDefaults: { retention: '七天', warmup: 123 } }, full).ccDefaults?.warmup).toBe(123)
  const cleared = saveSites({ ...draft, ccDefaults: {}, sites: [{ ...site, cc: {}, printEnabled: false }] },
    { ...full, roster: [] })
  expect(cleared.ccDefaults?.warmup).toBe(undefined)
  expect(cleared.sites[0].cc?.warmup).toBe(undefined)
  expect(cleared.sites[0].printEnabled).toBe(false)
  for (const change of [
    { ccDefaults: {} }, { ccDefaults: { warmup: 0 } }, { ccDefaults: { retention: '一'.repeat(161) } },
    { sites: [{ ...site, cc: {} }] }, { sites: [base] },
    { sites: [{ ...site, sections: [...site.sections, { ...base.sections[0], code: 'B' }] }] },
  ]) {
    let blocked = false
    try { saveSites({ ...draft, ...change }, full) } catch { blocked = true }
    expect(blocked).toBe(true)
  }
})

test('mixed legacy rooms require a deliberate choice preserving the entered team', async () => {
  const app = await open(fixture, { width: 820, height: 720, storage: { 'site-test-scenario': 'mixed' } })
  await app.waitFor('id:site-entry')
  expect(app.texts().some(t => t.includes('旧配置中各分区') && t.includes('B 区 线下 · CC'))).toBe(true)
  await app.press('id:site-entry')
  await app.waitFor('text:线下 · Web + Agent')
  await app.press('text:线下 · Web + Agent')
  await app.waitFor('id:sites-save')
  expect(app.enabled('id:site-entry')).toBe(false)
  await app.press('id:sites-save')
  await app.waitFor('id:do-action')
  expect(app.texts().some(t => t.includes('B 区 · 线下 · CC → 线下 · Web + Agent'))).toBe(true)
  await app.press('id:do-action')
  await app.waitFor('id:sites-save', { state: 'gone' })
  expect(app.texts().some(t => t.includes('旧配置中各分区'))).toBe(false)
})

test('new site selects its own CC entry, adds a matching room and keeps printing configurable', async () => {
  const app = await open(fixture, { width: 820, height: 720 })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  await click('site-add')
  // The same picker exists on the previous site. Wait for the new site
  // and its native popover before selecting the entry policy.
  await app.waitFor('text:考点 4')
  await click('site-entry')
  await app.waitFor('text:线下 · CC')
  await app.press('text:线下 · CC')
  await click('section-add')
  await app.waitFor('id:section-rear-1')
  await click('site-print')
  await app.waitFor('本考点打印已关闭')
  expect(app.enabled('id:site-print')).toBe(true)
  await app.type('id:contest-cc-warmup', '32')
  await app.type('id:site-cc-retention', '七天')
  await click('sites-save')
  await app.waitFor('id:do-action')
  expect(app.texts().some(t => t.includes('关闭打印') && t.includes('全场 CC 默认设置'))).toBe(true)
  await click('do-action')
  await app.waitFor('id:sites-save', { state: 'gone' })
  await app.waitFor('本考点打印已关闭')
  await click('site-pick-main')
  expect(app.shows('id:site-cc-warmup')).toBe(false)
  await click('site-pick-remote')
  expect(app.shows('id:site-print')).toBe(false)
})

test('profile access is opt-in and scoped to one roster row until closed, filtered or denied', async () => {
  const app = await open(fixture, { width: 820, height: 720, storage: { 'site-test-scenario': 'profiles' } })
  const click = async (id: string) => { await app.waitFor('id:' + id); await app.press('id:' + id) }
  const has = (text: string) => app.texts().some(line => line.includes(text))
  await click('sites-roster')
  await click('roster-all')
  await click('roster-profile--21')
  await app.waitUntil(() => has('学号样例-21'))
  expect(has('性别 男')).toBe(true)
  expect(has('学校 未填写')).toBe(true)
  await click('roster-profile--23')
  await app.waitUntil(() => has('学号样例-23'))
  expect(has('学号样例-21')).toBe(false)
  await click('roster-entered')
  expect(has('学号样例')).toBe(false)
  await click('roster-profile--27')
  await app.waitUntil(() => has('学号样例-27'))
  await click('roster-profile--27')
  expect(has('学号样例')).toBe(false)
  await click('roster-profile--29')
  await app.waitFor('id:roster-profile--27', { state: 'gone' })
  expect(has('学号样例')).toBe(false)
})
