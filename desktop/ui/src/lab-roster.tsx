import { cleanup, computed, signal, View } from 'nsh'
import { Input } from 'nsh/base'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Line, Note, Table, type Props } from './parts'
import { LabEmblem } from './lab-emblem'
import { LabColumns, sourceHint, type Mapping, type RosterSource } from './lab-columns'
import {
  actions, duplicateTeamIssues, emptyFields, lineLabel, makeImport, maxPreviewRows, rosterPath,
  seatIssue, setupArea, sourceId, wantsCreate, type AppliedRow, type Area, type ImportedArea,
  type ImportedTeam, type Logo, type Preview, type PreviewRow, type RosterFields, type Source, type Team,
} from './lab-roster-model'

const wrap = { ...row, flexWrap: 'wrap' } as const
const form = { gap: 12, padding: 14 }
const accountModes = [['existing', '关联已有账号'], ['create', '新建并报名']] as const
const ranks = [['', '沿用报名资格'], ['official', '正式'], ['unofficial', '打星']] as const
const rankLabel = (value: string) => ranks.find(rank => rank[0] === value)?.[1] || value
const seatRange = ({ code, start, count }: Area) => `${code}-${String(start).padStart(2, '0')} 至 ${code}-${String(start + count - 1).padStart(2, '0')}`
const identityFields = [['name', '中文队名'], ['english', '英文队名'], ['school', '学校'], ['coach', '教练（可选）']] as const
const inputFields = [['username', '参赛账号'], ['area', '区域编号（可选）'], ['seat', '完整座位号（可选）']] as const
const statusLabels: Record<AppliedRow['status'], string> = { applied: '已完成', failed: '处理失败', conflict: '待修正' }
const matchingRows = (rows: PreviewRow[], teams: ImportedTeam[]) => rows.length === teams.length &&
  rows.every((item, index) => item && item.line === teams[index].row && Object.hasOwn(actions, item.action))

type Applied = Omit<AppliedRow, 'row'> & Source & { id: string; name: string }

type Edit = {
  fields: RosterFields
  members: string
  profile?: { id: string; revision: number }
  imported?: ImportedTeam
}
const editFor = (fields: RosterFields, extra?: Pick<Edit, 'profile' | 'imported'>): Edit => ({
  fields, members: fields.members.join('、'), ...extra,
})

function RosterForm(p: { edit: Edit; locked: boolean; create: boolean; set: (edit: Edit) => void }) {
  function field(key: keyof Omit<RosterFields, 'members'>, value: string) {
    if (p.locked) return
    p.set({ ...p.edit, fields: { ...p.edit.fields, [key]: value } })
  }
  const account = () => p.edit.fields.account === '新建并报名' ? 'create' : p.edit.fields.account === '关联已有' ? 'existing' : p.edit.fields.account || 'existing'
  const rank = () => p.edit.fields.rank === '正式' ? 'official' : p.edit.fields.rank === '打星' ? 'unofficial' : p.edit.fields.rank
  return (
    <View style={{ gap: 10 }}>
      <Each of={p.edit.profile ? identityFields : [...identityFields, ...inputFields]} key={(v) => v[0]}>
        {(item) => (
          <View style={{ gap: 4 }}>
            <Small>{item()[1]}</Small>
            <Field id={'lab-roster-field-' + item()[0]} hint={item()[1]} value={p.edit.fields[item()[0]]} set={(value) => field(item()[0], value)} />
          </View>
        )}
      </Each>
      <View style={{ gap: 4 }}>
        <Small>队员（用顿号分隔）</Small>
        <Field id="lab-roster-members" hint="队员（用顿号分隔）" value={p.edit.members}
          set={(members) => { if (!p.locked) p.set({ ...p.edit, members }) }} />
      </View>
      <If when={!p.edit.profile}>
        <View style={wrap}>
          <Each of={accountModes} key={(mode) => mode[0]}>
            {(mode) => <Btn id={'lab-roster-account-' + mode()[0]} label={mode()[1]} primary={account() === mode()[0]}
              disabled={p.locked || (mode()[0] === 'create' && !p.create)} press={() => field('account', mode()[0])} />}
          </Each>
        </View>
        <View style={wrap}>
          <Each of={ranks} key={(mode) => mode[0]}>
            {(mode) => <Btn id={'lab-roster-rank-' + (mode()[0] || 'keep')} label={mode()[1]} primary={rank() === mode()[0]}
              disabled={p.locked} press={() => field('rank', mode()[0])} />}
          </Each>
        </View>
      </If>
    </View>
  )
}

export function LabRoster(p: Props) {
  const d = p.s.d
  const data = d.data
  const canManage = () => data().permissions?.manage === true
  const canImport = () => data().canImport !== false
  const canCreate = () => canManage() && data().permissions?.create === true
  const locked = () => !canManage() || d.busy()
  const areas = () => (data().draft?.areas || []) as Area[]
  const teams = () => (data().draft?.teams || []) as Team[]
  const ready = () => areas().length > 0
  const revision = () => data().revision as number
  const importMode = signal<'paste' | 'review' | ''>('')
  const savedTemplate = signal('')
  const clipboard = signal('')
  const fromParser = signal(makeImport({}))
  const sourceFile = signal<RosterSource | null>(null)
  const mappingOpen = signal(false)
  const pending = signal<ImportedTeam[]>([])
  const preview = signal<Preview | null>(null)
  const batchIndex = signal(1)
  const results = signal<Applied[]>([])
  const edit = signal<Edit | null>(null)
  const logoOnly = signal(false)
  const emblem = signal('')
  const logo = (school: string): Logo | undefined => school && Object.hasOwn(data().logos || {}, school) ? data().logos[school] : undefined
  function logoLabel(school: string) {
    if (!school) return '未填写学校'
    const item = logo(school)
    if (item?.custom) return '本场指定校徽'
    if (item?.status === 'matched') return '校徽已匹配'
    return item?.status === 'missing' ? '校徽缺失' : '校徽待核对'
  }
  const unsaved = () => mappingOpen() || !!emblem() || !!edit() || !!clipboard().trim() || !!pending().length || areaRows().some(v => !v.saved)
  function showMapping(open: boolean) {
    mappingOpen.set(open)
    syncDirty()
  }
  function chooseSchool(school: string) {
    emblem.set(school)
    syncDirty()
  }
  cleanup(() => d.unsaved.set(false))

  const areaRows = computed(() => {
    const parsed = fromParser()
    const counts = new Map<string, number>()
    const existing = new Map(areas().map(area => [area.code, setupArea(area)]))
    for (const item of parsed.areas) counts.set(item.code, (counts.get(item.code) || 0) + 1)
    let seats = areas().reduce((sum, area) => sum + area.count, 0)
    return parsed.areas.map((area, index) => {
      const previous = existing.get(area.code)
      const diagnostics = rowIssues(area)
      const errors = [...headerErrors(area), ...diagnostics.filter(v => v.severity === 'error').map(v => v.message)]
      const warnings = diagnostics.filter(v => v.severity !== 'error').map(v => v.message)
      if ((counts.get(area.code) || 0) > 1 && !errors.length) errors.push('导入表中的区域编号重复')
      const saved = !!previous && JSON.stringify(previous) === JSON.stringify(setupArea(area)) && !errors.length
      if (previous && !saved && !errors.length) errors.push('本场已有同编号区域，导入资料与当前设置不同')
      if (!previous && !errors.length) {
        if (seats + area.count > 5000) errors.push('添加后将超过本场 5000 个座位的上限')
        else seats += area.count
      }
      return { id: `area-${index}`, area, errors, warnings, saved, add: !previous && !errors.length }
    })
  })
  const areaAdditions = computed(() => areaRows().filter(v => v.add))
  const duplicates = computed(() => duplicateTeamIssues(pending()))
  const areaIndex = computed(() => new Map(areas().map(area => [area.code, area])))
  const teamRows = computed(() => pending().map((team) => {
    const diagnostics = team.corrected ? [] : rowIssues(team)
    const errors = [...headerErrors(team), ...diagnostics.filter(v => v.severity === 'error').map(v => v.message), ...(duplicates().get(team.id) || [])]
    const seating = seatIssue(team.fields, areaIndex())
    if (seating && !errors.includes(seating)) errors.push(seating)
    if (wantsCreate(team) && !canCreate()) errors.push('新建比赛账号需要站点建号权限')
    return { ...team, errors, warnings: diagnostics.filter(v => v.severity !== 'error').map(v => v.message) }
  }))
  const eligible = computed(() => teamRows().filter(item => !item.errors.length))
  const batches = () => Math.max(1, Math.ceil(eligible().length / maxPreviewRows))
  const batch = () => Math.min(batchIndex(), batches())
  const matchingPreview = () => preview()?.revision === revision()
  const previewRows = computed(() => {
    const snapshot = preview()
    return snapshot?.rows.map((item, index) => ({ ...snapshot.teams[index], action: item.action, message: item.message })) || []
  })
  const previewById = computed(() => new Map(previewRows().map(v => [v.id, v])))
  const previewCounts = computed(() => {
    const counts = { associate: 0, register: 0, create: 0, conflict: teamRows().length - eligible().length }
    for (const item of previewRows()) counts[item.action]++
    return counts
  })
  const canApply = () => matchingPreview() && previewRows().some(item => item.action !== 'conflict') &&
    (canCreate() || previewRows().every(item => item.action === 'conflict' || !wantsCreate(item)))
  const logoCount = computed(() => teams().filter(team => logo(team.school)?.status !== 'matched').length)
  const listedTeams = computed(() => teams().filter(team => !logoOnly() || logo(team.school)?.status !== 'matched'))

  function rowIssues(source: Source) {
    return fromParser().rowIssues.get(sourceId(source)) || []
  }
  function headerErrors(source: Source) {
    return fromParser().headerIssues.filter(v => v.severity === 'error' && (v.code === 'issue_limit' || v.sheet === source.sheet)).map(v => v.message)
  }
  function syncDirty() {
    d.unsaved.set(unsaved())
  }
  function clearImport() {
    importMode.set('')
    sourceFile.set(null)
    mappingOpen.set(false)
    clipboard.set('')
    fromParser.set(makeImport({}))
    pending.set([])
    batchIndex.set(1)
    preview.set(null)
    results.set([])
    syncDirty()
  }
  function cancel() {
    if (d.busy()) return
    if (unsaved()) d.question('退出名单导入', '将清除本页尚未提交的导入资料。', clearImport)
    else clearImport()
  }
  async function saveTemplate() {
    if (locked()) return
    const path = d.owner()
    savedTemplate.set('')
    await d.perform(async () => {
      const result = await d.rpc('labTemplate', { path, body: {} })
      if (!result.canceled && result.path && path === d.owner()) savedTemplate.set(result.path)
    }, '', false)
  }
  async function parse(text?: string, mapping?: Mapping[]) {
    if (locked()) return
    const contest = d.owner()
    await d.perform(async () => {
      const body = mapping ? { token: sourceFile()?.token, text, mapping } : { text }
      const result = await d.rpc(mapping ? 'labRemap' : 'labImport', { path: contest, body })
      if (result.canceled || contest !== d.owner()) return
      const parsed = makeImport(result)
      if (!parsed.areas.length && !parsed.teams.length && !parsed.issues.length) throw Error('表格中没有区域或队伍。')
      const file = result.sourceToken && result.sheets?.length ? { token: result.sourceToken, sheets: result.sheets, text } : null
      mappingOpen.set(false)
      sourceFile.set(file)
      fromParser.set(parsed)
      pending.set(parsed.teams)
      batchIndex.set(1)
      preview.set(null)
      results.set([])
      clipboard.set('')
      importMode.set('review')
      if (file && parsed.headerIssues.some(item => item.code === 'unmapped')) mappingOpen.set(true)
      syncDirty()
    }, '', false)
  }
  async function saveAreas() {
    if (locked() || !areaAdditions().length) return
    const next = [...areas().map(setupArea), ...areaAdditions().map(v => setupArea(v.area))]
    if (await d.act(rosterPath, { action: 'areas', revision: revision(), areas: next }, '已保存导入区域')) {
      preview.set(null)
      syncDirty()
    }
  }
  const payload = (items: ImportedTeam[]) => items.map(({ row, fields }) => ({ ...fields, line: row }))
  function selectBatch(index: number) {
    preview.set(null)
    batchIndex.set(index)
  }
  async function check() {
    if (locked() || !ready() || !eligible().length) return
    const start = (batch() - 1) * maxPreviewRows
    const snapshot = { revision: revision(), teams: eligible().slice(start, start + maxPreviewRows) }
    preview.set(null)
    await d.perform(async () => {
      const answer = await d.post(rosterPath, { action: 'roster-preview', revision: snapshot.revision, teams: payload(snapshot.teams) })
      if (typeof answer.revision !== 'string' || !Array.isArray(answer.rows) || !matchingRows(answer.rows, snapshot.teams)) {
        throw Error('无法读取名单预览，请检查插件版本。')
      }
      preview.set({ ...snapshot, token: answer.revision, rows: answer.rows as PreviewRow[] })
    }, '', false)
  }
  function confirm() {
    const snapshot = preview()
    if (!snapshot || locked() || !canApply()) return
    const count = previewCounts()
    const summary = Object.entries(count).filter(([, n]) => n).map(([key, n]) => `${actions[key as keyof typeof actions]} ${n} 队`).join('，')
    d.question('确认写入队伍名单', `${summary}。确认后写入本场名单与所需报名${count.create ? '，并创建指定比赛账号' : ''}。有冲突的行会保留待修正。`, () => void apply(snapshot))
  }
  async function apply(snapshot: Preview) {
    if (locked() || preview() !== snapshot || !canApply()) return
    sourceFile.set(null)
    const contest = d.owner()
    await d.perform(async () => {
      const answer = await d.post(rosterPath, { action: 'roster-apply', revision: snapshot.revision,
        teams: payload(snapshot.teams), previewRevision: snapshot.token })
      if (!Array.isArray(answer.rows) || !matchingRows(answer.rows, snapshot.teams)) {
        throw Error('无法读取逐行结果，请刷新名单后再核对。')
      }
      if (contest !== d.owner()) return
      const finished = new Set<string>()
      const applied = (answer.rows as AppliedRow[]).map((item, index) => {
        const { id, sheet, row, fields } = snapshot.teams[index]
        if (item.status === 'applied') finished.add(id)
        const { status, action, message, credential, line } = item
        return { id, sheet, row, line, action, status, message, credential, name: fields.name || fields.english || fields.username }
      })
      const updated = new Set(applied.map(item => item.id))
      results.set([...results().filter(item => !updated.has(item.id)), ...applied])
      pending.set(pending().filter(item => !finished.has(item.id)))
      syncDirty()
    }, '')
    // A lost response can follow a committed write. Refresh above and always obtain a new preview.
    preview.set(null)
  }
  function startProfile(team: Team) {
    if (locked()) return
    edit.set(editFor({ ...emptyFields, name: team.name, school: team.school, english: team.english,
      members: team.members || [], coach: team.coach || '' }, { profile: { id: team.id, revision: revision() } }))
    syncDirty()
  }
  function startRow(team?: ImportedTeam) {
    if (locked()) return
    edit.set(editFor(team?.fields ?? emptyFields, { imported: team }))
    syncDirty()
  }
  function closeEdit() {
    edit.set(null)
    syncDirty()
  }
  async function saveEdit() {
    const value = edit()
    if (!value || locked()) return
    const fields = { ...value.fields, members: value.members.split(/[、，,；;]/u).map(name => name.trim()).filter(Boolean) }
    if (value.profile) {
      if (!fields.name.trim() || value.profile.revision !== revision()) return
      if (await d.act(rosterPath, { action: 'team', revision: value.profile.revision, teamId: value.profile.id,
        name: fields.name.trim(), school: fields.school.trim(), english: fields.english.trim(), members: fields.members,
        coach: fields.coach.trim() }, '已保存队伍资料')) closeEdit()
      return
    }
    const item = value.imported
    sourceFile.set(null)
    const next = item ? { ...item, fields, corrected: true } : { id: 'manual', row: 1, fields, corrected: true }
    pending.set(item ? pending().map(v => v.id === item.id ? next : v) : [next])
    importMode.set('review')
    preview.set(null)
    closeEdit()
  }
  function removeTeam(team: Team) {
    if (locked()) return
    const base = revision(), contest = d.owner()
    d.question('确认移出机房名单', `「${team.name}」将从机房分配草稿移出。`, () => {
      if (locked() || base !== revision() || contest !== d.owner()) return
      void d.act(rosterPath, { action: 'remove-team', revision: base, teamId: team.id }, '已移出机房名单')
    })
  }
  const editingStamp = () => edit()?.profile?.revision
  const staleEdit = () => editingStamp() !== undefined && editingStamp() !== revision()

  return (
    <View style={{ gap: 12 }}>
      <If when={!canManage()}><Note text="当前岗位仅可查看队伍资料。" /></If>
      <If when={!!emblem()}><LabEmblem s={p.s} school={emblem()} close={() => chooseSchool('')} /></If>
      <If when={mappingOpen() && !!sourceFile()}>
        <LabColumns source={sourceFile()!} disabled={locked()} cancel={() => showMapping(false)}
          apply={mapping => void parse(sourceFile()?.text, mapping)} />
      </If>
      <If when={!emblem() && !mappingOpen()}>
        <If when={!edit() && !importMode()}>
          <If when={data().managedAreas}>
            <Note text="先在「考点与分区」给新报名队伍分区，再同步本考点名单。线上队伍不占机位。" />
          </If>
          <View style={wrap}>
            <Btn id="lab-roster-sync" label={data().managedAreas ? '同步本考点报名' : '同步本场报名'}
              primary={!!data().managedAreas} disabled={locked() || !ready()}
              press={() => void d.act(rosterPath, { action: 'sync', revision: revision() }, data().managedAreas ? '已同步本考点报名' : '已同步本场报名')} />
            <If when={canImport()}>
              <Btn id="lab-roster-file" label="导入 Excel / CSV" primary={!data().managedAreas} disabled={locked()} press={() => void parse()} />
              <Btn id="lab-roster-template" label="保存 Excel 模板" disabled={locked()} press={() => void saveTemplate()} />
              <Btn id="lab-roster-paste" label="粘贴表格" disabled={locked() || !ready()} press={() => importMode.set('paste')} />
              <Btn id="lab-roster-manual" label="手动添加" disabled={locked() || !ready()} press={() => startRow()} />
            </If>
          </View>
          <If when={!!savedTemplate()}><Note text={'模板已保存 · ' + savedTemplate() + '。依次填写「区域」和「队伍」，示例页不会导入。'} /></If>
        </If>
        <If when={importMode() === 'paste'}>
          <Panel>
            <View style={form}>
              <H2>粘贴队伍表</H2>
              <View class="border border-border focus-within:border-primary" style={{ borderRadius: 7, padding: 10 }}>
                <Input testID="lab-roster-clipboard" accessibilityLabel="粘贴包含表头的队伍表" multiline submitBehavior="newline"
                  autoCorrect={false} readonly={locked()} value={clipboard()} placeholder={'中文队名\t英文队名\t学校\t参赛账号'}
                  class="text-foreground" style={{ height: 112, fontSize: 13, lineHeight: 20 }}
                  onChange={(e) => { clipboard.set(e.value); syncDirty() }} />
              </View>
              <View style={wrap}>
                <Btn id="lab-roster-parse" label="读取表格" primary disabled={locked() || !clipboard().trim()} press={() => void parse(clipboard())} />
                <Btn label="取消" disabled={d.busy()} press={cancel} />
              </View>
            </View>
          </Panel>
        </If>
        <If when={!!edit()}>
          <Panel>
            <View style={form}>
              <H2>{edit()?.profile ? '编辑队伍资料' : edit()?.imported ? `修正 ${lineLabel(edit()!.imported!)}` : '手动添加队伍'}</H2>
              <If when={!!edit()?.imported}><Small>保存本行后以当前填写的字段为准。</Small></If>
              <If when={!!edit()?.profile}>
                <Chip label={logoLabel(edit()!.fields.school)} ok={logo(edit()!.fields.school)?.status === 'matched'} amber={!logo(edit()!.fields.school)} />
              </If>
              <RosterForm edit={edit()!} create={canCreate()} locked={locked()} set={edit.set} />
              <If when={staleEdit()}><Note warn text="名单已更新。取消编辑后重新打开此队核对最新资料。" /></If>
              <View style={wrap}>
                <Btn id="lab-roster-edit-save" primary label={edit()?.profile ? '保存资料' : '保存到待导入名单'}
                  disabled={locked() || staleEdit() || (edit()?.profile ? !edit()?.fields.name.trim() : !edit()?.fields.username.trim() && !edit()?.fields.name.trim() && !edit()?.fields.english.trim())}
                  press={() => void saveEdit()} />
                <Btn label="取消" disabled={d.busy()} press={closeEdit} />
              </View>
            </View>
          </Panel>
        </If>
        <If when={importMode() === 'review' && !edit()}>
          <View style={{ gap: 12 }}>
            <If when={!!sourceFile()}>
              <View style={wrap}>
                <Small>{sourceHint(sourceFile())}</Small>
                <Btn id="lab-roster-columns" label="调整对应列" disabled={locked()} press={() => showMapping(true)} />
              </View>
            </If>
            <Each of={fromParser().headerIssues.slice(0, 12)}>
              {(item) => <Note warn={item().severity === 'error'} text={`${lineLabel(item())} · ${item().message}`} />}
            </Each>
            <If when={fromParser().headerIssues.length > 12}><Small>{`另有 ${fromParser().headerIssues.length - 12} 条表头问题，请修正源表后重读。`}</Small></If>
            <If when={areaRows().length}>
              <View style={wrap}>
                <H2>导入区域</H2>
                <View style={fill} />
                <Btn id="lab-roster-save-areas" label="保存可添加区域" disabled={locked() || !areaAdditions().length} press={() => void saveAreas()} />
              </View>
              <Table items={areaRows()} empty="没有区域" hideSearch>
                {(item) => <Line title={`${lineLabel(item().area as ImportedArea)} · ${item().area.code || '未填编号'} · ${item().area.name || '未填名称'}`}
                  hint={[item().errors.join(' · ') || (item().saved ? '已保存' : `${seatRange(item().area)} · ${item().area.count} 个座位待保存`), ...item().warnings].join(' · ')} warn={!!item().errors.length} />}
              </Table>
            </If>
            <View style={wrap}>
              <H2>{`待核对队伍 · ${pending().length}`}</H2>
              <View style={fill} />
              <Btn id="lab-roster-preview" label={preview() ? '重新预览' : '预览名单'} primary={!preview()}
                disabled={locked() || !ready() || !eligible().length} press={() => void check()} />
              <Btn id="lab-roster-close-import" label={unsaved() ? '退出导入' : '完成'} disabled={d.busy()} press={cancel} />
            </View>
            <If when={batches() > 1}>
              <View style={wrap}>
                <Btn label="上一批" disabled={d.busy() || batch() <= 1} press={() => selectBatch(batch() - 1)} />
                <Small>{`预览第 ${batch()} / ${batches()} 批 · 每批最多 ${maxPreviewRows} 行`}</Small>
                <Btn label="下一批" disabled={d.busy() || batch() >= batches()} press={() => selectBatch(batch() + 1)} />
              </View>
            </If>
            <If when={preview()}>
              <View style={wrap}>
                <Each of={Object.entries(actions)} key={(item) => item[0]}>
                  {(item) => <Chip label={`${item()[1]} ${previewCounts()[item()[0] as keyof typeof actions]}`} amber={item()[0] === 'conflict' && !!previewCounts().conflict} />}
                </Each>
                <View style={fill} />
                <Btn id="lab-roster-apply" label="确认写入…" primary disabled={locked() || !canApply()} press={confirm} />
              </View>
              <If when={!matchingPreview()}><Note warn text="机房名单已更新，请重新预览。" /></If>
            </If>
            <Table items={teamRows()} empty="当前没有未处理的队伍行。" hint="搜索原行号、队名或账号">
              {(item) => {
                const assessment = () => previewById().get(item().id)
                const hint = () => {
                  const fields = item().fields as RosterFields
                  const decision = assessment()
                  return [fields.english, fields.school, fields.username, fields.seat || fields.area, fields.rank && rankLabel(fields.rank),
                    decision ? actions[decision.action] : item().errors.length ? '冲突' : wantsCreate(item() as ImportedTeam) ? '申请新建账号' : '',
                    decision?.message,
                    ...item().errors, ...item().warnings].filter(Boolean).join(' · ')
                }
                return <Line title={`${lineLabel(item() as ImportedTeam)} · ${item().fields.name || item().fields.english || '未填队名'}`}
                  hint={hint()} warn={!!item().errors.length || assessment()?.action === 'conflict'}>
                  <Btn id={'lab-roster-fix-' + item().id} label="修正" disabled={locked()} press={() => startRow(item() as ImportedTeam)} />
                  <Btn id={'lab-roster-skip-' + item().id} label="移出此批" disabled={locked()} press={() => {
                    sourceFile.set(null)
                    pending.set(pending().filter(v => v.id !== item().id)); preview.set(null); syncDirty()
                  }} />
                </Line>
              }}
            </Table>
            <If when={results().length}>
              <H2>逐行处理结果</H2>
              <Table items={results()} empty="没有结果" hideSearch>
                {(item) => <Line title={`${lineLabel(item() as Source)} · ${item().name || '未填队名'} · ${statusLabels[item().status as AppliedRow['status']]}`}
                  hint={[item().message, item().credential === 'reset-required' && '凭据未交付，请由授权管理员设置密码。'].filter(Boolean).join(' · ')}
                  warn={item().status !== 'applied' || item().credential === 'reset-required'} />}
              </Table>
            </If>
          </View>
        </If>
        <View style={wrap}>
          <H2>{`本场队伍 · ${teams().length}`}</H2>
          <View style={fill} />
          <Btn id="lab-roster-logos" label={logoOnly() ? '显示全部队伍' : `检查校徽 (${logoCount()})`} primary={logoOnly()} disabled={!teams().length} press={() => logoOnly.set(!logoOnly())} />
        </View>
        <Table items={listedTeams()} empty={logoOnly() ? '队伍校徽均已匹配。' : '本场尚无队伍。'} hint="搜索队名、学校或账号">
          {(item) => {
            const team = () => item() as Team
            return <Line title={team().name || team().username} hint={[team().english, team().school, team().username, team().seat || team().area,
              logoLabel(team().school)].filter(Boolean).join(' · ')}>
              <Btn id={'lab-roster-edit-' + team().id} label="编辑" disabled={locked() || !!edit() || !!importMode()} press={() => startProfile(team())} />
              <If when={!!team().school}>
                <Btn id={'lab-roster-logo-' + team().id} label="校徽" disabled={locked() || !!edit() || !!importMode()}
                  press={() => chooseSchool(team().school)} />
              </If>
              <Btn id={'lab-roster-remove-' + team().id} label="移出" danger disabled={locked() || !!edit() || !!importMode()} press={() => removeTeam(team())} />
            </Line>
          }}
        </Table>
      </If>
    </View>
  )
}
