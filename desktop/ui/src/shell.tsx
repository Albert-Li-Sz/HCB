import { StationPanel } from './station'
import { Image, computed, keymap, Text, View } from 'nsh'
import { PageScroll } from './parts'
import { TitleBar } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { CircleHelp, CloudOff, RefreshCw, Search, ChevronsUpDown } from 'nsh-icon-lucide'
import { Chip, body, Btn, cut, ease, fill, focus, hint, hover, row, Small, Tool } from './kit'
import { time, type Area, type Filter, type Store } from './model'
import { Connect, Devices, Home, IntakeBar, Jobs } from './home'
import { Settings } from './preferences'
import { mod, Popup } from './dialogs'
import { groupFor, nav, printPage } from './navigation'
import { NativePage, Welcome, Confirm } from './pages'
import { Outputs } from './output'
import { tint } from './kit'
import brand from './brand.png'

function slotKey(s: Store, id: Area) {
  const i = s.shortcuts().indexOf(id)
  return i === -1 ? '' : mod + ((i + 1) % 10)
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
              tooltip={hint(g().title, slotKey(s, g().tabs[0].id), 'right')}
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
            tooltip={hint(t().name, slotKey(s, t().id))}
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
        <Small>{s.d.busy() ? '正在处理' : '同步中'}</Small>
      </If>
      <If when={!s.d.loading() && !s.d.busy() && !!s.d.updated()}>
        <Small>{time(s.d.updated())}</Small>
      </If>
      <Tool
        id="refresh"
        icon={RefreshCw}
        label="刷新"
        press={() => {
          void s.d.refresh()
          void s.send(s.offline() ? 'restart' : 'refresh')
        }}
      />
      </View>
    </View>
  )
}
function PrintStatus(props: { s: Store }) {
  const s = props.s
  const mismatch = () => printPage(s.area()) && !!s.d.owner() && s.view().connected &&
    !s.localStation() && !s.view().revoked && !s.d.loading()
  const label = () => mismatch() ? '打印未接入本场' : s.hostPaused() ? '主机已暂停' : '打印' + s.status()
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
      onPress={() => resume() ? s.toggleIntake() : s.go('devices')}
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
  function go(next: Area) {
    if (s.modal() || s.d.decision()) return
    if (!s.d.visible(next) && s.d.station()) { s.go('workbench'); return }
    s.go(next)
  }
  const command = () => {
    if (!s.d.decision() && (!s.modal() || s.modal() === 'commands')) s.open(s.modal() ? '' : 'commands')
  }
  const refresh = () => {
    if (!s.modal()) void s.send(s.offline() ? 'restart' : 'refresh')
  }
  keymap.bind(
    {
      escape: () => {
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
        if (!s.modal() && !s.d.decision()) {
          void s.d.refresh()
          refresh()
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
            accessibilityLabel="跳转或执行操作"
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
              <Small>跳转或执行操作</Small>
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
            <If when={s.d.visible('devices')}>
              <PrintStatus s={s} />
              <Tool id="help" icon={CircleHelp} label="配对帮助" press={() => s.open('guide')} />
            </If>
          </View>
        </View>
      </TitleBar>
      <View style={{ flex: 1, flexDirection: 'row', paddingBottom: 10, paddingRight: 10 }}>
        <Rail s={s} />
        <View class="bg-card border border-border" style={{ ...fill, borderRadius: 12, overflow: 'hidden' }}>
          <Tabs s={s} />
          <If when={s.error() || s.view().notice || s.offline()}>
            <View
              class="bg-muted border-b border-border"
              style={{ ...row, paddingHorizontal: 18, paddingVertical: 10 }}
            >
              <Icon icon={CloudOff} class="text-destructive" size={16} />
              <Text class="text-destructive" style={{ ...fill, fontSize: 13 }}>
                {s.error() || (s.offline() ? '与本机服务的连接已中断，请检查后台。' : s.view().notice)}
              </Text>
              <If when={s.offline()}>
                <Btn id="restart" label="重新连接" press={() => void s.send('restart')} />
              </If>
              <If when={s.error() && !s.offline()}>
                <Tool label="关闭提示" press={() => s.error.set('')} />
              </If>
            </View>
          </If>
          <If when={!s.ready()}>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
              <Small>正在连接本机服务…</Small>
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
                <If when={printPage(s.area()) && s.d.owner() && !s.view().demo}>
                  <StationPanel s={s} />
                </If>
                <If when={['jobs', 'documents', 'receipts'].includes(s.area())}>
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
