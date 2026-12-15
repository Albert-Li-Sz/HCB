import { computed, signal, View } from 'nsh'
import { Btn, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Table, type Props } from './parts'
import { rows, type RecordData } from './workspace'

export function StationPanel(props: Props) {
  const s = props.s,
    d = s.d,
    name = signal(''),
    area = signal(''),
    zone = signal<string | null>(null),
    reason = signal('')
  const status = computed(() => d.data().station)
  const savedZone = () => status()?.prefixes?.join(', ') || ''
  const ready = () =>
    !!status() &&
    s.view().connected &&
    !s.view().revoked &&
    (!s.view().stationId || status()?.id === s.view().stationId)
  const held = computed(() => {
    const roles = (d.data().roles ?? []) as string[]
    const active = (d.data().activeRoles ?? roles) as string[]
    return roles.filter((k) => !active.includes(k)).map((k) => (k === 'documents' ? '现场打印' : '气球配送'))
  })
  const title = () => name().trim() || d.user() + ' · 打印工作站'
  async function connect() {
    if (s.view().connected && !s.view().revoked && !(await s.send('disconnect'))) return
    await d.perform(async () => {
      const info = await d.post('station', { action: 'connect', name: title(), prefixes: area() })
      if (!info.code) throw Error('未收到配对信息，请刷新后再接入')
      if (!(await s.send('pair', info.code))) {
        // A failed pairing must not keep this seating area reserved.
        await d.post('station', { action: 'release' }).catch(() => {})
        throw Error(s.error() || '未能接入，请检查本机打印服务后重试。')
      }
    }, '设备默认暂停。请设置用途并试打。')
  }
  const apply = (printer: RecordData, change: RecordData) => {
    const preference = { ...printer, ...change }
    void d.act(
      'station',
      { action: 'printer', printer: printer.name, preference },
      '已保存，设备将在下次心跳同步',
    )
  }
  const take = (item: RecordData) =>
    d.question(
      '接管未开印任务',
      '任务 ' + item.id + ' 将仅由本机打印。已开印的任务无法接管。',
      () =>
        void d.act(
          'station',
          { action: 'take', id: item.id, kind: item.kind, target: item.target },
          '已转交本机',
        ),
    )
  const resolve = (id: string, decision: string) =>
    d.question(
      '确认纸张状态',
      '已实际出纸时，请勿选择重试。',
      () =>
        void d.act('station', { action: 'resolve', id, decision, reason: reason().trim() }, '已登记核对结果'),
    )
  return (
    <View style={{ gap: 12, paddingBottom: 16 }}>
      <Head
        title={status()?.name || '本机打印服务'}
        hint={d.contest()?.title + '  ·  ' + d.user() + '  ·  登录到期后继续值守，主动退出后停止。'}
      >
        <Btn label="刷新" ghost press={() => void d.refresh()} />
      </Head>
      <If
        when={
          ready() &&
          !rows(status()?.printers).some(
            (p) => p.enabled && !['error', 'offline', 'paused'].includes(p.status),
          )
        }
      >
        <Note
          warn
          text="本机没有可用的打印设备。请检查设备、启用备用机，或在其他工作站手动接管未开印的任务。"
        />
      </If>
      <If when={d.error()}>
        <Note text={d.error()} warn />
      </If>
      <If when={s.view().revoked}>
        <Note warn text="本机打印授权已失效。请核对本场岗位，再重新接入本机。" />
      </If>
      <If when={held().length > 0}>
        <Note text={'本场未开启' + held().join('、') + '。可先配置设备，开启相应功能后才能接收任务。'} />
      </If>
      <If when={d.data().dispatchError}>
        <Note warn text={'小票规则暂不可用 · ' + d.data().dispatchError} />
      </If>
      <If when={s.area() === 'receipts' && !!d.data().dispatch}>
        <TicketDispatch s={s} />
      </If>
      <If when={!ready()}>
        <Panel>
          <Line title="接入工作站" hint="输入 * 接收所有座位，多个前缀用逗号分隔。留空仅接收未划分的任务。" />
          <View style={{ ...row, gap: 8, padding: 14 }}>
            <Field id="station-name" hint={title()} value={name()} set={(v) => name.set(v)} />
            <Field id="station-area" hint="座位前缀，如 A、B 或 *" value={area()} set={(v) => area.set(v)} />
            <Btn
              primary
              id="station-connect"
              label={s.view().revoked ? '重新接入' : s.view().connected ? '切换接入' : '接入本机'}
              disabled={d.loading() || d.busy() || !d.data().roles?.length || !!s.busy()}
              press={() => {
                if (s.view().connected)
                  d.question(
                    '切换打印工作站',
                    '先停止原工作站，再接入本场比赛。请先核对未完成任务。',
                    () => void connect(),
                  )
                else void connect()
              }}
            />
          </View>
        </Panel>
      </If>
      <If when={ready() && s.area() === 'devices'}>
        <Panel>
          <Line
            title={
              '服务范围  ·  ' +
              (status()?.prefixes?.includes('*')
                ? '所有座位'
                : status()?.prefixes?.join('、') || '未划分座区')
            }
            hint="区域内设备离线时，等待人工接管。"
          >
            <Field
              id="zone"
              hint="* 全部，留空仅未划分"
              width={176}
              value={zone() ?? savedZone()}
              set={(v) => zone.set(v)}
            />
            <Btn
              label="调整范围"
              disabled={d.busy() || zone() === null || zone() === savedZone()}
              press={() =>
                d.question(
                  '修改服务范围',
                  zone()?.trim() || '清空前缀后，仅接收未划分的任务。',
                  () =>
                    void d.act('station', { action: 'area', prefixes: zone() }, '已调整范围').then((ok) => {
                      if (ok) zone.set(null)
                    }),
                )
              }
            />
          </Line>
          <Each of={rows(status()?.printers)} key={(p) => p.name}>
            {(p) => (
              <View>
                <Line
                  title={p().name}
                  hint={
                    p().enabled
                      ? p().kind === 'receipt'
                        ? '小票 · ' + p().receipt.width + ' mm · ' + p().receipt.mode
                        : '文档打印'
                      : '已停用'
                  }
                >
                  <If when={d.allowed('documents')}>
                    <Btn
                      label="文档"
                      primary={p().enabled && p().kind === 'document'}
                      press={() => apply(p(), { kind: 'document', enabled: true })}
                    />
                  </If>
                  <If when={d.allowed('receipts')}>
                    <Btn
                      label="58 mm"
                      primary={p().enabled && p().kind === 'receipt' && p().receipt.width === 58}
                      press={() =>
                        apply(p(), { kind: 'receipt', enabled: true, receipt: { ...p().receipt, width: 58 } })
                      }
                    />
                    <Btn
                      label="80 mm"
                      primary={p().enabled && p().kind === 'receipt' && p().receipt.width === 80}
                      press={() =>
                        apply(p(), { kind: 'receipt', enabled: true, receipt: { ...p().receipt, width: 80 } })
                      }
                    />
                    <If when={p().kind === 'receipt'}>
                      <Btn
                        label={p().receipt.mode === 'driver' ? '用 ESC/POS' : '用驱动'}
                        press={() =>
                          apply(p(), {
                            receipt: {
                              ...p().receipt,
                              mode: p().receipt.mode === 'driver' ? 'escpos' : 'driver',
                            },
                          })
                        }
                      />
                    </If>
                  </If>
                  <Btn label="停用" disabled={!p().enabled} press={() => apply(p(), { enabled: false })} />
                </Line>
                <If when={p().enabled}>
                  <Line title={'分配权重  ·  ' + p().weight}>
                    <Btn
                      label="−"
                      disabled={p().weight <= 1}
                      press={() => apply(p(), { weight: p().weight - 1 })}
                    />
                    <Btn
                      label="＋"
                      disabled={p().weight >= 10}
                      press={() => apply(p(), { weight: p().weight + 1 })}
                    />
                    <If when={p().kind === 'receipt' && p().receipt.mode === 'escpos'}>
                      <Btn
                        label="切纸"
                        primary={p().receipt.cut}
                        press={() => apply(p(), { receipt: { ...p().receipt, cut: !p().receipt.cut } })}
                      />
                    </If>
                  </Line>
                </If>
              </View>
            )}
          </Each>
        </Panel>
      </If>
      <If when={ready() && rows(d.data().review).length > 0}>
        <Note text="出纸状态不确定，请到现场核对后再操作。" warn />
        <View style={row}>
          <Field id="review-reason" hint="填写核对说明" value={reason()} set={(v) => reason.set(v)} />
        </View>
        <Each of={rows(d.data().review)} key={(x) => x.id}>
          {(x) => (
            <Line title={x().printer} hint={x().id}>
              <Btn disabled={!reason().trim()} label="已出纸" press={() => resolve(x().id, 'printed')} />
              <Btn disabled={!reason().trim()} label="重新排队" press={() => resolve(x().id, 'retry')} />
              <Btn disabled={!reason().trim()} label="取消" press={() => resolve(x().id, 'cancel')} />
            </Line>
          )}
        </Each>
      </If>
      <If when={ready() && s.area() !== 'devices'}>
        <Small>待打印 · 仅人工接管指定任务</Small>
        <Table
          items={rows(d.data().waiting).filter((x) => s.area() === 'jobs' || s.area() === x.kind)}
          empty="当前没有等待接管的任务"
        >
          {(x) => (
            <Line title={(x().kind === 'documents' ? '文档' : '小票') + '  ·  UID ' + x().uid} hint={x().id}>
              <Btn
                label={x().target === status()?.id ? '已接管' : '交给本机'}
                disabled={x().target === status()?.id}
                press={() => take(x())}
              />
            </Line>
          )}
        </Table>
      </If>
    </View>
  )
}

function TicketDispatch(props: Props) {
  const d = props.s.d
  const config = computed(() => d.data().dispatch || {})
  const tickets = computed(() => config().tickets || {})
  const rules = computed(() => rows(tickets().rules))
  const draft = signal<RecordData | null>(null)
  const version = signal<RecordData>({})
  const prefix = signal('')
  const editing = computed(() => draft()?.contest === d.owner())
  const same = (a: RecordData, b: RecordData) => a.server === b.server && a.printer === b.printer
  const selected = (p: RecordData) => rows(draft()?.printers).some((ref) => same(ref, p))
  const describe = (item: RecordData) => {
    const labels = rows(config().problems)
      .filter((p) => item.problems?.includes(p.pid))
      .map((p) => p.label)
    return [
      item.zones?.includes('*') ? '全部座区' : (item.zones || []).join('、') || '全部座区',
      labels.join('、') || '全部题目',
      rows(item.printers)
        .map((p) => p.printer)
        .join('、'),
    ].join(' · ')
  }
  const edit = (rule?: RecordData) => {
    prefix.set(rule?.zones.join(', ') || '')
    version.set(config().versions)
    draft.set({ name: '', problems: [], printers: [], ...rule, contest: d.owner() })
  }
  const change = (patch: RecordData) => draft.set({ ...draft(), ...patch })
  const save = async (patch: RecordData) => {
    const result = await d.act(
      'balloons/dispatch',
      { tickets: { ...tickets(), ...patch }, versions: editing() ? version() : config().versions },
      '小票分单已保存',
    )
    if (result) draft.set(null)
  }
  const submit = () => {
    const item = {
      ...draft(),
      zones: prefix()
        .split(/[,，、;；\s]+/)
        .filter(Boolean),
    }
    const list = draft()?.id ? rules().map((r) => (r.id === draft()?.id ? item : r)) : [...rules(), item]
    void save({ rules: list })
  }
  const move = (rule: RecordData, offset: number) => {
    const list = [...rules()]
    const i = list.findIndex((r) => r.id === rule.id)
    if (i < 0 || !list[i + offset]) return
    list.splice(i, 1)
    list.splice(i + offset, 0, rule)
    void save({ rules: list })
  }
  return (
    <View style={{ gap: 10 }}>
      <Panel>
        <Line title="气球小票" hint="按顺序匹配第一条规则。该规则的设备均不可用时，保留任务等待人工接管。">
          <Btn
            id="ticket-dispatch"
            primary={!!tickets().enabled}
            disabled={editing() || d.busy()}
            label={tickets().enabled ? '已开启' : '开启小票'}
            press={() => void save({ enabled: !tickets().enabled })}
          />
        </Line>
        <If when={!editing()}>
          <Line title="打印内容">
            <Btn
              primary={!!tickets().solvedList}
              label="解题列表"
              press={() => void save({ solvedList: !tickets().solvedList })}
            />
            <Btn
              primary={!!tickets().members}
              label="队员姓名"
              press={() => void save({ members: !tickets().members })}
            />
          </Line>
          <Each of={rules()} key={(r) => r.id}>
            {(r) => (
              <Line title={r().name} hint={describe(r())}>
                <Btn label="上移" disabled={rules()[0]?.id === r().id} press={() => move(r(), -1)} />
                <Btn
                  label="下移"
                  disabled={rules()[rules().length - 1]?.id === r().id}
                  press={() => move(r(), 1)}
                />
                <Btn label="编辑" press={() => edit(r())} />
                <Btn
                  label="移除"
                  press={() =>
                    d.question(
                      '移除分单规则',
                      r().name,
                      () => void save({ rules: rules().filter((x) => x.id !== r().id) }),
                    )
                  }
                />
              </Line>
            )}
          </Each>
          <Line title="座区与题目" hint="没有匹配的规则时，按工作站的座位前缀分单。">
            <Btn id="dispatch-add" label="添加规则" disabled={rules().length >= 30} press={() => edit()} />
          </Line>
        </If>
        <If when={editing()}>
          <View style={{ ...row, gap: 8, padding: 12 }}>
            <Field
              id="dispatch-name"
              hint="分配规则名称"
              value={draft()?.name || ''}
              set={(v) => change({ name: v })}
            />
            <Field
              id="dispatch-zones"
              hint="* 全部，或输入 A、B"
              value={prefix()}
              set={(v) => prefix.set(v)}
            />
          </View>
          <View style={{ ...row, flexWrap: 'wrap', gap: 6, padding: 12 }}>
            <Small>不选择时包含全部题目</Small>
            <Each of={rows(config().problems)} key={(p) => String(p.pid)}>
              {(p) => (
                <Btn
                  id={'dispatch-problem-' + p().pid}
                  label={p().label}
                  primary={draft()?.problems?.includes(p().pid)}
                  press={() => {
                    const ids: number[] = draft()?.problems || []
                    change({
                      problems: ids.includes(p().pid)
                        ? ids.filter((id) => id !== p().pid)
                        : [...ids, p().pid],
                    })
                  }}
                />
              )}
            </Each>
          </View>
          <View style={{ paddingHorizontal: 12, gap: 8 }}>
            <Table
              hint="搜索打印机或工作站"
              items={rows(config().printers)}
              empty="请先在打印机管理中设置一台 58 mm 或 80 mm 小票机。"
            >
              {(p) => (
                <Line
                  title={p().printer}
                  hint={p().serverName + (p().usable ? ' · 可打印' : ' · 暂不可用')}
                  warn={!p().usable}
                >
                  <Btn
                    id={'dispatch-printer-' + p().printer}
                    primary={selected(p())}
                    label={selected(p()) ? '已选' : '选择'}
                    press={() =>
                      change({
                        printers: selected(p())
                          ? rows(draft()?.printers).filter((x) => !same(x, p()))
                          : [...rows(draft()?.printers), { server: p().server, printer: p().printer }],
                      })
                    }
                  />
                </Line>
              )}
            </Table>
          </View>
          <Line title={'已选 ' + (draft()?.printers?.length || 0) + ' 台设备'}>
            <Btn label="取消" press={() => draft.set(null)} />
            <Btn
              primary
              id="dispatch-save"
              label="保存规则"
              disabled={!draft()?.printers?.length || d.busy()}
              press={submit}
            />
          </Line>
        </If>
      </Panel>
    </View>
  )
}
