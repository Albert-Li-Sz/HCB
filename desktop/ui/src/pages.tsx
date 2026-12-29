import { BlockedService, EnableService } from './service-access'
import { Incident } from './incident'
import { Center } from './center'
import { ContestSetup, Publication } from './contest-setup'
import { ScenarioCards, type Scenario, type ScenarioId } from './contest-scenarios'
import { Recording } from './recording'
import { copyText } from './clipboard'
import { computed, Image, openUrl, reduceMotion, Scroll, signal, Text, View } from 'nsh'
import brand from './brand.png'
import { Dialog } from 'nsh/base'
import { Icon } from 'nsh-icon'
import {
  ArrowRight,
  CalendarDays,
  Link2,
  ChevronRight,
  ChartColumn,
  Clock3,
  Copy,
  Users,
  Send,
  CircleCheck,
  Activity,
  MonitorPlay,
  PackageCheck,
  Printer,
  Settings2,
  TriangleAlert,
  Bell,
  ListChecks,
} from 'nsh-icon-lucide'
import { Btn, body, Busy, Chip, ease, fill, good, H2, hover, Panel, row, Small, tint, warn } from './kit'
import { Field, Head, Line, Markdown, Note, Pager, PageScroll, Pick, Stats, type Props } from './parts'
import { Connect, Toggle } from './home'
import { configurationPage, groupFor, defaultKeys, destinations, needs, rebindKeys, type Page } from './navigation'
import { mod } from './dialogs'
import { clock, payload, rows, type Desk, type RecordData } from './workspace'
import { Ranking, Rolling } from './ranking'
import { ScreenDesk, Broadcast, Media } from './output'
import { Divisions } from './divisions'
import { Workbench, Preflight } from './workbench'
import { Qualification } from './qualification'
import { Staff, Audit } from './staff'
import { CopyContest, Archive } from './transfer'
import { Lab } from './lab'
import { Sites } from './sites'
import { Floor } from './floor'
import { Seats } from './seats'
import { Operations, Service } from './operations'

export function Welcome(props: Props) {
  const s = props.s
  return (
    <View style={{ ...fill, flexDirection: 'row' }}>
      <View
        style={{
          ...fill,
          justifyContent: 'center',
          paddingHorizontal: 22,
          paddingBottom: 20,
          gap: 14,
          backgroundColor: tint(),
        }}
      >
        <Image src={brand} style={{ width: 74, height: 74 }} />
        <Text class="text-foreground" style={{ fontSize: 23, fontWeight: 700 }}>
          赛事工作台
        </Text>
        <Text class="text-secondary-foreground" style={{ fontSize: 14, lineHeight: 22 }}>
          在浏览器中授权 Hydro 账号，选择要管理的比赛。可独立使用赛事功能，无需配对打印机。
        </Text>
        <View style={row}>
          <Btn primary large id="staff" icon={ArrowRight} label="连接比赛" press={() => s.go('services')} />
        </View>
        <Small>{mod + 'K   搜索功能或操作'}</Small>
      </View>
      <View style={{ flex: 1.45 }}>
        <Connect s={s} compactBrand />
      </View>
    </View>
  )
}
export function Confirm(props: Props) {
  const s = props.s
  const d = s.d
  return (
    <Dialog
      open
      animation={reduceMotion() ? 'none' : 'fade'}
      class="bg-card border border-border"
      style={{
        width: 455,
        alignSelf: 'center',
        marginVertical: 'auto',
        padding: 22,
        gap: 16,
        borderRadius: 14,
      }}
      backdropStyle={{ backgroundColor: '#00000055' }}
      onOpenChange={(e) => {
        if (!e.open) d.decision.set(null)
      }}
    >
      <H2>{d.decision()?.title || ''}</H2>
      <Scroll style={{ maxHeight: 285 }} contentStyle={{ gap: 12 }}>
        <Text class="text-secondary-foreground" style={{ fontSize: 14, lineHeight: 21 }}>
          {d.decision()?.detail || ''}
        </Text>
        <If when={!!d.decision()?.markdown}>
          <Markdown text={d.decision()?.markdown || ''} />
        </If>
      </Scroll>
      <View style={{ ...row, justifyContent: 'flex-end' }}>
        <Btn label="取消" id="cancel-action" press={() => d.decision.set(null)} />
        <Btn
          primary
          label="确认执行"
          id="do-action"
          press={() => {
            const q = d.decision()
            d.decision.set(null)
            q?.run()
          }}
        />
      </View>
    </Dialog>
  )
}
function Connection(props: Props) {
  const s = props.s
  const d = s.d,
    link = () => d.base() + '/hcb-desktop'
  return (
    <View style={{ gap: 18 }}>
      <Head title="Hydro 连接" hint="工作人员在系统浏览器中登录并确认授权，桌面端不接收密码。" />
      <Panel>
        <If when={!d.base()}>
          <View style={{ padding: 20, gap: 12 }}>
            <H2>连接站点</H2>
            <View style={row}>
              <Field id="site" hint="https://oj.example.org" value={d.site()} set={(v) => d.site.set(v)} />
              <Field id="domain" hint="域 ID" value={d.domain()} set={(v) => d.domain.set(v)} width={122} />
            </View>
            <Small>可粘贴带 /d/域ID 的网址。建议使用 HTTPS。</Small>
            <If when={d.site().trim().toLowerCase().startsWith('http://')}>
              <Note warn text="HTTP 明文连接，登录信息和授权凭证可能被读取或篡改。仅在可信内网使用。" />
            </If>
            <View style={row}>
              <Btn
                primary
                large
                id="authorize"
                label="在浏览器中授权"
                icon={Link2}
                disabled={d.busy() || !d.site().trim()}
                press={() => void d.login()}
              />
            </View>
          </View>
        </If>
        <If when={!!d.code()}>
          <View style={{ padding: 20, gap: 12 }}>
            <Small>{d.base()}</Small>
            <If when={d.base().startsWith('http://')}>
              <Note warn text="正在通过 HTTP 明文授权，请核对站点地址和当前网络。" />
            </If>
            <H2>将授权码粘贴到 Hydro，确认后自动进入比赛列表</H2>
            <View style={row}>
              <Text class="text-primary" style={{ fontSize: 34, fontWeight: 650 }}>
                {d.code().slice(0, 4) + '  ' + d.code().slice(4)}
              </Text>
              <Btn id="copy-auth-code" primary label="复制授权码" icon={Copy} disabled={!d.remaining()}
                press={() => void d.copyCode()} />
            </View>
            <Small>{'剩余 ' + d.remaining() + ' 秒 · 请勿将授权码发送给他人'}</Small>
            <View style={row}>
              <Btn label="重新打开" press={() => void d.approve()} />
              <Btn label="复制授权页地址" press={() => void copyText(link(), s.say, '已复制授权页地址')} />
              <Btn label="检查授权" id="check-auth" press={() => void d.checkAuth(true)} />
              <Btn label="取消" press={() => void d.disconnect()} />
            </View>
          </View>
        </If>
        <If when={!!d.user()}>
          <Line title={d.user() + '  ·  ' + d.base()} hint={'授权到期  ' + clock(d.expires())}>
            <Chip label="已授权" ok />
            <Btn
              id="sign-out"
              label="断开"
              danger
              press={() =>
                d.question(
                  '断开 Hydro 连接',
                  '本机会停止打印、小票和渲染，并关闭输出窗口。其他已登录的电脑不受影响。',
                  () => void d.disconnect(),
                )
              }
            />
          </Line>
          <Line title={d.contest()?.title || '还未选择比赛'}>
            <Btn primary label="选择比赛" press={() => s.go('events')} />
            <Btn label="管理授权" press={() => void d.approve()} />
          </Line>
        </If>
      </Panel>
      <If when={d.allowed('devices')}>
        <H2>本机打印服务</H2>
        <Panel>
          <Line
            title={s.view().name || '未配对工作站'}
            hint={s.view().connected ? s.view().host + ' · ' + s.status() : '选择已获授权的比赛后，在本机接入打印服务。'}
          >
            <If when={s.view().connected}>
              <Toggle s={s} />
            </If>
            <Btn label={s.view().connected ? '打印机管理' : '接入设备'} press={() => s.go('devices')} />
          </Line>
        </Panel>
      </If>
    </View>
  )
}
function Events(props: Props) {
  const s = props.s
  const d = s.d
  const creating = signal(false)
  const scenarios = () => rows(d.data().scenarios) as Scenario[]
  const canCreate = () => d.data().canCreate === true && scenarios().length > 0
  const matches = computed(() => {
    const query = s.query().trim().toLowerCase()
    return query ? d.list().filter(v => (v.title + v.id).toLowerCase().includes(query)) : d.list()
  })
  return (
    <View style={{ gap: 14 }}>
      <Head title="比赛列表" hint={d.user() + ' · ' + d.base() + ' · 有权限管理的比赛'}>
        <If when={canCreate()}>
          <Btn primary id="new-contest" label="新建比赛" press={() => creating.set(true)} />
        </If>
        <Btn label="管理授权" press={() => s.go('services')} />
      </Head>
      <If when={creating() && canCreate()}>
        <CreateContest s={s} scenarios={scenarios()} close={() => creating.set(false)} />
      </If>
      <View style={row}>
        <Field
          id="find-contest"
          value={s.query()}
          set={(v) => s.query.set(v)}
          hint="搜索本页的比赛名称或编号"
        />
      </View>
      <If when={d.loading() && !d.list().length}>
        <Busy label="正在读取比赛列表…" />
      </If>
      <If when={!d.loading() && !d.list().length && !d.error()}>
        <Note text="没有找到可管理的比赛，请确认账号和域。" />
      </If>
      <If when={!d.loading() && d.list().length > 0 && matches().length === 0}>
        <View style={{ padding: 32, gap: 14, alignItems: 'center' }}>
          <Icon icon={CalendarDays} size={28} class="text-muted-foreground" />
          <H2>本页没有匹配的比赛</H2>
          <Btn id="clear-contest" label="清除搜索" press={() => s.query.set('')} />
        </View>
      </If>
      <If when={matches().length > 0}>
        <Panel>
          <Each of={matches()} key={(v) => v.id}>
            {(v) => (
              <Line
                title={v().title}
                hint={
                  clock(v().beginAt) + '  —  ' + clock(v().endAt) + '    ·    ' + (v().count ?? 0) + ' 支队伍' +
                  (v().rule === 'ioi' ? ' · IOI' : v().rule === 'strictioi' ? ' · 严格 IOI' : '') +
                  (v().siteManager && !v().manager ? ' · 考点管理员' : '')
                }
              >
                <Chip
                  label={
                    Date.now() < +new Date(v().beginAt)
                      ? '未开始'
                      : Date.now() > +new Date(v().endAt)
                        ? '已结束'
                        : '进行中'
                  }
                  ok={Date.now() >= +new Date(v().beginAt) && Date.now() <= +new Date(v().endAt)}
                />
                <Btn
                  id={'event-' + v().id}
                  label={v().id === d.owner() ? '当前比赛' : '进入'}
                  icon={ChevronRight}
                  press={() => d.select(v())}
                />
                <If when={v().manager === true}>
                  <Btn
                    id={'edit-event-' + v().id}
                    label="编辑比赛"
                    press={() => d.select(v(), 'features')}
                  />
                </If>
              </Line>
            )}
          </Each>
        </Panel>
      </If>
      <If when={d.more() || d.index() > 1}>
        <Pager
          at={d.index()}
          next={d.more()}
          set={(n) => {
            d.index.set(n)
            s.query.set('')
            void d.refresh()
          }}
        />
      </If>
    </View>
  )
}

function CreateContest(p: Props & { scenarios: Scenario[]; close: () => void }) {
  const selected = signal<ScenarioId | ''>(''), opening = signal(false), error = signal('')
  async function create() {
    const d = p.s.d, id = selected()
    if (!d.base() || !d.user() || opening() || !p.scenarios.some((item) => item.id === id)) return
    opening.set(true)
    error.set('')
    try {
      await openUrl(d.base() + '/contest/create?scenario=' + encodeURIComponent(id))
      p.close()
      p.s.say('在 Hydro 完成创建后，刷新比赛列表。')
    } catch {
      error.set('无法打开系统浏览器，请检查默认浏览器后重试。')
    } finally {
      opening.set(false)
    }
  }
  return (
    <Dialog
      open
      animation={reduceMotion() ? 'none' : 'fade'}
      class="bg-card border border-border"
      backdropStyle={{ backgroundColor: '#00000055' }}
      style={{ width: 600, alignSelf: 'center', marginVertical: 'auto', borderRadius: 14, padding: 20, gap: 12 }}
      onOpenChange={(event) => { if (!event.open && !opening()) p.close() }}
    >
      <Head title="这场比赛怎么办？" hint="选择场景后，在 Hydro 填写赛程和题单。" />
      <Scroll style={{ maxHeight: 365 }} contentStyle={{ gap: 8 }}>
        <ScenarioCards items={p.scenarios} selected={selected()} select={selected.set} prefix="create-scenario" />
      </Scroll>
      <If when={!!error()}><Note warn text={error()} /></If>
      <View style={{ ...row, justifyContent: 'flex-end' }}>
        <Btn id="create-cancel" label="取消" press={p.close} disabled={opening()} />
        <Btn id="create-in-hydro" primary label="在 Hydro 创建" press={() => void create()}
          disabled={!selected() || opening()} />
      </View>
    </Dialog>
  )
}
export function checks(d: Desk) {
  const h = d.health(),
    v = d.profile()
  const values: [string, string, boolean][] = []
  function add(title: string, ok: boolean | undefined, text: string) {
    values.push([title, ok === undefined ? '未能获取状态' : text, ok !== true])
  }
  add('参赛名单', h.roster ? !!h.roster.count : undefined, (h.roster?.count ?? 0) + ' 队')
  const sites = h.roster?.sites
  if (sites) add('考点与分区', sites.pending === 0,
    sites.count + ' 个考点 · 线下 ' + sites.onsite + ' 队 · 线上 ' + sites.online + ' 队 · 待分区 ' + sites.pending + ' 队')
  if (h.roster?.missingWarmup?.length) add('CC 自测题', false, h.roster.missingWarmup.slice(0, 3).join('、') + ' 未设置自测题')
  if (d.feature('presence') && (!sites || sites.physical))
    add('机位分配', h.roster ? h.roster.missing === 0 : undefined, (h.roster?.missing ?? 0) + ' 队未分配座位')
  for (const [key, label, name] of [
    ['judges', '评测机', ''],
    ['screens', '大屏', 'screens'],
    ['capture', '采集设备', 'capture'],
  ]) {
    if (name && (!d.feature(name) || (name === 'screens' && d.points()))) continue
    const x = h[key]
    add(
      label,
      x ? x.online > 0 && x.online === x.total : undefined,
      (x?.online ?? 0) + ' / ' + (x?.total ?? 0) + ' 在线',
    )
  }
  if (d.feature('capture') && h.captureCoverage?.total) {
    const c = h.captureCoverage
    add('监考画面', c.online === c.total, c.online + ' / ' + c.total + ' 队画面齐全' +
      (c.online < c.total ? '，请核查并报告主裁，选手可继续答题' : ''))
  } else if (d.feature('capture') && h.captureCoverage === null) add('监考画面', undefined, '')
  if (d.feature('print') && (!sites || sites.physical)) {
    const check = h.printCheck
    if (check) add('打印机', check.state === 'ok' || check.state === 'off', check.detail)
    else add('打印机', h.printers == null || sites ? undefined : h.printers > 0, (h.printers ?? 0) + ' 台可用')
  }
  if (d.points()) add('待评测', h.review ? !h.review.pending : undefined, (h.review?.pending ?? 0) + ' 次待评测')
  else add(
    '评测与暂缓',
    h.review ? !h.review.pending && !h.review.holds : undefined,
    (h.review?.pending ?? 0) + ' 次待评测，' + (h.review?.holds ?? 0) + ' 项暂缓',
  )
  if (h.policy?.relay && h.policy.enabled)
    add('主备中转', h.policy.online && !h.policy.warning, h.policy.warning || '当前线路在线')
  if (h.policy?.recording ?? (v.capture?.archive || v.capture?.clips)) {
    add(
      '录像连续性',
      h.recording ? !h.recording.gaps && !h.recording.missing : undefined,
      (h.recording?.gaps ?? 0) + ' 段中断，' + (h.recording?.missing ?? 0) + ' 个片段不完整',
    )
    add(
      '存储测试',
      h.storage ? h.storage === 'passed' : undefined,
      h.storage === 'passed' ? '通过' : h.storage === 'failed' ? '失败' : '未测试',
    )
    add(
      '留档容量',
      h.capacity?.free == null ? undefined : !h.capacity.low,
      h.capacity?.low ? '可用空间不足' : '空间足够',
    )
  }
  if (!d.points() && v.contest && Date.now() > +new Date(v.contest.endAt))
    add(
      '赛后成绩快照',
      h.snapshots ? !!h.snapshots.afterEnd : undefined,
      (h.snapshots?.afterEnd ?? 0) + ' 份',
    )
  return values
}
const shortcuts: [Page, string, string][] = [
  ['ranking', '实时榜单', ChartColumn],
  ['screens', '查看大屏', MonitorPlay],
  ['monitor', '评测监控', Activity],
  ['balloons', '气球配送', PackageCheck],
]
const targets: Record<string, Page> = {
  参赛名单: 'presence',
  考点与分区: 'sites',
  待评测: 'monitor',
  机位分配: 'seats',
  评测机: 'monitor',
  大屏: 'screens',
  采集设备: 'watch',
  监考画面: 'watch',
  'CC 自测题': 'sites',
  主备中转: 'recording',
  打印机: 'devices',
  评测与暂缓: 'jury',
  录像连续性: 'replay',
  存储测试: 'storage',
  留档容量: 'storage',
  赛后成绩快照: 'exports',
}

function Summary(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    h = d.health,
    all = computed(() => checks(d)),
    alerts = computed(() => all().filter((x) => x[2]))
  const available = (page: Page) => !!page && d.visible(page) && (d.manager() || !needs[page] || d.feature(needs[page]!))
  const links = computed(() => shortcuts.filter(([page]) => available(page)))
  const view = computed(() => {
    if (s.area() === 'alerts') return alerts()
    if (s.area() === 'equipment')
      return all().filter(([name]) =>
        ['评测机', '大屏', '采集设备', '打印机', '存储测试', '留档容量'].includes(name),
      )
    return [...alerts(), ...all().filter((x) => !x[2])]
  })
  const compact = () => s.area() === 'home'
  const percent = () => Math.round((100 * (all().length - alerts().length)) / Math.max(1, all().length))
  return (
    <View style={{ gap: 16 }}>
      <Head
        title={d.contest()?.title || '赛事总览'}
        hint={clock(d.contest()?.beginAt || '') + '  —  ' + clock(d.contest()?.endAt || '')}
      >
        <If when={s.area() === 'equipment' && d.allowed('devices') && s.view().connected}>
          <Toggle s={s} />
        </If>
        <If when={d.visible('preflight')}><Btn id="run-checks" label="一键检查" press={() => s.go('preflight', 'all', 'run')} /></If>
        <If when={d.visible('alerts') && s.area() !== 'alerts'}>
          <Btn id="alerts" icon={Bell} label={'需关注  ' + alerts().length} press={() => s.go('alerts')} />
        </If>
        <If when={d.allowed('control')}>
          <Btn primary={!compact() || !d.visible('center')} icon={Settings2} label="现场控制" press={() => s.go('control')} />
        </If>
        <If when={compact() && d.visible('center')}>
          <Btn primary id="open-center" icon={Activity} label="办赛中心" press={() => s.go('center')} />
        </If>
      </Head>
      <If when={compact() || s.area() === 'alerts'}><Incident s={s} /></If>
      <If when={compact() && d.manager() && !d.feature('overview')}>
        <EnableService d={d} feature="overview" />
      </If>
      <If when={compact() && d.feature('overview')}>
        <Stats
          items={[
            ['参赛队伍', v().teams ?? h().roster?.count, Users],
            ['累计提交', v().submissions, Send],
            ['已通过', v().accepted, CircleCheck],
            ['待评测', v().pending ?? h().review?.pending, Clock3],
          ]}
        />
      </If>
      <If when={compact()}>
        <If when={links().length}>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Each of={links()} key={(link) => link[0]}>
              {(link) => <Btn wide label={link()[1] + (needs[link()[0]] && !d.feature(needs[link()[0]]!) ? ' · 未开' : '')}
                icon={link()[2]} press={() => s.go(link()[0])} />}
            </Each>
          </View>
        </If>
      </If>
      <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
        <View style={{ ...fill, gap: 10 }}>
          <View style={row}>
            <Icon icon={ListChecks} size={17} class="text-secondary-foreground" />
            <H2>{s.area() === 'alerts' ? '异常告警' : s.area() === 'equipment' ? '联网设备' : '比赛检查'}</H2>
            <Small>{view().length + ' 项'}</Small>
          </View>
          <If when={!view().length}>
            <Note text={s.area() === 'equipment' ? '暂无设备信息。' : '本次检查未发现异常。'} />
          </If>
          <If when={view().length}>
            <Panel>
              <Each of={view()} key={(x) => x[0]}>
                {(x) => (
                  <View
                    class={'border-b border-border ' + (available(targets[x()[0]]) ? hover : '')}
                    style={{ ...row, ...ease, paddingHorizontal: 14, minHeight: 44, paddingVertical: 8 }}
                    role={available(targets[x()[0]]) ? 'button' : undefined}
                    focusable={available(targets[x()[0]])}
                    testID={'inspect-' + targets[x()[0]] + '-' + x()[0]}
                    accessibilityLabel={x()[0] + '，' + x()[1] + (x()[2] ? '，需核对' : '，正常')}
                    onPress={available(targets[x()[0]]) ? () => s.go(targets[x()[0]]) : undefined}
                  >
                    <Text class="text-foreground" style={{ ...body, ...fill }}>
                      {x()[0]}
                    </Text>
                    <Small>{x()[1]}</Small>
                    <Chip label={x()[2] ? '需核对' : '正常'} amber={x()[2]} ok={!x()[2]} />
                    <View style={{ width: 15 }}>
                      <If when={available(targets[x()[0]])}>
                        <Icon icon={ChevronRight} size={15} class="text-secondary-foreground" />
                      </If>
                    </View>
                  </View>
                )}
              </Each>
            </Panel>
          </If>
        </View>
        <If when={compact()}>
          <View style={{ width: '31%', gap: 10 }}>
            <H2>现场状态</H2>
            <Panel>
              <View style={{ gap: 12, padding: 14 }}>
                <View style={row}>
                  <Icon
                    icon={alerts().length ? TriangleAlert : CircleCheck}
                    class="text-secondary-foreground"
                    size={17}
                  />
                  <H2>{all().length - alerts().length + ' / ' + all().length + ' 项正常'}</H2>
                </View>
                <View role="progressbar" accessibilityLabel="比赛检查正常比例"
                  accessibilityValue={{ min: 0, max: 100, now: percent(), text: percent() + '%' }}
                  style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: warn() }}>
                  <View style={{ height: 6, backgroundColor: good(), clipPath: 'inset(0 ' + (100 - percent()) + '% 0 0)',
                    transitionProperty: 'clip-path', transitionDuration: reduceMotion() ? 0 : 200, transitionTimingFunction: 'ease-out' }} />
                </View>
                <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 19 }}>
                  {alerts().length
                    ? '优先核对' +
                      alerts()
                        .map((x) => x[0])
                        .join('、') +
                      '。'
                    : '本次检查未发现异常。'}
                </Text>
              </View>
            </Panel>
            <If when={d.allowed('devices')}>
              <Panel>
                <View style={{ padding: 14, gap: 10 }}>
                  <View style={row}>
                    <Icon icon={Printer} size={16} class="text-secondary-foreground" />
                    <View style={fill}>
                      <H2>{s.view().name || '本机打印工作站'}</H2>
                    </View>
                  </View>
                  <Small>{s.status() + '  ·  ' + s.view().devices.length + ' 台设备'}</Small>
                  <If when={s.view().connected}>
                    <Toggle s={s} />
                  </If>
                  <Btn
                    label={s.view().connected ? '管理打印机' : '接入打印机'}
                    press={() => s.go('devices')}
                  />
                </View>
              </Panel>
            </If>
          </View>
        </If>
      </View>
    </View>
  )
}
function Control(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.profile
  return (
    <View style={{ gap: 15 }}>
      <Head title="现场控制" hint={d.contest()?.title}>
        <If when={d.manager()}>
          <Btn label="比赛配置" press={() => s.go('configuration')} />
        </If>
      </Head>
      <Incident s={s} />
      <Panel>
        <Line
          title="榜单解封"
          hint={
            v().contest?.unlocked
              ? '已解封'
              : v().contest?.lockAt
                ? clock(v().contest.lockAt) + ' 封榜'
                : '没有封榜点'
          }
        >
          <Btn
            danger
            label="手动解封"
            disabled={
              !v().contest?.lockAt ||
              !!v().contest?.unlocked ||
              Date.now() < +new Date(d.contest()?.endAt || '')
            }
            press={() =>
              d.question(
                '公开最终成绩',
                '解封后选手与观众可以看到最终结果。',
                () => void d.act('control', payload('unlock', { _versions: v().versions }), '已解封'),
              )
            }
          />
        </Line>
      </Panel>
      <H2>本场服务</H2>
      <Panel>
        <Line title={v().services?.kinds?.[v().services?.current?.kind] || '本场比赛'}
          hint={Object.keys(v().services?.names || {}).filter(k => d.feature(k)).map(k => v().services.names[k]).join('、') || '尚未启用服务'}>
          <If when={d.manager()}>
            <Btn label={d.feature('capture') ? '采集与录像' : '采集与录像 · 未开'} press={() => s.go('recording')} />
          </If>
        </Line>
      </Panel>
      <H2>操作记录</H2>
      <Panel>
        <Each of={rows(d.data().entries).slice(0, 12)}>
          {(x) => (
            <Line
              title={x().action || x().section || x().reason}
              hint={clock(x().at) + '  ' + (x().reason || '')}
            />
          )}
        </Each>
      </Panel>
    </View>
  )
}
function Keys(props: Props) {
  const s = props.s
  const remap = (i: number, key: Page) => s.saveShortcuts(rebindKeys(s.shortcuts(), i, key))
  return (
    <View style={{ gap: 14 }}>
      <Head title="快捷键" hint="选择数字键要打开的页面。重复选择会交换两个按键的功能，设置保存在本机。">
        <Btn id="reset-keys" label="恢复默认" press={() => s.saveShortcuts(defaultKeys)} />
      </Head>
      <Panel>
        <Each of={defaultKeys}>
          {(_, i) => (
            <View class="border-b border-border" style={{ padding: 11 }}>
              <Pick
                id={'shortcut-' + i()}
                title={mod + ((i() + 1) % 10)}
                value={s.shortcuts()[i()]}
                items={destinations.filter(item => item.id !== 'center' || s.d.manager())}
                set={(key) => remap(i(), key as Page)}
              />
            </View>
          )}
        </Each>
      </Panel>
      <Panel>
        <Each of={['命令搜索', '刷新当前页面', '刷新打印机', '关闭对话框']}>
          {(v, i) => (
            <Line title={v()}>
              <Small>{[mod + 'K', mod + 'R', mod + 'Shift + R', 'Esc'][i()]}</Small>
            </Line>
          )}
        </Each>
      </Panel>
    </View>
  )
}
export function NativePage(props: Props) {
  const s = props.s
  const d = s.d,
    p = s.area
  const mode = () =>
    p() === 'keys'
      ? 'keys'
      : p() === 'services' || !d.user()
        ? 'services'
        : p() === 'events' || !d.owner()
          ? 'events'
          : d.blocked()
            ? 'blocked'
            : 'data'
  // Keep section navigation and save controls visible while the settings list scrolls.
  const editing = () => (configurationPage(p()) || p() === 'divisions' || p() === 'sites' || p() === 'center') && mode() === 'data' && !!d.updated()
  return (
    <View style={fill}>
      <If when={editing()}>
        <View style={{ ...fill, paddingHorizontal: 20, paddingTop: 18, gap: 12 }}>
          <If when={d.error()}>
            <Note warn text={d.error()} />
          </If>
          <If when={p() === 'divisions'}><Divisions s={s} /></If>
          <If when={p() === 'center' && d.manager()}><Center s={s} /></If>
          <If when={p() === 'sites'}><Sites s={s} /></If>
          <If when={p() === 'configuration'}>
            <ContestSetup s={s} />
          </If>
          <If when={p() === 'recording'}>
            <Recording s={s} />
          </If>
          <If when={p() === 'publication'}>
            <Publication s={s} />
          </If>
        </View>
      </If>
      <If when={!editing()}>
        <WorkspaceContent s={s} mode={mode()} />
      </If>
    </View>
  )
}

function WorkspaceContent(props: Props & { mode: string }) {
  const s = props.s, d = s.d, p = s.area, mode = () => props.mode
  const onlineSite = () => !!d.data().siteId && d.data().sections?.length === 0
  return (
    <PageScroll s={s} padding={20}>
      <View style={{ gap: 14 }}>
        <If when={d.error()}>
          <Note warn text={d.error()} />
        </If>
        <If when={mode() === 'keys'}>
          <Keys s={s} />
        </If>
        <If when={mode() === 'services'}>
          <Connection s={s} />
        </If>
        <If when={mode() === 'events'}>
          <Events s={s} />
        </If>
        <If when={mode() === 'blocked'}>
          <BlockedService d={d} />
        </If>
        <If when={mode() === 'data' && !d.updated() && d.loading()}>
          <Busy label="正在读取比赛数据…" />
        </If>
        <If when={mode() === 'data' && !!d.updated()}>
          <If when={p() === 'preflight'}><Preflight s={s} /></If>
          <If when={p() === 'workbench'}><Workbench s={s} /></If>
          <If when={p() === 'qualification'}><Qualification s={s} /></If>
          <If when={p() === 'staff'}><Staff s={s} /></If>
          <If when={p() === 'audit'}><Audit s={s} /></If>
          <If when={p() === 'copy'}><CopyContest s={s} /></If>
          <If when={p() === 'archive'}><Archive s={s} /></If>
          <If when={['home', 'equipment', 'alerts'].includes(p())}>
            <Summary s={s} />
          </If>
          <If when={p() === 'control'}>
            <Control s={s} />
          </If>
          <If when={p() === 'ranking' || p() === 'exports'}>
            <Ranking s={s} />
          </If>
          <If when={p() === 'resolver' || p() === 'ceremony'}>
            <Rolling s={s} />
          </If>
          <If when={groupFor(p()).key === 'screens'}>
            <ScreenDesk s={s} />
          </If>
          <If when={['broadcast', 'director', 'obs'].includes(p())}>
            <Broadcast s={s} />
          </If>
          <If when={['watch', 'patrol', 'replay', 'reactions'].includes(p())}>
            <Media s={s} />
          </If>
          <If when={p() === 'lab'}><Lab s={s} /></If>
          <If when={(p() === 'floor' || p() === 'seats') && onlineSite()}>
            <Note text="此考点仅有线上分区，无需安排机位。可在上方切换考点。" />
          </If>
          <If when={p() === 'floor' && !onlineSite()}><Floor s={s} /></If>
          <If when={p() === 'seats' && !onlineSite()}>
            <Seats s={s} />
          </If>
          <If when={['balloons', 'presence', 'monitor', 'desk', 'jury'].includes(p())}>
            <Operations s={s} />
          </If>
          <If when={['diagnosis', 'relay', 'storage'].includes(p())}>
            <Service s={s} />
          </If>
        </If>
      </View>
    </PageScroll>
  )
}
