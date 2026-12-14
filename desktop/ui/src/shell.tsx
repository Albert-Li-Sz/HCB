import { Image, keymap, Scroll, Text, View } from 'nsh'
import { TitleBar } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { CircleHelp, CloudOff, RefreshCw, Search } from 'nsh-icon-lucide'
import { Chip, body, Btn, cut, fill, focus, hover, row, Small, Tool } from './kit'
import { time, type Area, type Filter, type Store } from './model'
import { Connect, Devices, Home, Jobs } from './home'
import { Settings } from './preferences'
import { mod, nav, Popup } from './dialogs'
import brand from './brand.png'

function Rail(props: { s: Store }) {
  const s = props.s
  return (
    <View style={{ width: 68, paddingVertical: 4, alignItems: 'center', gap: 7 }}>
      <Each of={nav} key={(item) => item.key}>
        {(item) => (
          <View style={{ gap: 3, marginTop: item().key === 'settings' ? 'auto' : 0 }}>
            <View
              testID={'nav-' + item().key}
              role="button"
              accessibilityLabel={item().title}
              onPress={() => s.go(item().key)}
              class={s.area() === item().key ? 'bg-accent' + focus : hover}
              style={{
                height: 55,
                width: 52,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                borderRadius: 9,
              }}
            >
              <Icon
                icon={item().icon}
                size={20}
                strokeWidth={1.8}
                class={s.area() === item().key ? 'text-foreground' : 'text-secondary-foreground'}
              />
              <Text
                class={s.area() === item().key ? 'text-foreground' : 'text-secondary-foreground'}
                style={{ fontSize: 11, fontWeight: s.area() === item().key ? 600 : 400 }}
              >
                {item().title}
              </Text>
              <If
                when={
                  (item().key === 'jobs' && s.wanted().length > 0) ||
                  (item().key === 'settings' && s.stage() === 'found')
                }
              >
                <View
                  class="bg-primary"
                  style={{ position: 'absolute', right: 7, top: 7, width: 7, height: 7, borderRadius: 4 }}
                />
              </If>
            </View>
          </View>
        )}
      </Each>
    </View>
  )
}
const tabs: Record<Area, [Filter, string][]> = {
  home: [['all', '工作台']],
  settings: [['all', '设置']],
  devices: [
    ['all', '全部设备'],
    ['document', '文档'],
    ['receipt', '气球小票'],
  ],
  jobs: [
    ['all', '全部任务'],
    ['document', '文档'],
    ['receipt', '气球小票'],
    ['pending', '待处理'],
  ],
}
function Tabs(props: { s: Store }) {
  const s = props.s
  return (
    <View class="border-b border-border" style={{ ...row, height: 43, paddingLeft: 20, paddingRight: 10, gap: 20 }}>
      <Each of={tabs[s.area()]} key={(t) => t[0]}>
        {(item) => (
          <View
            role="button"
            testID={'tab-' + item()[0]}
            onPress={() => s.filter.set(item()[0])}
            style={{ height: 43, justifyContent: 'center', paddingHorizontal: 2, paddingTop: 2 }}
          >
            <Text
              class={s.filter() === item()[0] ? 'text-primary' : 'text-secondary-foreground hover:text-foreground'}
              style={body}
            >
              {item()[1]}
            </Text>
            <If when={s.filter() === item()[0]}>
              <View
                class="bg-primary"
                style={{ position: 'absolute', bottom: 0, right: 0, left: 0, height: 2, borderRadius: 1 }}
              />
            </If>
          </View>
        )}
      </Each>
      <View style={fill} />
      <If when={s.view().connected}>
        <Small>{s.busy() ? '正在处理…' : '上次同步  ' + time(s.view().lastBeat)}</Small>
      </If>
      <If when={!s.view().connected}>
        <Small>{'v' + s.version}</Small>
      </If>
      <Tool
        id="refresh"
        icon={RefreshCw}
        label="刷新"
        press={() => void s.send(s.offline() ? 'restart' : 'refresh')}
      />
    </View>
  )
}

export function Shell(props: { s: Store }) {
  const s = props.s
  function go(next: Area) {
    if (!s.modal()) s.go(next)
  }
  const command = () => {
    if (!s.modal() || s.modal() === 'commands') s.open(s.modal() ? '' : 'commands')
  }
  const refresh = () => {
    if (!s.modal()) void s.send(s.offline() ? 'restart' : 'refresh')
  }
  keymap.bind(
    {
      escape: () => {
        if (s.modal()) s.open('')
      },
      'mod+k': command,
      'mod+1': () => go('home'),
      'mod+2': () => go('devices'),
      'mod+3': () => go('jobs'),
      'mod+4': () => go('settings'),
      'mod+r': refresh,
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
              HCB Desktop
            </Text>
          </View>
          <View
            testID="commands"
            role="button"
            accessibilityLabel="跳转或执行操作"
            onPress={command}
            class={'bg-card border border-border ' + hover}
            style={{ ...row, height: 30, width: '42%', maxWidth: 438, borderRadius: 8, paddingHorizontal: 10 }}
          >
            <Icon icon={Search} class="text-muted-foreground" size={14} />
            <View style={fill}>
              <Small>跳转或执行操作</Small>
            </View>
            <Small>{mod + 'K'}</Small>
          </View>
          <View style={{ ...fill, ...row, justifyContent: 'flex-end', gap: 12 }}>
            <Chip
              label={s.status()}
              ok={s.view().online && s.view().enabled && !s.view().paused && !s.offline() && !!s.available().length}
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
          <If when={s.ready() && s.area() !== 'settings' && !s.view().connected}>
            <Connect s={s} />
          </If>
          <If when={s.ready() && (s.area() === 'settings' || s.view().connected)}>
            <Scroll style={{ flex: 1 }} contentStyle={{ padding: 24 }}>
              <If when={s.area() === 'home'}>
                <Home s={s} />
              </If>
              <If when={s.area() === 'devices'}>
                <Devices s={s} />
              </If>
              <If when={s.area() === 'jobs'}>
                <Jobs s={s} />
              </If>
              <If when={s.area() === 'settings'}>
                <Settings s={s} />
              </If>
            </Scroll>
          </If>
        </View>
      </View>
      <If when={s.toast()}>
        <View
          style={{ pointerEvents: 'none', position: 'absolute', left: 0, right: 0, bottom: 32, alignItems: 'center' }}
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
