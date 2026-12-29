import { cleanup, computed, effect, openUrl, signal, View } from 'nsh'
import { DeviceCheck } from './lab-devices-check'
import { DeployPanel } from './deploy-panel'
import { LabSelect } from './lab-select'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import {
  activeDevice, admissionLabel, boundDevice, bySeat, deviceIssue, deviceName, deviceStage, devicesInArea, eligible, logoDataURL, pairingOperation,
  roomPackages, roomPackageURL, sameDeviceTarget, scopeName, type LabDevice, type LabDeviceData, type LabDeviceOperation, type LabDeviceSettings,
} from './lab-devices-model'
import { LabWaitingPreview } from './lab-devices-preview'
import { LabDeviceSettingsPanel } from './lab-devices-settings'
import { shortSeat, areaName, confirmLab, labPath, teamLabel } from './lab-model'
import { Field, Line, Note, Pager, type Props } from './parts'
import { clock } from './workspace'

const pageSize = 20
const filters = [
  ['all', '全部'], ['issue', '只看异常'], ['pending', '待批准'], ['unbound', '待绑座'], ['waiting', '候赛中'],
  ['released', '已放行待启动'], ['browser', '浏览器已启动'], ['desktop', '桌面已打开'], ['failed', '启动失败'],
  ['opened', '已登录 Hydro'], ['unguarded', '未进入强制候赛'], ['offline', '离线'],
] as const
type DeviceFilter = typeof filters[number][0]
type ReleaseScope = 'selected' | 'area' | 'all'

const actions: Record<LabDeviceOperation, [string, string, string]> = {
  approve: ['批准设备', '这些设备在配机窗口内可以申请绑定座位。', '已批准所选设备'],
  revoke: ['撤销设备', '所选设备的本场授权将被撤销。已入场的队伍可能需要通过换机恢复。', '已撤销所选设备'],
  unbind: ['解绑并保留设备', '本机仍获准在配机窗口内重新绑定，原座位放行设置将清除。故障机请改用「换机」中的「故障解绑」。', '已解除座位绑定'],
  hold: ['暂缓开放', '这些机位将等待解除暂缓。实际入场以设备回报为准。', '已设置暂缓开放'],
  release: ['立即放行', '这些机位将获准打开桌面。实际入场以设备回报为准。', '已保存放行指令'],
  follow: ['恢复放行计划', '清除逐机的暂缓或提前放行，重新应用本场放行计划。', '已恢复放行计划'],
  manual: ['允许手动登录', '本机获准入场后可手动登录，请核对账号属于该座位对应的队伍。', '已允许本机手动登录'],
}

export function LabDevices(p: Props) {
  const d = p.s.d
  const data = () => d.data() as Partial<LabDeviceData>
  const fallback: LabDeviceSettings = { title: d.contest()?.title ?? '', english: '', policy: 'auto', gate: 'manual', minutes: 0 }
  const settings = () => data().settings ?? fallback
  const devices = computed(() => [...(data().devices ?? [])].sort((a, b) => bySeat(a, b) || deviceName(a).localeCompare(deviceName(b))))
  const byID = computed(() => new Map(devices().map(device => [device.id, device])))
  const published = computed(() => {
    const { published: draft, agentAreas } = data()
    if (!draft || !agentAreas) return draft
    const allowed = new Set(agentAreas)
    return { areas: draft.areas.filter(area => allowed.has(area.code)), teams: draft.teams.filter(team => allowed.has(team.area)) }
  })
  const teamsBySeat = computed(() => new Map((published()?.teams ?? []).filter(team => team.seat).map(team => [team.seat, team])))
  const canUse = () => data().enabled !== false
  const canPair = () => canUse() && !!data().permissions?.pair
  const canDeploy = () => canPair() && !!data().siteId && !!data().agentAreas?.length && Array.isArray(data().deployBatches)
    && !!data().operator && data().siteRevision !== undefined
  const canRelease = () => canUse() && !!data().permissions?.release
  const blocked = () => d.busy() || d.unsaved()
  const pairing = () => (data().now ?? 0) > 0 && (data().pairingUntil ?? 0) > (data().now ?? 0)
  const pairingMinutes = signal('30')
  const setup = signal(false)
  function download(platform: string) {
    if (!canPair()) return
    const url = roomPackageURL(d.base(), d.owner(), platform, data().siteId)
    if (!url) return d.error.set('请重新连接比赛站点并打开本场比赛。')
    void openUrl(url).catch(() => d.error.set('无法打开下载链接，请检查系统默认浏览器。'))
  }
  const pairingDuration = () => /^[0-9]+$/.test(pairingMinutes().trim())
    && Number(pairingMinutes()) >= 1 && Number(pairingMinutes()) <= 180

  const filter = signal<DeviceFilter>('all')
  const query = signal('')
  const inspected = signal('')
  const area = signal('')
  const approvalArea = signal('')
  const at = signal(1)
  const scope = signal<ReleaseScope>('selected')
  const selection = signal(new Set<string>())
  const picked = computed(() => devices().filter(device => selection().has(device.id)))
  const areas = computed(() => (published()?.areas ?? []).map(item => ({ value: item.code, title: areaName(item) })))
  const activeArea = () => areas().find(item => item.value === area())
  const local = computed(() => devicesInArea(devices(), published(), activeArea()?.value ?? ''))
  const matches = computed(() => {
    const needle = query().trim().toLowerCase()
    if (inspected()) return local().filter(device => device.id === inspected() && device.machineId === query())
    return local().filter(device => {
      return !needle || [device.seat, device.host, device.os, device.ip, device.id, device.machineId, teamsBySeat().get(device.seat)?.name ?? '']
        .some(text => (text ?? '').toLowerCase().includes(needle))
    })
  })
  const listed = computed(() => matches().filter(device => filter() === 'all' ||
    (filter() === 'issue' ? deviceIssue(device) : deviceStage(device) === filter())))
  const page = () => Math.min(at(), Math.max(1, Math.ceil(listed().length / pageSize)))
  const visible = computed(() => listed().slice((page() - 1) * pageSize, page() * pageSize))
  const selectedOnPage = () => visible().filter(device => selection().has(device.id)).length
  const source = signal('')
  const spare = signal('')
  const from = () => byID().get(source())
  const to = () => byID().get(spare())
  const spares = computed(() => devices().filter(device => device.state === 'unbound' && !device.seat
    && (!device.pairArea || from()?.seat.startsWith(device.pairArea + '-')))
    .map(device => ({ value: device.id, title: deviceName(device) + ' · ' + device.id.slice(0, 8) + (device.online ? '' : ' · 离线') })))
  const preview = signal(false)
  const previewID = signal('')
  const previewTeam = computed(() => (published()?.teams ?? []).find(team => team.id === previewID()))
  const loadedLogo = signal<{ source: string; url: string } | null>(null)
  const logoSource = computed(() => {
    const school = preview() && previewTeam()?.school
    const revision = data().revision
    const logo = school ? (data().publishedLogos ?? data().logos)?.[school] : undefined
    return school && logo?.status === 'matched' && !logoDataURL(logo.url) && revision !== undefined
      ? JSON.stringify([d.owner(), revision, school, logo.url]) : ''
  })
  let imageRead = 0
  cleanup(() => { imageRead++ })
  effect(() => {
    const value = logoSource()
    const request = ++imageRead
    if (!value) return
    const [owner, revision, school] = JSON.parse(value) as [string, number, string]
    void Promise.resolve().then(async () => {
      if (request !== imageRead || d.owner() !== owner) return
      const response = await d.post(labPath, { revision, action: 'logo', school })
      if (request === imageRead && d.owner() === owner) {
        loadedLogo.set({ source: value, url: logoDataURL(response.url) })
      }
    }).catch(() => {})
  })
  function previewLogo(school: string) {
    const logo = (data().publishedLogos ?? data().logos)?.[school]
    const loaded = loadedLogo()
    return logo?.status === 'matched' && loaded?.source === logoSource() && school === previewTeam()?.school
      ? { ...logo, url: loaded.url } : logo
  }

  function changeSelection(ids: string[], checked: boolean) {
    const next = new Set(selection())
    for (const id of ids) {
      if (checked) next.add(id)
      else next.delete(id)
    }
    selection.set(next)
  }

  const releaseTargets = computed(() => scope() === 'all' ? devices()
    : scope() === 'area' ? (activeArea() ? local() : []) : picked())
  const scopeLabel = () => scope() === 'all' ? data().siteId ? '本考点' : '全场' : scope() === 'area' ? activeArea()?.title || '当前区域' : '所选设备'
  // Several controls refer to the same eligibility list on every render.
  // Cache by operation so selection changes do not trigger repeated scans.
  const eligibleTargets = Object.fromEntries((Object.keys(actions) as LabDeviceOperation[]).map(op => [op, computed(() => {
    const isPairing = pairingOperation(op)
    const options = settings(), seats = teamsBySeat()
    return (op === 'manual' || isPairing ? picked() : releaseTargets())
      .filter(device => eligible(device, op, options) && (isPairing || seats.has(device.seat)))
  })]))
  const targets = (op: LabDeviceOperation) => eligibleTargets[op]()

  function inspectAgent(device: LabDevice) {
    if (!canDeploy() || !device.machineId || byID().get(device.id)?.machineId !== device.machineId) return
    selection.set(new Set())
    scope.set('selected')
    filter.set('all')
    area.set('')
    inspected.set(device.id)
    query.set(device.machineId)
    at.set(1)
    preview.set(false)
    source.set('')
  }

  function send(op: LabDeviceOperation) {
    const allowed = pairingOperation(op) ? canPair : canRelease
    const found = targets(op)
    const revision = data().revision
    if (!allowed() || blocked() || revision === undefined || !found.length || (op === 'manual' && picked().length !== 1)) return
    const [title, detail, success] = actions[op]
    const pairArea = op === 'approve' ? approvalArea() : ''
    if (pairArea && !areas().some(item => item.value === pairArea)) {
      d.error.set('已发布区域有变化，请重新选择允许配机的区域。')
      return
    }
    const inScope = op === 'manual' || pairingOperation(op) ? '所选设备' : scopeLabel()
    const offline = found.filter(device => !device.online).length
    const active = found.filter(device => device.state === 'opened').length
    const names = found.slice(0, 8).map(scopeName).join('、')
    const list = names + (found.length > 8 ? ' 等' : '')
    const context = inScope + '中符合条件的 ' + found.length + ' 台' + (offline ? '，其中离线 ' + offline + ' 台' : '')
      + (active ? '，已登录 ' + active + ' 台' : '') + '。' + list + '。'
    const pairingNotice = op === 'approve' ? (pairArea ? '只允许绑定 ' + pairArea + ' 区的座位。' :
      data().siteName ? '仅允许绑定本考点使用 Agent 的分区座位。' : '允许绑定本场所有区域的座位。')
      : op === 'unbind' && !pairing() ? '配机窗口目前关闭。' : ''
    confirmLab(d, revision, title, context + detail + pairingNotice, () => {
      if (!allowed() || blocked()) return
      const current = targets(op)
      if ((op === 'approve' && approvalArea() !== pairArea) || current.length !== found.length || found.some((device, i) => !sameDeviceTarget(device, current[i]))) {
        d.error.set('目标设备或状态已变化，请重新核对操作范围。')
        return
      }
      void d.act(labPath, { revision, action: 'devices', deviceAction: op, ids: found.map(device => device.id), ...(pairArea ? { pairArea } : {}) }, success)
    })
  }

  function setPairing(minutes: number) {
    const revision = data().revision
    if (!canPair() || blocked() || revision === undefined || (minutes !== 0 && (!pairingDuration() || !teamsBySeat().size))) return
    const pending = data().deployBatches?.reduce((total, batch) => total + batch.remaining, 0) || 0
    const detail = minutes ? '启动或更新 ' + minutes + ' 分钟配机窗口。技术员按已发布座位表在获准设备上输入完整座位号。'
      : '结束后仅已批准的备用机可以接替故障解绑的座位，已有座位绑定继续保留。'
    confirmLab(d, revision, minutes ? '确认配机窗口' : '结束配机',
      detail + (pending ? '本次更改会使 ' + pending + ' 份未使用的装机授权失效，建议先撤销这些批次。' : ''), () => {
        if (!canPair() || blocked()) return
        void d.act(labPath, { revision, action: 'pairing', minutes }, minutes ? '已更新配机窗口' : '已结束配机')
      })
  }

  function repair() {
    const old = from(), revision = data().revision
    if (!canPair() || blocked() || revision === undefined || !old || !boundDevice(old)) return
    confirmLab(d, revision, '故障解绑 ' + old.seat,
      '撤销 ' + scopeName(old) + ' 的本场授权。请志愿者启动已批准且未绑座的备用机，在全屏界面输入 ' + old.seat
      + '。保留原队伍、成绩、放行和登录方式。原机文件不会自动转移。', async () => {
        if (!canPair() || blocked()) return
        const current = byID().get(old.id)
        if (!current || !sameDeviceTarget(old, current)) {
          d.error.set('原设备状态已变化，请重新核对。')
          return
        }
        if (await d.act(labPath, { revision, action: 'repair', fromId: old.id }, '已撤销原机授权，请在备用机输入 ' + old.seat)) {
          source.set('')
          spare.set('')
        }
      })
  }

  function replace() {
    const old = from(), next = to(), revision = data().revision
    if (!canPair() || blocked() || revision === undefined || !old || !boundDevice(old)
      || !next || next.state !== 'unbound' || next.seat || !spares().some(item => item.value === next.id)) return
    const team = teamsBySeat().get(old.seat)
    const detail = '把 ' + old.seat + (team ? ' · ' + teamLabel(team) : '') + ' 从 ' + scopeName(old) + ' 转到 ' + scopeName(next) + '。'
      + (next.online ? '' : '备用机当前离线，请等待它恢复在线并核对回报。')
      + '原机的本场座位授权将撤销，选手文件仍保存在原设备。'
    confirmLab(d, revision, '转移座位到备用机', detail, async () => {
      if (!canPair() || blocked()) return
      const current = byID().get(old.id), candidate = byID().get(next.id)
      if (!current || !candidate || !sameDeviceTarget(old, current) || !sameDeviceTarget(next, candidate)) {
        d.error.set('设备状态或绑定已变化，请重新核对换机。')
        return
      }
      if (await d.act(labPath, { revision, action: 'replace', fromId: old.id, toId: next.id }, '已保存换机，请核对备用机回报')) {
        source.set('')
        spare.set('')
      }
    })
  }

  const totals = computed(() => {
    const values = { all: matches().length, issue: 0, pending: 0, unbound: 0, waiting: 0, released: 0,
      browser: 0, desktop: 0, failed: 0, opened: 0, unguarded: 0, offline: 0 }
    for (const device of matches()) {
      const stage = deviceStage(device)
      if (stage !== 'inactive' && stage !== 'ended' && stage !== 'revoked') values[stage]++
      if (deviceIssue(device)) values.issue++
    }
    return values
  })

  function showPreview(seat?: string) {
    if (seat) previewID.set(teamsBySeat().get(seat)?.id ?? '')
    else if (!previewID() || !previewTeam()?.seat) previewID.set((published()?.teams ?? []).find(team => team.seat)?.id ?? '')
    preview.set(true)
  }

  function teamLabelFor(device: LabDevice) {
    const team = teamsBySeat().get(device.seat)
    return team ? teamLabel(team) : ''
  }

  function status(device: LabDevice) {
    const state = admissionLabel(device)
    return [device.online || !activeDevice(device) ? state : '离线 · 上次状态 ' + state,
      device.guard === 'windows' ? 'Windows 独立桌面' : device.guard === 'ubuntu' ? 'Ubuntu 单应用会话'
        : device.guard === 'adapter' ? '校方交接' : device.needsKiosk ? '' : '普通全屏',
      device.override === 'hold' ? '已暂缓' : device.override === 'release' ? '已提前放行' : '',
      device.manual ? '允许手动登录' : '',
      !device.online && device.lastSeen ? '上次在线 ' + clock(device.lastSeen) : '',
    ].filter(Boolean).join(' · ')
  }

  return (
    <View style={{ gap: 12 }}>
      <LabDeviceSettingsPanel s={p.s} data={data()} settings={settings()} />
      <Panel>
        <View style={{ padding: 14, gap: 10 }}>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <H2>配机窗口</H2>
            <Chip label={pairing() ? '开放至 ' + clock(data().pairingUntil!) : '已关闭'} ok={pairing()} />
            <View style={fill} />
            <If when={canPair()}>
              <Btn id="lab-agent-setup" label={setup() ? '收起安装说明' : '下载本场 Agent'} press={() => setup.set(!setup())} />
            </If>
          </View>
          <If when={!!data().recoverySeats?.length}>
            <Note text={'待换机 · 请在已批准的备用机上输入完整座位号 ' + data().recoverySeats?.join('、')} />
          </If>
          <If when={setup() && canPair()}>
            <Small>{data().siteName ? '安装包已绑定「' + data().siteName + '」，仅用于本考点的 Agent 分区。'
              : '选择选手电脑的系统。浏览器用当前网页账号下载，安装包已带本场站点和比赛编号。'}</Small>
            <If when={d.base().startsWith('http://')}><Note warn text="当前站点使用明文 HTTP，请在可信机房网络内下载并核对来源。" /></If>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Each of={roomPackages} key={item => item[0]}>
                {item => <Btn id={'lab-agent-package-' + item()[0]} label={item()[1]} press={() => download(item()[0])} />}
              </Each>
            </View>
            <Small>1. 解压全部文件。Windows 运行 .\hcb-agent.exe install，Ubuntu 运行 ./hcb-agent install。</Small>
            <If when={!!settings().kiosk}><Small>Ubuntu 管理员需预装 Cage，核对 HTTPS 下载来源后运行 sudo sh ./hcb-session install，保留独立维护账户。</Small></If>
            <Small>2. 新开终端运行 hcb-agent doctor，核对比赛、浏览器和 submit、printfile 的安装路径。</Small>
            <Small>{settings().kiosk ? '3. 开始配机后，Windows 普通账户运行 hcb-agent room --kiosk。Ubuntu 在登录界面选择「HCB 机房候赛」。'
              : '3. 开始配机后运行 hcb-agent room。普通全屏允许切换应用。'}</Small>
            <Small>4. 按短号批准设备，在选手电脑上输入完整桌签。备用机提前批准，留空座位号。</Small>
          </If>
          <If when={!teamsBySeat().size}><Small>先发布含已排座队伍的座位表，才能开始配机。</Small></If>
          <If when={canPair()}>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Field id="lab-pairing-minutes" hint="开放时长（1–180 分钟）" width={155} value={pairingMinutes()} set={pairingMinutes.set} />
              <Btn id="lab-pairing-start" label={pairing() ? '更新开放时间' : '开始配机'} primary
                disabled={blocked() || !pairingDuration() || !teamsBySeat().size} press={() => setPairing(Number(pairingMinutes()))} />
              <If when={pairing()}><Btn id="lab-pairing-close" label="结束配机" disabled={blocked()} press={() => setPairing(0)} /></If>
            </View>
          </If>
        </View>
      </Panel>
      <If when={canDeploy()}>
        <DeployPanel s={p.s} inspect={inspectAgent} />
      </If>
      <If when={!preview() && !source()}>
        <Panel>
          <View style={{ padding: 14, gap: 10 }}>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <View style={fill}><H2>设备与放行</H2></View>
              <Btn id="lab-devices-preview" label="候赛预览" ghost press={() => showPreview()} />
              <Btn id="lab-devices-refresh" label="刷新" ghost disabled={d.loading() || blocked()} press={() => void d.refresh()} />
            </View>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <If when={areas().length > 0}>
                <LabSelect id="lab-device-area" label="区域" placeholder="全场区域"
                  items={[{ value: '', title: data().siteId ? '本考点区域' : '全场区域' }, ...areas()]} value={activeArea()?.value ?? ''}
                  select={value => { area.set(value); at.set(1) }} />
              </If>
              <View style={{ ...fill, flexBasis: 200 }}>
                <Field id="lab-device-search" hint="搜索设备、座位、队名或 IP"
                  value={query()} set={value => { inspected.set(''); query.set(value); at.set(1) }} />
              </View>
              <If when={!!inspected()}>
                <Btn id="lab-device-inspect-clear" label="全部设备" ghost press={() => { inspected.set(''); query.set(''); at.set(1) }} />
              </If>
            </View>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Each of={filters.filter(([id]) => ['all', 'issue', 'opened', 'offline'].includes(id) || totals()[id] || filter() === id)} key={item => item[0]}>
                {item => <Btn id={'lab-device-filter-' + item()[0]} label={item()[1] + ' ' + totals()[item()[0]]} ghost={filter() !== item()[0]}
                  primary={filter() === item()[0]} press={() => { filter.set(item()[0]); at.set(1) }} />}
              </Each>
            </View>
            <If when={!!(totals().released || totals().browser || totals().desktop || totals().failed)}>
              <Small>点数字查看对应设备。启动回报来自 Agent，只有 Hydro 确认登录后才计入已登录。</Small>
            </If>
            <If when={(canPair() || canRelease()) && !!devices().length}>
              <View style={{ ...row, flexWrap: 'wrap' }}>
                <DeviceCheck id="lab-device-select-page" label="勾选本页设备" checked={!!visible().length && selectedOnPage() === visible().length}
                  mixed={selectedOnPage() > 0 && selectedOnPage() < visible().length} disabled={!visible().length || d.busy()}
                  set={checked => changeSelection(visible().map(device => device.id), checked)}>
                  <Small>勾选本页</Small>
                </DeviceCheck>
                <Small>{'已选 ' + picked().length + ' 台 · 当前筛选 ' + listed().length + ' 台'}</Small>
                <If when={!!picked().length}>
                  <Btn id="lab-device-clear-selection" label="取消勾选" ghost disabled={d.busy()} press={() => selection.set(new Set())} />
                </If>
              </View>
            </If>
            <If when={canPair() && !!picked().length}>
              <View style={{ ...row, flexWrap: 'wrap' }}>
                <If when={targets('approve').length > 0 && !!areas().length}>
                  <Small>允许配机</Small>
                  <LabSelect id="lab-approve-area" label="允许配机区域" placeholder="请重新选择区域"
                    items={[{ value: '', title: '不限区域' }, ...areas()]} value={approvalArea()}
                    disabled={blocked()} select={approvalArea.set} />
                </If>
                <Each of={['approve', 'revoke', 'unbind'] as const}>
                  {op => (
                    <If when={targets(op()).length > 0}>
                      <Btn id={'lab-device-' + op()} label={actions[op()][0] + ' ' + targets(op()).length + ' 台'}
                        primary={op() === 'approve'} danger={op() !== 'approve'} disabled={blocked()} press={() => send(op())} />
                    </If>
                  )}
                </Each>
              </View>
            </If>
            <If when={canRelease() && !!teamsBySeat().size}>
              <View class="border-t border-border" style={{ gap: 7, paddingTop: 9 }}>
                <View style={{ ...row, flexWrap: 'wrap' }}>
                  <Small>放行范围</Small>
                  <Btn id="lab-release-selected" label="所选设备" primary={scope() === 'selected'} press={() => scope.set('selected')} />
                  <Btn id="lab-release-area" label={activeArea() ? activeArea()!.title : '所选区域'}
                    disabled={!activeArea()} primary={scope() === 'area'} press={() => scope.set('area')} />
                  <Btn id="lab-release-all" label={data().siteId ? '本考点' : '全场'} primary={scope() === 'all'} press={() => scope.set('all')} />
                </View>
                <View style={{ ...row, flexWrap: 'wrap' }}>
                  <Each of={['release', 'hold', 'follow'] as const}>
                    {op => <Btn id={'lab-device-' + op()} label={actions[op()][0] + ' ' + targets(op()).length + ' 台'}
                      primary={op() === 'release'} disabled={!targets(op()).length || blocked()} press={() => send(op())} />}
                  </Each>
                  <If when={settings().policy === 'mixed' && picked().length === 1 && targets('manual').length === 1}>
                    <Btn id="lab-device-manual" label="允许所选单机手动登录" disabled={blocked()} press={() => send('manual')} />
                  </If>
                </View>
              </View>
            </If>
          </View>
          <If when={!visible().length}>
            <View style={{ padding: 14 }}><Note text={devices().length ? '没有符合条件的设备。' : '本场尚无登记设备。'} /></View>
          </If>
          <Each of={visible()} key={device => device.id}>
            {item => (
              <Line title={[shortSeat(item().seat), deviceName(item()), teamLabelFor(item())].filter(Boolean).join(' · ')}
                hint={[item().id.slice(0, 8), item().machineId, item().os, item().ip, item().pairArea ? '仅限 ' + item().pairArea + ' 区' : '', status(item())].filter(Boolean).join(' · ')}
                warn={!item().online && activeDevice(item())}>
                <View style={{ ...row, flexWrap: 'wrap', justifyContent: 'flex-end', flexShrink: 1, maxWidth: 185 }}>
                  <If when={teamsBySeat().has(item().seat)}>
                    <Btn id={'lab-device-preview-' + item().id} label="预览" ghost press={() => showPreview(item().seat)} />
                  </If>
                  <If when={canPair() && boundDevice(item())}>
                    <Btn id={'lab-device-replace-' + item().id} label="换机" ghost disabled={blocked()}
                      press={() => { source.set(item().id); spare.set('') }} />
                  </If>
                  <If when={canPair() || canRelease()}>
                    <DeviceCheck id={'lab-device-pick-' + item().id} label={'勾选 ' + scopeName(item())}
                      checked={selection().has(item().id)} disabled={d.busy()}
                      set={checked => changeSelection([item().id], checked)} />
                  </If>
                </View>
              </Line>
            )}
          </Each>
          <If when={listed().length > pageSize}>
            <View style={{ padding: 12 }}><Pager at={page()} next={page() * pageSize < listed().length} set={at.set} /></View>
          </If>
        </Panel>
      </If>
      <If when={!!source()}>
        <Panel>
          <View style={{ padding: 14, gap: 10 }}>
            <H2>转移到备用机</H2>
            <If when={!canPair()}><Note warn text="当前岗位无法换机。" /></If>
            <If when={canPair() && (!from() || !boundDevice(from()!))}>
              <Note warn text="原机位的状态已变化，请重新选择要更换的设备。" />
            </If>
            <If when={canPair() && !!from() && boundDevice(from()!)}>
              <Small>{'原机 ' + scopeName(from()!)}</Small>
              <Small>志愿者现场换机时，先撤销故障机授权，再在已批准的备用机输入原座位号。无需重开配机窗口。</Small>
              <Btn id="lab-repair" label="故障解绑，等待备用机输入座位号" danger disabled={blocked()} press={repair} />
              <If when={!spares().length}><Small>暂无已批准且未绑定的备用机，请先登记并批准新机。</Small></If>
              <If when={spares().length > 0}>
                <Small>已知备用机短号时，也可直接指定设备换机。</Small>
                <LabSelect id="lab-replacement-target" label="备用机" items={spares()} value={spare()}
                  placeholder="选择备用机" disabled={d.busy()} select={spare.set} />
              </If>
            </If>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Btn id="lab-replacement-confirm" label="确认换机" primary
                disabled={!canPair() || blocked() || !from() || !boundDevice(from()!) || !spares().some(item => item.value === spare())} press={replace} />
              <Btn label="取消换机" disabled={d.busy()} press={() => { source.set(''); spare.set('') }} />
            </View>
          </View>
        </Panel>
      </If>
      <If when={preview()}>
        <LabWaitingPreview published={published()} beginAt={data().beginAt ?? 0} settings={settings()} logo={previewLogo}
          teamId={previewID()} select={previewID.set} close={() => preview.set(false)} />
      </If>
    </View>
  )
}
