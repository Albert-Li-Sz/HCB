import { mount, Scroll, signal, Storage, Text, View } from 'nsh'
import { Lab } from './lab'
import type { LabData, LabDraft, LabLegacyLabel, LabTeam } from './lab-model'
import { blank, createStore } from './model'
import { Confirm } from './pages'
import type { RecordData } from './workspace'

const contest = {
  id: 'a'.repeat(24), title: '机房练习赛', count: 2,
  manager: true, beginAt: '', endAt: '',
}
const prefix = '/contest/' + contest.id + '/'
const csvPath = '/fixtures/seat-plan.csv'
const reply = (data: RecordData) => JSON.stringify({ data })
const reject = (error: string) => JSON.stringify({ error, code: 400 })
const teams: LabTeam[] = [
  {
    id: '1', uid: 11, team: 11, username: 'team01', name: '星河',
    english: 'Galaxy', school: '南京大学', area: 'A', seat: 'A-01', fixed: false,
  },
  {
    id: '2', uid: 12, team: 12, username: 'team02', name: '晨光',
    english: 'Sunrise', school: '海滨大学', area: 'A', seat: 'A-02', fixed: false,
  },
]
const previousLabels: LabLegacyLabel[] = [
  { seat: 'A01', room: '旧东楼', zone: 'A' },
  { seat: 'A-01', room: '旧西楼', zone: 'B' },
  { seat: '机位 3', room: '旧西楼', zone: '' },
]

function LabSeatsTestApp() {
  let authenticated = false, scope = '', serviceRevision = 2, draw = 0
  let undo: LabDraft | null = null
  let previous: LabLegacyLabel[] = []
  let model: LabData = {
    revision: 1, enabled: false, mode: 'web', previousSeats: 0, canUndo: false, published: null,
    permissions: { manage: true, pair: true, release: true, terminal: false, command: false, distribute: false, collect: false },
    draft: { areas: [{ code: 'A', name: '东楼', start: 1, count: 3, reserved: [], disabled: [] }], teams },
    devices: [],
  }
  const write = signal('')
  const replaceDraft = (draft: LabDraft) => {
    undo = model.draft
    model = { ...model, revision: model.revision + 1, canUndo: true, draft }
  }

  const transport = async (command: string, input: string) => {
    const { path, body } = JSON.parse(input)
    if (command === 'desk.poll') {
      authenticated = true
      return reply({ active: true, user: '技术组', expires: Date.now() + 60_000 })
    }
    if (!authenticated) return reject('请先完成 Desktop 授权')
    if (command === 'desk.labScope') {
      if (path && path !== contest.id) return reject('机房管理范围无效')
      scope = path
      return reply({})
    }
    if (command === 'desk.labExportCsv' || command === 'desk.labExportLabels') {
      if (path !== scope || scope !== contest.id) return reject('导出比赛不符')
      // The selected table must be snapshotted without account identifiers.
      const fields = ['area', 'seat', 'name', 'english', 'school']
      const rows = body.rows
      if (rows.length !== 2 || rows.some((row: RecordData) => Object.keys(row).length !== fields.length
          || fields.some(key => typeof row[key] !== 'string'))) return reject('导出列不符')
      write.set(rows.map((row: RecordData) => row.seat + ' ' + row.name).join(' · '))
      if (command === 'desk.labExportLabels') {
        if (!model.published || body.version !== model.publishedVersion || body.title !== contest.title) return reject('桌签版本不符')
        return reply({ path: '/fixtures/labels.html' })
      }
      return reply({ path: csvPath })
    }
    if (command !== 'desk.api') return reject('未知 Desktop 接口')
    if (path === '/hcb-desktop/contests?page=1') return reply({ contests: [contest] })
    if (path === prefix + 'control/data?view=profile' || path === prefix + 'control/data') {
      return reply({ contest, manager: true, services: { current: { revision: serviceRevision, features: { presence: model.enabled } } } })
    }
    if (path === prefix + 'control/checks') return reply({})
    if (path === prefix + 'overview/data') return reply({})
    if (path === prefix + 'control' && body?.operation === 'enable_feature') {
      const request = JSON.parse(body.payload)
      if (request.feature !== 'presence' || request.revision !== serviceRevision || model.enabled)
        return reject('机位服务的配置版本不符')
      serviceRevision++
      model = { ...model, enabled: true }
      write.set('已开启机位服务')
      return reply({})
    }
    if (path !== prefix + 'workstations/lab' || scope !== contest.id) return reject('机房请求范围不符')
    if (!body) return reply({ ...model, logos: { 南京大学: { status: 'matched' }, 海滨大学: { status: 'missing' } } })
    if (body.revision !== model.revision) return reject('草稿版本已变化')
    let operation: string = body.action
    switch (body.action) {
      case 'areas': {
        const area = body.areas.find((item: { code: string }) => item.code === 'B')
        if (area?.name !== '西楼' || area?.count !== 3 || area?.reserved.join(',') !== 'B-02')
          return reject('未保留区域和备用座位')
        replaceDraft({ ...model.draft, areas: body.areas })
        break
      }
      case 'manual':
        if (body.teamId !== '1' || body.seat !== 'A-02' || body.swapWith !== '2' || body.fixed !== true)
          return reject('未确认目标队伍或手排未固定')
        replaceDraft({ ...model.draft, teams: model.draft.teams.map(team => team.id === '1'
          ? { ...team, seat: 'A-02', fixed: true } : { ...team, seat: 'A-01' }) })
        break
      case 'random-area':
        if (body.areas?.join(',') !== 'A' || body.onlyUnseated !== false || body.releaseFixed !== false)
          return reject('区内随机选项不符')
        draw++
        replaceDraft({ ...model.draft, teams: model.draft.teams.map(team => team.id === '1'
          ? { ...team, seat: 'A-03' } : team) })
        break
      case 'random-all':
        if ('areas' in body || body.onlyUnseated !== false || body.releaseFixed !== true)
          return reject('全场随机选项不符')
        draw++
        replaceDraft({ ...model.draft, teams: model.draft.teams.map(team => team.id === '1'
          ? { ...team, seat: 'A-01' } : team) })
        break
      case 'undo':
        if (!undo) return reject('没有可撤销的草稿')
        model = { ...model, draft: undo, revision: model.revision + 1, canUndo: false }
        undo = null
        break
      case 'publish': {
        if (!model.enabled || model.mode !== 'web') return reject('当前场景不允许发布')
        const migration = !model.published && !!model.previousSeats
        if (migration ? body.confirmLegacy !== true : 'confirmLegacy' in body) return reject('迁移确认不符')
        if (migration) {
          previous = model.legacyLabels ?? []
          operation += ' legacy'
        }
        model = { ...model, revision: model.revision + 1, publishedVersion: model.revision,
          published: model.draft, previousSeats: 0, legacyLabels: [] }
        break
      }
      case 'unpublish':
        model = { ...model, revision: model.revision + 1, published: null, previousSeats: previous.length, legacyLabels: previous }
        break
      default:
        return reject('未知机房操作')
    }
    write.set(operation + ' · 抽签 ' + draw)
    return reply({})
  }

  const s = createStore(async () => JSON.stringify({ View: blank() }), undefined, transport)
  const d = s.d
  async function boot() {
    const scenario = await Storage.getItem('lab-test-scenario')
    if (scenario === 'cc') model = { ...model, mode: 'cc' }
    if (scenario === 'pair' || scenario === 'remote') model = { ...model, enabled: true,
      permissions: { ...model.permissions, manage: false, pair: scenario === 'pair', release: false, terminal: scenario === 'remote' } }
    if (scenario === 'legacy' || scenario === 'incomplete-legacy') {
      model = { ...model, enabled: true, previousSeats: previousLabels.length,
        legacyLabels: scenario === 'legacy' ? previousLabels : previousLabels.slice(0, 1) }
    }
    d.base.set('https://example.invalid')
    d.code.set('00123456')
    d.expires.set(Date.now() + 60_000)
    await d.checkAuth()
    d.select(contest)
    s.go('lab')
  }
  void boot()

  return (
    <View style={{ flex: 1 }}>
      <Text testID="lab-seats-test-write">{write()}</Text>
      <Text>{d.error()}</Text>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12 }}>
        <Lab s={s} />
      </Scroll>
      <If when={!!d.decision()}><Confirm s={s} /></If>
    </View>
  )
}

mount(LabSeatsTestApp)
