import { cleanup, computed, reduceMotion, signal, Text, View } from 'nsh'
import { Icon } from 'nsh-icon'
import { CircleCheck, Clapperboard, CloudUpload, Cpu, Download } from 'nsh-icon-lucide'
import { blue, Btn, Chip, cut, ease, fill, good, H2, Panel, row, tint } from './kit'
import type { Desk, RecordData } from './workspace'

const steps = [
  { key: 'downloading', label: '下载素材', icon: Download },
  { key: 'composing', label: '合成画面', icon: Clapperboard },
  { key: 'uploading', label: '回传成片', icon: CloudUpload },
]
const states: Record<string, string> = {
  probe: '检测编码器', idle: '等待新任务', rendering: '渲染中', complete: '已回传成片',
  retry: '连接中断，正在重试', fallback: '已切换至 CPU', failed: '渲染进程已退出', stopped: '已停止',
}
const encoders: Record<string, string> = {
  cpu: 'CPU · x264', apple: 'Apple VideoToolbox', nvidia: 'NVIDIA NVENC', qsv: 'Intel Quick Sync', amd: 'AMD AMF',
}
const fields = ['status', 'stage', 'encoder', 'queue', 'queueMore', 'backoff', 'failed', 'active', 'run', 'contest']
const videoStates: Record<string, string> = {
  waiting: '待渲染', rendering: '渲染中', ready: '已回传', failed: '合成失败', error: '合成失败',
  stale: '等待重新合成', removed: '已移除',
}
export const reactionState = (video: RecordData) => [
  videoStates[video.state] || video.state, video.hidden ? '已隐藏' : '',
  video.durationMs ? (video.durationMs / 1000).toFixed(1) + ' 秒' : '', video.error,
].filter(Boolean).join(' · ')

export function renderStep(state: RecordData) {
  if (state.status === 'complete') return steps.length
  if (state.status !== 'rendering') return -1
  return steps.findIndex(item => item.key === state.stage)
}

export function renderQueueText(data: RecordData) {
  if (data.queueMore === undefined) return data.queue ? '本机队列 ' + data.queue + ' 项' : ''
  if (data.status === 'retry') return ''
  return [
    (data.queueMore ? '本批可领取 ' : '可领取 ') + data.queue + ' 项',
    data.backoff ? '退避中 ' + data.backoff + ' 项' : '',
    data.failed ? '本机失败待重试 ' + data.failed + ' 项' : '',
  ].filter(Boolean).join('  ·  ')
}

export function renderStatusText(data: RecordData) {
  if (data.status === 'idle' && data.queueMore !== undefined) {
    if (data.queue) return '准备领取任务'
    if (data.backoff) return '等待自动重试'
    if (data.failed) return '等待人工重试'
  }
  return states[data.status] || '未启用'
}

// The worker reports phases, not percentages. Only mark a phase as finished
// after the worker has advanced. Older renderers still show their status.
export function RendererPanel(props: { d: Desk }) {
  const d = props.d
  const current = d.render
  const step = computed(() => renderStep(current()))
  const stale = signal(false)
  const warning = () => stale() || ['retry', 'failed', 'fallback'].includes(current().status)
    || (current().status === 'idle' && !current().queue && !!current().failed)
  const status = () => stale() ? '等待同步' : renderStatusText(current())
  const queue = () => !stale() && current().active ? renderQueueText(current()) : ''
  const description = () => {
    const data = current()
    if (stale()) return '暂时无法读取本机进度，恢复连接后自动更新。'
    if (data.status === 'failed') return '请检查网络连接和本机渲染组件，然后重新启用。'
    if (!data.active) return '启用后，这台电脑将领取本场比赛的渲染任务。'
    return [encoders[data.encoder], data.run ? '提交 ' + data.run : '']
      .filter(Boolean).join('  ·  ')
  }
  let alive = true, reading = false
  // Only ask the local helper while this panel is visible. Never refetch
  // Hydro's clip list just to show progress, or overwrite a newer action.
  async function sync() {
    if (reading || !current().active || d.busy() || d.loading() || d.blocked()) return
    const owner = d.owner(), snapshot = current()
    const same = () => alive && snapshot === current() && owner === d.owner() && !d.busy() && !d.loading()
    reading = true
    try {
      const next = await d.rpc('renderState')
      if (!same() || (next.contest && next.contest !== owner)) return
      stale.set(false)
      if (fields.some(key => next[key] !== snapshot[key])) current.set(next)
    } catch {
      if (same()) stale.set(true)
    } finally {
      reading = false
    }
  }
  const timer = setInterval(() => void sync(), 1000)
  cleanup(() => { alive = false; clearInterval(timer) })

  return (
    <Panel>
      <View style={{ gap: 13, padding: 15 }}>
        <View style={{ ...row, gap: 12 }}>
          <View style={{ width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: tint() }}>
            <Icon icon={Cpu} size={21} class="text-primary" />
          </View>
          <View style={{ ...fill, gap: 5 }}>
            <View style={{ ...row, flexWrap: 'wrap', gap: 10 }} role="status" accessibilityLiveRegion="polite"
              accessibilityLabel={'本机渲染 · ' + status()}>
              <H2>本机渲染</H2>
              <Chip label={status()} ok={!!current().active && !warning()} amber={warning()} />
            </View>
            <If when={!!description()}>
              <Text class={warning() ? 'text-destructive' : 'text-secondary-foreground'}
                style={{ fontSize: 12, lineHeight: 17, ...cut }}>{description()}</Text>
            </If>
          </View>
          <Btn id="render-service" primary={!current().active} label={current().active ? '停止本机渲染' : '启用本机渲染'}
            disabled={d.busy()} press={() => { stale.set(false); void d.rendering(!current().active) }} />
        </View>
        <If when={!!queue()}>
          <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 17 }}>{queue()}</Text>
        </If>
        <If when={step() >= 0 && !stale()}>
          <View style={{ ...row, gap: 12 }} role="progressbar" testID="render-steps"
            accessibilityLiveRegion="polite" accessibilityLabel="当前渲染步骤"
            accessibilityValue={{ min: 1, max: 3, now: Math.min(step() + 1, 3),
              text: step() === steps.length ? '全部完成' : '第 ' + (step() + 1) + ' 步，' + steps[step()]?.label }}>
            <Each of={steps} key={(v) => v.key}>
              {(item, index) => (
                <View style={{ ...fill, gap: 7 }}>
                  <View style={{ ...row, gap: 6 }}>
                    <Icon icon={index() < step() ? CircleCheck : item().icon} size={14}
                      class={index() <= step() ? 'text-primary' : 'text-muted-foreground'} />
                    <Text style={{ ...ease, fontSize: 12, fontWeight: index() === step() ? 650 : 500 }}
                      class={index() === step() ? 'text-primary' : 'text-secondary-foreground'}>
                      {item().label + (index() === step() ? '中' : '')}
                    </Text>
                  </View>
                  <View class="bg-border" style={{ height: 4, borderRadius: 2, overflow: 'hidden' }}>
                    <View style={{ height: 4, backgroundColor: index() < step() ? good() : blue(),
                      clipPath: index() <= step() ? 'inset(0 0% 0 0)' : 'inset(0 100% 0 0)',
                      transitionProperty: 'clip-path, background-color', transitionTimingFunction: 'ease-out',
                      transitionDuration: reduceMotion() ? 0 : 190 }} />
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Panel>
  )
}
