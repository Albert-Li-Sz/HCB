import { StationPanel } from './station'
import { Image, computed, keymap, linkedSignal, Scroll, Text, View } from 'nsh'
import { PageScroll } from './parts'
import { TitleBar } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { CircleHelp, RefreshCw, Search, ChevronsUpDown } from 'nsh-icon-lucide'
import { Busy, Chip, body, Btn, cut, ease, fill, focus, hint, hover, row, Small, Tool } from './kit'
import { time, type Area, type Filter, type Store } from './model'
import { Connect, Devices, Home, IntakeBar, Jobs } from './home'
import { Settings } from './preferences'
import { mod, Popup } from './dialogs'
import { groupFor, nav, printPage, sitePage } from './navigation'
import { LabSelect } from './lab-select'
import { NativePage, Welcome, Confirm } from './pages'
import { Outputs } from './output'
import { tint } from './kit'
import brand from './brand.png'

function shortcutHint(s: Store, id: Area, label: string, side: 'bottom' | 'right' = 'bottom') {
  const i = s.shortcuts().indexOf(id)
  return i === -1 ? undefined : hint(label, mod + ((i + 1) % 10), side)
}
function Rail(props: { s: Store }) {
  const s = props.s
  const sections = computed(() =>
    nav.map((g) => ({ ...g, tabs: g.tabs.filter((t) => s.d.visible(t.id)) })).filter((g) => g.tabs.length),
  )
  const group = computed(() => groupFor(s.area()))
  return (
    <View style={{ width: 78, paddingHorizontal: 7, gap: 4, paddingTop: 4, paddingBottom: 4 }}>
      <Each of={sections()} key={(g) => g.key}>
        {(g) => (
          <View style={{ marginTop: g().key === 'settings' ? 'auto' : 0 }}>
            <View
              testID={'nav-' + g().key}
              role="button"
              accessibilityLabel={g().title}
              accessibilityState={{ selected: group().key === g().key }}
              tooltip={shortcutHint(s, g().tabs[0].id, g().title, 'right')}
              onPress={() => s.go(g().tabs[0].id)}
              style={{
                ...ease,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                height: 51,
                borderRadius: 9,
                backgroundColor: group().key === g().key ? tint() : undefined,
              }}
              class={group().key === g().key ? focus : 'hover:bg-accent active:opacity-75' + focus}
            >
              <View class="bg-primary" style={{ position: 'absolute', left: 0, width: 3, height: 24,
                borderRadius: 2, ...ease, opacity: group().key === g().key ? 1 : 0 }} />
              <Icon
                icon={g().icon}
                size={19}
                class={group().key === g().key ? 'text-primary' : 'text-secondary-foreground'}
              />
              <Text
                class={group().key === g().key ? 'text-primary' : 'text-secondary-foreground'}
                style={{ ...cut, fontSize: 11, fontWeight: group().key === g().key ? 600 : 500 }}
              >
                {g().title}
              </Text>
              <If
                when={
                  (g().key === 'onsite' && s.wanted().length > 0) ||
                  (g().key === 'settings' && s.stage() === 'found')
                }
              >
                <View
                  class="bg-primary"
                  style={{ position: 'absolute', right: 10, top: 7, height: 6, width: 6, borderRadius: 3 }}
                />
              </If>
            </View>
          </View>
        )}
      </Each>
    </View>
  )
}
const filters: [Filter, string][] = [
  ['all', '全部'],
  ['document', '文档'],
  ['receipt', '气球小票'],
  ['pending', '待处理'],
]
function Tabs(props: { s: Store }) {
  const s = props.s
  const tabs = computed(() => groupFor(s.area()).tabs.filter((t) => s.d.visible(t.id)))
  return (
    <View class="border-b border-border" style={{ ...row, paddingHorizontal: 14, paddingVertical: 7, minHeight: 48, flexWrap: 'wrap', gap: 5 }}>
      <Each of={tabs()} key={(t) => t.id}>
        {(t) => (
          <View
            role="button"
            testID={'page-' + t().id}
            accessibilityLabel={t().name}
            accessibilityState={{ selected: s.area() === t().id }}
            tooltip={shortcutHint(s, t().id, t().name)}
            class={s.area() === t().id ? focus : hover}
            style={{
              ...ease,
              height: 32,
              borderRadius: 7,
              paddingHorizontal: tabs().length >= 7 ? 6 : 10,
              justifyContent: 'center',
              backgroundColor: s.area() === t().id ? tint() : undefined,
            }}
            onPress={() => s.go(t().id)}
          >
            <Text
              class={s.area() === t().id ? 'text-primary' : 'text-secondary-foreground'}
              style={{ ...body, fontWeight: s.area() === t().id ? 600 : 500 }}
            >
              {t().name}
            </Text>
          </View>
        )}
      </Each>
      <View style={fill} />
      <If when={!!s.d.station()}>
        <Btn ghost id="station-view" label={(s.d.stationsForUser().find(t => t.id === s.d.station())?.name || '岗位') + ' · 切换'}
          press={() => s.go('workbench')} />
      </If>
      <If when={groupFor(s.area()).key === 'onsite' && s.d.visible('jobs')}>
        <Btn id="nav-jobs" label="全部任务" ghost press={() => s.go('jobs')} />
      </If>
      <View style={{ ...row, gap: 4 }}>
      <If when={s.d.busy() || s.d.loading()}>
        <Busy label={s.d.busy() ? '正在处理' : '同步中'} />
      </If>
      <If when={!s.d.loading() && !s.d.busy() && !!s.d.updated()}>
        <Small>{time(s.d.updated())}</Small>
      </If>
      <Tool
        id="refresh"
        icon={RefreshCw}
        label="刷新"
        press={() => {
          if (s.d.loading() || s.d.busy()) return
          void s.d.refresh()
          if (s.area() !== 'center') void s.send(s.offline() ? 'restart' : 'refresh')
        }}
      />
      </View>
    </View>
  )
}
// Only service-level alerts belong in the title bar. Keep form validation
// beside its field, and keep normal pause/resume a single click away.
function serviceAlerts(s: Store) {
  const v = s.view()
  const messages = [s.error(), v.notice]
  if (s.offline()) messages.push('与本机打印服务的连接已中断，请重新连接。')
  else if (s.d.visible('devices')) {
    if (v.revoked) {
      if (!messages.some(m => m?.includes('授权已失效'))) messages.push('打印授权已失效，请在打印页重新接入本机。')
    } else if (v.connected && !v.demo) {
      if (!v.online && !v.notice) messages.push('打印工作站正在等待 Hydro 连接恢复。')
      else if (v.online && !v.enabled) messages.push('打印工作站已停用，请检查主机和比赛开关。')
    }
    if (v.scanError) messages.push('无法读取打印机，请检查系统队列后重新扫描。')
  }
  return [...new Set(messages.filter((m): m is string => !!m))].join('\n')
}
function PrintStatus(props: { s: Store }) {
  const s = props.s
  const mismatch = () => printPage(s.area()) && !!s.d.owner() && s.view().connected &&
    !s.localStation() && !s.view().revoked && !s.d.loading()
  const label = () => mismatch() ? '打印未接入本场' : s.hostPaused() ? '已暂停派单' : '打印' + s.status()
  const resume = () => s.view().paused && !s.toggleBlocked()
  const action = () => resume() ? '开始接单' : '管理打印机'
  return (
    <View
      testID="print-status"
      role="button"
      accessibilityLabel={label() + '，' + action()}
      tooltip={hint(action())}
      class={hover}
      style={{ paddingHorizontal: 4, height: 30, justifyContent: 'center', borderRadius: 6 }}
      onPress={() => resume() ? s.toggleIntake() : s.showPrinters()}
    >
      <Chip
        label={label()}
        ok={!s.intakeBlock() && !s.view().paused}
        amber={s.offline() || (s.view().connected && (!!s.intakeBlock() || s.view().paused))}
      />
    </View>
  )
}
function PrintTabs(props: { s: Store }) {
  const s = props.s
  return (
    <View style={{ ...row, marginBottom: 12 }}>
      <Each of={s.area() === 'devices' ? filters.slice(0, 3) : filters} key={(f) => f[0]}>
        {(f) => (
          <Btn
            id={'tab-' + f()[0]}
            label={f()[1]}
            primary={s.filter() === f()[0]}
            press={() => s.filter.set(f()[0])}
          />
        )}
      </Each>
    </View>
  )
}
export function Shell(props: { s: Store }) {
  const s = props.s
  const alerts = computed(() => serviceAlerts(s))
  // A changed notice or a new dialog invalidates the previous pointer/keyboard action.
  const alertMode = linkedSignal<'closed' | 'preview' | 'panel'>(() => {
    alerts()
    s.modal()
    s.d.decision()
    return 'closed'
  })
  const closeAlerts = () => alertMode.set('closed')
  function go(next: Area) {
    if (s.modal() || s.d.decision()) return
    if (!s.d.visible(next) && s.d.station()) { s.go('workbench'); return }
    s.go(next)
  }
  const command = () => {
    if (!s.d.decision() && (!s.modal() || s.modal() === 'commands')) s.open(s.modal() ? '' : 'commands')
  }
  const refresh = () => {
    if (!s.modal() && !s.d.decision()) void s.send(s.offline() ? 'restart' : 'refresh')
  }
  keymap.bind(
    {
      escape: () => {
        if (alertMode() !== 'closed') { closeAlerts(); return }
        s.d.decision.set(null)
        if (s.modal()) s.open('')
      },
      'mod+k': command,
      'mod+1': () => go(s.shortcuts()[0]),
      'mod+2': () => go(s.shortcuts()[1]),
      'mod+3': () => go(s.shortcuts()[2]),
      'mod+4': () => go(s.shortcuts()[3]),
      'mod+5': () => go(s.shortcuts()[4]),
      'mod+6': () => go(s.shortcuts()[5]),
      'mod+7': () => go(s.shortcuts()[6]),
      'mod+8': () => go(s.shortcuts()[7]),
      'mod+9': () => go(s.shortcuts()[8]),
      'mod+0': () => go(s.shortcuts()[9]),
      'mod+r': () => {
        if (!s.modal() && !s.d.decision() && !s.d.loading() && !s.d.busy()) {
          void s.d.refresh()
          if (s.area() !== 'center') refresh()
        }
      },
      'mod+shift+r': refresh,
    },
    { when: 'always' },
  )
  return (
    <View class="bg-background" style={{ flex: 1 }}>
      <TitleBar style={{ height: 44 }}>
        <View style={{ ...row, ...fill, paddingHorizontal: 12 }}>
          <View style={{ ...row, ...fill, gap: 6 }}>
            <Image src={brand} style={{ height: 23, width: 23 }} />
            <Text style={{ ...fill, ...body, ...cut }} class="text-foreground">
              {s.d.contest()?.title || 'HCB Desktop'}
            </Text>
          </View>
          <View
            testID="commands"
            role="button"
            accessibilityLabel="搜索页面或操作"
            onPress={command}
            class={'bg-card border border-border ' + hover}
            style={{
              ...row,
              height: 30,
              width: '33%',
              maxWidth: 438,
              borderRadius: 8,
              paddingHorizontal: 10,
            }}
          >
            <Icon icon={Search} class="text-muted-foreground" size={14} />
            <View style={fill}>
              <Small>搜索页面或操作</Small>
            </View>
            <View
              class="bg-muted border border-border"
              style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 11, fontWeight: 500 }}>
                {mod + 'K'}
              </Text>
            </View>
          </View>
          <View style={{ ...fill, ...row, justifyContent: 'flex-end', gap: 6 }}>
            <Btn
              ghost
              id="pick"
              icon={ChevronsUpDown}
              label={s.d.user() ? '切换比赛' : '连接 Hydro'}
              press={() => s.go(s.d.user() ? 'events' : 'services')}
            />
            <If when={s.d.visible('devices') && !alerts()}>
              <PrintStatus s={s} />
            </If>
            <If when={s.d.visible('devices')}>
              <Tool id="help" icon={CircleHelp} label="配对帮助" press={() => s.open('guide')} />
            </If>
            <If when={alerts()}>
              <View
                testID="service-alerts"
                role="button"
                accessibilityLabel={'服务提醒，' + alerts()}
                class={hover}
                style={{ width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}
                onMouseEnter={() => { if (alertMode() === 'closed') alertMode.set('preview') }}
                onMouseLeave={() => { if (alertMode() === 'preview') closeAlerts() }}
                onPress={() => alertMode.set(alertMode() === 'panel' ? 'closed' : 'panel')}
              >
                <View style={{ padding: 4, borderRadius: 10, backgroundColor: '#ef444421' }}>
                  <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#e53935' }} />
                </View>
              </View>
            </If>
          </View>
        </View>
      </TitleBar>
      <View style={{ flex: 1, flexDirection: 'row', paddingBottom: 10, paddingRight: 10 }}>
        <Rail s={s} />
        <View class="bg-card border border-border" style={{ ...fill, borderRadius: 12, overflow: 'hidden' }}>
          <Tabs s={s} />
          <If when={!!s.d.owner() && sitePage(s.area()) && !!s.d.activeSite()}>
            <View class="border-b border-border" style={{ ...row, paddingVertical: 7, paddingHorizontal: 18, flexWrap: 'wrap' }}>
              <Small>当前考点</Small>
              <If when={s.d.siteAccess().length > 1}>
                <LabSelect id="active-site" label="考点" placeholder="选择考点"
                  items={s.d.siteAccess().map(item => ({ value: item.id, title: item.name }))}
                  value={s.d.siteId()} disabled={s.d.busy() || !!s.busy()}
                  select={id => s.d.switchSite(id)} />
              </If>
              <If when={s.d.siteAccess().length === 1}>
                <Text class="text-foreground" style={{ ...body, ...cut }}>{s.d.activeSite()?.name}</Text>
              </If>
              <If when={s.d.allowed('sites')}>
                <Btn id="local-sites" ghost label="考点与分区" press={() => s.go('sites')} />
              </If>
            </View>
          </If>
          <If when={!s.ready()}>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Busy label="正在连接本机服务…" />
            </View>
          </If>
          <If when={s.ready()}>
            <If when={printPage(s.area()) && s.d.visible('jobs') && s.view().connected}>
              <IntakeBar s={s} />
            </If>
            <If when={printPage(s.area()) && s.area() !== 'devices' && !s.view().connected && !s.d.owner()}>
              <Connect s={s} />
            </If>
            <If when={s.area() === 'home' && !s.d.user() && !s.view().connected}>
              <Welcome s={s} />
            </If>
            <If
              when={
                (s.area() === 'home' && !s.d.user() && s.view().connected) ||
                (printPage(s.area()) && (s.area() === 'devices' || s.view().connected || !!s.d.owner())) ||
                ['settings', 'updates', 'background'].includes(s.area())
              }
            >
              <PageScroll s={s} padding={18}>
                <If when={s.area() === 'home'}>
                  <Home s={s} />
                </If>
                <If when={s.area() === 'devices'}>
                  <If when={s.localStation()}>
                    <PrintTabs s={s} />
                  </If>
                  <Devices s={s} />
                  <If when={!s.view().connected && !s.d.owner()}>
                    <Connect s={s} compactBrand />
                  </If>
                </If>
                <If when={s.printReview()}>
                  <Jobs s={s} />
                </If>
                <If when={printPage(s.area()) && s.area() !== 'devices' && s.printSetup() && s.view().connected}>
                  <Devices s={s} />
                </If>
                <If when={printPage(s.area()) && s.d.owner() && !s.view().demo}>
                  <Each of={[s.d.siteId()]} key={id => id}>
                    {() => <StationPanel s={s} />}
                  </Each>
                </If>
                <If when={!s.printReview() && ['jobs', 'documents', 'receipts'].includes(s.area())}>
                  <If when={s.area() === 'jobs'}>
                    <PrintTabs s={s} />
                  </If>
                  <Jobs s={s} />
                </If>
                <If when={groupFor(s.area()).key === 'settings'}>
                  <Settings s={s} />
                </If>
              </PageScroll>
            </If>
            <If
              when={
                !printPage(s.area()) &&
                !['settings', 'updates', 'background'].includes(s.area()) &&
                (s.area() !== 'home' || !!s.d.user())
              }
            >
              <NativePage s={s} />
            </If>
          </If>
        </View>
      </View>
      <If when={alertMode() === 'preview'}>
        <View
          testID="alert-preview"
          class="bg-foreground"
          style={{ position: 'absolute', top: 46, right: 12, maxWidth: 380, padding: 12, borderRadius: 9, pointerEvents: 'none' }}
        >
          <Text class="text-background" style={{ fontSize: 13, lineHeight: 19, numberOfLines: 6, textOverflow: 'ellipsis' }}>{alerts()}</Text>
        </View>
      </If>
      <If when={alertMode() === 'panel'}>
        <View style={{ position: 'absolute', top: 44, left: 0, right: 0, bottom: 0 }} onPress={closeAlerts} />
        <View
          testID="alert-panel"
          class="bg-card border border-border"
          style={{ position: 'absolute', top: 46, right: 12, width: 380, padding: 14, borderRadius: 12, gap: 10 }}
        >
          <View style={row}>
            <Text class="text-foreground" style={{ ...fill, fontSize: 14, fontWeight: 600 }}>服务提醒</Text>
            <Tool id="close-alerts" label="收起提醒" press={closeAlerts} />
          </View>
          <Scroll style={{ maxHeight: 182 }}>
            <Text class="text-secondary-foreground" style={{ fontSize: 13, lineHeight: 20 }}>{alerts()}</Text>
          </Scroll>
          <View style={{ ...row, justifyContent: 'flex-end', gap: 8 }}>
            <If when={s.error() && !s.offline()}>
              <Btn id="dismiss-error" label="清除错误" press={() => { closeAlerts(); s.error.set('') }} />
            </If>
            <If when={s.offline()}>
              <Btn primary id="restart" label="重新连接" press={() => { closeAlerts(); void s.send('restart') }} />
            </If>
            <If when={!s.offline() && s.d.visible('devices')}>
              <Btn primary id="alert-devices" label="管理打印机" press={() => { closeAlerts(); s.showPrinters() }} />
            </If>
          </View>
        </View>
      </If>
      <Outputs s={s} />
      <If when={!!s.d.decision()}>
        <Confirm s={s} />
      </If>
      <If when={s.toast()}>
        <View
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 32,
            alignItems: 'center',
          }}
        >
          <View
            class="bg-foreground"
            style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 9, maxWidth: 570 }}
          >
            <Text class="text-background" style={{ fontSize: 13 }}>
              {s.toast()}
            </Text>
          </View>
        </View>
      </If>
      <If when={s.modal()}>
        <Popup s={s} />
      </If>
    </View>
  )
}
