import { cleanup, signal, View } from 'nsh'
import { Terminal, type TerminalRef } from 'nsh/base'
import { Btn, H2, row } from './kit'
import { type LabAsset, labAssetSummary, labExpectedTarget, labTerminalOutput } from './lab-remote-state'
import { Note } from './parts'
import type { RecordData } from './workspace'

export type LabRemoteRpc = (name: string, input: RecordData) => Promise<RecordData>
type TerminalSize = { cols: number; rows: number }

export function LabRemoteTerminal(p: {
  asset: LabAsset
  contestId: string
  contest: string
  rpc: LabRemoteRpc
  close: () => void
}) {
  const state = signal('正在核对主机身份并连接')
  const writable = signal(false)
  const warning = signal('')
  const decoder = new TextDecoder()
  const output = labTerminalOutput()
  const asset = p.asset
  const contest = p.contest
  const path = p.contestId
  const rpc = (name: string, body: RecordData) => p.rpc(name, { path, body })
  let ref: TerminalRef | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let resizeTimer: ReturnType<typeof setTimeout> | undefined
  let id = ''
  let live = true
  let transcript = ''
  let size: TerminalSize = { cols: 80, rows: 24 }
  let sentSize = size
  let writes = Promise.resolve()
  let pendingBytes = 0

  function stopSession() {
    clearTimeout(timer)
    clearTimeout(resizeTimer)
    writable.set(false)
    if (!id) return
    const active = id
    id = ''
    void rpc('labRemoteTerminalClose', { id: active }).catch(() => {})
  }

  cleanup(() => {
    live = false
    stopSession()
  })

  function fail(error: unknown) {
    if (!live) return
    state.set('连接中断')
    warning.set(error instanceof Error ? error.message : '远程终端已断开')
    stopSession()
  }

  function display(text: string) {
    text = output(text)
    if (ref) ref.write(text)
    else transcript = (transcript + text).slice(-1024 * 1024)
  }

  async function read(active: string) {
    try {
      const result = await rpc('labRemoteTerminalRead', { id: active })
      if (!live || id !== active) return
      if (result.output) {
        const bytes = Uint8Array.from(atob(result.output), (byte) => byte.charCodeAt(0))
        display(decoder.decode(bytes, { stream: true }))
      }
      if (result.truncated) warning.set('输出过快，部分终端内容未保留')
      if (result.state === 'done') {
        display(decoder.decode())
        const code = result.result?.exitCode
        const status = result.result?.message || '会话已结束'
        state.set(code == null ? status : status + ' · 退出码 ' + code)
        stopSession()
        return
      }
      if (result.state === 'running' && !writable()) {
        state.set('已连接')
        writable.set(true)
        ref?.focus()
        scheduleResize()
      }
      timer = setTimeout(() => void read(active), 220)
    } catch (error) {
      fail(error)
    }
  }

  function scheduleResize() {
    if (!writable() || !id || (size.cols === sentSize.cols && size.rows === sentSize.rows)) return
    clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      const active = id
      if (!live || !active || !writable()) return
      sentSize = size
      void rpc('labRemoteTerminalResize', { id: active, ...sentSize }).catch((error) => {
        if (id === active) fail(error)
      })
    }, 100)
  }

  function send(data: string) {
    if (!writable() || !id || !data) return
    const active = id
    const bytes = new TextEncoder().encode(data)
    if (bytes.length + pendingBytes > 64 * 1024) {
      warning.set('输入等待队列已满，这段输入未发送')
      return
    }
    pendingBytes += bytes.length
    writes = writes.then(async () => {
      for (let i = 0; i < bytes.length && live && active === id; i += 4096) {
        const chunk = bytes.subarray(i, i + 4096)
        const encoded = btoa(String.fromCharCode(...chunk))
        await rpc('labRemoteTerminalWrite', { id: active, data: encoded })
      }
    }).catch((error) => {
      if (id === active) fail(error)
    }).finally(() => { pendingBytes -= bytes.length })
  }

  const start = async () => {
    try {
      sentSize = size
      const result = await rpc('labRemoteTerminalOpen', { assetId: asset.id, expectedTargets: [labExpectedTarget(asset)], ...sentSize })
      if (typeof result.id !== 'string' || !result.id) throw Error('未收到终端会话编号')
      id = result.id
      if (!live) stopSession()
      else void read(id)
    } catch (error) {
      fail(error)
    }
  }
  void start()

  return (
    <View style={{ gap: 9, minWidth: 0 }}>
      <View style={{ ...row, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <H2>{state()}</H2>
        <Btn id="lab-terminal-close" label="关闭终端" press={p.close} />
      </View>
      <Note text={[contest, labAssetSummary(asset)].filter(Boolean).join(' · ')} />
      <Terminal testID="lab-terminal" accessibilityLabel="单机远程终端" class="bg-card border border-border rounded-lg"
        style={{ height: 270, minWidth: 0 }} readOnly={!writable()} scrollback={1000}
        ref={(terminal) => {
          ref = terminal
          if (transcript) { ref.write(transcript); transcript = '' }
          if (writable()) ref.focus()
        }}
        onData={(e) => send(e.data)}
        onResize={(e) => {
          size = { cols: Math.max(1, Math.min(500, e.cols)), rows: Math.max(1, Math.min(200, e.rows)) }
          scheduleResize()
        }} />
      <If when={!!warning()}><Note text={warning()} warn /></If>
    </View>
  )
}
