import { batch, cleanup, computed, effect, signal, Text, untracked, View } from 'nsh'
import { Input } from 'nsh/base'
import { copyText } from './clipboard'
import { Btn, fill, H2, row } from './kit'
import { LabRemoteAsset } from './lab-remote-asset'
import {
  canRunLab, isLabRemoteSuccess, labAssetAddress, labAssetLocation, labAssetSummary, labBatchBody, labOperation,
  labOSLabel, labRpcByKind, labTargetsCurrent, maxLabTargets, validateLabAsset,
  type LabAsset, type LabBatch, type LabBatchStatus, type LabOS, type LabRemoteKind, type LabResult,
} from './lab-remote-state'
import { LabRemoteTerminal } from './lab-remote-terminal'
import { Field, Line, Note, Pick, Table, type Props } from './parts'
import type { RecordData } from './workspace'

const operations: LabRemoteKind[] = ['connect', 'terminal', 'command', 'upload', 'download']
const systems: LabOS[] = ['windows', 'linux']
const defaults = { connect: 15, command: 60, upload: 300, download: 300, terminal: 15 }
const bar = { ...row, flexWrap: 'wrap' as const }
const knownStatuses: Record<string, string> = {
  ok: '成功', success: '成功', connected: '已连接', error: '失败', failed: '失败', timeout: '已超时',
  skipped: '已跳过', unknown: '远端结果未知', outcome_unknown: '远端结果未知', canceled: '已取消', cancelled: '已取消', not_started: '未开始',
}
const reasons: Record<string, string> = {
  unreachable: '无法连接主机', connection_timeout: '连接超时', host_key_unknown: '主机身份尚未信任',
  host_key_changed: '主机身份已变化', host_key_revoked: '主机身份已撤销', host_key_rejected: '主机身份校验未通过',
  auth_failed: '远端认证失败', agent_empty: '本机 SSH 身份代理没有可用身份', agent_unavailable: '本机 SSH 身份代理不可用',
  destination_exists: '同名目标已存在', source_changed: '本地源文件已变化', verification_failed: '传输校验失败',
}

type Job = { contest: string; plan: LabBatch; status: LabBatchStatus }
type Terminal = { contest: string; title: string; asset: LabAsset }
type LocalChoice = { token: string; name: string }

function resultDetail(result: LabResult) {
  return [reasons[result.code] || result.code, result.message, result.exitCode == null ? '' : '退出码 ' + result.exitCode,
    result.bytes == null ? '' : result.bytes + ' 字节', result.localPath, result.remotePath,
    result.truncated ? '输出已截断' : ''].filter(Boolean).join('\n')
}

export function LabRemote(p: Props) {
  const d = p.s.d
  const context = () => JSON.stringify([d.base(), d.user(), d.owner(), d.data().siteId])
  const call = (contest: string, name: string, body: RecordData) => d.rpc(name, { path: contest, body })
  const inventory = computed<LabAsset[]>(() => {
    const { assets } = d.data()
    return Array.isArray(assets) ? assets.filter((asset) => asset && typeof asset.id === 'string') : []
  })
  const can = (kind: LabRemoteKind) => !!d.owner() && canRunLab(kind, d.data().permissions)
  const manage = () => !!d.owner() && d.data().permissions?.manage === true
  const room = signal(''), zone = signal(''), system = signal('')
  const selected = signal(new Set<string>())
  const mode = signal<LabRemoteKind | null>(null)
  const activeTerminal = signal<Terminal | null>(null)
  const terminal = () => {
    const session = activeTerminal()
    return session && can('terminal') && session.contest === d.owner() && labTargetsCurrent([session.asset], inventory())
      ? session : null
  }
  const editor = signal<{ original: LabAsset | null; revision: unknown } | null>(null)
  const message = signal('')
  const working = signal(false), canceling = signal(false), picking = signal(false)
  const job = signal<Job | null>(null)
  const concurrency = signal('4'), timeout = signal('15'), os = signal<LabOS>('linux')
  const trialId = signal('')
  const command = signal(''), remotePath = signal(''), overwrite = signal(false)
  const local = signal<LocalChoice | null>(null)
  const lastTargets = computed(() => inventory().filter((asset) => selected().has(asset.id)))
  const matching = computed(() => inventory().filter((asset) =>
    (!room() || room() === asset.room) && (!zone() || zone() === asset.zone) && (!system() || system() === asset.os)))
  const filteredSelection = computed(() => new Set([...lastTargets(), ...matching()].map((asset) => asset.id)))
  const scope = computed(() => {
    const targets = lastTargets()
    return mode() === 'command' ? targets.filter((asset) => asset.os === os()) : targets
  })
  const trialTarget = () => scope().find((asset) => asset.id === trialId()) ?? scope()[0]
  const running = () => working() || job()?.status.state === 'running'
  const available = () => operations.filter(can)
  let alive = true
  let previous = context()
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function stopTracking() {
    generation++
    clearTimeout(timer)
    const current = job()
    if (current?.status.state === 'running') {
      void call(current.contest, 'labRemoteCancel', { id: current.status.id }).catch(() => {})
    }
    job.set(null)
    working.set(false)
    canceling.set(false)
  }

  effect(() => {
    const current = context()
    const changed = current !== previous
    const closeTerminal = !!activeTerminal() && !terminal()
    const currentJob = job()
    const closeJob = currentJob && !can(currentJob.plan.kind)
    if (!changed && !closeTerminal && !closeJob) return
    previous = current
    // Revoke synchronously, without subscribing to the fields being reset
    // or rendering a partially cleared terminal and task list.
    untracked(() => batch(() => {
      if (changed || closeJob) stopTracking()
      if (changed || closeTerminal) activeTerminal.set(null)
      if (changed) {
        selected.set(new Set())
        editor.set(null)
        mode.set(null)
        trialId.set('')
        command.set('')
        local.set(null)
        remotePath.set('')
        message.set('')
      } else message.set(closeJob ? '远程操作权限已变更，已关闭任务结果' : '终端已关闭，请重新核对比赛、资产与岗位权限')
    }))
  })

  cleanup(() => {
    alive = false
    stopTracking()
  })

  function changeSelection(id: string) {
    const next = new Set(lastTargets().map((asset) => asset.id))
    if (next.has(id)) next.delete(id)
    else if (next.size < maxLabTargets) next.add(id)
    else {
      message.set('每批最多选择 ' + maxLabTargets + ' 台设备')
      return
    }
    selected.set(next)
  }

  function setMode(kind: LabRemoteKind) {
    if (!can(kind)) return
    if (kind === 'terminal') {
      if (lastTargets().length === 1) confirmTerminal(lastTargets()[0])
      return
    }
    if (mode() === kind) return
    mode.set(kind)
    timeout.set(String(defaults[kind]))
    if (kind === 'command') os.set(lastTargets()[0]?.os ?? 'linux')
    local.set(null)
    overwrite.set(false)
    message.set('')
  }

  function targetText(targets: LabAsset[]) {
    const contest = d.contest()
    const withinContest = contest && Date.parse(contest.beginAt) <= Date.now() && Date.now() < Date.parse(contest.endAt)
    const published = d.data().published
    const assigned = published?.teams ?? d.data().teams
    const teams = new Map((Array.isArray(assigned) ? assigned : [])
      .filter((team) => team?.seat && team.name).map((team) => [team.seat, team.name]))
    const lines = targets.map((asset) => [labAssetSummary(asset), withinContest && teams.get(asset.seat)].filter(Boolean).join(' · '))
    return [contest?.title, targets.length + ' 台已批准设备', ...(withinContest ? ['比赛进行中，请核对可能受影响的队伍和机位。'] : []),
      ...lines].filter(Boolean).join('\n')
  }

  function confirmTerminal(asset: LabAsset) {
    const snapshot = context()
    const target = { ...asset }
    d.question('确认打开单机终端', targetText([target]), () => {
      if (!alive || context() !== snapshot || !can('terminal') || !labTargetsCurrent([target], inventory()) || activeTerminal()) {
        if (alive) message.set('比赛、权限或资产已变化，请重新选择')
        return
      }
      activeTerminal.set({ contest: d.owner(), title: d.contest()?.title || '', asset: target })
      message.set('')
    })
  }

  async function pick(kind: 'upload' | 'uploadFolder' | 'download') {
    const scopeKey = context(), contest = d.owner(), action = mode()
    picking.set(true)
    message.set('')
    try {
      const response = await call(contest, 'labRemotePick', { mode: kind })
      if (!alive || context() !== scopeKey || mode() !== action || response.canceled) return
      if (!response.token || !response.name) throw Error('未收到本地文件选择结果')
      local.set({ token: response.token, name: response.name })
    } catch (error) {
      if (alive && context() === scopeKey) message.set((error as Error).message)
    } finally {
      if (alive) picking.set(false)
    }
  }

  function createPlan(single: boolean): LabBatch | null {
    const kind = mode()
    const singleTarget = single ? trialTarget() : undefined
    const targets = single ? singleTarget ? [singleTarget] : [] : scope()
    const parallel = Number(concurrency()), seconds = Number(timeout())
    if (!kind || kind === 'terminal' || !can(kind) || !targets.length || targets.length > maxLabTargets
      || !/^\d+$/.test(concurrency()) || parallel < 1 || parallel > 16
      || !/^\d+$/.test(timeout()) || seconds < 1 || seconds > 1800) return null
    const basic = { kind, targets: targets.map((asset) => ({ ...asset })), concurrency: Math.min(parallel, targets.length), timeoutSeconds: seconds }
    if (kind === 'command') {
      const input = command()
      return input.trim() && !input.includes('\0') && new TextEncoder().encode(input).length <= 8192
        ? { ...basic, os: os(), command: input } : null
    }
    if (kind === 'connect') return basic
    const file = local(), path = remotePath().trim()
    if (!file || !path || path.includes('\0')) return null
    return { ...basic, localToken: file.token, localName: file.name, remotePath: path, overwrite: overwrite() }
  }

  function confirmPlan(plan: LabBatch, trial = false) {
    const snapshot = context()
    const title = trial ? '确认先试一台' : '确认' + labOperation[plan.kind]
    const options = [
      '并发 ' + plan.concurrency + ' · 每台超时 ' + plan.timeoutSeconds + ' 秒',
      plan.command ? '命令  ' + JSON.stringify(plan.command) : '',
      plan.localName ? '本地  ' + plan.localName + '\n远端  ' + plan.remotePath : '',
      plan.kind === 'upload' ? (plan.overwrite ? '同名目标将被覆盖。' : '同名目标会跳过。') : '',
    ].filter(Boolean).join('\n')
    d.question(title, options + '\n\n' + targetText(plan.targets), () => {
      if (!alive || context() !== snapshot || !can(plan.kind) || !labTargetsCurrent(plan.targets, inventory())) {
        if (alive) message.set('比赛、权限或资产已变化，请重新核对目标')
        return
      }
      if (!running()) void start(plan, d.owner())
    })
  }

  async function start(plan: LabBatch, contest: string) {
    const turn = ++generation
    working.set(true)
    message.set('')
    job.set(null)
    try {
      const status = await call(contest, labRpcByKind[plan.kind], labBatchBody(plan)) as LabBatchStatus
      if (!status.id) throw Error('未收到远程任务编号')
      if (!alive || turn !== generation) {
        if (status.state === 'running') void call(contest, 'labRemoteCancel', { id: status.id }).catch(() => {})
        return
      }
      const current = { contest, plan, status }
      job.set(current)
      if (status.state === 'running') void poll(current, turn)
    } catch (error) {
      if (alive && turn === generation) message.set((error as Error).message)
    } finally {
      if (alive && turn === generation) working.set(false)
    }
  }

  async function poll(current: Job, turn: number) {
    if (!alive || turn !== generation || job()?.status.state !== 'running') return
    let wait = 650
    try {
      const status = await call(current.contest, 'labRemotePoll', { id: current.status.id }) as LabBatchStatus
      if (!alive || turn !== generation || job()?.status.state !== 'running') return
      if (status.id !== current.status.id) throw Error('远程任务编号不匹配')
      job.set({ ...current, status: { ...status, cancelRequested: status.cancelRequested || job()?.status.cancelRequested } })
      message.set(status.error || '')
      if (status.state !== 'running') return
    } catch (error) {
      if (!alive || turn !== generation) return
      message.set('无法确认任务状态，仍可请求取消。' + (error as Error).message)
      wait = 2500
    }
    timer = setTimeout(() => void poll(current, turn), wait)
  }

  async function cancel() {
    const current = job(), turn = generation
    if (!current || current.status.state !== 'running' || canceling()) return
    canceling.set(true)
    try {
      const status = await call(current.contest, 'labRemoteCancel', { id: current.status.id }) as LabBatchStatus
      if (!alive || turn !== generation || job()?.status.state !== 'running') return
      job.set({ ...current, status: { ...status, cancelRequested: status.cancelRequested || job()?.status.cancelRequested } })
      message.set(status.error || '')
      if (status.state !== 'running') clearTimeout(timer)
    } catch (error) {
      if (alive && turn === generation) message.set((error as Error).message)
    } finally {
      if (alive && turn === generation) canceling.set(false)
    }
  }

  function changeAsset(original: LabAsset | null, asset: LabAsset | null, revision: unknown) {
    const snapshot = context()
    const title = !asset ? '确认移除已批准资产' : original ? '确认更新已批准资产' : '确认登记已批准资产'
    const detail = [d.contest()?.title, original ? labAssetSummary(original) : '', asset ? labAssetSummary(asset) : '',
      asset ? '仅登记学校已批准并授权管理的机房设备。' : '该设备将从本场远程工具的批准清单移除。'].filter(Boolean).join('\n')
    d.question(title, detail, async () => {
      if (!alive || context() !== snapshot || !manage() || revision !== d.data().revision
        || (original && !labTargetsCurrent([original], inventory()))) {
        if (alive) message.set('比赛或资产清单已变化，请刷新后重新编辑')
        return
      }
      if (asset) {
        const problem = validateLabAsset(asset, inventory(), original?.id)
        if (problem) { message.set(problem); return }
      }
      const assets = original
        ? inventory().flatMap((item) => item.id !== original.id ? [item] : asset ? [asset] : [])
        : [...inventory(), asset!]
      if (await d.act('workstations/lab', { revision, action: 'assets', assets }, '已保存') && alive && context() === snapshot) {
        editor.set(null)
        selected.set(new Set(lastTargets().map((item) => item.id)))
      }
    })
  }

  function showResult(result?: LabResult) {
    if (!result) return '等待逐机结果'
    return job()?.plan.kind === 'connect' && isLabRemoteSuccess(result)
      ? '身份、连接和认证已通过' : knownStatuses[result.status] || result.status
  }

  function reportFiles() {
    const current = job()
    if (!current) return
    const field = (value: unknown) => String(value ?? '').replace(/[\t\r\n]/g, ' ').replace(/^\s*[=+@-]/, "'$&")
    const results = new Map(current.status.results?.map((item) => [item.assetId, item]))
    const lines = current.plan.targets.map((asset) => {
      const result = results.get(asset.id)
      return [d.contest()?.title, asset.room, asset.zone, asset.seat, asset.id, showResult(result), result?.code,
        result?.localPath, result?.remotePath, result?.bytes].map(field).join('\t')
    })
    void copyText(['比赛\t机房\t座区\t座位\t资产\t状态\t原因\t本地路径\t远端路径\t字节数', ...lines].join('\n'), p.s.say, '已复制逐机传输清单')
  }

  const filterItems = (key: 'room' | 'zone') => [{ id: '', name: '全部' }, ...Array.from(new Set(inventory().map((asset) => asset[key])))
    .filter(Boolean).sort().map((name) => ({ id: name, name }))]
  const planReady = () => !!createPlan(false) && !running() && !picking()
  function startPreview(single: boolean) {
    const plan = createPlan(single)
    if (plan && !running()) confirmPlan(plan, single)
  }

  return (
    <View testID="lab-remote" style={{ gap: 12, minWidth: 0 }}>
      <H2>远程工具</H2>
      <If when={!!message()}><Note text={message()} warn /></If>
      <If when={!available().length && !manage()}><Note text="当前岗位没有本场机房远程工具权限。" /></If>
      <If when={available().length > 0 || manage()}>
        <View style={bar}>
          <Text class="text-secondary-foreground" style={{ fontSize: 13 }}>{'已选 ' + lastTargets().length + ' 台已批准设备'}</Text>
          <If when={manage()}><Btn id="lab-asset-add" label="登记已批准资产" disabled={d.busy() || !!editor()} press={() => editor.set({ original: null, revision: d.data().revision })} /></If>
          <Btn id="lab-select-none" ghost label="清空选择" disabled={!lastTargets().length} press={() => selected.set(new Set())} />
        </View>
        <If when={manage() && !!editor()}>
          <LabRemoteAsset original={editor()!.original} inventory={inventory()} busy={d.busy()}
            save={(asset) => changeAsset(editor()!.original, asset, editor()!.revision)} cancel={() => editor.set(null)} />
        </If>
        <If when={inventory().length > 0}>
          <Pick id="lab-filter-room" title="机房" value={room()} set={room.set} items={filterItems('room')} />
          <Pick id="lab-filter-zone" title="座区" value={zone()} set={zone.set} items={filterItems('zone')} />
          <View style={bar}>
            <Btn id="lab-filter-all" label="全部系统" primary={system() === ''} press={() => system.set('')} />
            <Each of={systems} key={(value) => value}>{(value) => <Btn id={'lab-filter-' + value()} label={labOSLabel(value())}
              primary={system() === value()} press={() => system.set(value())} />}</Each>
            <Btn id="lab-select-filter" label={'勾选筛选结果（' + matching().length + '）'}
              disabled={!matching().length || filteredSelection().size > maxLabTargets}
              press={() => selected.set(filteredSelection())} />
          </View>
        </If>
        <Table items={matching().map((asset) => ({ ...asset, search: labAssetSummary(asset) }))} empty="没有匹配的已批准设备">
          {(entry) => {
            const asset = () => entry() as LabAsset
            return (
              <Line title={[asset().id, labAssetLocation(asset())].filter(Boolean).join(' · ')}
                hint={labOSLabel(asset().os) + ' · ' + labAssetAddress(asset())}>
                <View style={bar}>
                  <Btn id={'lab-select-' + asset().id} label={selected().has(asset().id) ? '已勾选' : '勾选'}
                    primary={selected().has(asset().id)} press={() => changeSelection(asset().id)} />
                  <If when={manage()}>
                    <Btn id={'lab-edit-' + asset().id} label="编辑" disabled={d.busy() || !!editor()}
                      press={() => editor.set({ original: asset(), revision: d.data().revision })} />
                    <Btn id={'lab-remove-' + asset().id} label="移除" danger disabled={d.busy() || !!editor()}
                      press={() => changeAsset(asset(), null, d.data().revision)} />
                  </If>
                </View>
              </Line>
            )
          }}
        </Table>
        <View style={bar}>
          <Each of={available()} key={(value) => value}>{(kind) => (
            <Btn id={'lab-mode-' + kind()} label={labOperation[kind()]} primary={mode() === kind()}
              disabled={kind() === 'terminal' ? lastTargets().length !== 1 || !!terminal() : !lastTargets().length || running() || picking()}
              press={() => setMode(kind())} />
          )}</Each>
        </View>
        <If when={lastTargets().length > 1 && can('terminal')}><Note text="打开终端时请只勾选一台设备。" /></If>
      </If>
      <If when={!!terminal()}>
        <LabRemoteTerminal asset={terminal()!.asset} contest={terminal()!.title} contestId={terminal()!.contest}
          close={() => activeTerminal.set(null)} rpc={d.rpc} />
      </If>
      <If when={!!mode() && can(mode()!) && lastTargets().length > 0}>
        <View class="bg-card border border-border" style={{ borderRadius: 8, padding: 12, gap: 9 }}>
          <H2>{labOperation[mode()!] + ' · ' + scope().length + ' 台'}</H2>
          <If when={mode() === 'command'}>
            <View style={bar}>
              <Each of={systems} key={(value) => value}>{(value) => (
                <Btn id={'lab-command-' + value()} label={labOSLabel(value()) + '（' + lastTargets().filter((asset) => asset.os === value()).length + '）'}
                  primary={os() === value()} press={() => os.set(value())} />
              )}</Each>
            </View>
            <Input testID="lab-command-input" accessibilityLabel="输入所选系统的命令" value={command()}
              multiline submitBehavior="newline" autoCorrect={false} maxLength={8192} placeholder="输入所选系统的命令"
              class="border border-border focus-visible:border-primary text-foreground" style={{ height: 79, padding: 8, borderRadius: 7 }}
              onChange={(e) => command.set(e.value)} />
            <If when={new TextEncoder().encode(command()).length > 8192}><Note text="命令超过 8192 字节。" warn /></If>
          </If>
          <If when={mode() === 'upload' || mode() === 'download'}>
            <View style={bar}>
              <Btn id="lab-pick-local" label={mode() === 'upload' ? '选择本地文件' : '选择本地保存目录'} disabled={picking()}
                press={() => void pick(mode() === 'upload' ? 'upload' : 'download')} />
              <If when={mode() === 'upload'}>
                <Btn id="lab-pick-folder" label="选择本地目录" disabled={picking()} press={() => void pick('uploadFolder')} />
              </If>
            </View>
            <If when={!!local()}><Note text={'已选择 ' + local()!.name} /></If>
            <View style={{ minHeight: 36 }}><Field id="lab-remote-path" hint="远端完整路径" value={remotePath()} set={remotePath.set} /></View>
            <If when={mode() === 'upload'}>
              <View style={bar}>
                <Btn id="lab-overwrite" label={overwrite() ? '同名时覆盖' : '同名时跳过'} danger={overwrite()}
                  press={() => overwrite.set(!overwrite())} />
              </View>
            </If>
          </If>
          <View style={bar}>
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>最大并发</Text>
            <Field id="lab-concurrency" hint="1–16" width={68} value={concurrency()} set={concurrency.set} />
            <Text class="text-muted-foreground" style={{ fontSize: 12 }}>每台超时（秒）</Text>
            <Field id="lab-timeout" hint="1–1800" width={76} value={timeout()} set={timeout.set} />
          </View>
          <If when={mode() === 'command' && scope().length > 1}>
            <Pick id="lab-trial-device" title="试运行设备" items={scope().map((asset) => ({ id: asset.id, name: asset.seat || asset.id }))}
              value={trialTarget()?.id || ''} set={trialId.set} />
          </If>
          <View style={bar}>
            <If when={mode() === 'command' && scope().length > 1}>
              <Btn id="lab-preview-single" label={'先试一台 · ' + (trialTarget()?.seat || trialTarget()?.id || '')}
                disabled={!planReady()} press={() => startPreview(true)} />
            </If>
            <Btn id="lab-preview" label="核对操作范围" primary disabled={!planReady()} press={() => startPreview(false)} />
          </View>
        </View>
      </If>
      <If when={working()}><Note text="正在建立远程任务" /></If>
      <If when={!!job()}>
        <View style={{ gap: 8 }}>
          <View style={bar}>
            <H2>{labOperation[job()!.plan.kind] + ' · ' + job()!.plan.targets.length + ' 台'}</H2>
            <Text class="text-muted-foreground" style={{ fontSize: 13 }}>{job()!.status.state === 'done' ? '已结束'
              : job()!.status.state === 'canceled' ? '已取消' : job()!.status.cancelRequested ? '正在取消' : '进行中'}</Text>
            <If when={job()!.status.state === 'running'}>
              <Btn id="lab-job-cancel" label="取消任务" danger disabled={canceling() || job()!.status.cancelRequested}
                press={() => void cancel()} />
            </If>
            <If when={!running() && (job()!.plan.kind === 'upload' || job()!.plan.kind === 'download')}>
              <Btn id="lab-report-files" label="复制传输清单" press={reportFiles} />
            </If>
          </View>
          <Table items={job()!.plan.targets.map((asset) => ({ ...asset, search: labAssetSummary(asset) }))} empty="没有记录">
            {(entry) => {
              const asset = () => entry() as LabAsset
              const result = () => job()!.status.results?.find((item) => item.assetId === asset().id)
              const retry = () => {
                const current = job()
                if (current && !running()) confirmPlan({ ...current.plan, targets: [{ ...asset() }], concurrency: 1 })
              }
              return (
                <View class="border-b border-border" style={{ padding: 12, gap: 6 }}>
                  <View style={bar}>
                    <View style={fill}><H2>{asset().seat || asset().id}</H2></View>
                    <Text class="text-secondary-foreground" style={{ fontSize: 13 }}>{showResult(result())}</Text>
                    <If when={!!result() && !isLabRemoteSuccess(result()!) && !running() && job()!.plan.kind !== 'command' && can(job()!.plan.kind)}>
                      <Btn id={'lab-retry-' + asset().id} label={job()!.plan.kind === 'connect' ? '重新检查此机' : '重试此机'} press={retry} />
                    </If>
                  </View>
                  <If when={!!result()}>
                    <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 18 }}>{resultDetail(result()!)}</Text>
                    <If when={!!result()!.stdout}><ResultOutput label="标准输出" value={result()!.stdout!} /></If>
                    <If when={!!result()!.stderr}><ResultOutput label="标准错误" value={result()!.stderr!} /></If>
                  </If>
                </View>
              )
            }}
          </Table>
        </View>
      </If>
    </View>
  )
}

function ResultOutput(p: { label: string; value: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text class="text-muted-foreground" style={{ fontSize: 12 }}>{p.label}</Text>
      <Input accessibilityLabel={p.label} value={p.value} readonly multiline class="bg-muted text-foreground"
        style={{ height: 84, padding: 6, borderRadius: 6, fontFamily: 'monospace', fontSize: 12 }} />
    </View>
  )
}
