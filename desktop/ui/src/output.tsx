import { cleanup, Clipboard, computed, effect, signal, Text, View, WebView } from 'nsh'
import { displays, Window } from 'nsh/desktop'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pager, Pick, Stats, Table, type Props } from './parts'
import { clock, groupFeeds, outputURL, payload, rows, type Desk, type RecordData } from './workspace'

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
export function Outputs(props: Props) {
  const s = props.s
  const d = s.d
  const exists = (id: string) => displays().some((x) => x.id === id)
  effect(() => {
    const list = d.projection().filter((x) => exists(x.display))
    if (list.length !== d.projection().length) d.projection.set(list)
    if (d.award() && !exists(d.award()!.display)) d.award.set(null)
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
            <OriginFrame url={x().src} fail={() => s.say('投屏失败，请核对站点地址和大屏链接')} />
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
  const options = computed(() =>
    ((v().types || []) as string[]).map((id) => ({ id, name: v().labels?.[id] || id })),
  )
  const title = () => v().labels?.[kind()] || kind()
  const src = () => picture(d, v().links?.[kind()])
  const send = (args: RecordData) => d.act('screens/devices', payload('', args), '控制指令已发送')
  const assignment = () => ({ type: kind(), boardId: board() === 'follow' ? null : board() })
  function show(display: string) {
    const url = src()
    if (!url) return
    d.question('输出到本机显示器', title() + ' 将以全屏窗口显示。按 Esc 或关闭窗口可结束投放。', () =>
      d.projection.set([
        ...d.projection().filter((x) => x.display !== display),
        { display, name: title(), src: url },
      ]),
    )
  }
  const current = (id: string) => d.projection().find((x) => x.display === id)
  return (
    <View style={{ gap: 14 }}>
      <Head
        title={s.area() === 'displays' ? '本机显示器输出' : s.area() === 'switcher' ? '远程画面切换' : '大屏设备'}
        hint="本机投放与远程配对独立操作。先选画面，再选择目标设备。"
      />
      <Pick title="输出画面" id="screen-kind" items={options()} value={kind()} set={(v) => kind.set(v)} />
      <If when={s.area() === 'displays'}>
        <Panel>
          <Each of={displays()} key={(m) => m.id}>
            {(m) => (
              <Line
                title={(m().name || '显示器') + (m().primary ? ' · 主屏' : '')}
                hint={
                  Math.round(m().bounds.size.width * m().scaleFactor) +
                  ' × ' +
                  Math.round(m().bounds.size.height * m().scaleFactor) +
                  '  ·  ' +
                  (current(m().id)?.name || '未投放')
                }
              >
                <If when={current(m().id)}>
                  <Btn label="停止" press={() => end(d, m().id)} />
                </If>
                <Btn
                  primary
                  label={current(m().id) ? '切换画面' : '开始投放'}
                  disabled={!src() || d.award()?.display === m().id}
                  press={() => show(m().id)}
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
        <Pick
          title="目标分榜"
          id="screen-board"
          items={[{ id: 'follow', name: '跟随大屏默认设置' }, ...rows(v().boards)]}
          value={board()}
          set={(id) => board.set(id)}
        />
        <If when={s.area() === 'screens'}>
          <Note text={'在大屏电脑打开 ' + d.base().split('/d/')[0] + '/xcpcio-screen，输入屏幕显示的配对码。'} />
          <View style={row}>
            <Field id="screen-name" value={name()} hint="设备名称" set={(v) => name.set(v)} />
            <Field id="screen-code" value={code()} hint="配对码" set={(v) => code.set(v)} />
            <Btn
              label="连接大屏"
              primary
              disabled={!name().trim() || !code().trim()}
              press={() =>
                void send({ action: 'claim', name: name(), code: code(), ...assignment() }).then((ok) => {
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
                hint={(v().labels?.[m().type] || m().type) + ' · ' + (m().ack?.message || '尚无控制回执')}
              >
                <Chip label={m().online ? '在线' : '离线'} ok={m().online} />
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
                  label="切换"
                  primary
                  press={() =>
                    d.question(
                      '切换大屏画面',
                      m().name + ' → ' + title(),
                      () => void send({ action: 'edit', id: m().id, ...assignment() }),
                    )
                  }
                />
              </Line>
              <If when={s.area() === 'switcher'}>
                <View style={{ ...row, padding: 9 }}>
                  <Each
                    of={[
                      ['prev', '上一页'],
                      ['pause', '暂停 / 继续'],
                      ['next', '下一页'],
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
  const src = () => picture(d, v().overlay)
  function onAir(device: RecordData, stream: string) {
    d.question(
      '切换直播画面',
      device.teamName + ' · ' + (stream === 'screen' ? '屏幕' : '摄像头') + ' 将进入当前直播输出。',
      () =>
        void d.act(
          'live/api/admin/teamView/SINGLE/show_with_settings',
          { teamId: device.teamId, mediaTypes: [stream === 'screen' ? 'screen' : 'camera'], bottomBar: 'card' },
          '已提交上屏请求',
        ),
    )
  }
  const toggle = (w: RecordData) =>
    d.question(
      (w.shown ? '撤下' : '上屏') + w.name,
      '会同步到本场所有已连接的 OBS 浏览器源。',
      () => void d.act('live/api/admin/' + w.id + (w.shown ? '/hide' : '/show'), {}, '导播指令已提交'),
    )
  return (
    <View style={{ gap: 14 }}>
      <If when={s.area() === 'broadcast'}>
        <Head title="视频源" hint="仅向导播开放比赛已授权的画面。切换后请在导播台核对输出。">
          <Btn
            label="撤下单队画面"
            press={() =>
              d.question(
                '撤下单队画面',
                '将从当前输出中隐藏单队画面。',
                () => void d.act('live/api/admin/teamView/hide', {}, '已撤下'),
              )
            }
          />
        </Head>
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
                disabled={!x().teamId || !v().screenOnAir || !x().streams?.includes('screen')}
                press={() => onAir(x(), 'screen')}
              />
              <Btn
                label="摄像头上屏"
                disabled={!x().teamId || !v().webcam || !x().streams?.includes('webcam')}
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
            press={() =>
              void Clipboard.writeText(src())
                .then(() => s.say('已复制浏览器源'))
                .catch(() => s.say('复制失败'))
            }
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
                      void d.act('live/overlays', { id: x().id, action: cmd()[0] }, '已发送' + cmd()[1] + '请求')
                    }
                  />
                )}
              </Each>
            </Line>
          )}
        </Table>
      </If>
      <If when={s.area() === 'director'}>
        <Head title="导播工作台" hint="直接控制本场输出，画面由 ICPC Live 渲染。">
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
        <Panel>
          <Each of={rows(v().widgets)} key={(w) => w.id}>
            {(w) => (
              <Line title={w().name}>
                <Chip label={w().shown ? '已上屏' : '未显示'} ok={w().shown} />
                <Btn primary={!w().shown} label={w().shown ? '撤下' : '上屏'} press={() => toggle(w())} />
              </Line>
            )}
          </Each>
        </Panel>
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
        if (!closed) frame?.postMessage(JSON.stringify({ ticket }))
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
  const batch = computed(() => groupFeeds(rows(d.data().devices), stream(), prefix(), group(), limit()))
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
      <View style={row}>
        <Field
          id="seat"
          hint="座位前缀"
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
          reaction() ? '按提交查看反应视频，重新生成仍由媒体机执行。' : '按队伍和时间查看归档，播放默认静音。'
        }
      >
        <If when={selected()}>
          <Btn label="关闭回放" press={() => selected.set('')} />
        </If>
      </Head>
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
