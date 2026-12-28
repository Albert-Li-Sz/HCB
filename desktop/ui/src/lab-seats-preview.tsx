import { computed, signal, View } from 'nsh'
import { Btn, row, Small } from './kit'
import {
  shortSeat, completeSeat, confirmLab, labData, labPath, seatLabel, teamLabel,
  type LabArea, type LabDraft, type LabLegacyLabel, type LabTeam,
} from './lab-model'
import { Head, Line, Note, Table, type Props } from './parts'

const compareTeam = (team: LabTeam) => JSON.stringify([
  team.area, team.seat, team.fixed, team.name, team.english, team.school, team.uid, team.team, team.username, team.members, team.coach, team.emblem,
])
const position = (team: LabTeam) => shortSeat(team.seat) || (team.area ? team.area + ' · 待排座' : '待分区')
const seatOrder = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function legacySuggestions(label: string, areas: LabArea[]) {
  const normalized = label.trim().toUpperCase()
  if (completeSeat.test(normalized) && Number.isSafeInteger(Number(normalized.split('-')[1]))) return [normalized]
  const format = (code: string, suffix: string) => {
    const number = Number(suffix)
    return /^[0-9]+$/.test(suffix) && Number.isSafeInteger(number) && number > 0 ? seatLabel(code, number) : ''
  }
  const matches = areas.flatMap(area => {
    if (!normalized.startsWith(area.code)) return []
    const candidate = format(area.code, normalized.slice(area.code.length).replace(/^-/, ''))
    return candidate ? [candidate] : []
  })
  const usual = /^([A-Z]{1,64})-?([0-9]+)$/.exec(normalized)
  const defaultSeat = usual ? format(usual[1], usual[2]) : ''
  return [...new Set([...matches, ...(defaultSeat ? [defaultSeat] : [])])]
}

function migrationRows(labels: LabLegacyLabel[], areas: LabArea[]) {
  const candidates = labels.map(label => legacySuggestions(label.seat, areas))
  const counts = new Map<string, number>()
  const keys = candidates.map((next, index) => next.length ? next : [labels[index].seat.trim().toUpperCase()])
  for (const choices of keys) for (const choice of choices) counts.set(choice, (counts.get(choice) ?? 0) + 1)
  return labels.map((label, index) => {
    const suggestions = candidates[index]
    const shared = keys[index].filter(key => (counts.get(key) ?? 0) > 1)
    const suggestion = suggestions.length > 1 ? '可选编号 ' + suggestions.join('、') + '，请手动核对'
      : suggestions.length ? label.seat === suggestions[0] ? '编号格式符合新规则' : '建议编号 ' + suggestions[0]
        : '请手动核对完整编号'
    return {
      id: index, ...label, conflict: shared.length > 0,
      detail: [label.room, label.zone, suggestion, ...shared.map(key => '编号冲突 ' + key)].filter(Boolean).join(' · '),
      search: [label.seat, label.room, label.zone, ...suggestions].join(' '),
    }
  })
}

export function LabSeatPreview(p: Props & { onDevices: () => void }) {
  const d = p.s.d
  const data = () => labData(d)
  const draft = () => data().draft
  const published = () => data().published
  const canManage = () => !!data().permissions?.manage && data().mode === 'web'
  const enabled = () => data().mode === 'web' && (data().enabled === true || data().managedAreas === true)
  const readPublished = signal(false)
  const exported = signal('')
  const review = signal<{ owner: string; revision: number } | null>(null)
  const legacyCount = () => published() ? 0 : data().previousSeats ?? 0
  const hasLegacy = () => legacyCount() > 0
  const labelsReady = () => data().legacyLabels?.length === legacyCount()
  const legacy = computed(() => migrationRows(data().legacyLabels ?? [], draft()?.areas ?? []))
  const reviewed = () => labelsReady() && review()?.owner === d.owner() && review()?.revision === data().revision
  const shown = () => readPublished() && published() ? published() : draft()
  const assigned = () => draft()?.teams.filter(team => !!team.seat).length ?? 0
  const unseated = () => (draft()?.teams.length ?? 0) - assigned()
  const state = computed(() => {
    const oldTeams = new Map(published()?.teams.map(team => [team.id, team]))
    const currentTeams = new Map(draft()?.teams.map(team => [team.id, team]))
    let added = 0, changed = 0, removed = 0
    for (const [id, team] of currentTeams) {
      const old = oldTeams.get(id)
      if (!old) added++
      else if (compareTeam(old) !== compareTeam(team)) changed++
    }
    for (const id of oldTeams.keys()) if (!currentTeams.has(id)) removed++
    const areaChanges = JSON.stringify(draft()?.areas) !== JSON.stringify(published()?.areas)
    return { oldTeams, currentTeams, added, changed, removed, areaChanges }
  })
  const pending = () => state().added + state().changed + state().removed > 0 || state().areaChanges
  const rows = computed(() => {
    const showingOld = !!(readPublished() && published())
    const { oldTeams, currentTeams } = state()
    return (shown()?.teams ?? []).map(team => {
      const other = (showingOld ? currentTeams : oldTeams).get(team.id)
      const change = !other ? showingOld ? '草稿已移除' : '草稿新增'
        : compareTeam(other) !== compareTeam(team)
          ? '草稿和发布表有差异' + (position(other) !== position(team) ? ' · 另一版本 ' + position(other) : '')
          : ''
      return {
        id: team.id, team, change,
        search: [teamLabel(team), team.english, team.school, team.area, team.seat, shortSeat(team.seat)].join(' '),
      }
    }).sort((a, b) => Number(!a.team.seat) - Number(!b.team.seat)
      || seatOrder(a.team.seat, b.team.seat) || teamLabel(a.team).localeCompare(teamLabel(b.team)))
  })

  function save(action: 'publish' | 'unpublish') {
    const revision = data().revision
    const publish = action === 'publish'
    const firstMigration = publish && hasLegacy()
    if (revision === undefined || !canManage() || d.busy()
        || (publish && (!enabled() || !assigned() || (firstMigration && !reviewed())))) return
    const migration = firstMigration
      ? `切换 ${legacyCount()} 条旧机位记录。旧 IP 自动登录规则将停用，队伍按新座位号配机。旧编号建议需要手动核对。`
      : ''
    const text = publish
      ? migration + `将发布这份草稿，${assigned()} 支已排座的队伍可用于配机。${unseated() ? '另有 ' + unseated() + ' 支队伍尚未排座，配机时无法匹配。' : ''}`
      : '取消发布会恢复首次发布前的机位表、机房图和登录设置，并关闭本次配机窗口。请先解绑已配机的座位。'
    confirmLab(d, revision, publish ? '确认发布当前座位表' : '确认取消发布', text, async () => {
      if (!canManage() || (publish && (!enabled() || hasLegacy() !== firstMigration || (firstMigration && !reviewed())))) {
        d.error.set('机位服务或旧机位状态已变化，请重新核对。')
        return
      }
      if (await d.act(labPath, { action, revision, ...(firstMigration ? { confirmLegacy: true } : {}) },
        publish ? '座位表已发布' : '已取消发布座位表')) {
        review.set(null)
        readPublished.set(publish)
      }
    })
  }

  function acknowledge() {
    const revision = data().revision
    if (revision === undefined || d.busy() || !canManage() || !hasLegacy() || !labelsReady()) return
    review.set(reviewed() ? null : { owner: d.owner(), revision })
  }

  function exportPlan(labels = false) {
    const plan: LabDraft | null | undefined = shown()
    const id = d.owner()
    const version = data().publishedVersion
    const { siteRevision, siteId } = data()
    if (!plan || !id || d.busy() || !canManage() || (data().needsRepublish && plan === published())
      || (labels && (!readPublished() || plan !== published() || !version))) return
    const rows = plan.teams.filter(team => !!team.seat).map(team => ({
      area: team.area, seat: team.seat, name: team.name,
      english: team.english, school: team.school,
    }))
    rows.sort((a, b) => seatOrder(a.seat, b.seat))
    if (!rows.length) return
    exported.set('')
    void d.perform(async () => {
      const body = labels ? { rows, version, title: data().settings?.title || d.contest()?.title || '', english: data().settings?.english || '' } : { rows }
      const result = await d.rpc(labels ? 'labExportLabels' : 'labExportCsv', { path: id, body: { ...body, siteRevision } })
      if (!result.canceled && result.path && d.owner() === id && data().siteId === siteId) {
        exported.set(labels ? '已保存桌签 · ' + result.path + '。用浏览器打开，按 A4 纵向打印，每页两张。' : '已保存座位表 · ' + result.path)
      }
    }, '', false)
  }

  return (
    <View style={{ gap: 10 }}>
      <Head title="预览和发布" hint="发布当前草稿。配机和候赛只使用已发布的座位表。" />
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Btn id="lab-preview-draft" label="预览草稿" primary={!readPublished() || !published()}
          press={() => readPublished.set(false)} />
        <Btn id="lab-preview-published" label="已发布座位表" primary={readPublished() && !!published()}
          disabled={!published()} press={() => readPublished.set(true)} />
        <Btn id="lab-seats-export" label="导出座位表 CSV" disabled={d.busy() || !!(data().needsRepublish && readPublished()) || !shown()?.teams.some(team => !!team.seat)}
          press={() => exportPlan()} />
        <Btn id="lab-seats-labels" label="导出可打印桌签" disabled={d.busy() || !!data().needsRepublish || !canManage() || !readPublished() || !published() || !data().publishedVersion}
          press={() => exportPlan(true)} />
      </View>
      <If when={!!exported()}><Note text={exported()} /></If>
      <If when={!readPublished() || !published()}><Small>桌签只使用已发布的座位。发布并选中「已发布座位表」后即可导出。</Small></If>
      <Note text={published()
        ? '已发布' + (data().publishedVersion === undefined ? '' : ' · 版本 ' + data().publishedVersion)
          + (pending() ? `。草稿新增 ${state().added} 队，调整 ${state().changed} 队，移除 ${state().removed} 队`
          + (state().areaChanges ? '，区域有变化。' : '。') : data().needsRepublish ? ' · 需要重新发布。' : ' · 草稿与发布表一致。')
        : '尚未发布座位表。'} />
      <If when={!readPublished() || !published()}>
        <Small>{`草稿 · 已排座 ${assigned()} 队，待排座 ${unseated()} 队。`}</Small>
      </If>
      <If when={canManage() && hasLegacy()}>
        <Head title="核对旧机位" hint={`${legacyCount()} 条旧机位记录`} />
        <Note warn text="首次发布会停用旧机位的 IP 自动登录规则。请核对旧编号及所在机房和座区，并在草稿中手动处理编号冲突。编号建议只供参考，系统不会自动迁移或合并记录。" />
        <If when={!labelsReady()}>
          <Note warn text="旧机位明细未完整返回，请刷新机房管理后再核对和发布。" />
        </If>
        <Table items={legacy()} empty="尚无可核对的旧机位明细" hint="搜索旧座位号、机房或座区">
          {(item) => <Line title={item().seat} hint={item().detail} warn={item().conflict} />}
        </Table>
        <View style={row}>
          <Btn id="lab-legacy-review" label={reviewed() ? '已核对旧机位和 IP 登录影响' : '我已核对旧机位和 IP 登录影响'}
            primary={reviewed()} disabled={d.busy() || !labelsReady()} press={acknowledge} />
        </View>
      </If>
      <Table items={rows()} empty="尚无队伍可预览" hint="搜索队伍、学校、区域或完整座位号">
        {(item) => (
          <Line title={position(item().team) + ' · ' + teamLabel(item().team)}
            hint={[item().team.english, item().team.school, item().change].filter(Boolean).join(' · ')} />
        )}
      </Table>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <If when={canManage()}>
          <Btn id="lab-seats-publish" primary label={published() ? '发布草稿更新' : '发布座位表'}
            disabled={d.busy() || !enabled() || !assigned() || (!!published() && !pending() && !data().needsRepublish) || (hasLegacy() && !reviewed())}
            press={() => save('publish')} />
          <If when={!!published()}>
            <Btn id="lab-seats-unpublish" label="取消发布" disabled={d.busy()} press={() => save('unpublish')} />
          </If>
        </If>
        <If when={!!published() && data().enabled && (!data().managedAreas || !!data().agentAreas?.length)}>
          <Btn id="lab-seats-next" label="去配机和放行" press={p.onDevices} />
        </If>
      </View>
    </View>
  )
}
