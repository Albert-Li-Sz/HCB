import { Clipboard, computed, Scroll, Text, View } from 'nsh'
import { Dialog } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { ArrowRight, CalendarDays, Link2, ChevronRight } from 'nsh-icon-lucide'
import { Btn, body, Chip, fill, H2, Panel, row, Small, tint } from './kit'
import { Field, Head, Line, Note, Pager, Pick, Stats, type Props } from './parts'
import { Connect, Toggle } from './home'
import { groupFor, defaultKeys, destinations, rebindKeys, type Page } from './navigation'
import { mod } from './dialogs'
import { clock, payload, rows, type Desk, type RecordData } from './workspace'
import { Ranking, Rolling } from './ranking'
import { ScreenDesk, Broadcast, Media } from './output'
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
        <Icon icon={CalendarDays} size={36} class="text-primary" />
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
        <Connect s={s} />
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
      class="bg-card border border-border"
      style={{ width: 455, alignSelf: 'center', marginVertical: 'auto', padding: 22, gap: 16, borderRadius: 14 }}
      backdropStyle={{ backgroundColor: '#00000055' }}
      onOpenChange={(e) => {
        if (!e.open) d.decision.set(null)
      }}
    >
      <H2>{d.decision()?.title || ''}</H2>
      <Text class="text-secondary-foreground" style={{ fontSize: 14, lineHeight: 21 }}>
        {d.decision()?.detail || ''}
      </Text>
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
export function copy(s: Props['s'], v: string) {
  void Clipboard.writeText(v)
    .then(() => s.say('已复制'))
    .catch(() => s.say('无法访问剪贴板'))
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
            <Small>可粘贴带 /d/域ID 的网址。远程站点需要 HTTPS。</Small>
            <View style={row}>
              <Btn
                primary
                large
                id="authorize"
                label="在浏览器中授权"
                icon={Link2}
                disabled={d.busy() || !d.site()}
                press={() => void d.login()}
              />
            </View>
          </View>
        </If>
        <If when={!!d.code()}>
          <View style={{ padding: 20, gap: 12 }}>
            <Small>{d.base()}</Small>
            <H2>在浏览器的授权页输入下面的八位数字</H2>
            <Text class="text-primary" style={{ fontSize: 34, fontWeight: 650 }}>
              {d.code().slice(0, 4) + '  ' + d.code().slice(4)}
            </Text>
            <Small>三分钟内有效。请勿把号码发给其他人。</Small>
            <View style={row}>
              <Btn label="重新打开" press={() => void d.approve()} />
              <Btn label="复制授权页地址" press={() => copy(s, link())} />
              <Btn label="我已确认" primary id="check-auth" press={() => void d.checkAuth()} />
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
                  '将关闭本机比赛输出窗口并撤销赛事授权。独立的打印服务继续运行。',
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
      <H2>本机打印服务</H2>
      <Panel>
        <Line title={s.view().name || '未配对工作站'} hint={s.view().host || '打印使用独立的配对码。'}>
          <Btn label={s.view().connected ? '打印机管理' : '前往配对'} press={() => s.go('devices')} />
        </Line>
      </Panel>
    </View>
  )
}
function Events(props: Props) {
  const s = props.s
  const d = s.d
  return (
    <View style={{ gap: 14 }}>
      <Head title="比赛列表" hint={d.user() + ' · ' + d.base() + ' · 有权限管理的 ACM 比赛'}>
        <Btn label="管理授权" press={() => s.go('services')} />
      </Head>
      <View style={row}>
        <Field id="find-contest" value={s.query()} set={(v) => s.query.set(v)} hint="搜索本页的比赛名称或编号" />
      </View>
      <If when={!d.loading() && !d.list().length}>
        <Note text="没有找到可管理的比赛，请确认账号和域。" />
      </If>
      <Panel>
        <Each
          of={d.list().filter((v) => (v.title + v.id).toLowerCase().includes(s.query().trim().toLowerCase()))}
          key={(v) => v.id}
        >
          {(v) => (
            <Line
              title={v().title}
              hint={clock(v().beginAt) + '  —  ' + clock(v().endAt) + '    ·    ' + (v().count ?? 0) + ' 支队伍'}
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
            </Line>
          )}
        </Each>
      </Panel>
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
export function checks(d: Desk) {
  const h = d.health(),
    v = d.profile()
  const values: [string, string, boolean][] = []
  function add(title: string, ok: boolean | undefined, text: string) {
    values.push([title, ok === undefined ? '未能获取状态' : text, ok !== true])
  }
  add('参赛名单', h.roster ? !!h.roster.count : undefined, (h.roster?.count ?? 0) + ' 队')
  if (d.feature('presence'))
    add('机位分配', h.roster ? h.roster.missing === 0 : undefined, (h.roster?.missing ?? 0) + ' 队未分配座位')
  for (const [key, label, name] of [
    ['judges', '评测机', ''],
    ['screens', '大屏', 'screens'],
    ['capture', '采集设备', 'capture'],
  ]) {
    if (name && !d.feature(name)) continue
    const x = h[key]
    add(
      label,
      x ? x.online > 0 && x.online === x.total : undefined,
      (x?.online ?? 0) + ' / ' + (x?.total ?? 0) + ' 在线',
    )
  }
  if (d.feature('print'))
    add('打印机', h.printers == null ? undefined : h.printers > 0, (h.printers ?? 0) + ' 台可用')
  add(
    '评测与暂缓',
    h.review ? !h.review.pending && !h.review.holds : undefined,
    (h.review?.pending ?? 0) + ' 次待评测，' + (h.review?.holds ?? 0) + ' 项暂缓',
  )
  if (v.capture?.archive || v.capture?.clips) {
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
  if (v.contest && Date.now() > +new Date(v.contest.endAt))
    add('赛后成绩快照', h.snapshots ? !!h.snapshots.afterEnd : undefined, (h.snapshots?.afterEnd ?? 0) + ' 份')
  return values
}
function Summary(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    h = d.health,
    alerts = computed(() => checks(d).filter((x) => x[2]))
  const view = computed(() => (s.area() === 'alerts' ? alerts() : checks(d)))
  return (
    <View style={{ gap: 16 }}>
      <Head
        title={d.contest()?.title || '赛事总览'}
        hint={clock(d.contest()?.beginAt || '') + '  —  ' + clock(d.contest()?.endAt || '')}
      >
        <Btn
          id="alerts"
          label={'需关注  ' + alerts().length}
          danger={!!alerts().length}
          press={() => s.go('alerts')}
        />
        <Btn primary label="现场控制" press={() => s.go('control')} />
      </Head>
      <If when={s.area() === 'home'}>
        <Stats
          items={[
            ['参赛队伍', v().teams ?? h().roster?.count],
            ['累计提交', v().submissions],
            ['已通过', v().accepted],
            ['待评测', v().pending ?? h().review?.pending],
          ]}
        />
        <View style={row}>
          <Btn wide label="实时榜单" press={() => s.go('ranking')} />
          <Btn wide label="查看大屏" press={() => s.go('screens')} />
          <Btn wide label="评测监控" press={() => s.go('monitor')} />
          <Btn wide label="气球配送" press={() => s.go('balloons')} />
        </View>
      </If>
      <If when={s.area() === 'home' || s.area() === 'equipment'}>
        <Panel>
          <Line
            title={s.view().name || '本机打印工作站'}
            hint={s.status() + '  ·  ' + s.view().devices.length + ' 台设备'}
          >
            <If when={s.view().connected}>
              <Toggle s={s} />
            </If>
            <Btn label="管理" press={() => s.go('devices')} />
          </Line>
        </Panel>
      </If>
      <H2>{s.area() === 'alerts' ? '异常告警' : s.area() === 'equipment' ? '联网设备' : '比赛检查'}</H2>
      <If when={!view().length}>
        <Note text="本次检查未发现异常。" />
      </If>
      <Panel>
        <Each of={view()} key={(x) => x[0]}>
          {(x) => (
            <Line title={x()[0]}>
              <Small>{x()[1]}</Small>
              <Chip label={x()[2] ? '需核对' : '正常'} amber={x()[2]} ok={!x()[2]} />
            </Line>
          )}
        </Each>
      </Panel>
    </View>
  )
}
function Control(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.profile
  function change(key: string) {
    const { current, names, prerequisites } = v().services
    const features = { ...current.features }
    features[key] = !features[key]
    const affected = [(features[key] ? '开启' : '关闭') + names[key]]
    const parent = prerequisites[key]
    if (features[key] && parent && !features[parent]) {
      features[parent] = true
      affected.push('同时开启' + names[parent])
    }
    if (!features[key])
      for (const id of Object.keys(prerequisites)) {
        if (prerequisites[id] === key && features[id]) {
          features[id] = false
          affected.push('同时关闭' + names[id])
        }
      }
    const reason = affected.join('，')
    const request = payload('features', {
      kind: current.kind,
      features,
      revision: current.revision,
      _versions: v().versions,
      _reason: reason,
    })
    d.question(
      reason,
      '只修改本场比赛。打印与气球总开关会同步，录制和公开直播仍须另行授权。',
      () => void d.act('control', request, '已更新功能开关'),
    )
  }
  const apply = (r: RecordData) =>
    d.question(
      '应用「' + r.name + '」',
      d.contest()!.title + ' 的模块、打印和气球总开关将同步修改。录像和公开直播授权单独管理。',
      () =>
        void d.act(
          'control',
          payload('features', {
            kind: r.kind,
            features: r.features,
            revision: v().services.current.revision,
            _versions: v().versions,
            _reason: '桌面工作台套用预设',
          }),
          '已应用预设',
        ),
    )
  return (
    <View style={{ gap: 15 }}>
      <Head title="现场控制" hint={d.contest()?.title} />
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
              !v().contest?.lockAt || !!v().contest?.unlocked || Date.now() < +new Date(d.contest()?.endAt || '')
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
      <H2>功能预设</H2>
      <Panel>
        <Each of={[...rows(v().services?.builtins), ...rows(v().services?.presets)]} key={(x) => x.id}>
          {(x) => (
            <Line
              title={x().name}
              hint={Object.keys(x().features)
                .filter((k) => x().features[k])
                .map((k) => v().services.names[k])
                .join('、')}
            >
              <Btn label="应用" press={() => apply(x())} />
            </Line>
          )}
        </Each>
      </Panel>
      <H2>{'功能开关 · ' + (v().services?.kinds?.[v().services?.current?.kind] || '本场比赛')}</H2>
      <Panel>
        <Each of={Object.keys(v().services?.names || {})} key={(x) => x}>
          {(key) => (
            <Line title={v().services.names[key()]}>
              <Chip label={d.feature(key()) ? '已开启' : '已关闭'} ok={d.feature(key())} />
              <Btn
                id={'feature-' + key()}
                label={d.feature(key()) ? '关闭' : '开启'}
                disabled={d.busy()}
                press={() => change(key())}
              />
            </Line>
          )}
        </Each>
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
                items={destinations}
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
  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ padding: 20 }}>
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
          <Note text="这场比赛尚未启用此功能。请在现场控制中检查预设和授权。" />
          <View style={row}>
            <Btn label="现场控制" press={() => s.go('control')} />
          </View>
        </If>
        <If when={mode() === 'data' && !d.updated() && d.loading()}>
          <Small>正在读取比赛数据…</Small>
        </If>
        <If when={mode() === 'data' && !!d.updated()}>
          <If when={['home', 'equipment', 'alerts', 'preflight'].includes(p())}>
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
          <If when={['balloons', 'presence', 'monitor', 'desk', 'jury'].includes(p())}>
            <Operations s={s} />
          </If>
          <If when={['diagnosis', 'relay', 'storage'].includes(p())}>
            <Service s={s} />
          </If>
        </If>
      </View>
    </Scroll>
  )
}
