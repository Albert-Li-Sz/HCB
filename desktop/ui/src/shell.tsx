import { Image, computed, keymap, Scroll, Text, View } from 'nsh'
import { TitleBar } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { CircleHelp, CloudOff, RefreshCw, Search } from 'nsh-icon-lucide'
import { Chip, body, Btn, cut, fill, focus, hover, row, Small, Tool } from './kit'
import { time, type Area, type Filter, type Store } from './model'
import { Connect, Devices, Home, Jobs } from './home'
import { Settings } from './preferences'
import { mod, Popup } from './dialogs'
import { groupFor, nav, printPage } from './navigation'
import { NativePage, Welcome, Confirm } from './pages'
import { Outputs } from './output'
import { tint } from './kit'
import brand from './brand.png'

function Rail(props: { s: Store }) {
  const s = props.s
  const group = computed(() => groupFor(s.area()))
  return (
    <View style={{ width: 152, paddingHorizontal: 10, gap: 3, paddingTop: 4 }}>
      <Each of={nav} key={(g) => g.key}>
        {(g) => (
          <View style={{ marginTop: g().key === 'settings' ? 'auto' : 0 }}>
            <View
              testID={'nav-' + g().key}
              role="button"
              accessibilityLabel={g().title}
              onPress={() => s.go(g().tabs[0].id)}
              style={{
                ...row,
                gap: 10,
                paddingHorizontal: 12,
                height: 41,
                borderRadius: 9,
                backgroundColor: group().key === g().key ? tint() : undefined,
              }}
              class={group().key === g().key ? focus : hover}
            >
              <Icon
                icon={g().icon}
                size={17}
                class={group().key === g().key ? 'text-primary' : 'text-secondary-foreground'}
              />
              <Text
                class={group().key === g().key ? 'text-primary' : 'text-secondary-foreground'}
                style={{ ...body, fontWeight: group().key === g().key ? 600 : 500 }}
              >
                {g().title}
              </Text>
              <If
                when={
                  (g().key === 'onsite' && s.wanted().length > 0) ||
                  (g().key === 'settings' && s.stage() === 'found')
                }
              >
                <View class="bg-primary" style={{ height: 6, width: 6, borderRadius: 3 }} />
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
  const tabs = computed(() => groupFor(s.area()).tabs)
  return (
    <View class="border-b border-border" style={{ ...row, paddingHorizontal: 15, height: 45, gap: 15 }}>
      <Each of={tabs()} key={(t) => t.id}>
        {(t) => (
          <View
            role="button"
            testID={'page-' + t().id}
            style={{ height: 44, justifyContent: 'center' }}
            onPress={() => s.go(t().id)}
          >
            <Text
              class={s.area() === t().id ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}
              style={body}
            >
              {t().name}
            </Text>
            <If when={s.area() === t().id}>
              <View
                class="bg-primary"
                style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 2 }}
              />
            </If>
          </View>
        )}
      </Each>
      <View style={fill} />
      <If when={groupFor(s.area()).key === 'onsite'}>
        <Btn id="nav-jobs" label="全部任务" ghost press={() => s.go('jobs')} />
      </If>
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
  )
}
function PrintTabs(props: { s: Store }) {
  const s = props.s
  return (
    <View style={{ ...row, marginBottom: 12 }}>
      <Each of={filters} key={(f) => f[0]}>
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
    if (!s.modal() && !s.d.decision()) s.go(next)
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
            style={{ ...row, height: 30, width: '33%', maxWidth: 438, borderRadius: 8, paddingHorizontal: 10 }}
          >
            <Icon icon={Search} class="text-muted-foreground" size={14} />
            <View style={fill}>
              <Small>跳转或执行操作</Small>
            </View>
            <Small>{mod + 'K'}</Small>
          </View>
          <View style={{ ...fill, ...row, justifyContent: 'flex-end', gap: 12 }}>
            <Btn
              ghost
              id="pick"
              label={s.d.user() ? '切换比赛' : '连接 Hydro'}
              press={() => s.go(s.d.user() ? 'events' : 'services')}
            />
            <Chip
              label={'打印' + s.status()}
              ok={
                s.view().online && s.view().enabled && !s.view().paused && !s.offline() && !!s.available().length
              }
              amber={s.offline()}
            />
            <Tool id="help" icon={CircleHelp} label="配对帮助" press={() => s.open('guide')} />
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
            <If when={printPage(s.area()) && !s.view().connected}>
              <Connect s={s} />
            </If>
            <If when={s.area() === 'home' && !s.d.user() && !s.view().connected}>
              <Welcome s={s} />
            </If>
            <If
              when={
                (s.area() === 'home' && !s.d.user() && s.view().connected) ||
                (printPage(s.area()) && s.view().connected) ||
                ['settings', 'updates', 'background'].includes(s.area())
              }
            >
              <Scroll style={{ flex: 1 }} contentStyle={{ padding: 18 }}>
                <If when={s.area() === 'home'}>
                  <Home s={s} />
                </If>
                <If when={s.area() === 'devices'}>
                  <PrintTabs s={s} />
                  <Devices s={s} />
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
              </Scroll>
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
