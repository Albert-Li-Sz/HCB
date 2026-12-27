import { CoveragePanel } from './coverage'
import { EnableService } from './service-access'
import { copyText } from './clipboard'
import { WallEditor, WallRemote, wallRequest, wallHint, layouts } from './screen-wall'
import { cleanup, computed, effect, Storage, Scroll, signal, Text, View, WebView } from 'nsh'
import { Dialog } from 'nsh/base'
import { configurable, Highlights, Materials, TeamMixer, WidgetSettings } from './director'
import { guard, layoutKey, screenNumber } from './display'
import { linux } from './linux'
import { displays, Window } from 'nsh/desktop'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pager, Pick, Stats, Table, type Props } from './parts'
import { feedPage, matchingFeeds } from './feeds'
import { clock, outputURL, payload, rows, type Desk, type RecordData } from './workspace'

function end(d: Desk, id: string) {
  d.projection.set(d.projection().filter((x) => x.display !== id))
}
function picture(d: Desk, src: string) {
  return outputURL(d.base(), d.owner(), src)
}
function OriginFrame(p: { url: string; fail: () => void }) {
  return (
    <WebView incognito allowOrigin={p.url.split('/d/')[0]} src={p.url} style={{ flex: 1 }} onError={p.fail} />
  )
}
function Identify(p: { display: string; confirm: () => void }) {
  return (
    <View style={{ flex: 1, backgroundColor: '#102335', alignItems: 'center', justifyContent: 'center', gap: 22 }}>
      <Text style={{ color: '#80CFF7', fontSize: 26 }}>HCB Desktop</Text>
      <Text style={{ color: '#FFFFFF', fontSize: 128, fontWeight: 700 }}>{String(screenNumber(p.display))}</Text>
      <Text style={{ color: '#DAE6F2', fontSize: 22 }}>请核对显示器编号 · Esc 取消</Text>
      <Btn primary label="确认在此屏显示" press={p.confirm} />
    </View>
  )
}
const confirmDisplay = (d: Desk, id: string) =>
  d.projection.set(d.projection().map(x => x.display === id ? { ...x, confirm: false } : x))

export function Outputs(props: Props) {
  const s = props.s
  const d = s.d
  const exists = (id: string) => displays().some((x) => x.id === id)
  effect(() => {
    const layout = layoutKey()
    const list = d.projection().filter(x => exists(x.display) && (!linux || x.layout === layout))
    if (list.length !== d.projection().length) d.projection.set(list)
    if (d.award() && (!exists(d.award()!.display) || (linux && d.award()!.layout !== layout))) d.award.set(null)
  })
  return (
    <View style={{ width: 0, height: 0 }}>
      <Each of={d.projection()} key={(x) => x.display}>
        {(x) => (
          <Window
            id={'output-' + x().display}
            display={x().display}
            defaultPosition="center"
            defaultMode="fullScreen"
            title={'HCB · ' + x().name}
            closeOnEscape
            closeOnPress
            onOpenChange={(e) => {
              if (!e.open) end(d, x().display)
            }}
          >
            <If when={!!x().confirm}>
              <Identify display={x().display} confirm={() => confirmDisplay(d, x().display)} />
            </If>
            <If when={!x().confirm}>
              <OriginFrame url={x().src} fail={() => s.say('投屏失败，请核对站点地址和大屏链接')} />
            </If>
          </Window>
        )}
      </Each>
      <Each of={d.award() ? [d.award()!] : []} key={(x) => x.display}>
        {(a) => (
          <Window
            id={'ceremony-' + a().display}
            display={a().display}
            defaultPosition="center"
            defaultMode="fullScreen"
            closeOnEscape
            closeOnPress
            title="HCB · 颁奖"
            onOpenChange={(e) => {
              if (!e.open) d.award.set(null)
            }}
          >
            <If when={!!a().confirm}>
              <Identify display={a().display} confirm={() => d.award.set({ ...a(), confirm: false })} />
            </If>
            <If when={!a().confirm}>
            <View
              style={{
                flex: 1,
                backgroundColor: '#0D2134',
                justifyContent: 'center',
                alignItems: 'center',
                padding: 45,
                gap: 30,
              }}
            >
              <Text style={{ fontSize: 23, color: '#94BECE' }}>{d.contest()?.title}</Text>
              <Text style={{ fontSize: 48, color: '#FFDA89', fontWeight: 600 }}>{a().title}</Text>
              <Text style={{ fontSize: 66, color: '#FFFFFF', fontWeight: 700, textAlign: 'center' }}>
                {a().name}
              </Text>
              <Text style={{ fontSize: 34, color: '#D6F0F5' }}>{a().school}</Text>
              <Text style={{ fontSize: 23, color: '#FFDA89' }}>{a().extras}</Text>
            </View>
            </If>
          </Window>
        )}
      </Each>
    </View>
  )
}
export function ScreenDesk(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    kind = signal('scoreboard'),
    code = signal(''),
    name = signal(''),
    board = signal('follow')
  const unavailable = computed(() => ['resolver', 'balloons', 'reactions'].filter(id =>
    (v().types || []).includes(id) && !d.feature(id)))
  const showUnavailable = signal(false)
  const options = computed(() =>
    ((v().wallTypes || v().types || []) as string[])
      .filter((id) => !['resolver', 'reactions', 'balloons'].includes(id) || d.feature(id))
      .map((id) => ({ id, name: v().labels?.[id] || id })),
  )
  const title = () => v().labels?.[kind()] || kind()
  const src = () => picture(d, v().links?.[kind()])
  const send = (args: RecordData, notice = '控制指令已发送') =>
    d.act('screens/devices', payload('', args), notice)
  const supportsBoard = (type: string) => v().standingsTypes?.includes(type) ?? type === 'scoreboard'
  const boardChoices = computed(() => [{ id: 'follow', name: '跟随默认分榜' }, ...rows(v().boards)])
  const assignment = () => ({
    type: kind(),
    boardId: !supportsBoard(kind()) || board() === 'follow' ? null : board(),
  })
  const screenLabel = signal(''),
    scale = signal('100'),
    original = signal<RecordData>({})
  const previous = (screen: RecordData) => ({
    name: screen.name,
    scale: screen.scale,
    type: screen.type,
    boardId: screen.boardId ?? null,
  })
  const boardLabel = (screen: RecordData) =>
    boardChoices().find((b) => b.id === (screen.boardId || 'follow'))?.name || '原分榜已删除'
  const panel = signal('')
  function editScreen(m: RecordData) {
    original.set(previous(m))
    screenLabel.set(m.name)
    scale.set(String(Math.round((m.scale ?? 1) * 100)))
    panel.set(panel() === m.id ? '' : m.id)
  }
  function saveScreen(m: RecordData) {
    const label = screenLabel().trim(),
      size = Number(scale())
    if (!label || label.length > 80 || !Number.isInteger(size) || size < 60 || size > 200) {
      s.say('请填写 1 至 80 字的名称，缩放比例为 60 到 200 的整数')
      return
    }
    const body = { action: 'edit', id: m.id, name: label, scale: size / 100, revision: m.wall?.revision || 0, previous: original() }
    const apply = () =>
      void send(body, '已更新大屏设置').then((ok) => {
        if (ok) panel.set('')
      })
    if (size / 100 !== (m.scale ?? 1)) d.question('调整大屏缩放', m.name + ' 将按 ' + size + '% 输出。', apply)
    else apply()
  }
  function change(screen: RecordData, type: string, boardId: string | null) {
    const next = { type, boardId }
    const label = v().labels?.[type] || type
    const what = label + (supportsBoard(type) ? ' · ' + boardLabel(next) : '')
    const request = { action: 'edit', id: screen.id, previous: previous(screen), ...next }
    d.question(
      '切换大屏画面',
      screen.name + ' → ' + what + (screen.online ? '' : '。设备离线，将在重连后显示。'),
      () =>
        void send(request, '已更新「' + screen.name + '」的输出画面').then((ok) => {
          if (ok) panel.set('')
        }),
    )
  }
  function remove(screen: RecordData) {
    const request = { action: 'delete', ...wallRequest(screen) }
    d.question(
      '删除大屏',
      '删除「' + screen.name + '」将解除设备配对，原链接也会失效。再次接入需重新配对。',
      () =>
        void send(request, '已删除「' + screen.name + '」').then((ok) => {
          if (ok) panel.set('')
        }),
    )
  }
  function show(display: string) {
    const url = src()
    if (!url) return
    d.question('输出到本机显示器', title() + ' 将以全屏窗口显示。按 Esc 或关闭窗口可结束投放。', () =>
      d.projection.set([
        ...d.projection().filter((x) => x.display !== display),
        { display, name: title(), src: url, ...guard(display, current(display)) },
      ]),
    )
  }
  const current = (id: string) => d.projection().find((x) => x.display === id)
  const draft = signal<RecordData | null>(null)
  const local = signal('')
  const close = () => { draft.set(null); local.set('') }
  const localKey = (id: string) => 'hcb.output.' + d.base() + '/' + d.owner() + '/' + id
  async function configureLocal(id: string, name: string, width: number, height: number) {
    const key = localKey(id)
    const saved = current(id)?.deviceId || await Storage.getItem(key).catch(() => null)
    if (localKey(id) !== key || s.area() !== 'displays') return
    const known = rows(v().devices).find(m => m.desktop && m.id === saved)
    const device = known || { name, type: kind(), boardId: null, scale: 1 }
    local.set(id)
    draft.set({ ...device, display: id, client: { width: known?.client?.width || width, height: known?.client?.height || height } })
  }
  function applyWall(target: RecordData, panes: RecordData[]) {
    if (draft() !== target) return
    const display = local()
    const output = display && current(display)
    const launch = display && (!output || !target.id || output.deviceId !== target.id)
    const key = localKey(display)
    const body = { ...wallRequest(target), action: launch ? 'project' : 'layout', name: target.name, panes }
    void d.perform(async () => {
      const res = await d.post('screens/devices', payload('', body))
      if (key !== localKey(display)) return
      if (display) {
        const deviceId = res.id
        const link = launch ? picture(d, '/d/' + d.base().split('/d/')[1] + '/contest/' + d.owner() + '/screen/' + res.token + '/wall')
          : current(display)?.src
        if (!link || !deviceId) throw Error('大屏投放地址无效，请检查插件版本')
        if (!displays().some(m => m.id === display) || d.award()?.display === display)
          throw Error('显示器已变更，请重新选择投放目标')
        const next = { display, deviceId, src: link, name: layouts[panes.length - 1], ...guard(display, current(display)) }
        d.projection.set([...d.projection().filter(x => x.display !== display), next])
        await Storage.setItem(key, deviceId).catch(() => s.say('已应用，本机未能保存显示器关联'))
      }
      close()
      panel.set('')
    }, '已保存「' + target.name + '」的分屏设置')
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title={
          s.area() === 'displays' ? '本机显示器输出' : s.area() === 'switcher' ? '远程画面切换' : '大屏设备'
        }
        hint={
          s.area() === 'switcher'
            ? '在每台设备下切换画面或分榜，其他大屏保持原样。'
            : s.area() === 'displays'
              ? linux ? '先核对目标屏上的编号，再确认输出。显示器布局变化后请重新投放。' : '先选画面，再选择本机显示器。按 Esc 结束投放。'
              : '设置新设备的初始画面，已配对的设备可单独调整。'
        }
      />
      <If when={d.manager() && unavailable().length > 0 && !draft()}>
        <Line title="未开启的画面" hint={unavailable().map(id => v().labels?.[id] || id).join('、')}>
          <Btn id="screen-services" label={showUnavailable() ? '收起' : '选择开启'} press={() => showUnavailable.set(!showUnavailable())} />
        </Line>
        <If when={showUnavailable()}>
          <Each of={unavailable()} key={key => key}>
            {key => <EnableService d={d} feature={key()} />}
          </Each>
        </If>
      </If>
      <If when={s.area() !== 'switcher'}>
        <Pick
          title={s.area() === 'screens' ? '新设备初始画面' : '输出画面'}
          id="screen-kind"
          items={options()}
          value={kind()}
          set={(v) => kind.set(v)}
        />
      </If>
      <Each of={draft() ? [draft()!] : []} key={target => target.display || target.id}>
        {target => <WallEditor s={s} device={target()} choices={options()} apply={items => applyWall(target(), items)} close={close} />}
      </Each>
      <If when={s.area() === 'displays'}>
        <Panel>
          <Each of={displays()} key={(m) => m.id}>
            {(m) => (
              <Line
                title={(linux ? screenNumber(m().id) + ' · ' : '') + (m().name || '显示器') + (m().primary ? ' · 主屏' : '')}
                hint={
                  Math.round(m().bounds.size.width * m().scaleFactor) +
                  ' × ' +
                  Math.round(m().bounds.size.height * m().scaleFactor) +
                  '  ·  ' +
                  (current(m().id)?.name || '未投放')
                }
              >
                <If when={v().wallSupport && !current(m().id)?.confirm}>
                  <Btn label="分屏设置" disabled={d.award()?.display === m().id}
                    press={() => void configureLocal(m().id, m().name || '显示器', m().bounds.size.width, m().bounds.size.height)} />
                </If>
                <If when={current(m().id)}>
                  <Btn label="停止" press={() => end(d, m().id)} />
                </If>
                <Btn
                  primary
                  label={current(m().id)?.confirm ? '确认 ' + screenNumber(m().id) + ' 号屏' : current(m().id) ? '切换画面' : '开始投放'}
                  disabled={!src() || d.award()?.display === m().id}
                  press={() => current(m().id)?.confirm ? confirmDisplay(d, m().id) : show(m().id)}
                />
              </Line>
            )}
          </Each>
        </Panel>
        <If when={!displays().length}>
          <Note text="系统尚未报告显示器。请连接显示器并检查扩展模式。" />
        </If>
      </If>
      <If when={s.area() !== 'displays'}>
        <If when={s.area() === 'screens' && supportsBoard(kind())}>
          <Pick
            title="新设备初始分榜"
            id="screen-board"
            items={boardChoices()}
            value={board()}
            set={(id) => board.set(id)}
          />
        </If>
        <If when={s.area() === 'screens'}>
          <Note
            text={'在大屏电脑打开 ' + d.base().split('/d/')[0] + '/xcpcio-screen，输入屏幕显示的配对码。'}
          />
          <View style={row}>
            <Field id="screen-name" value={name()} hint="设备名称" set={(v) => name.set(v)} />
            <Field id="screen-code" value={code()} hint="配对码" set={(v) => code.set(v)} />
            <Btn
              label="连接大屏"
              primary
              disabled={!name().trim() || !code().trim()}
              press={() =>
                void send(
                  { action: 'claim', name: name().trim(), code: code().trim(), ...assignment() },
                  '大屏已配对',
                ).then((ok) => {
                  if (ok) {
                    name.set('')
                    code.set('')
                  }
                })
              }
            />
          </View>
        </If>
        <Table items={rows(v().devices)} empty="这场比赛还没有配对的大屏">
          {(m) => (
            <View>
              <Line
                title={m().name}
                hint={
                  m().wall ? wallHint(m(), v().labels) : (v().labels?.[m().type] || m().type) +
                  (supportsBoard(m().type) ? ' · ' + boardLabel(m()) : '')
                }
              >
                <Chip label={m().online ? '在线' : '离线'} ok={m().online} />
                <If when={v().wallSupport}>
                  <Btn id={'wall-edit-' + m().id} label="分屏设置" press={() => {
                    if (draft()?.id === m().id) close()
                    else { local.set(''); draft.set(m()) }
                  }} />
                </If>
                <Btn
                  id={'screen-source-' + m().id}
                  label={panel() === m().id ? '收起' : m().wall ? '设备设置' : '切换画面'}
                  primary={panel() !== m().id}
                  press={() => editScreen(m())}
                />
                <Btn
                  label="识别"
                  disabled={!m().online}
                  press={() => void send({ action: 'identify', id: m().id })}
                />
                <Btn
                  label="刷新"
                  disabled={!m().online}
                  press={() => void send({ action: 'reload', id: m().id })}
                />
                <Btn
                  id={'delete-screen-' + m().id}
                  label="删除"
                  danger
                  disabled={d.busy()}
                  press={() => remove(m())}
                />
              </Line>
              <If when={panel() === m().id}>
                <View class="bg-muted" style={{ gap: 10, padding: 12 }}>
                  <View style={row}>
                    <Field
                      id={'screen-rename-' + m().id}
                      hint="大屏名称"
                      value={screenLabel()}
                      set={(v) => screenLabel.set(v)}
                    />
                    <Small>缩放 %</Small>
                    <Field
                      id={'screen-scale-' + m().id}
                      width={64}
                      hint="100"
                      value={scale()}
                      set={(v) => scale.set(v)}
                    />
                    <Btn
                      id={'save-screen-' + m().id}
                      label="保存设置"
                      disabled={d.busy()}
                      press={() => saveScreen(m())}
                    />
                  </View>
                  <If when={!m().wall}>
                  <H2>{m().name + ' · 输出画面'}</H2>
                  <View style={{ ...row, flexWrap: 'wrap' }}>
                    <Each of={options()} key={(opt) => opt.id}>
                      {(opt) => (
                        <Btn
                          id={'source-' + m().id + '-' + opt().id}
                          label={opt().name}
                          primary={m().type === opt().id}
                          disabled={d.busy()}
                          press={() => {
                            if (m().type !== opt().id)
                              change(
                                m(),
                                opt().id,
                                m().boardId && rows(v().boards).some((b) => b.id === m().boardId)
                                  ? m().boardId
                                  : null,
                              )
                          }}
                        />
                      )}
                    </Each>
                  </View>
                  <If when={supportsBoard(m().type)}>
                    <H2>目标分榜</H2>
                    <View style={{ ...row, flexWrap: 'wrap' }}>
                      <Each of={boardChoices()} key={(item) => item.id}>
                        {(item) => (
                          <Btn
                            label={item().name}
                            id={'board-' + m().id + '-' + item().id}
                            disabled={d.busy()}
                            primary={(m().boardId || 'follow') === item().id}
                            press={() => {
                              if ((m().boardId || 'follow') !== item().id)
                                change(m(), m().type, item().id === 'follow' ? null : item().id)
                            }}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  </If>
                </View>
              </If>
              <If when={s.area() === 'switcher' && !!m().wall}>
                <WallRemote s={s} device={m()} />
              </If>
              <If when={s.area() === 'switcher' && !m().wall}>
                <View style={{ ...row, padding: 9, flexWrap: 'wrap' }}>
                  <Each
                    of={[
                      ['prev', '上一页'],
                      ['pause', '暂停 / 继续'],
                      ['next', '下一页'],
                      ['fullscreen', '全屏'],
                      ['exit-fullscreen', '退出全屏'],
                    ]}
                  >
                    {(k) => (
                      <Btn
                        label={k()[1]}
                        disabled={!m().online}
                        press={() => void send({ action: 'key', id: m().id, key: k()[0] })}
                      />
                    )}
                  </Each>
                  <If when={m().ack?.message}>
                    <Small>{m().ack?.message}</Small>
                  </If>
                </View>
              </If>
            </View>
          )}
        </Table>
      </If>
    </View>
  )
}

export function Broadcast(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    preview = signal(false)
  const positions = [
    ['teamView/SINGLE', '单队全屏'],
    ['teamPVP/PVP_TOP', '对战 · 上方'],
    ['teamPVP/PVP_BOTTOM', '对战 · 下方'],
    ['splitScreen/TOP_LEFT', '四分屏 · 左上'],
    ['splitScreen/TOP_RIGHT', '四分屏 · 右上'],
    ['splitScreen/BOTTOM_LEFT', '四分屏 · 左下'],
    ['splitScreen/BOTTOM_RIGHT', '四分屏 · 右下'],
  ].map(([id, name]) => ({ id, name }))
  const onAirOnly = signal(false)
  const settings = signal<RecordData | null>(null)
  const choosing = signal(false)
  const adjustable = computed(() => rows(v().widgets).filter(w => configurable.includes(w.id) && w.revision))
  function closeSettings() {
    if (d.busy() || d.decision()) return
    choosing.set(false)
    settings.set(null)
  }
  const livePositions = computed(() => positions.filter((p) => v().positions?.[p.id.split('/')[1]]?.shown))
  const shown = computed(() => rows(v().widgets).filter((w) => w.shown))
  const pairs = computed(() => {
    const widgets = onAirOnly() ? shown() : rows(v().widgets)
    return Array.from({ length: Math.ceil(widgets.length / 2) }, (_, i) => widgets.slice(i * 2, i * 2 + 2))
  })
  const lowerBar = signal('card')
  const lowerOptions = [
    { id: 'card', name: '校名与队伍卡' },
    { id: 'timeline', name: '曲线时间线' },
    { id: 'none', name: '不展示' },
  ]
  const selected = signal('teamView/SINGLE')
  const src = () => picture(d, v().overlay)
  const positionName = () => positions.find((p) => p.id === selected())?.name || ''
  const positionRevision = (id: string) => v().positionRevisions?.[id.split('/')[1]]
  function onAir(device: RecordData, stream: string) {
    const position = selected()
    const revision = positionRevision(position)
    d.question(
      '切换直播画面',
      positionName() +
        '  ·  ' +
        device.teamName +
        ' · ' +
        (stream === 'screen' ? '屏幕' : '摄像头') +
        ' 将进入当前直播输出。',
      () =>
        void d.act(
          'live/api/admin/' + position + '/show_with_settings',
          {
            revision,
            teamId: device.teamId,
            mediaTypes: [stream === 'screen' ? 'screen' : 'camera'],
            bottomBar: selected() === 'teamView/SINGLE' ? lowerBar() : 'none',
          },
          '已提交上屏请求',
        ),
    )
  }
  function toggle(w: RecordData) {
    const revision = w.revision ?? positionRevision(w.id)
    const path = 'live/api/admin/' + w.id + (w.shown ? '/hide' : '/show')
    d.question(
      (w.shown ? '撤下' : '上屏') + w.name,
      '会同步到本场所有已连接的 OBS 浏览器源。',
      () => void d.act(path, { revision }, '导播指令已提交'),
    )
  }
  function hidePosition() {
    const id = selected()
    const revision = positionRevision(id)
    d.question(
      '撤下当前位置',
      '将隐藏 ' + positionName() + ' 的输出。',
      () => void d.act('live/api/admin/' + id + '/hide', { revision }, '已撤下'),
    )
  }
  return (
    <View style={{ gap: 14 }}>
      <If when={s.area() === 'broadcast'}>
        <Head title="视频源" hint="仅向导播开放比赛已授权的画面。切换后请在导播台核对输出。">
          <Btn label="撤下当前位置" disabled={d.busy() || d.loading()} press={hidePosition} />
        </Head>
        <Pick
          id="camera-position"
          title="输出位置"
          items={positions}
          value={selected()}
          set={(x) => selected.set(x)}
        />
        <If when={selected() === 'teamView/SINGLE'}>
          <Pick
            id="camera-bar"
            title="单队底部栏"
            items={lowerOptions}
            value={lowerBar()}
            set={(x) => lowerBar.set(x)}
          />
        </If>
        <If when={!v().available}>
          <Note text="本场未授权直播使用采集画面，或正在仅监考。" />
        </If>
        <Table items={rows(v().devices)} empty="没有可用的视频源">
          {(x) => (
            <Line
              title={x().seat + '  ' + (x().teamName || x().name)}
              hint={x().online ? (x().teamId ? '已连接' : '尚未绑定队伍') : '离线'}
            >
              <Btn
                label="屏幕上屏"
                disabled={!x().online || !x().teamId || !v().screenOnAir || !x().streams?.includes('screen')}
                press={() => onAir(x(), 'screen')}
              />
              <Btn
                label="摄像头上屏"
                disabled={!x().online || !x().teamId || !v().webcam || !x().streams?.includes('webcam')}
                press={() => onAir(x(), 'webcam')}
              />
            </Line>
          )}
        </Table>
      </If>
      <If when={s.area() === 'obs'}>
        <Head title="OBS 浏览器源" hint="地址含画面访问凭证。只粘贴到受信任的 OBS 浏览器源中。">
          <Btn
            label="复制浏览器源"
            primary
            disabled={!src()}
            press={() => void copyText(src(), s.say, '已复制浏览器源', '复制失败，请检查剪贴板权限')}
          />
        </Head>
        <Table items={rows(v().overlays)} empty="还没有连接的 OBS 画面">
          {(x) => (
            <Line
              title={'画面 ' + x().number + ' · ' + (x().online ? '在线' : '离线')}
              hint={x().ack?.message || clock(x().lastSeen)}
            >
              <Each
                of={[
                  ['identify', '识别'],
                  ['reload', '刷新'],
                ]}
              >
                {(cmd) => (
                  <Btn
                    label={cmd()[1]}
                    disabled={!x().online}
                    press={() =>
                      void d.act(
                        'live/overlays',
                        { id: x().id, action: cmd()[0] },
                        '已发送' + cmd()[1] + '请求',
                      )
                    }
                  />
                )}
              </Each>
            </Line>
          )}
        </Table>
      </If>
      <If when={s.area() === 'director'}>
        <Head
          title="导播工作台"
          hint={livePositions().length + ' 路画面 · ' + shown().length + ' 个组件已上屏 · 操作会同步到 OBS'}
        >
          <Btn
            id="director-filter"
            label={onAirOnly() ? '全部组件' : '只看已上屏'}
            press={() => onAirOnly.set(!onAirOnly())}
          />
          <Btn id="director-settings" label="组件设置" disabled={!adjustable().length} press={() => choosing.set(true)} />
          <Btn
            label={preview() ? '收起预览' : '预览输出'}
            disabled={!src()}
            press={() => preview.set(!preview())}
          />
        </Head>
        <If when={preview() && src()}>
          <View style={{ height: 320, backgroundColor: '#101820' }}>
            <OriginFrame url={src()} fail={() => s.say('无法载入直播输出')} />
          </View>
        </If>
        <TeamMixer s={s} />
        <If when={livePositions().length > 0}>
          <Panel>
            <Each of={livePositions()} key={(p) => p.id}>
              {(p) => (
                <Line
                  title={p().name}
                  hint={'队伍 ' + (v().positions?.[p().id.split('/')[1]]?.settings?.teamId || '')}
                >
                  <Chip label="播出中" ok />
                  <Btn id={'hide-' + p().id} label="撤下" disabled={d.busy()} press={() => toggle({ ...p(), shown: true })} />
                </Line>
              )}
            </Each>
          </Panel>
        </If>
        <If when={pairs().length === 0}>
          <Note text={onAirOnly() ? '暂无上屏组件。切回全部组件可选择上屏内容。' : '暂时没有可用组件。'} />
        </If>
        <If when={pairs().length > 0}>
          <Panel>
            <Each of={pairs()} key={(pair) => pair[0].id}>
              {(pair) => (
                <View style={{ ...row, gap: 0 }}>
                  <Each of={pair()} key={(w) => w.id}>
                    {(w, i) => (
                      <View style={fill} class={i() ? 'border-l border-border' : ''}>
                        <Line title={w().name}>
                          <Chip label={w().shown ? '已上屏' : '未显示'} ok={w().shown} />
                          <If when={configurable.includes(w().id) && !!w().revision}>
                            <Btn
                              id={'settings-' + w().id}
                              label="设置"
                              disabled={!!settings()}
                              press={() => settings.set(w())}
                            />
                          </If>
                          <Btn
                            id={'widget-' + w().id}
                            label={w().shown ? '撤下' : '上屏'}
                            disabled={d.busy()}
                            press={() => toggle(w())}
                          />
                        </Line>
                      </View>
                    )}
                  </Each>
                  <If when={pair().length === 1}>
                    <View style={fill} />
                  </If>
                </View>
              )}
            </Each>
          </Panel>
        </If>
        <If when={choosing() || !!settings()}>
          <Dialog
            open
            class="bg-card border border-border"
            style={{ width: 640, alignSelf: 'center', marginVertical: 'auto', borderRadius: 14, padding: 16, gap: 12 }}
            backdropStyle={{ backgroundColor: '#00000055' }}
            onOpenChange={e => { if (!e.open) closeSettings() }}
          >
            <If when={!settings()}>
              <Head title="组件设置" hint="可提前配置未上屏的组件。正在播出的组件会在保存前提醒。">
                <Btn id="widget-close" label="关闭" press={closeSettings} />
              </Head>
              <Scroll style={{ maxHeight: 426 }}>
                <Panel>
                  <Each of={adjustable()} key={w => w.id}>
                    {w => (
                      <Line title={w().name}>
                        <Chip label={w().shown ? '已上屏' : '未显示'} ok={w().shown} />
                        <Btn id={'choose-' + w().id} label="设置" press={() => settings.set(w())} />
                      </Line>
                    )}
                  </Each>
                </Panel>
              </Scroll>
            </If>
            <If when={!!settings()}>
              <Scroll style={{ maxHeight: 465 }} contentStyle={{ gap: 10 }}>
                <If when={d.error()}><Note warn text={d.error()} /></If>
                <WidgetSettings s={s} widget={settings()!} close={() => settings.set(null)} />
              </Scroll>
            </If>
          </Dialog>
        </If>
        <Materials s={s} />
        <Highlights s={s} />
      </If>
    </View>
  )
}

// Keep the WebRTC surface independent from navigation, authorization and controls.
// It receives only the current camera group or a single same-contest recording.
function Surface(p: Props & { content: string; replay: boolean }) {
  const d = p.s.d,
    ready = signal(false),
    error = signal(''),
    time = signal('')
  let frame: { postMessage: (data: string) => void } | undefined,
    closed = false
  cleanup(() => {
    closed = true
    frame?.postMessage('{}')
  })
  function send(command: string, seconds = 0) {
    frame?.postMessage(JSON.stringify({ control: command, seconds: command === 'seek' ? seconds : null }))
  }
  effect(() => {
    if (ready()) {
      frame?.postMessage(p.content)
      time.set('')
    }
  })
  const message = async (data: string) => {
    try {
      const value = JSON.parse(data)
      if (value.loaded) {
        const { ticket } = await d.lens()
        if (!closed) frame?.postMessage(JSON.stringify({ ticket, siteId: d.siteId() || undefined }))
      }
      if (value.ready) ready.set(true)
      if (value.failure) error.set('画面暂时不可用，请检查播放授权或视频格式。')
      if (typeof value.seconds === 'number') time.set(value.seconds + ' / ' + (value.total || '—') + ' 秒')
    } catch {
      error.set('获取播放授权失败，请重新打开。')
    }
  }
  return (
    <View style={{ gap: 9 }}>
      <If when={!!error()}>
        <Note warn text={error()} />
      </If>
      <View style={{ height: 365, backgroundColor: '#0c1117' }}>
        <WebView
          incognito
          allowOrigin={d.base().split('/d/')[0]}
          src={d.base() + '/hcb-desktop/picture'}
          style={{ flex: 1 }}
          ref={(v) => {
            frame = v
          }}
          onError={() => error.set('无法启动播放组件，请检查网络和系统视频组件。')}
          onMessage={(e) => void message(e.data)}
        />
      </View>
      <If when={p.replay}>
        <View style={row}>
          <Btn label="播放" press={() => send('play')} />
          <Btn label="暂停" press={() => send('pause')} />
          <Btn label="−10 秒" press={() => send('seek', -10)} />
          <Btn label="+10 秒" press={() => send('seek', 10)} />
          <Btn label="切换静音" press={() => send('mute')} />
          <Small>{time()}</Small>
        </View>
      </If>
    </View>
  )
}
function Watch(props: Props) {
  const s = props.s
  const d = s.d,
    stream = signal('screen'),
    prefix = signal(''),
    limit = signal(4),
    group = signal(0),
    seconds = signal(30),
    playing = signal(false),
    cycling = signal(false)
  const matches = computed(() => matchingFeeds(rows(d.data().devices), stream(), prefix()))
  const batch = computed(() => feedPage(matches(), stream(), group(), limit()))
  const content = computed(() => JSON.stringify({ feeds: batch().feeds }))
  const move = (delta: number) => group.set((group() + batch().count + delta) % batch().count)
  effect(() => {
    if (!playing() || !cycling()) return
    const timer = setInterval(() => move(1), seconds() * 1000)
    cleanup(() => clearInterval(timer))
  })
  return (
    <View style={{ gap: 12 }}>
      <Head
        title={s.area() === 'patrol' ? '自动轮巡' : '多路监看'}
        hint={batch().total + ' 路可看 · 第 ' + ((group() % batch().count) + 1) + ' / ' + batch().count + ' 组'}
      >
        <Btn
          id="monitor-play"
          label={playing() ? '全部关闭' : '开始监看'}
          primary={!playing()}
          disabled={!playing() && !batch().total}
          press={() => {
            playing.set(!playing())
            cycling.set(false)
          }}
        />
      </Head>
      <CoveragePanel s={s} />
      <View style={row}>
        <Field
          id="seat"
          hint="座位前缀，* 全部"
          set={(v) => {
            prefix.set(v)
            group.set(0)
          }}
          value={prefix()}
        />
        <Each of={['screen', 'webcam']}>
          {(v) => (
            <Btn
              primary={v() === stream()}
              label={v() === 'screen' ? '屏幕' : '摄像头'}
              press={() => {
                stream.set(v())
                group.set(0)
              }}
            />
          )}
        </Each>
        <Each of={[1, 4, 9, 12, 20]}>
          {(n) => (
            <Btn
              label={String(n())}
              primary={limit() === n()}
              press={() => {
                limit.set(n())
                group.set(0)
              }}
            />
          )}
        </Each>
      </View>
      <If when={s.area() === 'patrol'}>
        <View style={row}>
          <Small>停留时间</Small>
          <Each of={[15, 30, 60, 120]}>
            {(n) => <Btn label={n() + ' 秒'} primary={seconds() === n()} press={() => seconds.set(n())} />}
          </Each>
          <View style={fill} />
          <Btn
            label={cycling() ? '停止轮巡' : '开始轮巡'}
            disabled={!batch().total && !cycling()}
            press={() => {
              playing.set(true)
              cycling.set(!cycling())
            }}
          />
        </View>
      </If>
      <View style={row}>
        <Btn label="上一组" disabled={batch().count <= 1} press={() => move(-1)} />
        <Btn label="下一组" disabled={batch().count <= 1} press={() => move(1)} />
        <Small>{cycling() ? '正在轮巡' : playing() ? '正在监看' : '尚未请求视频流'}</Small>
      </View>
      <If when={playing()}>
        <Surface s={s} replay={false} content={content()} />
      </If>
      <If when={!batch().total}>
        <Note text="没有符合条件的在线设备，请检查采集权限、座位前缀和共享状态。" />
      </If>
      <Panel>
        <Each of={batch().feeds} key={(x) => x.id}>
          {(x) => (
            <Line title={x().name}>
              <Small>{stream() === 'screen' ? '屏幕' : '摄像头'}</Small>
            </Line>
          )}
        </Each>
      </Panel>
    </View>
  )
}
function Replay(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    selected = signal(''),
    reaction = () => s.area() === 'reactions'
  const renderNames: Record<string, string> = {
    probe: '正在检测编码器',
    idle: '等待新任务',
    rendering: '渲染中',
    complete: '已回传成片',
    retry: '连接中断，正在重试',
    fallback: '已切换至 CPU',
    failed: '渲染进程已退出，请检查连接和安装文件',
    stopped: '已停止',
  }
  const encoders: Record<string, string> = {
    cpu: 'CPU · x264',
    apple: 'Apple VideoToolbox',
    nvidia: 'NVIDIA NVENC',
    qsv: 'Intel Quick Sync',
    amd: 'AMD AMF',
  }
  const items = computed(() => rows(reaction() ? v().videos : v().segments))
  const kind = () => (reaction() ? 'reactions/manage/video' : 'live/capture/recordings/media')
  const change = (x: RecordData, action: string, label: string) =>
    d.question(
      label,
      x.team + ' · ' + x.problem + ' · ' + x.layoutName,
      () => void d.act('reactions/manage', { action, id: x.id }, '已提交操作'),
    )
  return (
    <View style={{ gap: 14 }}>
      <Head
        title={reaction() ? 'Reaction' : '录像回放'}
        hint={
          reaction()
            ? '使用本机渲染并回传。多个工作站可分担队列，硬件编码不可用时自动使用 CPU。'
            : '按队伍和时间查看归档，播放默认静音。'
        }
      >
        <If when={selected()}>
          <Btn label="关闭回放" press={() => selected.set('')} />
        </If>
      </Head>
      <If when={reaction()}>
        <Panel>
          <Line
            title={'本机渲染  ·  ' + (renderNames[d.render().status] || '未启用')}
            hint={[
              encoders[d.render().encoder],
              d.render().active ? '已领取 ' + (d.render().queue || 0) + ' 项' : '',
              d.render().run,
            ]
              .filter(Boolean)
              .join('  ·  ')}
            warn={d.render().status === 'failed'}
          >
            <Btn
              id="render-service"
              primary={!d.render().active}
              label={d.render().active ? '停止本机渲染' : '启用本机渲染'}
              disabled={d.busy()}
              press={() => void d.rendering(!d.render().active)}
            />
          </Line>
        </Panel>
      </If>
      <If when={selected()}>
        <Surface s={s} replay content={JSON.stringify({ file: '/' + kind() + '/' + selected() })} />
      </If>
      <Pager
        at={d.recordingPage()}
        next={d.recordingPage() < (reaction() ? v().paging?.pages : v().teamPages)}
        set={(n) => {
          selected.set('')
          d.recordingPage.set(n)
          void d.refresh()
        }}
      />
      <If when={!reaction() && rows(v().integrity).length > 0}>
        <Panel>
          <H2>录像完整性</H2>
          <Small>{v().ended ? '赛后可在 Hydro 录像页导出全场报告。' : '核对至 ' + clock(v().checkedUntil) + '，预留 90 秒上传时间。'}</Small>
          <Table items={rows(v().integrity)} hint="按队伍编号查找留档" empty="没有匹配的留档">
            {(r) => (
              <Line
                title={'队伍 ' + r().teamUid + ' · ' + (r().stream === 'screen' ? '屏幕' : '摄像头') + ' · 已收 ' + r().count + ' 段'}
                warn={r().missingCount > 0}
                hint={[
                  r().missingCount ? r().missingCount + ' 处缺段，共 ' + Math.ceil(r().missingMs / 1000) + ' 秒' : r().count ? '未发现缺段' : '等待回执',
                  r().restoredMs ? '已补齐 ' + Math.ceil(r().restoredMs / 1000) + ' 秒' : '',
                  r().lastReceipt ? '最后回执 ' + clock(r().lastReceipt) : '',
                ].filter(Boolean).join(' · ')}
              />
            )}
          </Table>
        </Panel>
      </If>
      <If when={!reaction() && rows(v().gaps).length > 0}>
        <Panel>
          <H2>录像缺口</H2>
          <Small>仅列出本页尚未补齐的时间段。补传完成后刷新核对。</Small>
          <Table items={rows(v().gaps)} hint="按队伍编号查找缺口" empty="没有匹配的缺口">
            {(g) => (
              <Line
                title={'队伍 ' + g().teamUid + ' · ' + (g().stream === 'screen' ? '屏幕' : '摄像头')}
                hint={clock(g().from) + ' – ' + clock(g().to) + ' · ' + Math.ceil((g().to - g().from) / 1000) + ' 秒'}
              />
            )}
          </Table>
        </Panel>
      </If>
      <Table items={items()} hint="搜索队名、编号或时间" empty="本页没有可用的录制记录">
        {(x) => (
          <Line
            title={
              reaction()
                ? [x().team, x().problem, x().layoutName].join(' · ')
                : '队伍 ' +
                  x().teamUid +
                  '  ·  ' +
                  (x().stream === 'screen' ? '屏幕' : '摄像头') +
                  '  ·  ' +
                  clock(x().startAt)
            }
            hint={
              reaction()
                ? [x().state, x().hidden ? '已隐藏' : '', x().error].filter(Boolean).join(' · ')
                : Math.round((+new Date(x().endAt) - +new Date(x().startAt)) / 1000) + ' 秒'
            }
          >
            <If when={reaction()}>
              <Btn
                label={x().hidden ? '恢复展示' : '隐藏'}
                press={() => change(x(), x().hidden ? 'restore' : 'hide', x().hidden ? '恢复展示' : '隐藏成品')}
              />
              <If when={x().state === 'failed' || x().state === 'error'}>
                <Btn label="重试" press={() => change(x(), 'retry', '重新合成')} />
              </If>
            </If>
            <Btn
              id={'replay-' + x().id}
              label="播放"
              primary
              disabled={reaction() && !x().url}
              press={() => selected.set(x().id)}
            />
          </Line>
        )}
      </Table>
    </View>
  )
}
export function Media(props: Props) {
  const s = props.s
  return (
    <View>
      <If when={s.area() === 'watch' || s.area() === 'patrol'}>
        <Watch s={s} />
      </If>
      <If when={s.area() === 'reactions' || s.area() === 'replay'}>
        <Replay s={s} />
      </If>
    </View>
  )
}
