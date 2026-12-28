import { cleanup, computed, signal, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import {
  shortSeat, areaName, available, boundDevices, confirmLab, labData, labPath, seatLabel, seatsIn, teamLabel, type LabArea,
} from './lab-model'
import { Field, Head, Line, Note, Table, type Props } from './parts'

const areaCode = /^[A-Z0-9]{1,64}$/
const wholeNumber = /^[0-9]+$/
const sequence = (seat: string) => seat.slice(seat.indexOf('-') + 1)
type Place = { code: string; name: string; start: string; count: string }
type Status = 'available' | 'reserved' | 'disabled'
const emptyPlace: Place = { code: '', name: '', start: '1', count: '' }
const statusName: Record<Status, string> = { available: '可分配', reserved: '备用', disabled: '停用' }

export function LabAreas(p: Props & { onRoster: () => void }) {
  const d = p.s.d
  const data = () => labData(d)
  const areas = () => data().draft?.areas ?? []
  const canManage = () => !!data().permissions?.manage
  const editing = signal<LabArea | null | undefined>(undefined)
  const fields = signal<Place>(emptyPlace)
  const status = signal<Record<string, Status>>({})
  const version = signal(-1)
  const dirty = signal(false)
  cleanup(() => {
    if (dirty()) d.unsaved.set(false)
  })

  function markChanged() {
    dirty.set(true)
    d.unsaved.set(true)
  }

  function edit(area: LabArea | null) {
    if (!canManage() || d.busy() || data().revision === undefined) return
    version.set(data().revision!)
    fields.set(area ? {
      code: area.code, name: area.name, start: String(area.start), count: String(area.count),
    } : emptyPlace)
    status.set(Object.fromEntries([
      ...(area?.reserved ?? []).map(seat => [sequence(seat), 'reserved'] as const),
      ...(area?.disabled ?? []).map(seat => [sequence(seat), 'disabled'] as const),
    ]))
    editing.set(area)
  }

  function close() {
    if (dirty()) d.unsaved.set(false)
    dirty.set(false)
    editing.set(undefined)
  }

  function cancel() {
    if (dirty()) d.question('放弃区域修改', '区域和座位的改动尚未保存。', close)
    else close()
  }

  function change(key: keyof Place, value: string) {
    fields.set({ ...fields(), [key]: value })
    markChanged()
  }

  const region = computed<LabArea | null>(() => {
    const { code, name, start, count } = fields()
    const id = code.trim().toUpperCase(), first = Number(start), total = Number(count)
    if (!areaCode.test(id) || !wholeNumber.test(start.trim()) || !wholeNumber.test(count.trim())
        || !Number.isSafeInteger(first) || first < 1 || !Number.isInteger(total)
        || total < 1 || total > 5000 || !Number.isSafeInteger(first + (total - 1))) return null
    const next: LabArea = { code: id, name: name.trim(), start: first, count: total, reserved: [], disabled: [] }
    for (const seat of seatsIn(next)) {
      const state = status()[sequence(seat)]
      if (state === 'reserved') next.reserved.push(seat)
      else if (state === 'disabled') next.disabled.push(seat)
    }
    return next
  })
  const seatRows = computed(() => region() ? seatsIn(region()!).map(seat => ({ id: seat, search: seat })) : [])
  const validName = () => fields().name.trim().length > 0
    && fields().name.length <= 256 && !/[\x00-\x1f\x7f]/.test(fields().name)

  function cycle(seat: string) {
    if (!canManage() || d.busy() || version() !== data().revision) return
    const key = sequence(seat)
    const old = status()[key]
    const next = old === 'reserved' ? 'disabled' : old === 'disabled' ? 'available' : 'reserved'
    status.set({ ...status(), [key]: next })
    markChanged()
  }

  function update(previous: LabArea | null, next: LabArea | null, revision: number) {
    if (!canManage() || d.busy() || revision !== data().revision) return
    const draft = data().draft
    if (!draft) return
    const otherAreas = draft.areas.filter(area => area.code !== previous?.code)
    if (next && otherAreas.some(area => area.code === next.code)) {
      d.error.set('本场已经有编号为 ' + next.code + ' 的区域。')
      return
    }
    if (next && next.count + otherAreas.reduce((sum, area) => sum + area.count, 0) > 5000) {
      d.error.set('全场最多维护 5000 个座位，请减少座位数。')
      return
    }
    const remaining = new Set(next ? seatsIn(next) : [])
    const unavailable = new Set([...(next?.reserved ?? []), ...(next?.disabled ?? [])])
    const removed = (seat: string) => !remaining.has(seat) || unavailable.has(seat)
    const affected = previous ? draft.teams.filter(team => team.area === previous.code
      && (!next || next.code !== previous.code || (!!team.seat && removed(team.seat)))) : []
    const bound = boundDevices(data()).filter(device => device.seat?.startsWith((previous?.code ?? '') + '-')
      && removed(device.seat))
    if (affected.length || bound.length) {
      const names = affected.slice(0, 5).map(team => teamLabel(team) + (team.seat ? '（' + team.seat + '）' : '')).join('、')
      const devices = bound.slice(0, 5).map(device => device.seat).join('、')
      const messages = [
        affected.length ? `请先改派 ${affected.length} 支队伍：${names}。` : '',
        bound.length ? `请先在配机页处理 ${bound.length} 台已绑设备：${devices}。` : '',
      ]
      d.error.set(messages.filter(Boolean).join(' '))
      return
    }
    const areas = previous
      ? draft.areas.flatMap(area => area.code !== previous.code ? [area] : next ? [next] : [])
      : [...draft.areas, ...(next ? [next] : [])]
    const run = async () => {
      if (await d.act(labPath, { action: 'areas', revision, areas }, next ? '已保存区域' : '已移除区域')) close()
    }
    const changesNumbering = previous && (!next || previous.code !== next.code
      || previous.start !== next.start || next.count < previous.count)
    if (changesNumbering) {
      const oldSeats = seatsIn(previous).filter(seat => !remaining.has(seat))
      const published = data().published?.teams.filter(team => team.area === previous.code
        && (!next || next.code !== previous.code || (!!team.seat && removed(team.seat)))).length ?? 0
      const hint = [`将更改区域 ${previous.code} 的草稿编号或容量${oldSeats.length ? '，移除 ' + oldSeats.length + ' 个原座位' : ''}。`,
        published ? `目前发布表中的 ${published} 支队伍继续沿用旧表，重新发布前请核对。` : '',
        '请同步核对该区域的打印和气球分单范围。'].join('')
      confirmLab(d, revision, next ? '确认更改区域范围' : '确认移除区域', hint, () => void run())
    } else void run()
  }

  const stale = () => version() !== data().revision
  return (
    <View style={{ gap: 10 }}>
      <Head title="区域与座位" hint={data().managedAreas
        ? '已沿用考点的线下分区。可调整座位编号范围、备用和停用座位。'
        : '区域可以是一间机房，也可以是机房内的分区。'}>
        <If when={canManage() && !data().managedAreas && editing() === undefined}>
          <Btn id="lab-area-new" label="添加区域" primary disabled={d.busy()} press={() => edit(null)} />
        </If>
      </Head>
      <If when={editing() === undefined}>
        <Table items={areas().map(area => ({ area, id: area.code, search: areaName(area) }))}
          empty="本场尚无区域。添加区域后可以维护队伍。"
          hint="搜索区域编号或名称">
          {(item) => (
            <Line title={areaName(item().area)}
              hint={`${seatLabel(item().area.code, item().area.start)} 至 ${seatLabel(item().area.code, item().area.start + (item().area.count - 1))} · 可分配 ${available(item().area)} · 备用 ${item().area.reserved.length} · 停用 ${item().area.disabled.length}`}>
              <If when={canManage()}>
                <View style={{ ...row, flexWrap: 'wrap' }}>
                  <Btn id={'lab-area-edit-' + item().id} label="编辑" disabled={d.busy()} press={() => edit(item().area)} />
                  <If when={!data().managedAreas}>
                    <Btn id={'lab-area-remove-' + item().id} label="移除" disabled={d.busy()}
                      press={() => update(item().area, null, data().revision!)} />
                  </If>
                </View>
              </If>
            </Line>
          )}
        </Table>
        <If when={areas().length > 0}>
          <View style={row}><Btn id="lab-area-next" label="下一步 · 维护队伍" primary disabled={d.busy()} press={p.onRoster} /></View>
        </If>
      </If>
      <If when={editing() !== undefined}>
        <Panel>
          <View style={{ padding: 14, gap: 10 }}>
            <H2>{editing() ? '编辑区域 · ' + editing()?.code : '新建区域'}</H2>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <If when={!data().managedAreas}>
                <View style={{ ...fill, minWidth: 100, gap: 4 }}>
                  <Small>区域编号</Small>
                  <Field id="lab-area-code" hint="例如 A" value={fields().code} set={value => change('code', value)} />
                </View>
                <View style={{ ...fill, minWidth: 120, gap: 4 }}>
                  <Small>区域名称</Small>
                  <Field id="lab-area-name" hint="例如 东楼 201" value={fields().name} set={value => change('name', value)} />
                </View>
              </If>
              <View style={{ ...fill, minWidth: 85, gap: 4 }}>
                <Small>起始序号</Small>
                <Field id="lab-area-start" hint="从 01 起" value={fields().start} set={value => change('start', value)} />
              </View>
              <View style={{ ...fill, minWidth: 85, gap: 4 }}>
                <Small>座位数</Small>
                <Field id="lab-area-count" hint="例如 32" value={fields().count} set={value => change('count', value)} />
              </View>
            </View>
            <If when={!!region()}>
              <Note text={`${shortSeat(seatRows()[0]?.id)} 至 ${shortSeat(seatRows().at(-1)?.id)} · ${available(region()!)} 个可分配座位`} />
              <Small>点座位按钮可切换可分配、备用和停用。</Small>
              <Table items={seatRows()} empty="没有座位" hint="搜索完整座位号">
                {(item) => (
                  <Line title={shortSeat(item().id)}>
                    <Btn id={'lab-area-seat-' + item().id} label={statusName[status()[sequence(item().id)] ?? 'available']}
                      disabled={d.busy() || stale() || !canManage()} press={() => cycle(item().id)} />
                  </Line>
                )}
              </Table>
            </If>
            <If when={!region()}>
              <Small>编号允许英文字母和数字，起始序号与座位数须为正整数。</Small>
            </If>
            <If when={stale()}><Note warn text="区域或排座草稿已更新，请关闭后重新编辑。" /></If>
            <View style={row}>
              <Btn id="lab-area-save" label="保存区域" primary
                disabled={!region() || !validName() || stale() || d.busy() || !canManage()}
                press={() => update(editing() ?? null, region(), version())} />
              <Btn label="取消" disabled={d.busy()} press={cancel} />
            </View>
          </View>
        </Panel>
      </If>
    </View>
  )
}
