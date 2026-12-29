import { computed, Text, View } from 'nsh'
import { Icon } from 'nsh-icon'
import { ArrowDownToLine, ArrowUpFromLine, ChevronRight, Cpu, Gpu, HardDrive, MemoryStick, Server } from 'nsh-icon-lucide'
import type { HostCapacityStats, HostStats } from '../../../lib/ops-host-types'
import { blue, body, cut, fill, H2, hover, mint, row, Small, tint, warn } from './kit'
import { time } from './model'
import { Note, type Props } from './parts'
import { historySize, hostInterval } from './center-sync'

type Reading = number | null
const valid = (n: Reading): n is number => n !== null && Number.isFinite(n) && n >= 0
const percent = (n: Reading) => valid(n) ? n + '%' : '—'
const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
export function bytes(n: Reading) {
  if (!valid(n)) return '—'
  let unit = 0
  while (unit < units.length - 1 && n >= 1024) { n /= 1024; unit++ }
  return Number(n.toFixed(n < 10 ? 2 : 1)) + ' ' + units[unit]
}
const rate = (n: Reading) => valid(n) ? bytes(n) + '/s' : '—'
const capacity = (c: HostCapacityStats) =>
  '已用 ' + bytes(c.usedBytes) + ' / ' + bytes(c.totalBytes) + '　可用 ' + bytes(c.availableBytes)
function uptime(seconds: Reading) {
  if (!valid(seconds)) return '运行时间未知'
  const days = Math.floor(seconds / 86400)
  return '已运行 ' + (days ? days + ' 天 ' : '') + Math.floor(seconds % 86400 / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分'
}

type Card = {
  id: string
  title: string
  icon: string
  value: string
  detail: string
  reason: string | null
  series: Reading[]
  peak?: number
}

export function resourceCards(samples: HostStats[]): Card[] {
  const host = samples.at(-1)
  if (!host) return []
  const { cpu, memory, disk, network, gpus } = host
  const rx = samples.map(s => s.network.rxBytesPerSecond), tx = samples.map(s => s.network.txBytesPerSecond)
  const peak = Math.max(0, ...rx.filter(valid), ...tx.filter(valid))
  const cards: Card[] = [
    { id: 'cpu', title: 'CPU', icon: Cpu, value: percent(cpu.usagePercent),
      detail: (cpu.cores ?? '—') + ' 个逻辑核心' + (cpu.load ? '　负载（1 / 5 / 15 分钟）' + cpu.load.join(' / ') : ''),
      reason: cpu.reason, series: samples.map(s => s.cpu.usagePercent) },
    { id: 'memory', title: '内存', icon: MemoryStick, value: percent(memory.usagePercent),
      detail: capacity(memory), reason: memory.reason, series: samples.map(s => s.memory.usagePercent) },
    { id: 'disk', title: '硬盘 · Hydro 所在文件系统', icon: HardDrive, value: percent(disk.usagePercent),
      detail: capacity(disk), reason: disk.reason, series: samples.map(s => s.disk.usagePercent) },
  ]
  for (const [i, gpu] of gpus.entries()) {
    cards.push({
      id: 'gpu-' + i, title: '显卡' + (gpus.length > 1 ? ' ' + (i + 1) : ''), icon: Gpu, value: percent(gpu.usagePercent),
      detail: [gpu.model, '显存 ' + bytes(gpu.memoryUsedBytes) + ' / ' + bytes(gpu.memoryTotalBytes),
        gpu.temperatureC !== null && gpu.temperatureC + ' °C'].filter(Boolean).join('　'),
      reason: gpu.reason, series: samples.map(s => s.gpus[i]?.model === gpu.model ? s.gpus[i].usagePercent : null),
    })
  }
  if (!gpus.length) cards.push({ id: 'gpu', title: '显卡', icon: Gpu, value: '—', detail: '',
    reason: host.gpuReason || '没有可用的显卡数据。', series: [] })
  cards.push(
    { id: 'rx', title: '网络接收', icon: ArrowDownToLine, value: rate(network.rxBytesPerSecond), peak,
      detail: '累计接收 ' + bytes(network.rxBytes), reason: network.reason, series: rx },
    { id: 'tx', title: '网络发送', icon: ArrowUpFromLine, value: rate(network.txBytesPerSecond), peak,
      detail: '累计发送 ' + bytes(network.txBytes), reason: network.reason, series: tx },
  )
  return cards
}

function Trend(p: { card: Card }) {
  const high = () => p.card.peak ?? 100
  const points = computed(() => Array.from({ length: historySize }, (_, i) => {
    const n = p.card.series[i + p.card.series.length - historySize]
    if (!valid(n)) return null
    return high() > 0 ? Math.min(32, Math.max(1, 32 * n / high())) : 1
  }))
  return (
    <View style={{ ...row, gap: 3, height: 32, alignItems: 'flex-end' }}>
      <Each of={points()}>
        {(bar) => (
          <View style={{ ...fill, backgroundColor: bar() === null ? undefined : p.card.id === 'tx' ? mint() : blue(),
            height: bar() ?? 0, borderRadius: 2 }} />
        )}
      </Each>
    </View>
  )
}

export function HostSummary(p: Props & { open: () => void }) {
  const center = p.s.d.center
  const summary = computed(() => {
    const h = center.history().at(-1)
    if (!h) return center.reason()
    const gpu = h.gpus.length > 1 ? h.gpus.length + ' 张' : percent(h.gpus[0]?.usagePercent ?? null)
    return ['CPU ' + percent(h.cpu.usagePercent), '内存 ' + percent(h.memory.usagePercent),
      '硬盘 ' + percent(h.disk.usagePercent), '显卡 ' + gpu,
      '网络 ↓ ' + rate(h.network.rxBytesPerSecond) + '  ↑ ' + rate(h.network.txBytesPerSecond)].join('　')
  })
  return (
    <If when={center.permitted()}>
      <View role="button" testID="center-host-summary" accessibilityLabel={'查看服务器资源趋势，' + summary()}
        class={hover} onPress={p.open} style={{ ...row, paddingHorizontal: 12, minHeight: 38, borderRadius: 8, backgroundColor: tint() }}>
        <Icon icon={Server} size={15} class="text-primary" />
        <Text class="text-primary" style={body}>服务器</Text>
        <Text class="text-secondary-foreground" style={{ ...fill, fontSize: 12, lineHeight: 18 }}>{summary()}</Text>
        <Icon icon={ChevronRight} size={15} class="text-primary" />
      </View>
    </If>
  )
}

export function HostResources(p: Props) {
  const center = p.s.d.center
  const latest = () => center.history().at(-1)
  const cards = computed(() => resourceCards(center.history()))
  return (
    <View style={{ gap: 12 }}>
      <If when={!!center.reason()}><Note warn={center.permitted()} text={center.reason()} /></If>
      <If when={!!latest()}>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <H2>{'Hydro 服务器 · ' + (latest()?.nodeLabel ? latest()?.nodeLabel + ' · ' : '') + latest()?.platform + (latest()?.scope === 'container' ? ' · 容器' : '')}</H2>
          <Small>{uptime(latest()?.uptimeSeconds ?? null)}</Small>
          <View style={fill} />
          <Small>{time(latest()?.sampledAt || 0) + ' 采样'}</Small>
        </View>
        <If when={!!latest()?.scopeNote}><Note text={latest()?.scopeNote || ''} /></If>
        <View style={{ ...row, flexWrap: 'wrap', gap: 10, alignItems: 'stretch' }}>
          <Each of={cards()} key={card => card.id}>
            {(card) => (
              <View testID={'center-host-' + card().id} class="bg-card border border-border"
                style={{ flexGrow: 1, flexBasis: '47%', minWidth: 250, borderRadius: 10, padding: 14, gap: 8 }}>
                <View style={row}>
                  <Icon icon={card().icon} class="text-primary" size={16} />
                  <Text class="text-foreground" style={{ ...fill, ...cut, ...body }}>{card().title}</Text>
                  <Text class="text-foreground" style={{ fontSize: 19, fontWeight: 650 }}>{card().value}</Text>
                </View>
                <If when={card().series.some(valid)}><Trend card={card()} /></If>
                <If when={!!card().detail}>
                  <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 17 }}>{card().detail}</Text>
                </If>
                <If when={!!card().reason}>
                  <Text style={{ fontSize: 12, lineHeight: 17, color: warn() }}>{card().reason}</Text>
                </If>
              </View>
            )}
          </Each>
        </View>
        <If when={!!latest()?.gpus.length && !!latest()?.gpuReason}><Note text={latest()?.gpuReason || ''} /></If>
        <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
          {'约每 ' + hostInterval / 1000 + ' 秒采样，最近 ' + historySize + ' 次从左到右显示。空白表示暂无读数。' +
            '网络按收发共同峰值缩放，其他图表为 0–100%。离开办赛中心后清空。'}
        </Text>
      </If>
    </View>
  )
}
