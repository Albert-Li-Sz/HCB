import { cleanup, computed, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { manualSeat } from './lab-roster-model'
import { shortSeat, areaName, boundDevices, completeSeat, confirmLab, labData, labPath, seatsIn, teamLabel, type LabTeam } from './lab-model'
import { LabSeatPreview } from './lab-seats-preview'
import { LabRandom } from './lab-seats-random'
import { Field, Head, Line, Note, Pager, Pick, Table, type Props } from './parts'

const views = [['teams', '队伍列表'], ['map', '机位图'], ['preview', '预览发布']] as const
type SeatView = typeof views[number][0]
type Manual = { id: string; seat: string; fixed: boolean; revision: number }

export function LabSeats(p: Props & { onDevices: () => void }) {
  const d = p.s.d
  const data = () => labData(d)
  const areas = () => data().draft?.areas ?? []
  const teams = () => data().draft?.teams ?? []
  const manage = () => !!data().permissions?.manage
  const view = signal<SeatView>('teams')
  const area = signal('')
  const selected = signal(new Set<string>())
  const joinArea = signal('')
  const manual = signal<Manual | null>(null)
  const dirty = signal(false)
  const random = signal<'random-all' | 'random-area' | null>(null)
  const at = signal(1)
  const filter = signal('')
  cleanup(() => {
    if (dirty()) d.unsaved.set(false)
  })

  const locked = computed(() => new Set(boundDevices(data()).map(device => device.seat!)))
  const occupants = computed(() => new Map(teams().filter(team => !!team.seat).map(team => [team.seat, team])))
  const byId = computed(() => new Map(teams().map(team => [team.id, team])))
  const chosen = computed(() => teams().filter(team => selected().has(team.id)))
  const manualTeam = () => byId().get(manual()?.id ?? '')
  const areaChoices = () => areas().map(area => ({ id: area.code, name: areaName(area), search: areaName(area) }))
  const teamChoices = computed(() => teams().map(team => ({
    id: team.id, name: teamLabel(team) + (team.seat ? ' · ' + shortSeat(team.seat) : ''),
    search: [teamLabel(team), team.username, team.english, team.school, team.seat, shortSeat(team.seat)].join(' '),
  })))
  const teamRows = computed(() => teams()
    .filter(team => !area() || (area() === '@unassigned' ? !team.area : team.area === area()))
    .map(team => ({
      id: team.id, team, search: [teamLabel(team), team.english, team.school, team.area, team.seat, shortSeat(team.seat), team.username].join(' '),
    })))
  const map = computed(() => {
    const list = areas().flatMap(region => {
      const unavailable = new Map([
        ...region.reserved.map(seat => [seat, '备用'] as const),
        ...region.disabled.map(seat => [seat, '停用'] as const),
      ])
      return seatsIn(region).map(seat => ({
        id: seat, area: region.code, unavailable: unavailable.get(seat),
        team: occupants().get(seat), locked: locked().has(seat),
      }))
    })
    return {
      list,
      bySeat: new Map(list.map(seat => [seat.id, seat])),
    }
  })
  const visibleSeats = computed(() => {
    const needle = filter().trim().toUpperCase()
    return map().list.filter(seat => (!area() || area() === seat.area) && (seat.id.includes(needle) || shortSeat(seat.id).includes(needle)))
  })
  const page = () => Math.min(at(), Math.max(1, Math.ceil(visibleSeats().length / 24)))
  const manualTarget = () => map().bySeat.get(manualSeat(manual()?.seat ?? ''))
  const stale = () => manual()?.revision !== data().revision

  function clearManual() {
    if (dirty()) d.unsaved.set(false)
    dirty.set(false)
    manual.set(null)
  }

  function leaveManual(run: () => void) {
    if (dirty()) {
      const owner = d.owner()
      d.question('放弃手动指定', '尚未保存当前座位号，继续会放弃这次编辑。', () => {
        if (owner === d.owner() && !d.busy()) {
          clearManual()
          run()
        }
      })
    } else {
      clearManual()
      run()
    }
  }

  function selectView(next: SeatView) {
    if (view() === next || d.busy()) return
    if (next === 'preview') leaveManual(() => {
      random.set(null)
      view.set(next)
    })
    else view.set(next)
  }
  const preview = () => selectView('preview')

  function open(team: LabTeam) {
    const revision = data().revision
    if (!manage() || d.busy() || revision === undefined || manual()?.id === team.id) return
    leaveManual(() => {
      random.set(null)
      manual.set({ id: team.id, seat: team.seat, fixed: true, revision })
    })
  }

  function edit(change: Partial<Manual>) {
    const current = manual()
    if (!current || d.busy()) return
    manual.set({ ...current, ...change })
    dirty.set(true)
    d.unsaved.set(true)
  }

  function saveManual() {
    const item = manual(), team = manualTeam(), target = manualTarget()
    if (!item || !team || !manage() || stale() || d.busy()) return
    const seat = manualSeat(item.seat)
    if (!completeSeat.test(seat) || !Number.isSafeInteger(Number(seat.split('-')[1]))) {
      d.error.set('请输入桌签上的完整座位号，例如 A-01。')
      return
    }
    if (!target || target.unavailable) {
      d.error.set(`座位 ${seat} ${target?.unavailable ? '标记为' + target.unavailable : '不在本场座位表中'}。`)
      return
    }
    if (data().managedAreas && target.area !== team.area) {
      d.error.set('请在队伍所属的 ' + team.area + ' 区内排座。若需调区，请先在考点与分区中调整。')
      return
    }
    if (seat !== team.seat && (target.locked || locked().has(team.seat))) {
      d.error.set('涉及已配机的座位，请先在配机和放行页处理。')
      return
    }
    const other = target.team?.id === team.id ? undefined : target.team
    if (other && !team.seat) {
      d.error.set(`${seat} 已由 ${teamLabel(other)} 使用。待排座队伍请先选择空位。`)
      return
    }
    const body = {
      action: 'manual', revision: item.revision, teamId: item.id, seat, fixed: item.fixed,
      ...(other ? { swapWith: other.id } : {}),
    }
    const apply = async () => {
      if (await d.act(labPath, body, other ? '已互换草稿座位' : '已保存草稿座位')) clearManual()
    }
    if (other) confirmLab(d, item.revision, '确认互换草稿座位',
      `${teamLabel(team)}：${team.seat} → ${seat}。 ${teamLabel(other)}：${seat} → ${team.seat}。`,
      () => void apply())
    else void apply()
  }

  function toggle(id: string) {
    if (d.busy()) return
    const next = new Set(selected())
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selected.set(next)
  }

  function join() {
    const target = areas().find(region => region.code === joinArea())
    const revision = data().revision
    const moving = chosen().filter(team => team.area !== target?.code)
    if (!manage() || !target || !moving.length || revision === undefined || d.busy()) return
    if (moving.some(team => locked().has(team.seat))) {
      d.error.set('所选队伍包含已配机的座位，请先在配机和放行页处理。')
      return
    }
    const seated = moving.filter(team => !!team.seat)
    const fixed = seated.filter(team => team.fixed)
    const body = { action: 'join', revision, teamIds: moving.map(team => team.id), area: target.code, releaseFixed: !!fixed.length }
    const apply = async () => {
      if (await d.act(labPath, body, '所选队伍已加入 ' + target.code + ' 区')) selected.set(new Set())
    }
    if (seated.length) confirmLab(d, revision, '确认移动已排座队伍',
      `将 ${moving.length} 支队伍移至 ${areaName(target)}。其中 ${seated.length} 支队伍会清除原座位${fixed.length ? '，含 ' + fixed.length + ' 个固定座位' : ''}。`,
      () => void apply())
    else void apply()
  }

  function setFixed(fixed: boolean) {
    const revision = data().revision
    if (!manage() || revision === undefined || d.busy()) return
    const ids = chosen().filter(team => !!team.seat && team.fixed !== fixed).map(team => team.id)
    if (ids.length) void d.act(labPath, { action: 'fixed', revision, teamIds: ids, fixed },
      fixed ? '已固定所选座位' : '已解除所选固定座位')
  }

  function undo() {
    const revision = data().revision
    if (!manage() || !data().canUndo || revision === undefined || d.busy()) return
    leaveManual(() => confirmLab(d, revision, '撤销上一次草稿操作', '已发布的座位表继续用于配机。',
      () => void d.act(labPath, { action: 'undo', revision }, '已撤销上一次草稿操作')))
  }

  return (
    <View style={{ gap: 10 }}>
      <Head title="排座" hint="分别维护草稿和已发布的座位表。" />
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Each of={views}>
          {(item) => <Btn id={'lab-seat-view-' + item()[0]} label={item()[1]}
            primary={view() === item()[0]} disabled={d.busy()} press={() => selectView(item()[0])} />}
        </Each>
        <If when={manage()}>
          <Btn id="lab-seats-undo" label="撤销上一步" disabled={!data().canUndo || d.busy()} press={undo} />
        </If>
      </View>
      <If when={view() === 'preview'}><LabSeatPreview s={p.s} onDevices={p.onDevices} /></If>
      <If when={view() !== 'preview'}>
        <If when={!areas().length}><Note text="先到区域页建立区域和座位，再维护队伍及排座。" /></If>
        <If when={areas().length > 0}>
          <Pick id="lab-seat-filter-area" title="区域筛选" value={area()}
            items={[{ id: '', name: '全部区域' }, { id: '@unassigned', name: '待分区' }, ...areaChoices()]}
            set={value => { area.set(value); at.set(1) }} />
          <If when={manage()}>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Btn id="lab-random-area" label="区内随机" disabled={d.busy() || !teams().length}
                press={() => leaveManual(() => random.set('random-area'))} />
              <If when={!data().managedAreas}>
                <Btn id="lab-random-all" label="全场随机" disabled={d.busy() || !teams().length}
                  press={() => leaveManual(() => random.set('random-all'))} />
              </If>
            </View>
            <If when={random() === 'random-area'}>
              <LabRandom s={p.s} scope="random-area" locked={locked()} close={() => random.set(null)} onGenerated={preview} />
            </If>
            <If when={random() === 'random-all'}>
              <LabRandom s={p.s} scope="random-all" locked={locked()} close={() => random.set(null)} onGenerated={preview} />
            </If>
            <If when={!!manual()}>
              <Panel>
                <View style={{ padding: 14, gap: 10 }}>
                  <H2>{'手动指定 · ' + (manualTeam() ? teamLabel(manualTeam()!) : manual()?.id)}</H2>
                  <View style={{ ...row, flexWrap: 'wrap' }}>
                    <Field id="lab-manual-seat" hint="座位号，例如 A1 或 A-01" value={manual()?.seat ?? ''}
                      set={seat => edit({ seat })} submit={saveManual} />
                    <Btn id="lab-manual-fixed" label={manual()?.fixed ? '已固定' : '未固定'}
                      primary={manual()?.fixed} disabled={stale() || d.busy()}
                      press={() => edit({ fixed: !manual()?.fixed })} />
                  </View>
                  <If when={!!manualTarget()?.team && manualTarget()?.team?.id !== manual()?.id}>
                    <Note text={`${manualTarget()?.id} 当前由 ${teamLabel(manualTarget()!.team!)} 使用。`} />
                  </If>
                  <If when={stale()}><Note warn text="草稿已更新，请关闭此编辑并重新选择队伍。" /></If>
                  <If when={!manualTeam()}><Note warn text="这支队伍已不在当前名单中。" /></If>
                  <View style={row}>
                    <Btn id="lab-manual-save" label="保存草稿座位" primary
                      disabled={!manual()?.seat.trim() || !manualTeam() || stale() || d.busy()} press={saveManual} />
                    <Btn label="取消" disabled={d.busy()} press={() => leaveManual(() => {})} />
                  </View>
                </View>
              </Panel>
            </If>
          </If>
        </If>
      </If>
      <If when={view() === 'teams' && areas().length > 0}>
        <If when={manage() && chosen().length > 0}>
          <Panel>
            <View style={{ padding: 14, gap: 8 }}>
              <Small>{`已选 ${chosen().length} 支队伍`}</Small>
              <If when={!data().managedAreas}>
                <Pick id="lab-join-target" title="加入区域" value={joinArea()} items={areaChoices()} set={joinArea.set} />
              </If>
              <View style={{ ...row, flexWrap: 'wrap' }}>
                <If when={!data().managedAreas}>
                  <Btn id="lab-seat-join" label="加入所选区域" primary
                    disabled={d.busy() || dirty() || !areas().some(region => region.code === joinArea())} press={join} />
                </If>
                <Btn id="lab-seat-fix" label="固定已排座" disabled={d.busy() || dirty() || !chosen().some(team => !!team.seat && !team.fixed)}
                  press={() => setFixed(true)} />
                <Btn id="lab-seat-unfix" label="解除固定" disabled={d.busy() || dirty() || !chosen().some(team => team.fixed)}
                  press={() => setFixed(false)} />
                <Btn label="清空选择" press={() => selected.set(new Set())} />
              </View>
            </View>
          </Panel>
        </If>
        <Table items={teamRows()} empty="这个范围没有队伍，请核对区域筛选或队伍名单。" hint="搜索队伍、学校或完整座位号">
          {(item) => (
            <Line title={teamLabel(item().team)}
              hint={[item().team.area || '待分区', shortSeat(item().team.seat) || '待排座', item().team.fixed ? '固定座位' : '',
                locked().has(item().team.seat) ? '已配机' : ''].filter(Boolean).join(' · ')}>
              <If when={manage()}>
                <View style={{ ...row, flexWrap: 'wrap' }}>
                  <Btn id={'lab-team-select-' + item().id} label={selected().has(item().id) ? '已选' : '选择'}
                    primary={selected().has(item().id)} disabled={d.busy()} press={() => toggle(item().id)} />
                  <Btn id={'lab-team-manual-' + item().id} label="指定座位" disabled={d.busy()} press={() => open(item().team)} />
                </View>
              </If>
            </Line>
          )}
        </Table>
      </If>
      <If when={view() === 'map' && areas().length > 0}>
        <If when={manage() && teams().length > 0}>
          <Pick id="lab-map-team" title="为队伍排座" value={manual()?.id ?? ''} items={teamChoices()}
            set={id => { const team = byId().get(id); if (team) open(team) }} />
        </If>
        <View style={row}>
          <Field id="lab-map-filter" hint="搜索座位号" value={filter()} set={value => { filter.set(value); at.set(1) }} />
          <Small>{visibleSeats().length + ' 个座位'}</Small>
        </View>
        <If when={!visibleSeats().length}><Note text="这个范围没有座位，请核对区域或座位号。" /></If>
        <View style={{ ...row, flexWrap: 'wrap', alignItems: 'stretch' }}>
          <Each of={visibleSeats().slice((page() - 1) * 24, page() * 24)} key={seat => seat.id}>
            {(item) => (
              <View class="bg-card border border-border" style={{ width: 155, borderRadius: 8, padding: 9, gap: 5 }}>
                <Btn id={'lab-map-' + item().id} label={shortSeat(item().id)} primary={manualTarget()?.id === item().id}
                  disabled={!manage() || d.busy() || !!item().unavailable || (!manual() && !item().team) ||
                    (!!data().managedAreas && !!manualTeam() && manualTeam()?.area !== item().area)}
                  press={() => {
                    if (manual()) edit({ seat: item().id })
                    else if (item().team) open(item().team!)
                  }} />
                <Small>{item().team ? teamLabel(item().team!) : item().unavailable || (item().locked ? '已配机' : '空位')}</Small>
                <If when={item().team && item().locked}><Small>已配机</Small></If>
              </View>
            )}
          </Each>
        </View>
        <If when={visibleSeats().length > 24}>
          <Pager at={page()} next={page() * 24 < visibleSeats().length} set={at.set} />
        </If>
      </If>
    </View>
  )
}
