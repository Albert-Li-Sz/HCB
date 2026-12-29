import { copyText } from './clipboard'
import { currentWindow } from 'nsh/desktop'
import { linux } from './linux'
import { computed, openUrl, Scroll, keymap, platform, reduceMotion, signal, Text, View } from 'nsh'
import { Dialog, Input } from 'nsh/base'
import { Icon } from 'nsh-icon'
import {
  CircleHelp,
  Copy,
  Download,
  History,
  Pause,
  Play,
  Printer,
  RefreshCw,
  Search,
  Unplug,
} from 'nsh-icon-lucide'
import { labels, time, type Store } from './model'
import { Btn, body, cut, ease, fill, H2, hover, row, Small, tint, Tool } from './kit'

import { groupFor, nav, pageNames, taskSections, taskTerms } from './navigation'
export const mod = platform.os === 'macos' ? '⌘' : 'Ctrl + '
function Palette(props: { s: Store }) {
  const s = props.s
  const find = signal(''),
    index = signal(0)
  const list = computed(() => {
    const query = find().trim().toLowerCase()
    const terms = query.split(/\s+/)
    const actions: { title: string; icon: string; run: () => void; key: string; rank: number }[] = []
    function add(title: string, icon: string, run: () => void, key = '', keywords = '') {
      const label = title.toLowerCase()
      const words = keywords.toLowerCase()
      if (query && !terms.every(term => label.includes(term) || words.includes(term))) return
      const rank = !query || label === query ? 0 : words.split(' ').includes(query) ? 1 : label.includes(query) ? 2 : 3
      actions.push({ title, icon, run, key, rank })
    }
    const shortcut = (id: string) => {
      const i = s.shortcuts().findIndex((k) => k === id)
      return i >= 0 ? mod + ((i + 1) % 10) : ''
    }
    if (s.d.visible('home')) add('首页', nav[0].icon, () => s.go('home'), shortcut('home'))
    if (s.d.visible('devices')) add('打印机', Printer, () => s.showPrinters(), shortcut('devices'))
    if (s.d.visible('jobs')) add('全部打印任务', History, () => s.go('jobs'), shortcut('jobs'))
    add('设置', nav[9].icon, () => s.go('settings'), shortcut('settings'))
    if (s.d.visible('devices'))
      add(
        '刷新设备状态',
        RefreshCw,
        () => void s.send(s.offline() ? 'restart' : 'refresh'),
        mod + (platform.os === 'macos' ? '⇧R' : 'Shift + R'),
      )
    add('检查更新', Download, () => {
      s.go('updates')
      void s.check()
    })
    if (s.d.visible('devices') && !s.view().connected) {
      add('如何接入打印工作站', CircleHelp, () => s.open('guide'))
      add('进入演练', Play, () => void s.send('demo'))
    } else if (s.d.visible('jobs')) {
      add(s.printReview() ? '查看全部任务' : '查看待处理任务', History, s.showPending)
      if (!s.view().paused) add('暂停接单', Pause, s.toggleIntake)
      else add('开始接单', Play, () => {
        if (s.intakeBlock()) s.showPrinters()
        else s.toggleIntake()
      })
      if (s.view().demo) add('退出演练', Unplug, () => s.ask('disconnect'))
    }
    for (const group of nav)
      for (const tab of group.tabs)
        if (s.d.visible(tab.id))
          add(group.title + '  /  ' + tab.name, group.icon, () => s.go(tab.id), shortcut(tab.id), taskTerms[tab.id])
    if (query && s.d.owner()) {
      for (const [page, section, title, keywords] of taskSections) {
        if (!s.d.visible(page)) continue
        add(pageNames[page] + '  /  ' + title, groupFor(page).icon, () => s.go(page, 'all', section), '', keywords)
      }
    }
    return actions.sort((a, b) => a.rank - b.rank)
  })
  const move = (delta: number) => {
    const n = list().length
    if (n) index.set((index() + delta + n) % n)
  }
  function choose(at: number) {
    const item = list()[at]
    if (item) {
      s.open('')
      item.run()
    }
  }
  keymap.bind({
    up: () => move(-1),
    down: () => move(1),
    pageup: () => index.set(Math.max(0, index() - 9)),
    pagedown: () => index.set(Math.max(0, Math.min(list().length - 1, index() + 9))),
  }, { when: 'always' })
  return (
    <View style={{ gap: 7 }}>
      <View
        class="border-b border-border"
        style={{ ...row, height: 46, paddingHorizontal: 10, marginBottom: 3 }}
      >
        <Icon icon={Search} size={17} class="text-muted-foreground" />
        <Input
          testID="search"
          accessibilityLabel="搜索页面或操作"
          autoFocus
          placeholder="搜索页面或操作，如打印队列、延时"
          style={{ ...fill, fontSize: 15, height: 40 }}
          class="text-foreground"
          value={find()}
          onChange={(e) => {
            find.set(e.value)
            index.set(0)
          }}
          onSubmit={() => choose(index())}
        />
        <Tool id="close" label="关闭" press={() => s.open('')} />
      </View>
      <Each of={list().slice(Math.max(0, index() - 8), Math.max(9, index() + 1))} key={(a) => a.title}>
        {(item, i) => (
          <View
            role="button"
            testID={'cmd-' + item().title}
            accessibilityLabel={item().title}
            accessibilityState={{ selected: i() === Math.min(index(), 8) }}
            onPress={() => choose(i() + Math.max(0, index() - 8))}
            class={hover}
            style={{
              ...row,
              ...ease,
              paddingHorizontal: 12,
              height: 35,
              borderRadius: 6,
              backgroundColor: i() === Math.min(index(), 8) ? tint() : undefined,
            }}
          >
            <Icon
              icon={item().icon}
              class={i() === Math.min(index(), 8) ? 'text-primary' : 'text-secondary-foreground'}
              size={16}
            />
            <Text class="text-foreground" style={{ ...body, ...fill }}>
              {item().title}
            </Text>
            <Small>{item().key}</Small>
          </View>
        )}
      </Each>
      <If when={!list().length}>
        <View style={{ padding: 24 }}>
          <Small>{s.d.station() ? '当前岗位没有匹配项，切换岗位可查看更多页面' : '没有匹配项，试试更短的词，如打印或答疑'}</Small>
        </View>
      </If>
      <View class="border-t border-border" style={{ ...row, padding: 9 }}>
        <Small>↑ ↓ 选择　 PgUp / PgDn 翻页　 ↵ 执行　 Esc 关闭</Small>
        <View style={fill} />
        <If when={!!list().length}>
          <Text testID="command-position" accessibilityLiveRegion="polite" class="text-secondary-foreground"
            style={{ fontSize: 12 }}>{(index() + 1) + ' / ' + list().length}</Text>
        </If>
      </View>
    </View>
  )
}

function Details(props: { s: Store }) {
  const s = props.s
  const job = computed(() => s.view().jobs.find((j) => j.id === s.target()))
  const copy = async () => {
    const target = s.target()
    if (await copyText(target, s.say, '已复制任务编号') && s.target() === target) s.open('')
  }
  return (
    <View style={{ gap: 12 }}>
      <If when={!job()}>
        <Small>该任务已超出最近记录范围。</Small>
      </If>
      <If when={job()}>
        <Text class="text-foreground" style={{ ...body, ...cut }}>
          {job()!.title}
        </Text>
        <Small>
          {time(job()!.at, true) +
            '   ·   ' +
            job()!.printer +
            '   ·   ' +
            (s.view().demo ? '演练完成' : labels[job()!.state])}
        </Small>
        <Text class="text-secondary-foreground" style={{ fontSize: 13, lineHeight: 21 }}>
          {job()!.detail || '暂无详细信息'}
        </Text>
        <If when={job()!.state === 'review'}>
          <Text class="text-primary" style={body}>
            请先核对纸张和系统队列，再在打印页确认出纸状态，避免重复打印。
          </Text>
        </If>
        <View style={row}>
          <View style={fill}>
            <Small>{s.target()}</Small>
          </View>
          <Btn icon={Copy} label="复制编号" press={copy} />
        </View>
      </If>
    </View>
  )
}
function Explain(props: { s: Store }) {
  const s = props.s
  const window = currentWindow()
  const title = () =>
    ({
      background: '隐藏窗口',
      guide: '连接工作站',
      details: '任务详情',
      disconnect: '解除本机连接',
      sample: '确认试打',
      resume: '开始接单',
      stop: '停止后台并退出',
      install: linux ? '打开系统安装器' : '安装并重启',
      update: '',
      commands: '',
      '': '',
    })[s.modal()]
  const hint = () => {
    switch (s.modal()) {
      case 'background':
        return '隐藏窗口会保留当前登录和打印服务。需要返回时，从应用菜单重新打开 HCB Desktop。'
      case 'guide':
        return '1. 连接 Hydro，选择本场比赛。\n2. 在「文档打印」接入本机，展开「设备与座区」并试打。\n3. 核对设备后，在打印页面顶部点击「开始接单」。'
      case 'sample': {
        const printer = s.view().devices.find(p => p.name === s.target())
        const paper = printer?.receipt ? '测试小票 · ' + printer.width + ' mm · ' + printer.mode.toUpperCase() : '文档测试页'
        return [
          [s.d.contest()?.title, s.view().name, s.target()].filter(Boolean).join(' · '),
          paper + '，确认后会实际出纸。请核对设备、纸张和打印方向。',
          s.sampleResult()?.printer === s.target() && s.sampleResult()?.state === 'review'
            ? '上次试打结果未确认。请检查系统队列，确认仍需另一份后再试打。' : '',
          !s.view().checkedSample ? '旧版打印服务仅按名称试打，请确认设备设置没有变化。' : '',
        ].filter(Boolean).join('\n')
      }
      case 'resume':
        return [
          s.intakeBlock() || '确认后会自动领取符合条件的任务并实际打印，包括当前排队的任务。',
          [s.view().host, s.d.contest()?.title, s.view().name].filter(Boolean).join(' · '),
          s.view().prefixes.includes('*') ? '所有座位' : s.view().prefixes.join('、') || '未划分座区',
          s.available().map(p => p.name + (p.receipt ? '（小票）' : '（文档）')).join('、'),
        ].join('\n')
      case 'stop':
        return '本机将停止领取任务并退出程序。重新打开工作台即可启动服务，已保存的配对和打印记录会保留。'
      case 'disconnect':
        return '将暂停接单并清除本机保存的凭据。再次使用时请重新接入工作站。请先完成任务核对。'
      case 'install':
        if (linux) return '确认后停止本机后台并请求系统授权。系统会再次验证安装包，完成后请从应用菜单启动 HCB Desktop。'
        return (
          '即将停止本机服务，安装 v' + s.update()?.version + ' 并重启。更新后请检查工作站状态，再恢复接单。'
        )
      default:
        return ''
    }
  }
  function confirm() {
    const action = s.modal(),
      arg = s.target()
    s.open('')
    if (action === 'background') window.hide()
    else if (action === 'install') void s.install()
    else if (action === 'sample') void s.confirmSample(arg)
    else if (action === 'stop' || action === 'disconnect' || action === 'resume')
      void s.send(action, arg)
  }
  return (
    <View style={{ gap: 16, padding: 10 }}>
      <View style={row}>
        <View style={fill}>
          <H2>{title()}</H2>
        </View>
        <Tool id="close" label="关闭" press={() => s.open('')} />
      </View>
      <If when={s.modal() === 'details'}>
        <Details s={s} />
      </If>
      <If when={s.modal() !== 'details'}>
        <Scroll style={{ maxHeight: 280 }}>
          <Text class="text-secondary-foreground" style={{ fontSize: 14, lineHeight: 24 }}>
            {hint()}
          </Text>
        </Scroll>
        <View style={{ ...row, justifyContent: 'flex-end' }}>
          <If when={s.modal() === 'background'}>
            <Btn label="停止后台并退出" id="linux-stop" danger press={() => s.ask('stop')} />
          </If>
          <If when={s.modal() !== 'guide'}>
            <Btn label="取消" id="cancel" press={() => s.open('')} />
          </If>
          <Btn label={s.modal() === 'guide' ? '知道了' : title()} id="confirm" primary
            disabled={s.modal() === 'resume' && (s.toggleBlocked() || !s.view().paused)} press={confirm} />
        </View>
      </If>
    </View>
  )
}

export function Popup(props: { s: Store }) {
  const s = props.s
  return (
    <Dialog
      open
      animation={reduceMotion() ? 'none' : 'fade'}
      backdropStyle={{ backgroundColor: '#00000050' }}
      class="bg-card border border-border"
      style={{ width: 500, alignSelf: 'center', marginVertical: 'auto', padding: 12, borderRadius: 14 }}
      onOpenChange={(e) => {
        if (!e.open) s.open('')
      }}
    >
      <If when={s.modal() === 'commands'}>
        <Palette s={s} />
      </If>
      <If when={s.modal() === 'update'}>
        <View style={{ padding: 12, gap: 16 }}>
          <H2>{'发现新版本  V' + (s.update()?.version || '')}</H2>
          <Small>
            {'当前 V' + s.version + '   ·   ' + (s.channel() === 'preview' ? '预览版' : '稳定版')}
          </Small>
          <Scroll style={{ maxHeight: 220 }}>
            <Text class="text-foreground" style={{ fontSize: 14, lineHeight: 22 }}>
              {s.update()?.notes || '请到 GitHub 发布页查看版本说明。'}
            </Text>
          </Scroll>
          <Small>
            {s.update()?.canInstall
              ? '下载完成后，由你决定何时安装和重启。'
              : '请从发布页下载适用于本机的安装包。'}
          </Small>
          <View style={{ ...row, gap: 8 }}>
            <Btn id="update-skip" label="跳过此版本" press={() => void s.skipVersion()} />
            <View style={fill} />
            <Btn id="update-later" label="稍后提醒" press={() => s.open('')} />
            <Btn
              id="update-download"
              primary
              label={s.update()?.canInstall ? '下载更新' : '打开发行页'}
              press={() => {
                s.go('updates')
                if (s.update()?.canInstall) void s.download()
                else
                  void openUrl('https://github.com/Albert-Li-Sz/HCB/releases').catch(() =>
                    s.say('无法打开发行页'),
                  )
              }}
            />
          </View>
        </View>
      </If>
      <If when={s.modal() !== 'commands' && s.modal() !== 'update'}>
        <Explain s={s} />
      </If>
    </Dialog>
  )
}
