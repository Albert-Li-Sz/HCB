import { EnableService } from './service-access'
import { mapRooms, roomWindow, roomKey } from './management'
import { cleanup, computed, effect, signal, Text, View } from 'nsh'
import { blue, Btn, cut, fill, good, H2, hover, Panel, row, Small, tint, warn } from './kit'
import { Field, Head, Line, Note, Pick, Stats, Table, type Props } from './parts'
import { draft, Entry, numberField, Tabs } from './settings-form'
import { clock, rows, type RecordData } from './workspace'

const labels: Record<string, string> = {
  online: '在线',
  weak: '连接较弱',
  offline: '离线',
  never: '未上线',
  pending: '待确认',
  unknown: '未核实',
  empty: '空位',
}
export function Floor(props: Props) {
  const s = props.s,
    d = s.d,
    data = d.data
  const managed = () => data().labPublished === true
  const localManager = () => d.manager() || d.siteManager()
  const canLayout = (op: string) => localManager() && (!managed() || op === 'move' || op === 'arrange')
  const group = signal(''),
    status = signal(''),
    search = signal(''),
    block = signal(0),
    selected = signal('')
  const mode = signal('')
  const map = computed(() => mapRooms(data()))
  const room = computed(() => map().rooms.find((r) => r.id === group()) || map().rooms[0])
  const positions = () => room()?.positions || []
  const current = computed(() => positions().find((v) => v.id === selected()))
  const panel = computed(() => roomWindow(positions(), block()))
  const matches = computed(() => {
    const q = search().trim().toLowerCase()
    if (!q && !status()) return []
    return map().positions.filter(
      (v) =>
        (!q || v.search.includes(q)) &&
        (!status() || (status() === 'issues' ? v.attention : v.state === status())),
    )
  })
  const counts = computed(() => {
    const result = { empty: 0, online: 0, issues: 0 }
    for (const v of positions()) {
      if (v.state === 'empty') result.empty++
      if (v.state === 'online') result.online++
      if (v.attention) result.issues++
    }
    return result
  })
  const f = draft(
    d,
    () => ({
      room: room()?.room || '',
      zone: room()?.zone || '',
      prefix: '',
      start: '1',
      columns: '8',
      count: '24',
      name: current()?.seat || '',
      row: String(current()?.row || 1),
      column: String(current()?.column || 1),
    }),
    () => ({ revision: data().revision }),
  )
  let active = true
  cleanup(() => { active = false })
  effect(() => {
    if (!managed()) return
    queueMicrotask(() => {
      if (active && managed() && mode() === 'generate') {
        f.reset()
        mode.set('')
      }
    })
  })
  function focus(v: RecordData) {
    group.set(v.group)
    block.set(v.tile)
    selected.set(v.id)
    status.set('')
    search.set('')
  }
  function assign(v: RecordData) {
    if (managed() || !v || !d.allowed('seats') || d.busy()) return
    d.seatToEdit.set({
      revision: data().revision,
      position: v.assignment || { room: v.room, zone: v.zone, seat: v.seat },
    })
    s.go('seats')
  }
  function layout(op: string) {
    if (!canLayout(op) || d.busy() || f.stale()) return
    const body: RecordData = {
      action: 'layout',
      mode: op,
      revision: f.versions().revision,
      room: f.get('room').trim(),
      zone: f.get('zone').trim(),
    }
    try {
      if (!body.room) throw Error('请填写机房名称')
      if (op === 'generate' || op === 'arrange') body.columns = numberField(f.get('columns'), '列数', 1, 64, true)
      if (op === 'generate') {
        body.prefix = f.get('prefix').trim()
        body.start = numberField(f.get('start'), '起始号', 1, 99999, true)
        body.count = numberField(f.get('count'), '座位数', 1, 5000, true)
      }
      if (op === 'move' || op === 'remove') body.seat = current()?.seat
      if (op === 'move') {
        body.row = numberField(f.get('row'), '行号', 1, 5000, true)
        body.column = numberField(f.get('column'), '列号', 1, 64, true)
        if (!managed()) body.name = f.get('name').trim()
      }
    } catch (e) {
      d.error.set((e as Error).message)
      return
    }
    const send = async () => {
      if (!canLayout(op) || body.revision !== data().revision
          || (managed() && body.name !== undefined && body.name !== body.seat)) return
      if (!(await d.perform(() => d.post('workstations/map', body), '机房布局已更新', false))) return
      f.reset()
      mode.set('')
      selected.set('')
      await d.refresh()
      group.set(roomKey(body))
      const first = body.prefix + String(body.start).padStart(2, '0')
      const updated = positions().find((v) => v.seat === (op === 'generate' ? first : body.name || body.seat))
      if (updated && ['move', 'generate'].includes(op)) focus(updated)
      else block.set(0)
    }
    if (op === 'clear' || op === 'remove' || op === 'arrange') {
      const action =
        op === 'clear'
          ? '移除本区 ' + counts().empty + ' 个空位'
          : op === 'remove'
            ? '删除空座 ' + body.seat
            : '重新排列本区全部位置'
      d.question(action, room()?.name + '。保留账号、登录状态和提交授权。', () => void send())
    } else void send()
  }
  const caption = (v: RecordData) =>
    [v.seat, labels[v.state], v.team?.name, v.attention ? '需核对' : ''].filter(Boolean).join(' · ')
  return (
    <View style={{ gap: 12 }}>
      <Head
        title="可视化机房"
        hint={
          managed()
            ? '选择座位查看状态。管理员可调整座位在图上的位置。'
            : localManager()
            ? '选择座位查看在线状态、分配账号或移动位置。'
            : '选择座位查看状态。机位调整需本场管理员操作。'
        }
      >
        <If when={!mode() && d.allowed('seats')}>
          <Btn id="floor-seats" label={managed() ? '查看已发布机位' : '机位分配'} press={() => s.go('seats')} />
        </If>
        <If when={!mode() && !managed() && d.allowed('seats')}>
          <Btn id="floor-generate" primary label="添加座位" press={() => mode.set('generate')} />
        </If>
        <If when={managed() && !mode() && d.allowed('lab')}>
          <Btn id="floor-lab" primary label="机房管理" press={() => s.go('lab')} />
        </If>
        <If when={!!mode()}>
          <Btn label="取消" id="floor-cancel" press={() => f.leave(() => mode.set(''))} />
        </If>
      </Head>
      <If when={managed()}>
        <Note text="本场已发布座位表。机房图可移动或重排现有座位。调整编号、队伍或配机，请前往 Desktop「现场服务 → 机房管理」。" />
      </If>
      <If when={d.manager() && !d.feature('presence')}>
        <EnableService d={d} feature="presence" />
      </If>
      <If when={(!d.manager() && !d.feature('presence')) || !!data().presence?.error}>
        <Note
          warn={!!data().presence?.error}
          text={data().presence?.error || '本场未启用机位监控，当前只显示座位安排。'}
        />
      </If>
      <If when={!!mode() && canLayout(mode())}>
        <If when={f.stale()}>
          <Note warn text="机位表已变化，请取消后重新选择。" />
        </If>
        <Panel>
          <If when={mode() === 'generate'}>
            <Entry f={f} path="room" title="机房" width={220} hint="新名称会创建机房，已有机房会在末行追加。" />
            <Entry f={f} path="zone" title="座区" width={220} hint="可留空" />
            <Entry f={f} path="prefix" title="座位前缀" hint="例如 A，首个座位为 A01" />
            <Entry f={f} path="start" title="起始号" />
            <Entry f={f} path="count" title="新增座位数" />
          </If>
          <If when={mode() === 'move'}>
            <Line
              title={current()?.seat || '座位'}
              hint="若目标位置已有座位，两者将交换位置。账号仍随原座位号。"
            />
            <If when={!managed() && !current()?.uid}>
              <Entry f={f} path="name" title="座位号" />
            </If>
            <Entry f={f} path="row" title="行号" />
            <Entry f={f} path="column" title="列号" />
          </If>
          <If when={mode() !== 'move'}>
            <Entry f={f} path="columns" title="每行座位数" hint="1 至 64 列" />
          </If>
        </Panel>
        <View style={row}>
          <Btn
            primary
            id="floor-save"
            disabled={d.busy() || f.stale() || (mode() === 'move' && !current())}
            label={mode() === 'generate' ? '生成座位' : mode() === 'arrange' ? '重排本区' : '更新位置'}
            press={() => layout(mode())}
          />
        </View>
      </If>
      <If when={!mode()}>
        <If when={!!room()}>
          <Pick
            title="机房与座区"
            id="floor-room"
            value={room()?.id || ''}
            items={map().rooms}
            set={(id) => {
              group.set(id)
              block.set(0)
              selected.set('')
            }}
          />
          <Stats
            items={[
              ['本区座位', positions().length],
              ['在线', counts().online],
              ['需核对', counts().issues],
              ['空位', counts().empty],
            ]}
          />
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Field
              id="floor-search"
              hint="跨机房搜索队名、座位、UID 或 IP"
              value={search()}
              set={(v) => search.set(v)}
            />
            <Tabs
              id="floor-status"
              options={{ '': '座位图', issues: '需核对', online: '在线', empty: '空位', never: '未上线' }}
              active={status()}
              select={(v) => status.set(v)}
            />
          </View>
          <If when={!!search().trim() || !!status()}>
            <View style={row}>
              <Small>{'全部机房 · 匹配 ' + matches().length + ' 项'}</Small>
              <Btn
                label="清空筛选"
                press={() => {
                  status.set('')
                  search.set('')
                }}
              />
            </View>
            <Table hideSearch items={matches()} empty="全场没有符合条件的座位">
              {(v) => (
                <Line title={caption(v())} hint={v().title}>
                  <Btn label="定位" id={'locate-' + v().seat} press={() => focus(v())} />
                </Line>
              )}
            </Table>
          </If>
          <If when={!search().trim() && !status()}>
            <Panel>
              <View style={{ gap: 7, padding: 12 }}>
                <View style={row}>
                  <H2>{room()?.name || ''}</H2>
                  <View style={fill} />
                  <If when={panel().pages.length > 1}>
                    <Btn
                      id="floor-before"
                      label="上一块"
                      disabled={!panel().index}
                      press={() => {
                        block.set(panel().pages[panel().index - 1])
                        selected.set('')
                      }}
                    />
                    <Small>{panel().index + 1 + ' / ' + panel().pages.length}</Small>
                    <Btn
                      id="floor-after"
                      label="下一块"
                      disabled={panel().index + 1 >= panel().pages.length}
                      press={() => {
                        block.set(panel().pages[panel().index + 1])
                        selected.set('')
                      }}
                    />
                  </If>
                </View>
                <Small>
                  {'自第 ' + (panel().top + 1) + ' 行、第 ' + (panel().left + 1) + ' 列起　·　! 表示需核对'}
                </Small>
                <Each of={panel().grid} key={(v) => v.n}>
                  {(r) => (
                    <View style={{ ...row, gap: 6 }}>
                      <View style={{ width: 32 }}>
                        <Small>{String(r().n)}</Small>
                      </View>
                      <Each of={r().seats} key={(c) => c.column}>
                        {(c) => (
                          <View style={{ ...fill, height: 56, maxWidth: 145 }}>
                            <If when={!!c().seat}>
                              <View
                                role="button"
                                accessibilityLabel={caption(c().seat!)}
                                testID={'place-' + r().n + '-' + c().column}
                                accessibilityState={{ selected: selected() === c().seat?.id }}
                                class={
                                  'border ' +
                                  (selected() === c().seat?.id ? 'border-primary ' : 'border-border ') +
                                  hover
                                }
                                onPress={() => focus(c().seat!)}
                                style={{
                                  ...fill,
                                  gap: 4,
                                  justifyContent: 'center',
                                  alignItems: 'center',
                                  paddingHorizontal: 3,
                                  borderRadius: 7,
                                  backgroundColor: selected() === c().seat?.id ? tint() : undefined,
                                }}
                              >
                                <Text class="text-foreground" style={{ ...cut, fontSize: 13, fontWeight: 600 }}>
                                  {c().seat?.seat || ''}
                                </Text>
                                <Text
                                  style={{
                                    ...cut,
                                    fontSize: 11,
                                    color: c().seat?.attention
                                      ? warn()
                                      : c().seat?.state === 'online'
                                        ? good()
                                        : blue(),
                                  }}
                                >
                                  {(c().seat?.attention ? '! ' : '') + labels[c().seat?.state]}
                                </Text>
                              </View>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
              <If when={!!current()}>
                <Line
                  title={current() ? caption(current()!) : ''}
                  hint={[
                    current()?.uid && 'UID ' + current()?.uid,
                    current()?.team?.ip || current()?.assignment?.ip,
                    current()?.team?.host || current()?.assignment?.host,
                    current()?.team?.agentOnline && 'Agent 在线',
                    current()?.team?.lastSeen && '最后在线 ' + clock(current()?.team?.lastSeen),
                    current()?.report?.status,
                    ...(current()?.flags || []),
                  ]
                    .filter(Boolean)
                    .join('　')}
                >
                  <If when={localManager()}>
                    <Btn label="移动" id="floor-move" press={() => mode.set('move')} />
                    <If when={!managed() && !current()?.uid}>
                      <Btn label="删除" danger id="floor-remove" press={() => layout('remove')} />
                    </If>
                    <If when={!managed()}>
                      <Btn
                        label={current()?.uid ? '编辑机位' : '分配账号'}
                        id="floor-bind"
                        primary
                        press={() => assign(current()!)}
                      />
                    </If>
                  </If>
                </Line>
              </If>
            </Panel>
            <If when={localManager()}>
              <View style={row}>
                <Btn label="调整每行列数" id="floor-arrange" press={() => mode.set('arrange')} />
                <If when={!managed()}>
                  <Btn
                    label="清理本区空位"
                    id="floor-clear"
                    danger
                    disabled={!counts().empty}
                    press={() => layout('clear')}
                  />
                </If>
              </View>
            </If>
          </If>
        </If>
        <If when={!room()}>
          <Note
            text={localManager() && !managed() ? '尚无座位。可以添加空座位，或在「机位分配」中导入机位表。' : '尚无可查看的机位。'}
          />
        </If>
      </If>
    </View>
  )
}
