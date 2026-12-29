import { openUrl, reduceMotion, Scroll, Text, View, type JSX } from 'nsh'
import { Icon } from 'nsh-icon'
import { ArrowUpRight, Download, Laptop, Moon, Power, RefreshCw, Sun, Unplug } from 'nsh-icon-lucide'
import { linux } from './linux'
import { blockUpdate, type Store, type Theme } from './model'
import { Toggle } from './home'
import { blue, body, Btn, ease, fill, H2, hover, Panel, row, Small } from './kit'

function Line(p: { title: string; hint: string; children: JSX.Element }) {
  return (
    <View class="border-t border-border" style={{ ...row, gap: 16, paddingHorizontal: 18, paddingVertical: 14 }}>
      <View style={{ ...fill, gap: 4 }}>
        <Text class="text-foreground" style={body}>
          {p.title}
        </Text>
        <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
          {p.hint}
        </Text>
      </View>
      {p.children}
    </View>
  )
}
export function Switch(p: { id: string; value: boolean; name: string; press: () => void }) {
  return (
    <View
      role="switch"
      testID={p.id}
      accessibilityLabel={p.name}
      accessibilityState={{ checked: p.value }}
      onPress={p.press}
      class={
        (p.value ? 'bg-primary' : 'bg-accent') +
        ' focus-visible:ring-2 focus-visible:ring-primary hover:opacity-90'
      }
      style={{
        ...ease,
        cursor: 'pointer',
        height: 23,
        width: 41,
        borderRadius: 14,
        padding: 3,
        alignItems: 'flex-start',
      }}
    >
      <View class="bg-card" style={{ height: 17, width: 17, borderRadius: 9,
        transform: p.value ? 'translateX(18px)' : 'translateX(0px)', transitionProperty: 'transform',
        transitionDuration: reduceMotion() ? 0 : 150, transitionTimingFunction: 'ease-out' }} />
    </View>
  )
}

const schemes: { key: Theme; label: string; icon: string }[] = [
  { key: 'system', label: '系统', icon: Laptop },
  { key: 'light', label: '浅色', icon: Sun },
  { key: 'dark', label: '深色', icon: Moon },
]
function Updates(props: { s: Store }) {
  const s = props.s
  const stage = s.stage
  const action = () => {
    if (stage() === 'found') {
      if (s.update()?.canInstall) void s.download()
      else void openUrl('https://github.com/Albert-Li-Sz/HCB/releases').catch(() => s.say('无法打开发布页'))
    } else if (stage() === 'downloaded' && s.portable()) void s.install()
    else if (stage() === 'downloaded') s.open('install')
    else void s.check()
  }
  const label = () => {
    switch (stage()) {
      case 'found':
        return s.update()?.canInstall ? '下载更新' : '打开发布页'
      case 'checking':
        return '正在检查…'
      case 'loading':
        return s.progress() ? '已下载 ' + s.progress() + '%' : '正在下载…'
      case 'installing':
        if (s.portable()) return '正在打开目录…'
        return linux ? '正在打开安装器…' : '正在重启…'
      case 'downloaded':
        if (s.portable()) return '打开下载目录'
        return linux ? '打开系统安装器' : '安装并重启'
      case 'failed':
        return '重新检查'
      default:
        return '检查更新'
    }
  }
  const hint = () => {
    if (stage() === 'loading') return s.transfer()
    if (stage() === 'current') return '当前已是最新版本'
    if (stage() === 'failed') return s.updateMessage()
    if (stage() === 'downloaded' && s.portable())
      return s.update()?.format === 'AppImage'
        ? '已验证 AppImage。结束本机任务并完全退出后，用新文件替换原文件。'
        : '已验证压缩包。解压到新目录，结束本机任务并完全退出后，启动新版 hcb-desktop。'
    if (stage() === 'downloaded') return blockUpdate(s.view()) || '已校验更新包，可以安装。'
    if (s.update())
      return (
        '发现新版本 ' +
        s.update()!.version +
        (s.update()!.canInstall ? '' : '。当前安装位置不支持自动更新，请手动安装。')
      )
    return '检查 GitHub 发布的版本，确认后下载并安装'
  }
  return (
    <Panel>
      <View style={{ padding: 18, ...row }}>
        <View style={{ ...fill, gap: 5 }}>
          <H2>{'HCB Desktop   v' + s.version}</H2>
          <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
            {hint()}
          </Text>
        </View>
        <Btn
          id="check"
          label={label()}
          icon={stage() === 'found' ? (s.update()?.canInstall ? Download : ArrowUpRight) : RefreshCw}
          primary={stage() === 'found' || stage() === 'downloaded'}
          disabled={
            ['checking', 'loading', 'installing'].includes(stage()) ||
            (stage() === 'downloaded' && !s.portable() && (!!blockUpdate(s.view()) || s.offline() || !!s.busy()))
          }
          press={action}
        />
      </View>
      <If when={stage() === 'downloaded' && !s.portable() && s.d.allowed('jobs') && !!blockUpdate(s.view())}>
        <View style={{ ...row, paddingHorizontal: 18, paddingBottom: 12 }}>
          <If when={s.view().connected && !s.view().paused}>
            <Toggle s={s} />
          </If>
          <If when={s.wanted().length > 0}>
            <Btn id="update-pending" label="查看待处理任务" press={() => s.go('jobs', 'pending')} />
          </If>
        </View>
      </If>
      <If when={stage() === 'loading'}>
        <View class="bg-muted" role="progressbar" accessibilityLabel="下载更新"
          accessibilityValue={{ min: 0, max: 100, now: s.progress(), text: label() }} style={{ height: 3 }}>
          <View style={{ clipPath: 'inset(0 ' + (100 - s.progress()) + '% 0 0)', height: 3, backgroundColor: blue(),
            transitionProperty: 'clip-path', transitionDuration: reduceMotion() ? 0 : 140, transitionTimingFunction: 'linear' }} />
        </View>
      </If>
      <If when={s.update()?.notes && stage() !== 'failed'}>
        <Scroll style={{ maxHeight: 138 }} contentStyle={{ paddingHorizontal: 18, paddingBottom: 14 }}>
          <Text class="text-secondary-foreground" style={{ fontSize: 13, lineHeight: 20 }}>
            {(s.update()?.notes || '').replace(/^#{1,6} +/gm, '').replace(/^[-*] +/gm, '• ')}
          </Text>
        </Scroll>
      </If>
      <Line title="接收预览版" hint={s.channel() === 'preview' ? '预览版可能不稳定。切回稳定版后会等待更高版本，不会降级。' : '当前为稳定版。切换将清除待安装的更新并重新检查。'}>
        <Switch id="preview" name="接收预览版" value={s.channel() === 'preview'} press={() => void s.changeChannel()} />
      </Line>
      <Line title="自动检查更新" hint="打开工作台时检查，每 12 小时最多一次。下载与安装仍需确认。">
        <Switch id="auto" name="自动检查更新" value={s.autoCheck()} press={() => s.setChecks(!s.autoCheck())} />
      </Line>
    </Panel>
  )
}
export function Settings(props: { s: Store }) {
  const s = props.s
  return (
    <View style={{ gap: 16 }}>
      <If when={s.area() === 'settings' || s.area() === 'background'}>
        <H2>{s.area() === 'settings' ? '外观' : '启动与后台'}</H2>
        <Panel>
          <If when={s.area() === 'settings'}>
            <View style={{ ...row, paddingHorizontal: 18, paddingVertical: 14 }}>
              <View style={fill}>
                <Text class="text-foreground" style={body}>
                  外观
                </Text>
              </View>
              <View style={{ ...row, padding: 3, borderRadius: 8, gap: 2 }} class="bg-muted">
                <Each of={schemes} key={(item) => item.key}>
                  {(item) => (
                    <View
                      class={s.theme() === item().key ? 'bg-card' : 'hover:bg-accent'}
                      testID={'theme-' + item().key}
                      accessibilityState={{ selected: s.theme() === item().key }}
                      role="button"
                      onPress={() => s.changeTheme(item().key)}
                      style={{ ...row, borderRadius: 6, height: 29, paddingHorizontal: 11, gap: 5 }}
                    >
                      <Icon
                        icon={item().icon}
                        size={14}
                        class={s.theme() === item().key ? 'text-primary' : 'text-muted-foreground'}
                      />
                      <Text
                        style={body}
                        class={s.theme() === item().key ? 'text-primary' : 'text-secondary-foreground'}
                      >
                        {item().label}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>
          <If when={s.area() === 'background'}>
            <Line title="后台值守" hint="隐藏窗口会保留当前接单状态。重新打开 HCB Desktop 即可返回。">
              <Btn id={linux ? 'linux-close' : 'hide-window'} label="隐藏窗口" press={() => s.open('background')} />
            </Line>
            <Line title="登录时启动" hint="登录系统后打开 HCB，保留上次的接单状态。">
              <If when={s.startup() !== null}>
                <Switch id="login" name="登录时启动" value={!!s.startup()} press={() => void s.toggleLogin()} />
              </If>
              <If when={s.startup() === null}>
                <Small>系统暂不可用</Small>
              </If>
            </Line>
          </If>
        </Panel>
      </If>
      <If when={s.area() === 'updates' || s.area() === 'settings'}>
        <H2>版本与更新</H2>
        <Updates s={s} />
      </If>
      <If when={s.area() !== 'updates'}>
        <H2>连接与服务</H2>
        <Panel>
          <View style={{ ...row, padding: 18 }}>
            <View style={{ ...fill, gap: 5 }}>
              <Text class="text-foreground" style={body}>
                {s.view().name || '工作站'}
              </Text>
              <Small>{s.view().host || '尚未配对'}</Small>
            </View>
            <If when={s.view().connected}>
              <Btn
                id="disconnect"
                icon={Unplug}
                label={s.view().demo ? '退出演练' : '解除本机连接'}
                press={() => s.ask('disconnect')}
              />
            </If>
            <If when={!s.view().connected && s.d.allowed('devices')}>
              <Btn id="connect" label="前往配对" press={() => s.go('devices')} />
            </If>
          </View>
          <Line title={s.view().worker || '打印服务'} hint="关闭窗口后，打印服务继续运行。停止后将不再接单。">
            <Btn id="stop" danger icon={Power} label="停止后台并退出" press={() => s.ask('stop')} />
          </Line>
        </Panel>
      </If>
    </View>
  )
}
