import { mount, Scroll, Text, View } from 'nsh'
import { Btn, row } from './kit'
import { LabRoster } from './lab-roster'
import { emptyFields } from './lab-roster-model'
import { createStore } from './model'
import { Confirm } from './pages'

const fixtureArea = { code: 'A', name: '实验室', count: 10, start: 1, reserved: [], disabled: [] }
const fixtureRows = [
  { ...emptyFields, name: '云帆', school: '海滨大学', username: 'teama', row: 2, sheet: '队伍' },
  { ...emptyFields, name: '星河', username: 'missing', row: 3, sheet: '队伍' },
  { ...emptyFields, name: '观海', username: 'newteam', account: '新建并报名', row: 4, sheet: '队伍' },
]
function LabRosterTestApp() {
  const transport = async (command: string, input: string): Promise<string> => {
    const { body } = JSON.parse(input)
    if (command === 'desk.labTemplate') return JSON.stringify({ data: { path: '/fixtures/roster.xlsx' } })
    if (command === 'desk.labImport' && body.text) return JSON.stringify({ data: {
      teams: [], areas: [], issues: [{ row: 1, sheet: '', severity: 'error', code: 'unmapped', message: '未匹配' }],
      sourceToken: 'local-only', sheets: [{ kind: 'team', sheet: '', fields: ['', '', ''],
        headers: [{ label: '校级名称' }, { label: '报名登录名' }, { label: '密码', blocked: true }] }],
    } })
    if (command === 'desk.labRemap') {
      if (body.token !== 'local-only' || !body.text || body.mapping[0].fields.join('/') !== 'name/username/')
        return JSON.stringify({ error: '未使用本次读取的表头设置' })
      return JSON.stringify({ data: { teams: [fixtureRows[0]], areas: [], issues: [] } })
    }
    if (command === 'desk.labImport') return JSON.stringify({ data: { areas: [ { ...fixtureArea, row: 2, sheet: '区域' } ], teams: fixtureRows, issues: [] } })
    const base = s.d.data()
    if (command !== 'desk.api' || body?.revision !== base.revision) return JSON.stringify({ error: '版本或命令不符' })
    const school = '海滨大学', catalogId = 'school1', assetUrl = '/school.png'
    if (body.action === 'logo-search' && body.query === school)
      return JSON.stringify({ data: { rows: [{ id: catalogId, url: assetUrl, names: [school] }], page: 1, pages: 1 } })
    if (body.action === 'logo' && body.school === school && body.draft === true && body.catalogId === catalogId)
      return JSON.stringify({ data: { assetUrl, url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } })
    if (body.action === 'logo-set' && body.school === school &&
      (body.reset === true || (body.catalogId === catalogId && body.assetUrl === assetUrl))) {
      s.d.data.set({ ...base, revision: base.revision + 1, logos: { [school]: { status: 'matched', custom: !body.reset } } })
      return JSON.stringify({ data: {} })
    }
    if (body.action === 'areas') {
      s.d.data.set({ ...base, revision: base.revision + 1, draft: { ...base.draft, areas: body.areas } })
      return JSON.stringify({ data: {} })
    }
    if (body.action === 'roster-preview' || body.action === 'roster-apply') {
      if (body.teams.some((v: { username: string }) => v.username === 'newteam')) return JSON.stringify({ error: '无建号权限' })
      const rows = body.teams.map((v: { line: number; username: string }) => ({
        line: v.line, row: v, action: v.username === 'missing' ? 'conflict' : 'associate',
        message: v.username === 'missing' ? '账号不存在' : undefined,
        status: v.username === 'missing' ? 'conflict' : 'applied',
      }))
      if (body.action === 'roster-preview') return JSON.stringify({ data: { revision: 'preview-token', rows } })
      if (body.previewRevision !== 'preview-token') return JSON.stringify({ error: '缺少预览版本' })
      s.d.data.set({ ...base, revision: base.revision + 1, draft: { ...base.draft, teams: [
        { ...fixtureRows[0], id: '7', uid: 7 },
      ] }, logos: { '海滨大学': { status: 'matched' } } })
      return JSON.stringify({ data: { rows, teams: s.d.data().draft.teams } })
    }
    if (body.action === 'team' || body.action === 'remove-team') {
      if (body.teamId !== '7') return JSON.stringify({ error: '队伍不符' })
      const teams = body.action === 'team' ? base.draft.teams.map((team: { id: string }) => ({ ...team, name: body.name, school: body.school, english: body.english })) : []
      s.d.data.set({ ...base, revision: base.revision + 1, draft: { ...base.draft, teams } })
      return JSON.stringify({ data: {} })
    }
    return JSON.stringify({ error: '未知写入' })
  }
  const s = createStore(async () => '{}', undefined, transport)
  const d = s.d
  d.contest.set({ id: 'a'.repeat(24), title: '校内赛', beginAt: '', endAt: '', count: 0 })
  d.data.set({ revision: 1, draft: { areas: [], teams: [] }, permissions: { manage: true, create: false } })
  return (
    <View style={{ flex: 1 }}>
      <View style={row}>
        <Btn id="revoke-roster-write" label="模拟撤权" press={() => d.data.set({ ...d.data(), permissions: { manage: false, create: false } })} />
        <Text testID="roster-test-team-count">{String(d.data().draft.teams.length)}</Text>
      </View>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
        <LabRoster s={s} />
      </Scroll>
      <If when={!!d.decision()}><Confirm s={s} /></If>
    </View>
  )
}

mount(LabRosterTestApp)
