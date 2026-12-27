import { BalloonControls, EnableService } from './service-access'
import { computed, signal, View } from 'nsh'
import { Btn, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Table, type Props } from './parts'
import { payload, rows, type RecordData } from './workspace'

export function toggleHost(s: Props['s'], host: RecordData) {
  const local = !!s.view().stationId && s.view().stationId === host.id
  const effect = !host.paused
    ? '停止向这台主机分发新任务，已出纸的任务仍可回报。'
    : local && s.view().paused
      ? '恢复派单后，本机仍暂停接单。准备好后再点「开始接单」。'
      : '如果这台电脑已开始接单，恢复派单后可能立即打印排队中的任务。'
  s.d.question(host.paused ? '恢复向这台主机派单' : '暂停向这台主机派单', host.name + ' · ' + effect, async () => {
    const message = host.paused ? '已恢复向这台主机派单' : '已暂停向这台主机派单'
    const ok = await s.d.act('station', {
      action: 'configure', id: host.id, revision: host.revision, paused: !host.paused,
    }, message)
    if (ok && local && host.id === s.view().stationId && await s.send('refresh')) s.say(message)
  })
}

const roomCodes = (codes: string[]) => codes.includes('*') ? [] : codes.map(code => code.toUpperCase().replace(/-$/, ''))
const roomScope = (codes: string[]) => roomCodes(codes).length ? codes.join('、') + ' 专用' : '考点共用'

function RoomPicker(p: { rooms: RecordData[]; value: string[]; set: (codes: string[]) => void; id: string }) {
  const selected = () => roomCodes(p.value)
  return (
    <View style={{ ...row, flexWrap: 'wrap', gap: 6 }}>
      <Btn id={p.id + '-shared'} label="考点共用" primary={!selected().length} press={() => p.set([])} />
      <Each of={p.rooms} key={room => room.section}>
        {room => (
          <Btn id={p.id + '-' + room().section} label={room().section + ' · ' + room().sectionName}
            primary={selected().includes(room().section)}
            press={() => p.set(selected().includes(room().section)
              ? selected().filter(code => code !== room().section) : [...selected(), room().section])} />
        )}
      </Each>
    </View>
  )
}

function SitePrinting(p: Props) {
  const d = p.s.d
  const rooms = () => rows(d.data().rooms)
  const issues = () => rooms().filter(room => !room.available || room.offline.length)
  const expanded = signal(false)
  const toggle = () => {
    const { siteId, siteName, revision, printEnabled } = d.data()
    const action = printEnabled ? '暂停本考点打印' : '开启本考点打印'
    d.question(action, siteName + ' · 仅调整本考点的文档打印，其他考点和气球小票不受影响。',
      () => void d.act('station', { action: 'printEnabled', siteId, revision, printEnabled: !printEnabled }, '已更新考点打印设置'))
  }
  return (
    <Panel>
      <Line title={d.data().siteName + ' · ' + (!rooms().length ? '无现场机房' : d.data().printEnabled ? '考点打印已开启' : '考点打印已暂停')}
        hint={rooms().length ? '共用机仅接收未配专用机的机房任务。专用机故障请联系维修，不会自动转单。' : '线上分区不使用现场打印。'}>
        <If when={rooms().length && d.data().manager}>
          <Btn id="site-print-toggle" label={d.data().printEnabled ? '暂停本考点打印' : '开启本考点打印'}
            disabled={d.busy() || d.loading()} press={toggle} />
        </If>
      </Line>
      <If when={!!rooms().length}>
        <Line title={rooms().length + ' 间机房 · ' + issues().length + ' 间需检查'} warn={!!issues().length}>
          <Btn id="site-print-rooms" label={expanded() ? '收起机房' : '查看机房'} press={() => expanded.set(!expanded())} />
        </Line>
        <If when={expanded()}>
          <Table items={rooms()} hint="搜索机房或故障设备" empty="暂无现场机房">
            {room => (
              <Line title={room().section + ' · ' + room().sectionName}
                warn={!room().available || !!room().offline.length}
                hint={(room().dedicated ? '机房专用' : '考点共用') + ' · ' + room().available + ' 台主机可用' +
                  (room().offline.length ? ' · 请检查维修「' + room().offline.join('、') + '」' : '')} />
            )}
          </Table>
        </If>
      </If>
    </Panel>
  )
}

export function StationPanel(props: Props) {
  const s = props.s,
    d = s.d,
    name = signal(''),
    area = signal(''),
    zone = signal<string | null>(null),
    reason = signal('')
  const status = computed(() => d.data().station)
  const scoped = () => !!d.data().siteId && Array.isArray(d.data().rooms)
  const onsite = () => !scoped() || !!d.data().rooms.length
  const savedZone = () => status()?.prefixes?.join(', ') || ''
  const ready = () => !!status() && s.localStation()
  const setup = () => s.area() === 'devices' || s.printSetup()
  const canPrint = () => d.feature('print') && d.profile().contest?.allowPrint !== false
  function changePrint() {
    if (!d.manager() || d.busy() || d.loading()) return
    const owner = d.owner(), enable = !canPrint()
    d.question(enable ? '开放打印申请' : '暂停新申请',
      enable ? '允许选手申请打印。接入设备并试打后再开始接单。' : '停止接收新的打印申请，已送入队列的任务仍需核对。',
      () => void d.perform(async () => {
        const current = await d.get('control/data?view=settings')
        if (d.owner() !== owner) throw Error('比赛已切换，请重新核对。')
        const profile = current.services.current
        const common = { _versions: current.versions, _reason: '打印页 · 文档打印' }
        if (!profile.features.print) throw Error('文档打印已关闭，请核对最新设置后再开启。')
        if (current.contest.allowPrint !== enable) {
          await d.post('control', payload('print', { ...common, allowPrint: enable }))
        }
      }, enable ? '已开放打印申请，请试打后接单' : '已暂停新的打印申请'))
  }
  const relevant = (kind: string) =>
    s.area() === 'devices' || s.area() === 'jobs' || s.area() === kind
  const held = computed(() => {
    const roles = (d.data().roles ?? []) as string[]
    const active = (d.data().activeRoles ?? roles) as string[]
    return roles.filter((k) => relevant(k) && !active.includes(k))
      .map((k) => (k === 'documents' ? '现场打印' : '气球配送'))
  })
  const review = computed(() => rows(d.data().review).filter(x => relevant(x.kind)))
  const waiting = computed(() => rows(d.data().waiting).filter(x => relevant(x.kind)))
  // The worker reports its queues as paused to Hydro until local intake resumes.
  // Check both states before offering a transfer, once per kind, not per row.
  function transferBlock(kind: string) {
    if (s.hostPaused()) return '请先恢复派单'
    if (!ready() || s.intakeBlock()) return '请先核对本机接单状态'
    if (s.view().paused) return '请先开始接单'
    const ticket = kind === 'receipts'
    const role = ticket ? 'receipt' : 'document'
    const active = d.data().activeRoles ?? d.data().roles ?? []
    if (!active.includes(kind) || !status()?.jobs?.includes(kind)) return '本机未获此任务权限'
    if (!s.available().some(p => p.receipt === ticket))
      return ticket ? '请先启用可用的小票机' : '请先启用可用的文档打印机'
    if (!rows(status()?.printers).some(p => p.kind === role && p.enabled && ['idle', 'printing'].includes(p.status)))
      return '等待主机同步设备状态'
    return ''
  }
  const documentsBlock = computed(() => transferBlock('documents'))
  const receiptsBlock = computed(() => transferBlock('receipts'))
  const reasonFor = (item: RecordData) => item.target === status()?.id
    ? '已接管'
    : item.kind === 'receipts' ? receiptsBlock() : documentsBlock()
  const defaultName = () => d.user() + ' · 打印工作站'
  const title = () => name().trim() || defaultName()
  // Match normalizeServerInput before disconnecting an existing station.
  const prefixes = computed(() => [...new Set(area().split(/[\s,，、;；]+/).filter(Boolean))])
  const pairingError = computed(() => title().length > 40 ? '工作站名称不能超过 40 个字符。'
    : !scoped() && prefixes().some(p => p.length > 16) ? '每个座位前缀最多 16 个字符，多个前缀请用逗号分隔。' : '')
  const scopeName = () => scoped() ? roomScope(prefixes()) : prefixes().includes('*') ? '所有座位' : prefixes().length ? '按座位前缀' : '仅未分区'
  const coverage = computed(() => {
    if (scoped()) return '主机默认范围，可为每台文档打印机单独选择机房。'
    if (prefixes().includes('*')) return '接收所有座位的任务，包括未填写座位的队伍。'
    if (!prefixes().length) return '只接其他工作站范围外的任务。单机负责全场可选「所有座位」。'
    const first = prefixes().slice(0, 3).join('、')
    return '只接收座位以 ' + first + (prefixes().length > 3 ? ' 等 ' + prefixes().length + ' 个前缀' : '') + ' 开头的任务。'
  })
  async function connect() {
    if (pairingError()) return
    const input = { action: 'connect', name: title(), prefixes: area() }
    if (s.view().connected && !s.view().revoked && !(await s.send('disconnect'))) return
    const owner = d.owner(), page = s.area()
    const paired = await d.perform(async () => {
      const info = await d.post('station', input)
      if (!info.code || !(await s.send('pair', info.code))) {
        const message = info.code ? s.error() : '未收到有效的打印授权，请刷新后重新接入。'
        // perform() displays this error next to the station form.
        s.error.set('')
        // A failed pairing must not keep this seating area reserved.
        await d.post('station', { action: 'release' }).catch(() => {})
        throw Error(message || '未能接入，请检查本机打印服务后重试。')
      }
    }, '设备默认暂停。请设置用途并试打。')
    if (paired && owner === d.owner() && page === s.area() && (page === 'documents' || page === 'receipts'))
      s.showPrinters()
  }
  const apply = (printer: RecordData, change: RecordData) => {
    const preference = { ...printer, ...change }
    void d.act(
      'station',
      { action: 'printer', printer: printer.name, preference },
      '已保存，设备将在下次心跳同步',
    )
  }
  const take = (item: RecordData) => {
    if (reasonFor(item) || d.loading() || d.busy() || s.busy()) return
    d.question(
      '接管未开印任务',
      '任务 ' + item.id + ' 将仅由本机打印。已开印的任务无法接管。',
      () => {
        if (reasonFor(item) || s.busy()) return s.say('接单状态已变化，请刷新后重试。')
        void d.act(
          'station',
          { action: 'take', id: item.id, kind: item.kind, target: item.target },
          '已转交本机',
        )
      },
    )
  }
  const resolve = (id: string, decision: string) =>
    d.question(
      '确认纸张状态',
      '已实际出纸时，请勿选择重试。',
      () =>
        void d.act('station', { action: 'resolve', id, decision, reason: reason().trim() }, '已登记核对结果'),
    )
  return (
    <View style={{ gap: 12, paddingBottom: 16 }}>
      <If when={!ready() || s.area() === 'devices'}>
        <Head
          title={status()?.name || '本机打印服务'}
          hint={d.contest()?.title + '  ·  ' + d.user() + '  ·  登录到期后继续值守，主动退出后停止。'}
        >
          <Btn label="刷新" ghost press={() => void d.refresh()} />
        </Head>
      </If>
      <If when={d.base().startsWith('http://') && !ready()}>
        <Note warn text="接入此 HTTP 站点会明文传输配对凭证和打印内容。仅在可信内网使用。" />
      </If>
      <If when={d.error()}>
        <Note text={d.error()} warn />
      </If>
      <If when={d.manager() && d.allowed('documents') && !!d.updated() && !d.feature('print') && (s.area() === 'documents' || setup() || s.area() === 'jobs')}>
        <EnableService d={d} feature="print" id="print-service" />
      </If>
      <If when={d.manager() && d.allowed('receipts') && !!d.updated() && (s.area() === 'receipts' || s.area() === 'devices')}>
        <BalloonControls d={d} tickets={!d.data().dispatch} />
      </If>
      <If when={d.allowed('documents') && !!d.updated() && (!d.manager() || d.feature('print')) && (s.area() === 'documents' || setup() || s.area() === 'jobs')}>
        <Line title={canPrint() ? '本场允许文档打印' : d.feature('print') ? '文档打印 · 已暂停新申请' : '本场未开启文档打印'}
          hint={!canPrint() && !d.manager() ? '请联系本场管理员开启文档打印。'
            : !ready() ? '接入本机后设置打印机和座区。'
            : !s.available().length ? '选择设备用途并试打，确认出纸后开始接单。'
            : s.view().paused ? '本机尚未接单。请先核对设备与座区，确认试打结果。'
            : '交接前先暂停接单，核对在印任务与待处理记录。'}>
          <If when={d.manager()}>
            <Btn id="print-service" label={d.busy() ? '正在处理…' : canPrint() ? '暂停新申请' : '开放打印申请'}
              disabled={d.busy() || d.loading()} press={changePrint} />
          </If>
        </Line>
      </If>
      <If when={scoped() && d.allowed('documents') && s.area() !== 'receipts'}>
        <SitePrinting s={s} />
      </If>
      <If when={held().length > 0 && onsite()}>
        <View style={row}>
          <View style={{ flex: 1 }}>
            <Note text={'本场未开启' + held().join('、') + '，对应任务暂停分发。'} />
          </View>
          <If when={!d.manager() && d.allowed('control') && s.area() !== 'documents'}>
            <Btn id="station-control" label="现场控制" press={() => s.go('control')} />
          </If>
        </View>
      </If>
      <If when={d.data().dispatchError}>
        <Note warn text={'小票规则暂不可用 · ' + d.data().dispatchError} />
      </If>
      <If when={s.area() === 'receipts' && !!d.data().dispatch}>
        <TicketDispatch s={s} />
      </If>
      <If when={!ready() && !!d.updated() && onsite()}>
        <Panel>
          <Line title={'接入工作站  ·  ' + scopeName()} warn={!!pairingError()} hint={pairingError() || coverage()}>
            <If when={!scoped()}>
              <Btn id="station-all" label="所有座位" disabled={area() === '*'} press={() => area.set('*')} />
              <Btn id="station-rest" label="仅未分区" disabled={!area()} press={() => area.set('')} />
            </If>
          </Line>
          <If when={scoped()}>
            <View style={{ padding: 12 }}>
              <RoomPicker id="station-room" rooms={rows(d.data().rooms)} value={prefixes()} set={codes => area.set(codes.join(', '))} />
            </View>
          </If>
          <View style={{ ...row, gap: 8, padding: 14 }}>
            <Field id="station-name" hint={defaultName()} value={name()} set={(v) => name.set(v)} />
            <If when={!scoped()}>
              <Field id="station-area" hint="指定座位前缀，如 A、B" value={area()} set={(v) => area.set(v)} />
            </If>
            <Btn
              primary
              id="station-connect"
              label={s.view().revoked ? '重新接入' : s.view().connected ? '切换接入' : '接入本机'}
              disabled={!!pairingError() || d.loading() || d.busy() || !d.data().roles?.length || !!s.busy()}
              press={() => {
                if (s.view().connected)
                  d.question(
                    '切换打印工作站',
                    '将停止原工作站，再接入' + (d.data().siteName || '本场比赛') + '。请先核对未完成任务。' + coverage(),
                    () => void connect(),
                  )
                else void connect()
              }}
            />
          </View>
        </Panel>
      </If>
      <If when={(setup() || (scoped() && s.area() === 'documents' && !s.view().connected)) && onsite() && !!d.data().hosts}>
        <Fleet s={s} />
      </If>
      <If when={ready() && setup() && !d.data().hosts}>
        <Panel>
          <Line
            title={
              '服务范围  ·  ' +
              (status()?.prefixes?.includes('*') ? '所有座位' : status()?.prefixes?.join('、') || '未划分座区')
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
      <If when={(ready() || d.data().manager) && review().length > 0}>
        <Note text="出纸状态不确定，请到现场核对后再操作。" warn />
        <View style={row}>
          <Field id="review-reason" hint="填写核对说明" value={reason()} set={(v) => reason.set(v)} />
        </View>
        <Each of={review()} key={(x) => x.id}>
          {(x) => (
            <Line title={[rows(d.data().hosts).find((h) => h.id === x().server)?.name, x().printer].filter(Boolean).join(' · ')} hint={x().id}>
              <Btn disabled={!reason().trim()} label="已出纸" press={() => resolve(x().id, 'printed')} />
              <Btn disabled={!reason().trim()} label="重新排队" press={() => resolve(x().id, 'retry')} />
              <Btn disabled={!reason().trim()} label="取消" press={() => resolve(x().id, 'cancel')} />
            </Line>
          )}
        </Each>
      </If>
      <If when={ready() && s.area() !== 'devices' && (s.area() === 'jobs' || !held().length)}>
        <Head title="待打印"
          hint={status()?.name + '  ·  ' + d.user() + '  ·  系统会自动分发，只有指定任务才需要手动接管。'}>
          <Btn label="刷新" ghost press={() => void d.refresh()} />
        </Head>
        <Table
          items={waiting()}
          empty="当前没有等待接管的任务"
        >
          {(x) => (
            <Line title={[x().kind === 'documents' ? '文档' : '小票', x().seat, 'UID ' + x().uid].filter(Boolean).join('  ·  ')} hint={x().id}>
              <If when={!!reasonFor(x()) && x().target !== status()?.id}>
                <Small>{reasonFor(x())}</Small>
              </If>
              <Btn
                id={'take-' + x().id}
                label={x().target === status()?.id ? '已接管' : '交给本机'}
                disabled={!!reasonFor(x()) || !!s.busy() || d.loading() || d.busy()}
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
            <Field id="dispatch-zones" hint="* 全部，或输入 A、B" value={prefix()} set={(v) => prefix.set(v)} />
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
                      problems: ids.includes(p().pid) ? ids.filter((id) => id !== p().pid) : [...ids, p().pid],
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
              empty="请展开「设备与座区」，设置一台 58 mm 或 80 mm 小票机。"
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

async function setPrinter(s: Props['s'], host: RecordData, printer: RecordData, delta: RecordData) {
  const local = s.view().stationId === host.id && !s.view().demo
  const ok = await s.d.act('station', {
    action: 'printer', id: host.id, revision: host.revision,
    printer: printer.name, preference: { ...printer, ...delta },
  }, '设备设置已保存，等待工作站同步')
  if (ok && local && host.id === s.view().stationId && await s.send('refresh'))
    s.say('已保存「' + printer.name + '」的设置')
  return ok
}

function PrinterScope(p: Props & { host: RecordData; printer: RecordData; prefix: string; disabled: boolean }) {
  const draft = signal<{ host: RecordData; printer: RecordData; sections: string[] } | null>(null)
  const id = () => p.prefix + 'scope-' + p.printer.name
  const scope = () => roomCodes(p.printer.sections ?? p.host.prefixes)
  const stale = () => draft()?.host.revision !== p.host.revision || draft()?.host.id !== p.host.id || draft()?.printer.name !== p.printer.name
  const save = (inherit = false) => {
    const item = draft()
    if (!item || stale()) return
    p.s.d.question('保存打印机范围', item.host.name + ' · ' + item.printer.name + ' · ' + (inherit ? '继承主机 · ' + roomScope(item.host.prefixes) : roomScope(item.sections)) + '。已领取的任务不变。',
      () => void setPrinter(p.s, item.host, item.printer, { sections: inherit ? null : item.sections }).then(ok => {
        if (ok) draft.set(null)
      }))
  }
  return (
    <View style={{ gap: 8 }}>
      <Btn id={id()} label={(p.printer.sections == null ? '继承主机 · ' : '服务范围 · ') + roomScope(scope())}
        disabled={p.disabled || !!draft()} press={() => draft.set({ host: p.host, printer: p.printer, sections: scope() })} />
      <If when={!!draft()}>
        <RoomPicker id={id()} rooms={rows(p.s.d.data().rooms)} value={draft()?.sections || []}
          set={sections => draft.set({ ...draft()!, sections })} />
        <If when={stale()}>
          <Note warn text="主机设置已变化，请取消后重新选择。" />
        </If>
        <View style={row}>
          <Btn label="取消" press={() => draft.set(null)} />
          <If when={p.printer.sections != null}>
            <Btn id={id() + '-inherit'} label="恢复继承" disabled={p.disabled || stale()} press={() => save(true)} />
          </If>
          <Btn id={id() + '-save'} label="保存范围" primary disabled={p.disabled || stale()} press={() => save()} />
        </View>
      </If>
    </View>
  )
}

// The per-queue shortcuts and the fleet editor share the same role and revision checks.
export function PrinterPurpose(props: Props & { host: RecordData; printer: RecordData; local?: boolean }) {
  const s = props.s, d = s.d
  const allowed = (job: 'documents' | 'receipts') => d.allowed(job) && props.host.jobs?.includes(job)
  const blocked = () => d.busy() || d.loading() || !!s.busy() || !props.host.enabled ||
    rows(props.host.tests).some(test => test.printer === props.printer.name)
  const prefix = props.local ? 'local-' : 'host-'
  function change(label: string, delta: RecordData) {
    const host = props.host, printer = props.printer
    if (blocked() || (props.local && !s.localStation())) return
    const save = () => void setPrinter(s, host, printer, delta)
    if (delta.enabled && !host.paused && !(host.id === s.view().stationId && s.view().paused))
      d.question('确认启用' + label, host.name + ' · ' + printer.name + ' 启用后可能立即打印排队中的任务。', save)
    else save()
  }
  return (
    <View style={{ ...row, flexWrap: 'wrap' }}>
      <If when={allowed('documents')}>
        <Btn id={prefix + 'document-' + props.printer.name} label="文档打印" disabled={blocked()}
          primary={props.printer.enabled && props.printer.kind === 'document'}
          press={() => change('文档打印', { enabled: true, kind: 'document' })} />
      </If>
      <If when={allowed('receipts')}>
        <Each of={[58, 80]}>
          {(width) => (
            <Btn id={prefix + 'receipt-' + width() + '-' + props.printer.name} label={width() + ' mm 小票'}
              disabled={blocked()}
              primary={props.printer.enabled && props.printer.kind === 'receipt' && props.printer.receipt.width === width()}
              press={() => change('气球小票', {
                enabled: true, kind: 'receipt', receipt: { ...props.printer.receipt, width: width() },
              })} />
          )}
        </Each>
      </If>
      <If when={allowed('documents') && props.printer.kind === 'document' && !!d.data().rooms?.length}>
        <PrinterScope s={s} host={props.host} printer={props.printer} prefix={prefix} disabled={blocked()} />
      </If>
      <Btn id={prefix + 'disable-' + props.printer.name} label="停用"
        disabled={blocked() || !props.printer.enabled || !allowed(props.printer.kind === 'receipt' ? 'receipts' : 'documents')}
        press={() => change('', { enabled: false })} />
    </View>
  )
}

function Fleet(props: Props) {
  const s = props.s,
    d = s.d
  const hosts = () => rows(d.data().hosts)
  const scoped = () => !!d.data().rooms?.length
  const editCodes = () => (editing()?.prefixes || '').split(', ').filter(Boolean)
  const expanded = signal<string | null>(null),
    editing = signal<RecordData | null>(null)
  const hostId = () => expanded() ?? (s.localStation() ? d.data().station?.id : '')
  const blocked = () => d.loading() || d.busy()
  const change = (host: RecordData, action: string, values: RecordData, message: string) =>
    d.act('station', { action, id: host.id, revision: host.revision, ...values }, message)
  function save() {
    const item = editing()
    if (!item) return
    const original = hosts().find(h => h.id === item.id)
    if (original && original.prefixes.join(', ') === item.prefixes) {
      if (item.name.trim() === original.name) return editing.set(null)
      void change(item, 'configure', { name: item.name.trim(), prefixes: item.prefixes }, '已更新工作站名称').then(ok => {
        if (ok) editing.set(null)
      })
      return
    }
    d.question(
      '保存主机设置',
      item.name + ' · ' + (scoped() ? '默认范围 · ' + roomScope(editCodes()) : item.prefixes.trim() || '仅接收未划分的座位') + '。已领取的任务不变。',
      () =>
        void change(
          item,
          'configure',
          { name: item.name.trim(), prefixes: item.prefixes },
          '已更新工作站',
        ).then((ok) => {
          if (ok) editing.set(null)
        }),
    )
  }
  function remove(host: RecordData) {
    d.question(
      '删除打印主机',
      '将删除「' + host.name + '」的接入凭证与本场配置。已有打印记录保留，重新使用需要再次接入。',
      () =>
        void d.perform(async () => {
          await d.post('station', { action: 'remove', id: host.id, revision: host.revision })
          if (host.mine && s.view().connected && s.view().stationId === host.id) await s.send('disconnect')
          expanded.set('')
          editing.set(null)
        }, '已删除打印主机'),
    )
  }
  const update = (host: RecordData, printer: RecordData, delta: RecordData) =>
    void setPrinter(s, host, printer, delta)
  function forget(host: RecordData, printer: RecordData) {
    d.question(
      '移除离线设备配置',
      host.name + ' · ' + printer.name + ' 已不在系统设备列表中。移除配置后，重新接入时需要重新设置用途。',
      () => void change(host, 'forget', { printer: printer.name }, '已移除设备配置'),
    )
  }
  const lastResult = (host: RecordData) => {
    const result = host.lastTest
    const states: RecordData = { printed: '已交系统队列', failed: '失败', released: '设备不可用', reviewed: '已核对' }
    return [result?.printer, states[result?.status], result?.message].filter(Boolean).join(' · ')
  }
  function resolveTest(host: RecordData, task: RecordData) {
    const queued = task.state === 'queued'
    d.question(
      queued ? '取消待领取的试打' : '确认试打已结束',
      host.name + ' · ' + task.printer + (queued
        ? ' 尚未领取试打任务，取消后不会出纸。'
        : ' 未收到结果。请先检查设备和系统打印队列，确认任务已结束。此操作不会补打。'),
      () => void change(host, queued ? 'cancelTest' : 'settleTest', { task: task.id }, queued ? '已取消试打' : '已登记核对结果'),
    )
  }
  function canTest(host: RecordData, printer: RecordData) {
    const role = printer.kind === 'receipt' ? 'receipts' : 'documents'
    return host.online && !host.paused && printer.enabled && !['error', 'offline', 'paused'].includes(printer.status)
      && (d.data().activeRoles ?? d.data().roles ?? []).includes(role)
      && !rows(host.tests).some((test) => test.printer === printer.name)
  }
  function testPage(host: RecordData, printer: RecordData) {
    d.question(
      '发送试打',
      host.name +
        ' · ' +
        printer.name +
        ' 将打印一份' +
        (printer.kind === 'receipt' ? '测试小票。' : '测试页。'),
      () => void change(host, 'test', { printer: printer.name }, '试打请求已发送'),
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <Head
        title={d.data().manager ? d.data().siteName ? '本考点打印主机' : '全场打印主机' : '我的打印主机'}
        hint={
          hosts().filter((h) => h.online).length +
          ' / ' +
          hosts().length +
          ' 在线 · 可调整接单范围及每台设备的用途。'
        }
      />
      <Table items={hosts()} hint="搜索主机、打印机或座区" empty="本场暂无已接入的打印主机">
        {(h) => (
          <View class="bg-card border border-border" style={{ borderRadius: 9 }}>
            <Line
              title={h().name + (h().mine && h().name !== '本机' ? ' · 本机' : '')}
              hint={[
                h().host,
                h().enabled ? (h().online ? '在线' : '离线') : '已断开',
                h().paused ? '已暂停派单' : '',
                h().id === s.view().stationId && s.view().paused ? '本机暂停接单' : '',
                scoped() ? '默认 · ' + roomScope(h().prefixes) : h().prefixes?.includes('*') ? '所有座位' : h().prefixes?.join('、') || '未划分座区',
                rows(h().printers).length + ' 台设备',
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              <Btn
                id={'manage-host-' + h().id}
                label={hostId() === h().id ? '收起' : '管理'}
                press={() => {
                  expanded.set(hostId() === h().id ? '' : h().id)
                  editing.set(null)
                }}
              />
            </Line>
            <If when={hostId() === h().id}>
              <View style={{ ...row, padding: 12, flexWrap: 'wrap' }}>
                <Btn
                  id="host-edit"
                  label="编辑主机"
                  disabled={blocked()}
                  press={() => editing.set({ ...h(), prefixes: h().prefixes.join(', ') })}
                />
                <If when={h().enabled}>
                  <Btn
                    id="host-pause"
                    label={h().paused ? '恢复派单' : '暂停派单'}
                    disabled={blocked()}
                    press={() => toggleHost(s, h())}
                  />
                </If>
                <Btn id="host-remove" label="删除主机" danger disabled={blocked()} press={() => remove(h())} />
              </View>
              <Each of={rows(h().tests)} key={(t) => t.id}>
                {(t) => (
                  <Line title={'试打 · ' + t().printer} hint={
                    t().state === 'queued' ? '等待工作站领取' : t().state === 'review' ? '回报超时，请核对纸张和系统队列' : '已领取，等待工作站回报'
                  }>
                    <If when={t().state !== 'printing'}>
                      <Btn
                        id={'host-test-resolve-' + t().id}
                        label={t().state === 'queued' ? '取消试打' : '现场核对'}
                        disabled={blocked()}
                        press={() => resolveTest(h(), t())}
                      />
                    </If>
                  </Line>
                )}
              </Each>
              <If when={!!h().lastTest}>
                <Line title="上次试打" hint={lastResult(h())} />
              </If>
              <If when={editing()?.id === h().id}>
                <View style={{ padding: 12, gap: 9 }} class="bg-muted">
                  <View style={row}>
                    <Small>主机名称</Small>
                    <Field
                      id="host-name"
                      hint="1 至 40 个字符"
                      value={editing()?.name || ''}
                      set={(name) => editing.set({ ...editing(), name })}
                    />
                  </View>
                  <If when={scoped()}>
                    <Small>主机默认范围 · 已单独设置的打印机不受影响</Small>
                    <RoomPicker id="host-room" rooms={rows(d.data().rooms)} value={editCodes()}
                      set={codes => editing.set({ ...editing(), prefixes: codes.join(', ') })} />
                  </If>
                  <If when={!scoped()}>
                    <View style={row}>
                      <Small>座位前缀</Small>
                      <Field
                        id="host-prefixes"
                        hint="* 全部，留空仅未划分"
                        value={editing()?.prefixes || ''}
                        set={(prefixes) => editing.set({ ...editing(), prefixes })}
                      />
                    </View>
                  </If>
                  <View style={row}>
                    <Btn label="取消" press={() => editing.set(null)} />
                    <Btn
                      id="host-save"
                      label="保存主机"
                      disabled={!editing()?.name.trim() || blocked()}
                      primary
                      press={save}
                    />
                  </View>
                </View>
              </If>
              <If when={!h().enabled}>
                <Note text="该主机已断开。要继续打印，请在对应电脑重新接入。" />
              </If>
              <If when={h().enabled}>
                <Each of={rows(h().printers).filter((p) => p.status === 'missing')} key={(p) => p.name}>
                  {(p) => (
                    <Line title={p().name} hint="系统未报告此设备 · 重新连接时沿用已保存设置">
                      <Btn
                        id={'host-forget-' + p().name}
                        label="移除配置"
                        disabled={blocked()}
                        press={() => forget(h(), p())}
                      />
                    </Line>
                  )}
                </Each>
                <Each of={rows(h().printers).filter((p) => p.status !== 'missing')} key={(p) => p.name}>
                  {(p) => (
                    <View style={{ gap: 6, paddingHorizontal: 12, paddingBottom: 12 }}>
                      <Line
                        title={p().name}
                        hint={
                          (p().enabled
                            ? p().kind === 'receipt'
                              ? '小票 ' + p().receipt.width + ' mm'
                              : '文档'
                            : '已停用') +
                          ' · ' +
                          ((
                            {
                              idle: '就绪',
                              offline: '离线',
                              paused: '暂停',
                              error: '故障',
                              printing: '打印中',
                            } as RecordData
                          )[p().status] ||
                            p().status ||
                            '未知') +
                          ' · 队列 ' +
                          p().queue
                        }
                      >
                        <Btn
                          id={'host-test-' + p().name}
                          label="试打"
                          disabled={blocked() || !canTest(h(), p())}
                          press={() => testPage(h(), p())}
                        />
                      </Line>
                      <View style={{ ...row, flexWrap: 'wrap' }}>
                        <PrinterPurpose s={s} host={h()} printer={p()} />
                        <If when={h().jobs.includes('receipts') && d.allowed('receipts')}>
                          <If when={p().kind === 'receipt'}>
                            <Btn
                              label={p().receipt.mode === 'driver' ? '改用 ESC/POS' : '改用驱动'}
                              disabled={blocked()}
                              press={() =>
                                update(h(), p(), {
                                  receipt: {
                                    ...p().receipt,
                                    mode: p().receipt.mode === 'driver' ? 'escpos' : 'driver',
                                  },
                                })
                              }
                            />
                            <If when={p().receipt.mode === 'escpos'}>
                              <Btn
                                label="切纸"
                                primary={p().receipt.cut}
                                disabled={blocked()}
                                press={() =>
                                  update(h(), p(), { receipt: { ...p().receipt, cut: !p().receipt.cut } })
                                }
                              />
                            </If>
                          </If>
                        </If>
                        <If when={p().enabled}>
                          <Btn
                            label="−"
                            disabled={blocked() || p().weight <= 1}
                            press={() => update(h(), p(), { weight: p().weight - 1 })}
                          />
                          <Small>{'权重 ' + p().weight}</Small>
                          <Btn
                            label="＋"
                            disabled={blocked() || p().weight >= 10}
                            press={() => update(h(), p(), { weight: p().weight + 1 })}
                          />
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </If>
            </If>
          </View>
        )}
      </Table>
    </View>
  )
}
