import { computed, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { areaName, confirmLab, labData, labPath, seatsIn, teamLabel } from './lab-model'
import { Line, Note, Table, type Props } from './parts'

type Scope = 'random-area' | 'random-all'

export function LabRandom(p: Props & { scope: Scope; locked: Set<string>; close: () => void; onGenerated: () => void }) {
  const d = p.s.d
  const data = () => labData(d)
  const draft = () => data().draft
  const all = () => p.scope === 'random-all'
  const areas = () => draft()?.areas ?? []
  const selected = signal(new Set(areas().map(area => area.code)))
  const onlyUnseated = signal(true)
  const releaseFixed = signal(false)
  const picked = () => areas().filter(area => all() || selected().has(area.code))
  function toggle(code: string) {
    const next = new Set(selected())
    if (next.has(code)) next.delete(code)
    else next.add(code)
    selected.set(next)
  }

  const capacity = computed(() => {
    const scopes = new Set(picked().map(area => area.code))
    const base = new Map((all() ? [''] : [...scopes]).map(code => [code, { available: 0, teams: [] as string[] }]))
    const retained = new Set(p.locked)
    for (const team of draft()?.teams ?? []) {
      const batch = base.get(all() ? '' : team.area)
      const keep = !!team.seat && (p.locked.has(team.seat) || onlyUnseated() || (team.fixed && !releaseFixed()))
      if (batch && !keep) batch.teams.push(teamLabel(team))
      else if (team.seat) retained.add(team.seat)
    }
    for (const area of picked()) {
      const batch = base.get(all() ? '' : area.code)!
      const excluded = new Set([...area.reserved, ...area.disabled])
      for (const seat of seatsIn(area)) if (!retained.has(seat) && !excluded.has(seat)) batch.available++
    }
    return [...base].map(([id, batch]) => ({ id, ...batch }))
  })
  const shortages = () => capacity().filter(batch => batch.teams.length > batch.available)
  const count = () => capacity().reduce((sum, item) => sum + item.teams.length, 0)
  const unassigned = () => draft()?.teams.filter(team => !team.area).length ?? 0

  function run() {
    if (!data().permissions?.manage || d.busy() || !count() || shortages().length) return
    const revision = data().revision
    if (revision === undefined) return
    const body = {
      action: p.scope, revision, onlyUnseated: onlyUnseated(),
      releaseFixed: !onlyUnseated() && releaseFixed(),
      ...(all() ? {} : { areas: picked().map(area => area.code) }),
    }
    confirmLab(d, revision, all() ? '确认全场随机' : '确认区内随机',
      `将为 ${count()} 支队伍生成一次排座草稿。${body.onlyUnseated ? '保留所有已排座队伍。'
        : body.releaseFixed ? '参与重排的固定座位将解除固定。' : '固定座位会保留。'} 已配机座位继续保留。`,
      async () => {
        if (await d.act(labPath, body, '已生成排座草稿')) p.onGenerated()
      })
  }

  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <H2>{all() ? '全场随机' : '区内随机'}</H2>
        <Small>{all() ? '可以跨区安排，系统会按抽到的座位回填区域。'
          : '每个所选区域独立排座。' + (unassigned() ? `另有 ${unassigned()} 支队伍待分区。` : '')}</Small>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <Btn id="lab-random-fill" label="只补排未排座队伍" primary={onlyUnseated()}
            disabled={d.busy()} press={() => onlyUnseated.set(true)} />
          <Btn id="lab-random-redo" label="重排所选范围" primary={!onlyUnseated()}
            disabled={d.busy()} press={() => onlyUnseated.set(false)} />
          <If when={!onlyUnseated()}>
            <Btn id="lab-random-fixed" label={releaseFixed() ? '解除固定座位' : '保留固定座位'}
              primary={releaseFixed()} disabled={d.busy()} press={() => releaseFixed.set(!releaseFixed())} />
          </If>
        </View>
        <If when={!all()}>
          <Table items={areas().map(area => ({ id: area.code, label: areaName(area), search: areaName(area) }))}
            empty="请先建立区域" hint="搜索排座区域">
            {(area) => (
              <Line title={area().label}>
                <Btn id={'lab-random-area-' + area().id} label={selected().has(area().id) ? '已选择' : '选择'}
                  primary={selected().has(area().id)} disabled={d.busy()} press={() => toggle(area().id)} />
              </Line>
            )}
          </Table>
        </If>
        <If when={shortages().length > 0}>
          <Table items={shortages().map(batch => ({ ...batch, id: batch.id || 'all' }))}
            empty="" hideSearch>
            {(item) => (
              <Line warn title={`${item().id === 'all' ? '全场' : '区域 ' + item().id}缺少 ${item().teams.length - item().available} 个座位`}
                hint={`涉及 ${item().teams.length} 支队伍：${item().teams.slice(0, 5).join('、')}${item().teams.length > 5 ? '等' : ''}。`} />
            )}
          </Table>
        </If>
        <If when={!shortages().length}>
          <Note text={count() ? `可安排 ${count()} 支队伍。生成结果只写入草稿，发布后用于配机。`
            : '当前范围没有待安排的队伍。可调整区域范围，或选择重排。'} />
        </If>
        <View style={row}>
          <Btn id="lab-random-generate" label="生成排座草稿" primary
            disabled={d.busy() || !count() || !!shortages().length || !data().permissions?.manage} press={run} />
          <Btn label="关闭" disabled={d.busy()} press={p.close} />
        </View>
      </View>
    </Panel>
  )
}
