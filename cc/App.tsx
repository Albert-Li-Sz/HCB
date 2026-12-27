import {
  cleanup,
  effect,
  untracked,
  keymap,
  Picker,
  Clipboard,
  View,
  Text,
  Image,
  signal,
  computed,
  mount,
  platform,
  WebView,
  type WebViewRef,
} from 'nsh'
import { Application, currentWindow, displays, Window } from 'nsh/desktop'
import { Contest } from 'hcb/contest'
import { boardBounds, canQuitFromHome, menu, recoverBoard, sharingScope, type SessionSummary } from './src/navigation'
import { guardFor, originOf, panelNames, type Panel } from './src/internal'
import logo from './src/brand.png'
import { updates } from './src/updates'
import html from './src/shell.generated'

const actions = new Set([
  'connect',
  'urgent',
  'status',
  'enter',
  'page',
  'problem',
  'file',
  'pdfPage',
  'pdfSearch',
  'submit',
  'receipt',
  'history',
  'exit',
  'messages',
  'read',
  'ask',
  'print',
  'printStatus',
  'capture',
  'board',
  'closeCapture',
  'pretest',
  'pretestResult',
  'theme',
  'tools',
  'ping',
  'check',
  'trial',
  'trialConfig',
  'trialPrint',
  'trialResult',
])
function App() {
  const updater = updates((op, arg) => Contest.request(op, arg))
  let connecting = false
  const seal = crypto.randomUUID()
  const win = currentWindow()
  let captureFrame: WebViewRef | undefined
  const finishing = signal(false)
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  let frame: WebViewRef | undefined
  let base = ''
  let serial = 0,
    loadingBoard = false
  const panel = signal<Panel | null>(null)
  const code = signal(''),
    extra = signal(''),
    detached = signal(''),
    detaching = signal(false),
    boardFailure = signal(''),
    camera = signal(''),
    failure = signal('')
  const hide = () => {
    if (panel()) frame?.postMessage(JSON.stringify({ seal, action: 'uncovered' }))
    panel.set(null)
    extra.set('')
    failure.set('')
    serial++
  }
  const closeCapture = () => {
    clearTimeout(releaseTimer)
    finishing.set(false)
    captureFrame = undefined
    camera.set('')
    if (panel() === 'capture') hide()
  }
  const finishCapture = () => {
    if (finishing()) return
    if (!captureFrame || !camera() || !exam().sharing?.recording) return closeCapture()
    finishing.set(true)
    frame?.postMessage(JSON.stringify({ seal, action: 'cc-draining' }))
    if (panel() === 'capture') hide()
    captureFrame.postMessage('cc-finish')
    releaseTimer = setTimeout(() => {
      closeCapture()
      frame?.postMessage(JSON.stringify({ seal, action: 'cc-incomplete' }))
    }, 88000)
  }
  const show = (kind: Panel, url: string) => {
    failure.set('')
    if (kind === 'capture') camera.set(url)
    else extra.set(url)
    panel.set(kind)
    frame?.postMessage(JSON.stringify({ seal, action: 'covered' }))
  }
  const fail = () => failure.set('这个页面暂时无法打开，请返回后重新尝试。')
  const selectedItem = () => (panel() === 'board' ? 'board' : panel() === 'capture' ? 'share' : selected())
  const exam = signal<SessionSummary>({}),
    selected = signal(''),
    clock = signal(''),
    locked = signal(false),
    revoked = signal(false)
  const items = computed(() => (revoked() ? [] : menu(exam())))
  const boardWindow = () => Window.get('cc-ranking')
  const ensureBoardVisible = () => {
    const w = boardWindow(), state = w?.state()
    if (!w || !state || state.mode !== 'normal' || state.minimized) return
    const next = recoverBoard(state.bounds, displays(), win.state()?.display?.id)
    if (next) w.setBounds(next)
  }
  effect(() => {
    if (!detached() || !displays().length) return
    // Observe display changes only. Do not fight a user dragging the window.
    const token = setTimeout(() => untracked(ensureBoardVisible), 100)
    cleanup(() => clearTimeout(token))
  })
  const focusBoard = () => {
    if (!detached()) return false
    const w = boardWindow()
    if (w?.state()?.minimized) w.restore()
    ensureBoardVisible()
    w?.focus()
    return true
  }
  const snapBoard = (right: boolean) => {
    const w = boardWindow()
    const area = w?.state()?.display?.visibleBounds || win.state()?.display?.visibleBounds
    if (!w || !area) return
    if (w.state()?.mode === 'maximized') w.setMode('normal')
    w.setBounds(boardBounds(area, right))
  }
  const closeBoard = () => {
    detached.set('')
    boardFailure.set('')
  }
  const boardAllowed = () => !locked() && !!base && items().some(i => i[0] === 'board')
  async function detachBoard(retry = false) {
    if (!boardAllowed() || loadingBoard || (retry ? !detached() : focusBoard())) return
    const previous = detached()
    // The in-panel ticket has already been redeemed. Never reuse it in another WebView.
    const stamp = serial
    loadingBoard = true
    detaching.set(true)
    try {
      const data = JSON.parse(await Contest.request('board', '{}'))
      if (stamp !== serial || !boardAllowed() || detached() !== previous) return
      const prefix = base + '/cc-board?connect=1#'
      if (!data.url?.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(data.url.slice(prefix.length))) throw Error()
      if (panel() === 'board') hide()
      detached.set(data.url)
      boardFailure.set('')
    } catch {
      if (stamp === serial && panel() === 'board') failure.set('无法打开独立窗口，请重试或返回答题。')
      else if (retry && detached() === previous) boardFailure.set('暂时无法重新连接，请检查网络或联系裁判。')
    } finally {
      detaching.set(false)
      loadingBoard = false
    }
  }
  keymap.bind({ 'mod+shift+b': () => void detachBoard() })
  const command = (action: string) => {
    if (locked() || !items().some((i) => i[0] === action)) return
    if (action === 'board' && (focusBoard() || panel() === 'board')) return
    hide()
    if (action === 'share' && camera()) {
      panel.set('capture')
      frame?.postMessage(JSON.stringify({ seal, action: 'covered' }))
      return
    }
    frame?.postMessage(JSON.stringify({ seal, action }))
  }
  const source = html.replace('@SEAL@', seal)
  win.set({ closeOnPress: false })
  const close = () => {
    hide()
    // The idle home window can close even if WebKit is busy checking for updates.
    if (canQuitFromHome({
      base, stage: exam().stage, connecting, applying: updater.applying(), locked: locked(), finishing: finishing(),
    })) return Application.quit()
    frame?.postMessage(JSON.stringify({ seal, close: true }))
  }
  cleanup(win.on('closePress', close))
  cleanup(Application.on('quitRequest', close))
  async function handle(data: string) {
    let id = 0
    let result = ''
    try {
      const packet = JSON.parse(data)
      if (packet.seal !== seal || !Number.isSafeInteger(packet.id) || typeof packet.arg !== 'string') return
      id = packet.id
      const { action, arg } = packet
      if (action === 'ready') {
        result = await Contest.request('home', '{}')
        updater.setInstalledVersion(JSON.parse(result).version || '')
      } else if (action === 'update' && !base && !exam().stage && !connecting && !locked()) {
        const { op, version, address } = JSON.parse(arg)
        result = JSON.stringify(await updater.run(op, version, address))
      } else if (action === 'toolbar') {
        const v = JSON.parse(arg)
        selected.set(v.current)
        clock.set(v.clock)
        locked.set(!!v.locked)
        result = '{}'
      } else if (action === 'copy' && exam().stage === 'pending') {
        await Clipboard.writeText(JSON.parse(arg).value)
        result = '{}'
      } else if (action === 'quit' && !base) {
        // A close relayed through WebKit can arrive after an update or a
        // connection has started. Recheck native state before exiting.
        if (!connecting && !updater.applying() && !finishing() && !exam().stage) Application.quit()
        result = '{}'
      } else if (
        (action === 'copyRecord' || action === 'downloadRecord') &&
        !panel() &&
        selected() === 'history' &&
        !revoked() &&
        (exam().stage === 'running' || exam().stage === 'ended')
      ) {
        if (action === 'downloadRecord') result = await Contest.request(action, arg)
        else {
          const value = JSON.parse(arg).value
          if (typeof value !== 'string' || !value || value.length > 8 * 1024 * 1024) throw Error()
          await Clipboard.writeText(value)
          result = '{}'
        }
      } else if (
        action === 'pick' &&
        !panel() &&
        selected() === 'print' &&
        exam().can?.print &&
        exam().stage === 'running' &&
        !revoked()
      ) {
        const stamp = serial
        const picked = (await Picker.pickFiles({ maxSize: 1048576 }))[0]
        if (!picked || stamp !== serial || revoked() || selected() !== 'print' || !exam().can?.print)
          result = '{}'
        else if (!picked.file) result = JSON.stringify({ error: '请选择不超过 1 MiB 的文本文件' })
        else result = JSON.stringify({ name: picked.name, text: await picked.file.text() })
      } else if (action === 'finishCapture') {
        finishCapture()
        result = '{}'
      } else if (action === 'approval' && base && exam().stage === 'pending') {
        show('approval', base + '/cc?embedded=1')
        result = '{}'
      } else if (action === 'rear') {
        const sharing = exam().sharing
        if (!base || revoked() || !sharing?.rear || !sharing.policyId || sharing.blocked ||
            !['waiting', 'running'].includes(exam().stage || '') || JSON.parse(arg).policyId !== sharing.policyId)
          throw Error()
        const current = base
        const reply = JSON.parse(await Contest.request('capture', JSON.stringify({ slot: 'rear', policyId: sharing.policyId })))
        if (reply.error) result = JSON.stringify({ error: reply.error })
        else {
          const prefix = current + '/cc-camera#'
          if (base !== current || revoked() || exam().sharing?.policyId !== sharing.policyId ||
              !reply.url?.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(reply.url.slice(prefix.length))) throw Error()
          result = JSON.stringify({ url: reply.url, expires: reply.expires })
        }
      } else if (action === 'board' || action === 'capture') {
        const board = action === 'board'
        if (!base || revoked() || (board ? !items().some((i) => i[0] === 'board') : !exam().sharing || exam().sharing?.blocked || exam().mediaUnavailable))
          throw Error()
        if (!board && JSON.parse(arg).scope !== sharingScope(exam().sharing))
          throw Error('共享要求已更新，请刷新后重新确认')
        if (board && focusBoard()) result = '{}'
        else if (!board && camera()) {
          panel.set('capture')
          frame?.postMessage(JSON.stringify({ seal, action: 'covered' }))
          result = '{}'
        } else if (loadingBoard) {
          result = '{}'
        } else {
          const stamp = serial
          loadingBoard = true
          try {
            const args = board ? {} : { slot: 'main', policyId: exam().sharing?.policyId }
            const data = JSON.parse(await Contest.request(action, JSON.stringify(args)))
            const prefix = base + (board ? '/cc-board?connect=1#' : '/cc-camera#')
            if (data.error) result = JSON.stringify({ error: data.error })
            else if (stamp !== serial) result = '{}'
            else {
              if (!data.url?.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(data.url.slice(prefix.length)))
                throw Error()
              show(board ? 'board' : 'capture', data.url)
              result = '{}'
            }
          } finally {
            loadingBoard = false
          }
        }
      } else if (actions.has(action)) {
        if (action === 'connect' && (connecting || updater.applying())) throw Error()
        // Last line of defence if the native deadline wins a race with the exit dialog.
        if (action === 'exit' && finishing()) {
          frame?.postMessage(JSON.stringify({ seal, action: 'cc-draining' }))
          frame?.postMessage(JSON.stringify({ seal, id, result: '{"deferred":true}' }))
          return
        }
        if (action === 'exit' || action === 'connect') {
          hide()
          closeBoard()
          closeCapture()
          base = ''
          code.set('')
          exam.set({})
          revoked.set(false)
        }
        if (action === 'closeCapture' && JSON.parse(arg).slot !== 'rear') closeCapture()
        const current = base
        if (action === 'connect') connecting = true
        try {
          result = await Contest.request(action, arg)
        } finally {
          if (action === 'connect') connecting = false
        }
        if (action === 'connect') {
          const c = JSON.parse(result)
          base = c.base || ''
          code.set(c.code || '')
          if (base) exam.set({ stage: 'pending' })
        }
        if (current === base && base && (action === 'status' || action === 'enter')) {
          const e = JSON.parse(result)
          if (e.stage) {
            if (e.mediaUnavailable) e.sharing = undefined
            if (e.stage === 'ended' && camera()) finishCapture()
            // A change in purpose or devices must not reuse a previously approved WebView.
            // Bring the notice forward even when the contestant is looking at the scoreboard.
            if (e.stage !== 'ended' && sharingScope(e.sharing) !== sharingScope(exam().sharing)) {
              closeCapture()
              closeBoard()
              if (panel() === 'board' && e.sharing) hide()
              else if (loadingBoard) serial++
            }
            exam.set(e)
            if (e.stage !== 'pending') {
              code.set('')
              if (panel() === 'approval') hide()
            }
            if ((!e.sharing || e.sharing.blocked) && !(e.stage === 'ended' && finishing())) closeCapture()
            else if (action === 'enter' && camera() && (e.stage === 'waiting' || e.stage === 'running')) {
              captureFrame?.postMessage('cc-activate')
            }
            if (!e.can?.board) {
              closeBoard()
              if (panel() === 'board') hide()
              else if (loadingBoard && detaching()) serial++
            }
          }
          if (action === 'status' && e.status === 403) {
            revoked.set(true)
            closeBoard()
            hide()
            closeCapture()
          }
        }
      } else throw Error('未开放的操作')
    } catch {
      result = JSON.stringify({ error: '本机操作未完成，请检查连接或文件权限' })
    }
    frame?.postMessage(JSON.stringify({ seal, id, result }))
  }
  const sharingLabel = computed(() => {
    const p = exam().sharing
    if (finishing()) return '已停采 · 录像上传中'
    if (!p || !camera()) return ''
    if (p.health?.recordIssue) return '录像异常 · 检查共享'
    if (exam().mediaIssue || p.blocked) return '检查共享'
    if (!p.ready) return exam().stage === 'confirm' ? '设备授权' : '正在连接'
    const sources = ['屏幕', p.webcamOn && '摄像头', p.audioOn && '麦克风'].filter(Boolean).join(' + ')
    const mode = exam().stage === 'confirm' ? '预览' : p.health?.recording ? '● 录像中' : '共享'
    const status = p.health?.backlog
      ? '待传 ' + p.health.backlog + ' 秒'
      : p.health?.ack
        ? '回执 ' + p.health.ack.ms + ' ms'
        : ''
    return [mode, sources, status].filter(Boolean).join(' · ')
  })
  const active = () => ['running', 'waiting', 'ended'].includes(exam().stage || '')
  return (
    <View style={{ flex: 1, backgroundColor: '#f4f5f7' }}>
      <If when={!!detached()}>
        <Window id="cc-ranking" title="HCB CC · 本场榜单" defaultSize={{ width: 680, height: 720 }}
          minSize={{ width: 360, height: 280 }} restoreBounds closeOnPress closeOnEscape
          onOpenChange={e => { if (!e.open) closeBoard() }}>
          <View style={{ flex: 1, backgroundColor: '#fff' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, height: 40 }}>
              <Text style={{ flex: 1, fontSize: 14, fontWeight: 600, numberOfLines: 1 }}>{exam().title || '本场榜单'}</Text>
              <View role="button" focusable accessibilityLabel="靠左" class="hover:bg-muted" onPress={() => snapBoard(false)} style={{ padding: 6 }}>
                <Text style={{ color: '#176eb0' }}>靠左</Text>
              </View>
              <View role="button" focusable accessibilityLabel="靠右" class="hover:bg-muted" onPress={() => snapBoard(true)} style={{ padding: 6 }}>
                <Text style={{ color: '#176eb0' }}>靠右</Text>
              </View>
              <View role="button" focusable accessibilityLabel="收起榜单" class="hover:bg-muted" onPress={() => { boardWindow()?.minimize(); win.focus() }} style={{ padding: 6 }}>
                <Text style={{ color: '#176eb0' }}>收起</Text>
              </View>
            </View>
            <If when={!boardFailure()}>
              <WebView testID="standalone-board" incognito zoomable allowOrigin={originOf(detached())} src={detached()}
                injectedJavaScriptBeforeContentLoaded={guardFor(base, 'board')}
                onError={() => boardFailure.set('榜单加载失败，请检查网络后重试。')}
                onMessage={e => { if (e.data === 'blocked') boardFailure.set('此窗口只允许访问本场榜单。') }}
                style={{ flex: 1 }} />
            </If>
            <If when={!!boardFailure()}>
              <View style={{ padding: 18, gap: 12, alignItems: 'flex-start' }}>
                <Text>{boardFailure()}</Text>
                <View role="button" focusable testID="retry-board" accessibilityLabel="重新连接榜单"
                  accessibilityState={{ disabled: detaching() }} class="hover:bg-muted focus-visible:ring-2"
                  onPress={() => void detachBoard(true)} style={{ padding: 8 }}>
                  <Text style={{ color: '#176eb0' }}>{detaching() ? '正在连接…' : '重新连接榜单'}</Text>
                </View>
              </View>
            </If>
          </View>
        </Window>
      </If>
      <View
        style={{
          height: 51,
          backgroundColor: '#fff',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 16,
          borderBottomWidth: 1,
          borderColor: '#dae2e8',
        }}
      >
        <Image src={logo} style={{ width: 27, height: 27 }} />
        <Text style={{ fontSize: 16, fontWeight: 650, color: '#263442' }}>HCB CC</Text>
        <Text style={{ flex: 1, fontSize: 13, color: '#56687a', numberOfLines: 1, textOverflow: 'ellipsis' }}>
          {[exam().title, exam().team, exam().seat].filter(Boolean).join('   /   ') || 'Contest Center'}
        </Text>
        <If when={!!sharingLabel()}>
          <View
            role="button"
            focusable
            accessibilityLabel={sharingLabel()}
            onPress={() => {
              if (!locked() && !finishing()) {
                hide()
                panel.set('capture')
              }
            }}
          >
            <Text
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: exam().sharing?.ready && !exam().mediaIssue ? '#15714d' : '#a75210',
              }}
            >
              {sharingLabel()}
            </Text>
          </View>
        </If>
        <Text style={{ fontSize: 15, fontWeight: 650, color: '#1566aa' }}>{clock()}</Text>
        <If when={active()}>
          <View
            role="button"
            focusable
            testID="leave"
            accessibilityLabel="离场"
            class="hover:bg-muted"
            style={{ padding: 8 }}
            onPress={() => {
              hide()
              frame?.postMessage(JSON.stringify({ seal, action: 'leave' }))
            }}
          >
            <Text style={{ fontSize: 13, color: '#374557' }}>离场</Text>
          </View>
        </If>
      </View>
      <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
        <If when={items().length > 0}>
          <View
            style={{
              width: 107,
              backgroundColor: '#fff',
              borderRightWidth: 1,
              borderColor: '#dae2e8',
              padding: 7,
              gap: 3,
            }}
          >
            <Each of={items()} key={(i) => i[0]}>
              {(item) => (
                <View
                  role="button"
                  testID={item()[0]}
                  focusable
                  accessibilityLabel={item()[0] === 'board' && detached() ? '唤回榜单' : item()[1]}
                  accessibilityState={{ disabled: locked() }}
                  class="hover:bg-muted focus-visible:ring-2"
                  onPress={() => command(item()[0])}
                  style={{
                    paddingHorizontal: 10,
                    height: 40,
                    justifyContent: 'center',
                    borderRadius: 5,
                    opacity: locked() ? 0.6 : 1,
                    backgroundColor: selectedItem() === item()[0] ? '#e2f1fc' : '#fff',
                  }}
                >
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: 550,
                      color: selectedItem() === item()[0] ? '#0865a9' : '#304355',
                    }}
                  >
                    {item()[0] === 'board' && detached() ? '唤回榜单' : item()[1]}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
        <View style={{ flex: 1, minWidth: 0 }}>
          <If when={!!panel()}>
            <View
              style={{
                height: 46,
                gap: 14,
                paddingHorizontal: 14,
                backgroundColor: '#fff',
                borderBottomWidth: 1,
                borderColor: '#dae2e8',
                alignItems: 'center',
                flexDirection: 'row',
              }}
            >
              <View
                testID="back-panel"
                role="button"
                focusable
                accessibilityLabel="返回"
                onPress={() => {
                  const sharing = panel() === 'capture'
                  hide()
                  if (sharing) frame?.postMessage(JSON.stringify({ seal, action: 'refresh' }))
                }}
                class="hover:bg-muted"
                style={{ padding: 7 }}
              >
                <Text style={{ color: '#176eb0', fontSize: 14, fontWeight: 600 }}>‹ 返回</Text>
              </View>
              <Text style={{ color: '#263442', fontSize: 14, fontWeight: 600 }}>
                {panelNames[panel() || 'board']}
              </Text>
              <If when={panel() === 'board'}>
                <View testID="detach-board" role="button" focusable accessibilityLabel="独立看榜"
                  class="hover:bg-muted" style={{ padding: 7 }} onPress={() => void detachBoard()}>
                  <Text style={{ fontSize: 14, color: '#176eb0' }}>
                    {detaching() ? '正在打开…' : '独立看榜　' + (platform.os === 'macos' ? '⌘' : 'Ctrl') + '+Shift+B'}
                  </Text>
                </View>
              </If>
              <If when={panel() === 'approval'}>
                <Text style={{ fontSize: 15, color: '#1166a7' }}>授权码　{code()}</Text>
                <View
                  role="button"
                  focusable
                  accessibilityLabel="复制授权码"
                  onPress={() => void Clipboard.writeText(code())}
                >
                  <Text style={{ fontSize: 13, color: '#176eb0' }}>复制授权码</Text>
                </View>
              </If>
              <Text
                style={{
                  color: '#627082',
                  fontSize: 12,
                  flex: 1,
                  numberOfLines: 1,
                  textOverflow: 'ellipsis',
                }}
              >
                {originOf(base)}
              </Text>
            </View>
          </If>
          {/* Keep WebKitGTK mapped while a board or authorization page covers
              the workspace. Remapping can leave its last frame frozen on X11. */}
          <View
            style={
              !panel()
                ? { flex: 1 }
                : platform.os === 'linux'
                  ? { height: 1, width: 1, overflow: 'hidden', pointerEvents: 'none' }
                  : { display: 'none' }
            }
          >
            <WebView
              testID="hydro"
              incognito
              zoomable
              html={source}
              style={{ flex: 1 }}
              ref={(v) => {
                frame = v
              }}
              onMessage={(e) => void handle(e.data)}
            />
          </View>
          <If when={!!failure()}>
            <Text style={{ fontSize: 15, color: '#ad3525', padding: 30 }}>{failure()}</Text>
          </If>
          <If when={!!extra() && !failure()}>
            <WebView
              testID="contest-panel"
              incognito
              zoomable
              allowOrigin={originOf(extra())}
              src={extra()}
              injectedJavaScriptBeforeContentLoaded={guardFor(base, panel() || 'board')}
              onError={fail}
              onMessage={(e) => {
                if (e.data === 'blocked') fail()
              }}
              style={{ flex: 1 }}
            />
          </If>
          <If when={!!camera()}>
            <WebView
              testID="contest-capture"
              ref={(v) => {
                captureFrame = v
              }}
              incognito
              allowOrigin={originOf(camera())}
              src={camera()}
              injectedJavaScriptBeforeContentLoaded={guardFor(base, 'capture')}
              onError={() => {
                if (panel() === 'capture') fail()
                captureFrame = undefined
                camera.set('')
              }}
              onMessage={(e) => {
                if (e.data === 'cc-finishing') {
                  finishCapture()
                } else if (e.data === 'cc-uploaded' || e.data === 'cc-incomplete') {
                  closeCapture()
                  frame?.postMessage(JSON.stringify({ seal, action: e.data }))
                } else if (
                  camera() &&
                  (e.data === 'cc-preview-ready' || (e.data === 'cc-media-change' && active()))
                ) {
                  frame?.postMessage(JSON.stringify({ seal, action: 'media-change' }))
                } else if (e.data === 'blocked' || e.data === 'capture-stopped') {
                  closeCapture()
                  frame?.postMessage(JSON.stringify({ seal, action: 'refresh' }))
                }
              }}
              style={{ flex: 1, display: panel() === 'capture' ? 'flex' : 'none' }}
            />
          </If>
        </View>
      </View>
    </View>
  )
}
mount(App)
