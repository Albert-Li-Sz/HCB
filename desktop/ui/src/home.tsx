import { Clipboard, computed, Image, signal, Text, View } from 'nsh'
import { Input } from 'nsh/base'
import { Icon } from 'nsh-icon'
import {
  ArrowRight,
  ChartNoAxesColumn,
  ChevronRight,
  CircleHelp,
  ClipboardPaste,
  FileText,
  Inbox,
  Link2,
  Pause,
  Play,
  Printer,
  ReceiptText,
  Search,
  Unplug,
} from 'nsh-icon-lucide'
import { activity, devices, labels, pending, time, usable, type Job, type Store } from './model'
import { PrinterPurpose, toggleHost } from './station'
import { rows } from './workspace'
import { blue, body, Btn, Chip, cut, fill, H2, hover, mint, Panel, row, Small, tint, Tool, warn } from './kit'
import brand from './brand.png'

export function Connect(props: { s: Store; compactBrand?: boolean }) {
  const s = props.s
  const pair = () => {
    if (s.pairBlocked()) return
    if (s.pairing().trim()) void s.send('pair', s.pairing().trim())
    else s.say('请先粘贴一次性配对码')
  }
  async function paste() {
    try {
      const code = (await Clipboard.readText()).trim()
      if (!code.startsWith('hcb-pair:')) {
        s.say('剪贴板中没有 HCB 配对码')
        return
      }
      void s.setPairing(code)
    } catch {
      s.say('无法读取剪贴板，请手动粘贴')
    }
  }
  return (
    <View
      style={{
        flex: s.area() === 'devices' ? undefined : 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingBottom: 28,
      }}
    >
      <View style={{ width: '90%', maxWidth: 400, alignItems: 'center', gap: 9 }}>
        {props.compactBrand ? (
          <Icon icon={Printer} size={46} class="text-primary" />
        ) : (
          <Image src={brand} style={{ width: 70, height: 70 }} />
        )}
        <Text class="text-foreground" style={{ fontSize: 26, fontWeight: 700 }}>
          打印工作站
        </Text>
        <Text class="text-muted-foreground" style={{ fontSize: 14 }}>
          配对后可接收文档和气球小票
        </Text>
        <View style={{ alignSelf: 'stretch', gap: 12, marginTop: 20 }}>
          <View style={row}>
            <View style={fill}>
              <Text class="text-foreground" style={body}>
                一次性配对码
              </Text>
            </View>
            <View
              testID="guide"
              class={hover}
              role="button"
              onPress={() => s.open('guide')}
              style={{ ...row, gap: 4, padding: 4, borderRadius: 4 }}
            >
              <Icon icon={CircleHelp} size={14} class="text-primary" />
              <Text class="text-primary" style={{ fontSize: 12 }}>
                如何获取
              </Text>
            </View>
          </View>
          <View
            class="border border-border focus-within:border-primary"
            style={{ ...row, height: 44, borderRadius: 8, paddingLeft: 12, paddingRight: 6 }}
          >
            <Icon icon={Link2} size={17} class="text-muted-foreground" />
            <Input
              testID="pairing"
              masked
              value={s.pairing()}
              maxLength={8192}
              onChange={(e) => void s.setPairing(e.value)}
              onSubmit={pair}
              placeholder="仅用于旧版站点的一次性配对码"
              class="text-foreground"
              style={{ ...fill, fontSize: 14, height: 36 }}
            />
            <Tool id="paste" label="从剪贴板粘贴" icon={ClipboardPaste} press={() => void paste()} />
          </View>
          <If when={!!s.pairHint()}>
            <Text style={{ color: warn(), fontSize: 12, lineHeight: 18 }}>
              {s.pairHint()}
            </Text>
          </If>
          <View style={row}>
            <Btn
              id="pair"
              large
              wide
              primary
              icon={ArrowRight}
              label={s.busy() === 'pair' ? '正在连接…' : '连接工作站'}
              press={pair}
              disabled={!!s.busy() || s.pairBlocked()}
            />
            <Btn
              id="demo"
              large
              icon={Play}
              label="进入演练"
              press={() => void s.send('demo')}
              disabled={!!s.busy()}
            />
          </View>
        </View>
        <View style={{ marginTop: 8 }}>
          <Small>演练使用模拟设备，不连接服务器，也不会出纸</Small>
        </View>
      </View>
    </View>
  )
}

function Empty(p: { label: string }) {
  return (
    <View style={{ padding: 38, alignItems: 'center', gap: 10 }}>
      <Icon icon={Inbox} size={28} class="text-muted-foreground" />
      <Small>{p.label}</Small>
    </View>
  )
}

export function Toggle(props: { s: Store }) {
  const s = props.s
  return (
    <Btn
      id="toggle"
      primary={s.view().paused}
      icon={s.view().paused ? Play : Pause}
      label={s.view().paused ? '开始接单' : s.hostPaused() ? '暂停本机接单' : '暂停接单'}
      disabled={s.toggleBlocked()}
      press={s.toggleIntake}
    />
  )
}

export function IntakeBar(props: { s: Store }) {
  const s = props.s
  const hint = computed(() => {
    if (s.intakeBlock()) return s.intakeBlock()
    if (s.view().demo) return '演练只使用模拟设备，不会实际出纸。'
    const scope = s.view().prefixes
    const seats = s.d.data().rooms?.length ? s.d.data().siteName + ' · 按设备分配机房' : scope.includes('*') ? '所有座位' : scope.length > 3 ? scope.length + ' 个座位前缀' : scope.join('、') || '未划分座区'
    const tickets = s.available().filter(p => p.receipt).length
    const docs = s.available().length - tickets
    const printers = [docs && '文档 ' + docs + ' 台', tickets && '小票 ' + tickets + ' 台'].filter(Boolean).join('、')
    return seats + '  ·  ' + printers + '  ·  ' +
      (s.view().paused ? '开始接单后会自动打印。' : '暂停后不再领取新任务。')
  })
  return (
    <View class="border-b border-border" style={{ ...row, paddingHorizontal: 18, paddingVertical: 12 }}>
      <View style={{ ...fill, gap: 5 }}>
        <View style={row}>
          <H2>本机接单</H2>
          <Chip
            label={s.hostPaused() ? '已暂停派单' : s.view().paused ? '已暂停' : s.status()}
            amber={s.hostPaused() || s.view().paused || !!s.intakeBlock()}
            ok={!s.intakeBlock() && !s.view().paused}
          />
        </View>
        <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 17 }}>{hint()}</Text>
      </View>
      <If when={s.view().demo}>
        <Btn ghost id="exit-demo" label="退出演练" press={() => s.ask('disconnect')} />
      </If>
      <If when={(s.printReview() || s.pendingHere().length > 0) && s.area() !== 'jobs'}>
        <Btn id="pending-jobs" label={s.printReview() ? '全部记录' : '待处理 ' + s.pendingHere().length}
          disabled={s.d.busy() || !!s.busy()} press={s.showPending} />
      </If>
      <If when={s.area() !== 'devices'}>
        <Btn id="manage-printers" label={s.printSetup() ? '收起设备设置' : '设备与座区'}
          disabled={s.d.busy() || !!s.busy()} press={() => s.showPrinters(!s.printSetup())} />
      </If>
      <If when={s.hostPaused()}>
        <Btn id="resume-host" label="恢复派单" primary
          disabled={s.d.loading() || s.d.busy() || !!s.busy() || !!s.d.error()}
          press={() => toggleHost(s, s.d.data().station)} />
      </If>
      <Toggle s={s} />
    </View>
  )
}

function JobList(p: { s: Store; list: Job[]; empty: string }) {
  return (
    <Panel>
      <View class="bg-muted" style={{ ...row, paddingHorizontal: 16, height: 34 }}>
        <View style={{ ...fill, flex: 1.8 }}>
          <Small>任务</Small>
        </View>
        <View style={fill}>
          <Small>打印机</Small>
        </View>
        <View style={{ width: 101 }}>
          <Small>状态</Small>
        </View>
        <View style={{ width: 94 }}>
          <Small>更新时间</Small>
        </View>
      </View>
      <Each of={p.list} key={(j) => j.id}>
        {(j) => (
          <View
            testID={'job-' + j().id}
            role="button"
            onPress={() => p.s.open('details', j().id)}
            class={'border-t border-border ' + hover}
            style={{ ...row, paddingHorizontal: 16, height: 49 }}
          >
            <View style={{ ...row, ...fill, flex: 1.8 }}>
              <Icon
                icon={j().kind === 'receipt' ? ReceiptText : FileText}
                size={16}
                class={j().kind === 'receipt' ? 'text-secondary-foreground' : 'text-primary'}
              />
              <Text style={{ ...fill, ...body, ...cut }} class="text-foreground">
                {j().title}
              </Text>
            </View>
            <View style={fill}>
              <Small>{j().printer || '未指定'}</Small>
            </View>
            <View style={{ width: 101 }}>
              <Chip
                ok={j().state === 'done'}
                amber={pending(j())}
                label={p.s.view().demo ? '演练完成' : labels[j().state] || j().state}
              />
            </View>
            <View style={{ ...row, width: 94, justifyContent: 'space-between' }}>
              <Small>{time(j().at)}</Small>
              <Icon icon={ChevronRight} size={14} class="text-muted-foreground" />
            </View>
          </View>
        )}
      </Each>
      <If when={!p.list.length}>
        <Empty label={p.empty} />
      </If>
    </Panel>
  )
}

export function Devices(props: { s: Store }) {
  const s = props.s
  const editing = signal('')
  const local = computed(() => {
    const station = s.d.data().station
    if (!s.d.owner() || !s.localStation() || s.view().demo || !station?.enabled) return new Map()
    return new Map(rows(station.printers).filter(p => p.status !== 'missing').map(p => [p.name, p]))
  })
  const items = computed(() =>
    s
      .view()
      .devices.filter(
        (d) =>
          s.printSetup() || !s.localStation() || s.filter() === 'all' || (d.receipt ? 'receipt' : 'document') === s.filter(),
      ),
  )
  const hint = computed(() => {
    const v = s.view()
    if (v.scanError) return v.scanError + (v.devices.length ? '。下方保留上次扫描的设备，暂不可用。' : '。')
    if (s.offline()) return '本机打印服务未连接，请先重新连接。'
    if (v.demo) return '演练设备仅供模拟，不会实际出纸。'
    if (v.revoked) return '打印授权已失效，请重新接入本场。'
    if (!v.connected) return '已读取系统队列。接入工作站后可设置用途并试打。'
    if (s.d.owner() && s.d.loading()) return '正在核对本场打印工作站…'
    if (!s.localStation()) return '当前配对与本场工作站不匹配。核对原工作站的任务后，在下方切换接入。'
    if (!v.online) return '系统队列已识别，正在等待工作站恢复连接。'
    if (s.hostPaused()) return '已暂停向本机派单，恢复派单后才能试打。'
    if (!v.enabled) return '工作站已停用，请检查比赛功能和派单设置。'
    if (v.paused) return '选择设备用途后再开始接单。暂停期间试打仍会实际出纸。'
    return '点击「设置用途」分配文档或小票设备。试打会实际出纸。'
  })
  return (
    <View style={{ gap: 10, paddingBottom: 22 }}>
      <View style={row}>
        <View style={{ ...fill, gap: 6 }}>
          <H2>
            {'本机打印机 · ' +
              (s.view().scanError
                ? '扫描失败'
                : s.view().demo
                  ? '模拟设备'
                  : '已识别 ' + s.view().devices.length + ' 台')}
          </H2>
          <Small>{hint()}</Small>
          <If when={!!s.view().plainHttp}>
            <Text style={{ color: warn(), fontSize: 12 }}>HTTP 明文传输 · 仅限可信内网</Text>
          </If>
        </View>
        <Btn
          id="scan"
          icon={Printer}
          label={s.busy() === 'refresh' ? '扫描中…' : '重新扫描'}
          press={() => void s.rescan()}
          disabled={!!s.busy()}
        />
      </View>
      <Each of={items()} key={(d) => d.name}>
        {(d) => (
          <Panel>
            <View style={{ ...row, gap: 12, padding: 14 }}>
              <View
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 10,
                  backgroundColor: tint(),
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon icon={d().receipt ? ReceiptText : Printer} size={23} class="text-primary" />
              </View>
              <View style={{ ...fill, gap: 6 }}>
                <Text style={{ ...cut, fontSize: 15, fontWeight: 600 }} class="text-foreground">
                  {d().name}
                </Text>
                <Small>
                  {(d().isDefault ? '系统默认  ·  ' : '') +
                    (devices[d().status] || d().status) +
                    '  ·  队列 ' +
                    Math.max(d().queue, 0) +
                    (!s.localStation() || !d().enabled
                      ? ''
                      : d().receipt
                        ? '  ·  气球小票  ·  ' + d().width + ' mm  ·  ' + d().mode.toUpperCase()
                        : '  ·  文档') +
                    (d().virtual ? '  ·  虚拟设备' : '')}
                </Small>
              </View>
              <View style={{ gap: 6, width: 92 }}>
                <Chip
                  ok={s.localStation() && d().enabled && usable(d()) && !s.view().scanError}
                  amber={s.localStation() && d().enabled && !usable(d())}
                  label={!s.localStation() ? '未接入本场' : d().enabled ? '已启用' : '未启用'}
                />
              </View>
              <If when={local().has(d().name)}>
                <Btn id={'purpose-' + d().name} label={editing() === d().name ? '收起' : '设置用途'}
                  press={() => editing.set(editing() === d().name ? '' : d().name)} />
              </If>
              <Btn
                id={'sample-' + d().name}
                icon={FileText}
                label={s.sampleResult()?.printer === d().name && s.sampleResult()?.state === 'sending'
                  ? '试打中…' : s.view().demo ? '模拟试打' : '试打'}
                disabled={!s.canSample(d().name) || !!s.busy() || s.d.busy()}
                press={() => s.ask('sample', d().name)}
              />
            </View>
            <If when={s.sampleResult()?.printer === d().name && s.sampleResult()?.state !== 'sending'}>
              <View style={{ ...row, paddingHorizontal: 16, paddingBottom: 12 }}>
                <View style={{ ...fill, gap: 4 }}>
                  <Small>{s.sampleResult()?.state === 'review'
                    ? (s.sampleResult()?.issue || '尚未确认试打结果，请先查系统队列和出纸情况。') + ' 重新扫描不会补打。'
                    : s.view().demo ? '模拟试打完成，未实际出纸。'
                      : '测试页已送入系统队列，请核对出纸、方向和纸张。'}</Small>
                </View>
                <If when={s.sampleResult()?.state === 'queued' && s.view().paused && s.canSample(d().name)}>
                  <Btn id="sample-resume" label={s.view().demo ? '模拟接单' : '已核对，开始接单'}
                    disabled={s.toggleBlocked()} primary press={s.toggleIntake} />
                </If>
                <If when={s.sampleResult()?.state === 'review'}>
                  <Btn id="sample-rescan" label="重新扫描" disabled={!!s.busy() || s.offline()} press={() => void s.rescan()} />
                </If>
                <Btn id="sample-dismiss" label="收起提示" ghost press={s.dismissSample} />
              </View>
            </If>
            <If when={editing() === d().name && local().has(d().name)}>
              <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
                <PrinterPurpose s={s} host={s.d.data().station} printer={local().get(d().name)} local />
              </View>
            </If>
          </Panel>
        )}
      </Each>
      <If when={!items().length && !s.view().scanError && !s.offline()}>
        <Empty
          label={s.view().devices.length ? '没有此类型的打印机' : '未找到设备，请检查系统打印队列后重新扫描'}
        />
      </If>
    </View>
  )
}

export function Jobs(props: { s: Store }) {
  const s = props.s
  return (
    <View style={{ gap: 16 }}>
      <View style={row}>
        <H2>{s.printReview() ? '本机待处理' : '任务记录'}</H2>
        <View style={fill}>
          <Small>{'匹配 ' + s.rows().length + ' 条  ·  最近 100 条'}</Small>
        </View>
        <View
          class="border border-border focus-within:border-primary"
          style={{ ...row, width: 270, height: 34, paddingHorizontal: 9, borderRadius: 7 }}
        >
          <Icon class="text-muted-foreground" icon={Search} size={15} />
          <Input
            testID="query"
            style={{ ...fill, height: 30, fontSize: 13 }}
            class="text-foreground"
            value={s.query()}
            placeholder="搜索任务、编号或打印机"
            onChange={(e) => s.query.set(e.value)}
          />
          <If when={s.query()}>
            <Tool id="clear" label="清空" press={() => s.query.set('')} />
          </If>
        </View>
      </View>
      <JobList
        s={s}
        list={s.rows()}
        empty={s.query() ? '没有匹配的任务' : s.printReview() || s.filter() === 'pending' ? '当前没有待处理任务' : '暂无任务'}
      />
    </View>
  )
}

function SummaryBox(p: {
  title: string
  value: string
  note: string
  icon: string
  press: () => void
  alert?: boolean
}) {
  return (
    <View class={hover} role="button" onPress={p.press} style={{ ...fill, padding: 17, gap: 7 }}>
      <View style={row}>
        <Icon icon={p.icon} size={15} class="text-muted-foreground" />
        <Text class="text-secondary-foreground" style={body}>
          {p.title}
        </Text>
      </View>
      <Text
        class="text-foreground"
        style={{ fontWeight: 600, fontSize: 26, color: p.alert ? warn() : undefined }}
      >
        {p.value}
      </Text>
      <Small>{p.note}</Small>
    </View>
  )
}

function Activity(props: { s: Store }) {
  const s = props.s
  const bins = computed(() => activity(s.view().jobs, Date.now()))
  const peak = computed(() => Math.max(1, ...bins().map((b) => b.document + b.receipt)))
  return (
    <Panel>
      <View style={{ padding: 17, gap: 12 }}>
        <View style={row}>
          <Icon icon={ChartNoAxesColumn} class="text-foreground" size={17} />
          <H2>打印动态</H2>
          <View style={fill}>
            <Small>每 5 分钟 · 最近 100 条</Small>
          </View>
          <View style={{ backgroundColor: blue(), width: 8, height: 8, borderRadius: 2 }} />
          <Small>文档</Small>
          <View style={{ backgroundColor: mint(), width: 8, height: 8, borderRadius: 2, marginLeft: 6 }} />
          <Small>小票</Small>
        </View>
        <View style={{ ...row, height: 100, alignItems: 'flex-end', gap: 5 }}>
          <Each of={bins()} key={(b) => String(b.at)}>
            {(bin) => (
              <View style={{ ...fill, gap: 4, alignItems: 'center' }}>
                <Small>{bin().document + bin().receipt || ''}</Small>
                <View
                  class="bg-muted"
                  style={{
                    height: 58,
                    width: '58%',
                    maxWidth: 40,
                    borderRadius: 4,
                    overflow: 'hidden',
                    justifyContent: 'flex-end',
                  }}
                >
                  <View style={{ backgroundColor: mint(), height: (bin().receipt * 58) / peak() }} />
                  <View style={{ backgroundColor: blue(), height: (bin().document * 58) / peak() }} />
                </View>
                <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
                  {time(bin().at).slice(0, 5)}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </Panel>
  )
}

export function Home(props: { s: Store }) {
  const s = props.s
  const count = (receipt: boolean) => s.view().jobs.filter((j) => (j.kind === 'receipt') === receipt).length
  const queue = () => s.view().devices.reduce((n, d) => n + Math.max(0, d.queue), 0)
  return (
    <View style={{ gap: 18 }}>
      <View style={row}>
        <View style={{ ...fill, gap: 5 }}>
          <View style={row}>
            <Text style={{ ...cut, fontSize: 22, fontWeight: 650, flexShrink: 1 }} class="text-foreground">
              {s.view().name || s.view().host}
            </Text>
          </View>
          <Small>
            {(s.view().demo ? '演练模式，不会出纸' : (s.view().plainHttp ? 'HTTP 明文 · ' : '') + s.view().host) +
              '   ·   ' +
              (s.view().prefixes.includes('*') ? '全部座位' : s.view().prefixes.join(' / ') || '未划分座区') +
              '   ·   ' +
              (s.view().contests ? s.view().contests + ' 场比赛' : '全部比赛')}
          </Small>
        </View>
        <If when={s.view().demo}>
          <Btn id="leave" ghost label="退出演练" icon={Unplug} press={() => s.ask('disconnect')} />
        </If>
        <Toggle s={s} />
      </View>
      <If when={s.view().paused && !s.canResume()}>
        <View style={{ ...row, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 7 }} class="bg-muted">
          <View style={fill}>
            <Small>{s.intakeBlock()}</Small>
          </View>
          <Btn ghost label="查看设备" press={() => s.go('devices')} />
        </View>
      </If>
      <Panel>
        <View style={{ flexDirection: 'row' }}>
          <SummaryBox
            title="可用设备"
            icon={Printer}
            value={s.available().length + ' / ' + s.view().devices.length}
            note={'系统队列  ' + queue()}
            press={() => s.go('devices')}
          />
          <View class="bg-border" style={{ width: 1 }} />
          <SummaryBox
            title="文档"
            icon={FileText}
            value={String(count(false))}
            note="最近 100 条"
            press={() => s.go('jobs', 'document')}
          />
          <View class="bg-border" style={{ width: 1 }} />
          <SummaryBox
            title="气球小票"
            icon={ReceiptText}
            value={String(count(true))}
            note="最近 100 条"
            press={() => s.go('jobs', 'receipt')}
          />
          <View class="bg-border" style={{ width: 1 }} />
          <SummaryBox
            title="待处理"
            icon={Inbox}
            value={String(s.wanted().length)}
            alert={!!s.wanted().length}
            note={s.wanted().length ? '点击查看详情' : '当前无积压'}
            press={() => s.go('jobs', 'pending')}
          />
        </View>
      </Panel>
      <Activity s={s} />
      <View style={{ gap: 8 }}>
        <View style={row}>
          <View style={fill}>
            <H2>最近任务</H2>
          </View>
          <Btn ghost id="more" label="查看全部" icon={ArrowRight} press={() => s.go('jobs')} />
        </View>
        <JobList s={s} list={s.view().jobs.slice(0, 3)} empty="接单后将在这里显示任务" />
      </View>
    </View>
  )
}
