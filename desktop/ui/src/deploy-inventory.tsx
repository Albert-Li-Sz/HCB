import { computed, reduceMotion, signal, Text, View } from 'nsh'
import { capacityBytes, deploymentCapacity, deployMemory } from './deploy-capacity'
import {
  batchLabel, batchStream, deployAgent, deployFilters, deployIP, deploymentBlock, deploymentFilter, deploymentRows, deployProgress,
  deployStage, type DeployFilter, type Deployment, type DeploymentRow,
} from './deploy-model'
import { blue, Btn, Chip, fill, good, row, Small } from './kit'
import { DeviceCheck } from './lab-devices-check'
import type { LabDevice, LabDeviceData } from './lab-devices-model'
import { confirmLab, shortSeat } from './lab-model'
import { LabSelect } from './lab-select'
import { Field, Note, Pager, size, type Props } from './parts'
import { clock } from './workspace'

const count = 12
const wrapped = { ...row, flexWrap: 'wrap' } as const
const detail = { fontSize: 12, lineHeight: 18 } as const

function MachineDetail(p: { item: DeploymentRow }) {
  const m = () => p.item.machine
  const disk = () => m().disk
  const hardware = () => [m().mac, m().nic, m().cpu, m().ram && capacityBytes(m().ram) + ' 内存', m().firmware, m().serial].filter(Boolean).join(' · ')
  const memory = computed(() => deployMemory(m()))
  const storage = () => [disk().name, disk().model, disk().size && size(disk().size), disk().serial].filter(Boolean).join(' · ')
  return (
    <View class="bg-muted" style={{ gap: 5, padding: 11, borderRadius: 7 }}>
      <Text class="text-foreground" style={detail}>{'硬件 · ' + hardware()}</Text>
      <If when={!!memory()}>
        <Text class={m().ramShortfall ? 'text-destructive' : 'text-secondary-foreground'} style={detail}>{memory()}</Text>
      </If>
      <Text class="text-foreground" style={detail}>{'目标盘 · ' + (storage() || '未选择')}</Text>
      <Text class="text-secondary-foreground" style={detail}>{[
        m().source && '启动地址 ' + m().source, '计划 ' + (m().network.address || m().network.mode), '装机回报 ' + (m().report.ip || '—'),
        'Agent 来源 ' + (p.item.agent?.ip || '—'), m().seat && '计划座位 ' + shortSeat(m().seat),
      ].filter(Boolean).join(' · ')}</Text>
      <Text class="text-secondary-foreground" style={detail}>{[
        '镜像 ' + p.item.batch.imageId, '最近回报 ' + clock(m().seenAt), m().enrollmentExpires && '授权到期 ' + clock(m().enrollmentExpires),
      ].filter(Boolean).join(' · ')}</Text>
      <If when={!!m().report.message}><Text class="text-foreground" style={detail}>{m().report.message}</Text></If>
      <If when={!m().report.checks?.length}><Small>尚未收到环境检查报告</Small></If>
      <Each of={m().report.checks ?? []}>
        {check => <Text class={check().ok ? 'text-secondary-foreground' : 'text-destructive'} style={detail}>
          {[check().ok ? '通过' : '未通过', check().name, check().detail].filter(Boolean).join(' · ')}
        </Text>}
      </Each>
    </View>
  )
}

function MachineRow(p: {
  item: DeploymentRow; checked: boolean; disabled: boolean; pick: (row: DeploymentRow, yes: boolean) => void
  allowPick: boolean; inspect: (device: LabDevice) => void
}) {
  const open = signal(false)
  const m = () => p.item.machine
  const progress = () => deployProgress(m())
  const checks = () => m().report.checks ?? []
  const passed = () => checks().filter(check => check.ok).length
  return (
    <View class="border-t border-border" style={{ paddingVertical: 10, gap: 7 }}>
      <View style={wrapped}>
        <If when={p.allowPick && p.item.eligible}>
          <DeviceCheck id={'deploy-pick-' + m().machineId} label={'选择 ' + m().machineId} checked={p.checked}
            disabled={p.disabled} set={yes => p.pick(p.item, yes)} />
        </If>
        <View style={{ ...fill, flexBasis: 192, gap: 3 }}>
          <Text class="text-foreground" style={{ fontSize: 13, fontWeight: 600 }}>
            {[m().hostname || p.item.agent?.host, deployIP(m())].filter(Boolean).join(' · ')}
          </Text>
          <Text class="text-muted-foreground" style={detail}>
            {[m().machineId, p.item.batch.name, p.item.batch.area + ' 区'].join(' · ')}
          </Text>
        </View>
        <Chip label={deployStage(m()) + (progress() >= 0 ? ' ' + progress() + '%' : '')}
          ok={m().state === 'done'} amber={m().state === 'failed'} />
        <If when={!!p.item.agent}>
          <Btn id={'deploy-agent-' + m().machineId} label="管理 Agent" disabled={p.disabled}
            press={() => { if (p.item.agent) p.inspect(p.item.agent) }} />
        </If>
        <Btn id={'deploy-more-' + m().machineId} label={open() ? '收起' : '详情'} ghost press={() => open.set(!open())} />
      </View>
      <If when={progress() >= 0 && m().state !== 'done'}>
        <View class="bg-muted" style={{ height: 4, borderRadius: 2, overflow: 'hidden' }}>
          <View style={{ height: 4, backgroundColor: blue(), clipPath: 'inset(0 ' + (100 - progress()) + '% 0 0)',
            transitionProperty: 'clip-path', transitionDuration: reduceMotion() ? 0 : 180, transitionTimingFunction: 'ease-out' }} />
        </View>
      </If>
      <View style={wrapped}>
        <Text class="text-secondary-foreground" style={{ ...detail, color: p.item.agent?.online ? good() : undefined }}>{deployAgent(p.item)}</Text>
        <If when={(m().ramShortfall ?? 0) > 0}>
          <Chip label={'内存缺口 ' + capacityBytes(m().ramShortfall!)} amber />
        </If>
        <If when={!!checks().length}><Chip label={'环境 ' + passed() + ' / ' + checks().length} amber={passed() < checks().length} ok={passed() === checks().length} /></If>
        <If when={!!p.item.warning}><Text class="text-destructive" style={detail}>{p.item.warning}</Text></If>
      </View>
      <If when={open()}><MachineDetail item={p.item} /></If>
    </View>
  )
}

export function DeployInventory(p: Props & {
  snapshot: Deployment; pending: boolean; inspect: (device: LabDevice) => void; reload: () => void
}) {
  const d = p.s.d
  const data = () => d.data() as Partial<LabDeviceData>
  const batchID = signal('')
  const query = signal('')
  const filter = signal<DeployFilter>('all')
  const minutes = signal('60')
  const page = signal(1)
  const picked = signal(new Map<string, number>())
  const options = computed(() => [{ value: '', title: '本考点全部批次' },
    ...p.snapshot.batches.map(b => ({ value: b.id, title: batchLabel(b) }))])
  const current = computed(() => p.snapshot.batches.find(b => b.id === batchID()))
  const capacity = computed(() => deploymentCapacity(p.snapshot, current(), data().now || 0))
  const rows = computed(() => deploymentRows(p.snapshot, data()))
  const view = computed(() => deploymentFilter(rows(), batchID(), query(), filter()))
  const at = () => Math.min(page(), Math.max(1, Math.ceil(view().visible.length / count)))
  const visible = computed(() => view().visible.slice((at() - 1) * count, at() * count))
  const block = computed(() => deploymentBlock(data(), current()))
  const busy = () => p.pending || d.busy() || d.unsaved()
  const validMinutes = () => /^[0-9]{1,3}$/.test(minutes().trim()) && Number(minutes()) >= 1 && Number(minutes()) <= 180
  const selected = computed(() => {
    const chosen = picked()
    return view().eligible.flatMap(({ machine: m }) => chosen.get(m.machineId) === m.revision
      ? [{ machineId: m.machineId, revision: m.revision }] : [])
  })
  const stale = () => selected().length !== picked().size
  const disabled = () => busy() || !!block() || stale() || !validMinutes() || !picked().size || picked().size > 1000
  const clear = () => picked.set(new Map())
  function refilter() {
    page.set(1)
    clear()
  }
  function pick(item: DeploymentRow, yes: boolean) {
    if (busy() || block() || !item.eligible) return
    const next = new Map(picked())
    if (yes) next.set(item.machine.machineId, item.machine.revision)
    else next.delete(item.machine.machineId)
    picked.set(next)
  }
  function command() {
    return {
      session: p.snapshot.session, revision: data().revision, deployBatchId: batchID(),
      pairArea: current()?.area, minutes: Number(minutes()), targets: selected(),
    }
  }
  function issue() {
    const revision = data().revision, b = current()
    if (disabled() || revision === undefined || !b) return
    const body = command()
    const ids = body.targets.slice(0, 4).map(t => t.machineId).join('、') + (body.targets.length > 4 ? ' 等' : '')
    const expiry = Math.min(data().pairingUntil!, data().now! + body.minutes * 60_000)
    const shortage = view().eligible.reduce((n, { machine: m }) =>
      picked().has(m.machineId) && (m.ramShortfall ?? 0) > 0 ? n + 1 : n, 0)
    const summary = '向 ' + p.snapshot.origin + ' 的「' + b.name + '」批次转交 ' + body.targets.length + ' 份单机授权。'
      + ids + '，仅限「' + data().siteName + '」' + b.area + ' 区，最晚 ' + clock(expiry)
      + ' 到期。授权后须在 Deploy 单独确认写盘，启动后仍需在每台设备核对座位。'
      + (shortage ? '所选设备中有 ' + shortage + ' 台内存不足，Deploy 将阻止写盘。' : '')
      + capacity().warning
    confirmLab(d, revision, '确认批量授权 Agent', summary, async () => {
      if (disabled() || JSON.stringify(command()) !== JSON.stringify(body)) {
        d.error.set('装机范围或设备已变化，请重新核对。')
        return
      }
      await d.perform(() => d.rpc('labDeployEnroll', { path: d.owner(), body }), '已向 Deploy 转交 ' + body.targets.length + ' 份配机授权')
      clear()
      p.reload()
    })
  }

  return (
    <View style={{ gap: 9 }}>
      <View style={wrapped}>
        <LabSelect id="deploy-batch" label="装机批次" items={options()} value={batchID()} placeholder="请选择当前批次"
          disabled={busy()} select={id => { batchID.set(id); refilter() }} />
        <View style={{ ...fill, flexBasis: 218 }}>
          <Field id="deploy-search" hint="搜索机器号、主机、IP、座位或磁盘" value={query()}
            set={value => { query.set(value); refilter() }} />
        </View>
      </View>
      <If when={!!current()}>
        <Text class="text-secondary-foreground" style={detail}>{[
          '批次 ' + current()?.id, '镜像 ' + current()?.imageId, batchStream(current()!), current()?.expiresAt && '安装授权截止 ' + clock(current()!.expiresAt),
        ].filter(Boolean).join(' · ')}</Text>
      </If>
      <If when={!!capacity().budget || !!capacity().estimate}>
        <View class="bg-muted" style={{ gap: 4, padding: 11, borderRadius: 7 }}>
          <If when={!!capacity().budget}><Text class="text-foreground" style={detail}>{capacity().budget}</Text></If>
          <If when={!!capacity().estimate}>
            <Text class="text-secondary-foreground" style={detail}>{capacity().estimate}</Text>
            <Text class="text-muted-foreground" style={detail}>{[
              capacity().deadline && (current()?.state === 'draft' ? '若现在启动，' : '') + '最早授权到期 ' + clock(capacity().deadline),
              capacity().remaining, '预计用时不含校验、写盘和重启',
            ].filter(Boolean).join(' · ')}</Text>
          </If>
        </View>
      </If>
      <If when={!!capacity().warning || capacity().shortages > 0}>
        <Note warn text={capacity().warning + (capacity().shortages
          ? (current() ? '本批' : '本考点') + '有 ' + capacity().shortages + ' 台内存不足，写盘前须通过内存检查。可在「异常」中查看单机缺口。' : '')} />
      </If>
      <View style={wrapped}>
        <Each of={deployFilters} key={item => item[0]}>
          {item => <Btn id={'deploy-filter-' + item()[0]} label={item()[1] + ' ' + view().counts[item()[0]]}
            ghost={filter() !== item()[0]} primary={filter() === item()[0]}
            press={() => { filter.set(item()[0]); refilter() }} />}
        </Each>
      </View>
      <If when={!!block()}><Note text={block()} /></If>
      <If when={!block()}>
        <If when={current()?.pool?.mode === 'seat-dynamic'}>
          <Note text="本批次先通过 DHCP 联网。请为每台机器授权，绑定座位后再切换到对应 IP。" />
        </If>
        <View style={wrapped}>
          <DeviceCheck id="deploy-pick-all" label="选中本批次所有筛选结果中的可授权设备"
            checked={!!picked().size && !stale() && picked().size === view().eligible.length}
            mixed={!!picked().size && picked().size < view().eligible.length}
            disabled={busy() || !view().eligible.length || view().eligible.length > 1000}
            set={yes => picked.set(new Map(yes ? view().eligible.map(({ machine }) => [machine.machineId, machine.revision]) : []))}>
            <Small>{'勾选筛选内可授权的 ' + view().eligible.length + ' 台'}</Small>
          </DeviceCheck>
          <If when={!!picked().size}><Btn id="deploy-clear" label="清空" ghost press={clear} /></If>
          <Field id="deploy-minutes" hint="有效期（分钟）" width={90} value={minutes()} set={minutes.set} />
          <Small>分钟</Small>
          <Btn id="deploy-issue" primary label={'授权 ' + selected().length + ' 台'} disabled={disabled()} press={issue} />
        </View>
        <If when={stale()}><Note warn text="清单已有变化，请清空选择后重新勾选。" /></If>
        <If when={!validMinutes() || picked().size > 1000}><Note warn text="单批最多 1000 台，有效期为 1 至 180 分钟，且不超过配机窗口。" /></If>
      </If>
      <If when={!visible().length}>
        <Note text={rows().length ? '没有符合条件的装机设备。' : '请在 Deploy 控制台将已通过网络启动的机器加入本考点的批次。'} />
      </If>
      <Each of={visible()} key={item => item.machine.machineId}>
        {item => <MachineRow item={item()} allowPick={!block()} checked={picked().get(item().machine.machineId) === item().machine.revision}
          disabled={busy()} pick={pick} inspect={p.inspect} />}
      </Each>
      <If when={view().visible.length > count}><Pager at={at()} next={at() * count < view().visible.length} set={page.set} /></If>
    </View>
  )
}
