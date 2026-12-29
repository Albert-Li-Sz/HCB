import { computed, signal, Text, View } from 'nsh'
import type { CCVersionStatus, ChannelStatus } from '../../../lib/cc-contest-version-types'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { time } from './model'
import { pageNames, type Page } from './navigation'
import { Head, Line, Note, type Props } from './parts'
import { SettingsBody, Tabs } from './settings-form'
import { clock } from './workspace'
import { bytes, HostResources } from './center-host'
import { centerData, channelNames, versionNames, versionRequest } from './center-model'
import { CenterTeams, teamFilters } from './center-teams'
import { deployOverview, type DeployOverview } from './deploy-overview'

function Versions(p: Props) {
  const s = p.s, d = s.d, cc = () => centerData(d).cc
  const offline = () => !d.manager() || d.page() !== 'center' || d.busy() || d.loading() || !!d.error()
  function request(item: ChannelStatus) {
    const value = cc()
    if (!value || offline()) return
    // Use the server's contest clock, including time spent in the dialog.
    const now = Math.max(d.center.now(), Date.now())
    return versionRequest(value, item, value.serverAt + Math.max(0, now - d.updated()))
  }
  function confirm(item: ChannelStatus) {
    const body = request(item), owner = d.owner(), snapshot = cc()
    if (!body) return
    const release = body.action === 'release'
    const name = 'CC ' + channelNames[item.channel]
    const title = release ? '撤销' + name + '冻结' : '提前冻结 ' + name
    const impact = release ? '撤销后，开赛前会重新在线核验版本。若已断开外网，备用机可能无法入场。'
      : '服务器将立即在线核验并冻结该通道的最新版本。请给备用机保留核验通过的同版安装包。开赛后无法撤销。'
    d.question(title, '「' + centerData(d).contest.title + '」' + clock(body.beginAt) + ' 开赛。' +
      (release && item.version ? '当前冻结版本为 ' + item.version + '。' : '') + impact, () => {
      if (d.page() !== 'center' || d.owner() !== owner || !d.manager()) return
      const latest = request(item)
      if (cc() !== snapshot || !latest || latest.action !== body.action || latest.beginAt !== body.beginAt ||
        (latest.action === 'release' && body.action === 'release' && latest.frozenAt !== body.frozenAt)) {
        s.say('比赛时间或版本状态已变更，请重新核对。')
        void d.refresh()
        return
      }
      void d.perform(async () => {
        const result = await d.post('control/center', body)
        const status = result.cc as CCVersionStatus | undefined
        const row = status?.channels?.find(entry => entry.channel === body.channel)
        if (status?.beginAt !== body.beginAt || !row || (release ? row.state === 'frozen' : row.state !== 'frozen'))
          throw Error('未能确认 CC 版本变更，请刷新后核对当前通道。')
        if (d.owner() === owner && d.page() === 'center' && d.manager() && cc() === snapshot)
          d.data.set({ ...d.data(), cc: status })
      }, release ? '已撤销' + name + '冻结' : '已冻结 ' + name)
    })
  }
  return (
    <View style={{ gap: 12 }}>
      <If when={!cc()}><Note warn text="暂时无法核对 CC 版本，请刷新后重试。" /></If>
      <If when={cc()?.enabled === false}><Note text="本场未启用 CC 参赛。" /></If>
      <If when={!!cc()?.enabled}>
        <H2>CC 入场版本</H2>
        <Text class="text-secondary-foreground" style={{ fontSize: 13, lineHeight: 20 }}>
          {'开赛前 24 小时内可按通道单独核验并冻结。提前冻结需使用支持赛前冻结的 CC，赛前给备用机保留同版安装包。'}
        </Text>
        <Small>{'可操作时段　' + clock(cc()!.opensAt) + ' 至 ' + clock(cc()!.beginAt) + ' 开赛前'}</Small>
        <Panel>
          <Each of={cc()!.channels} key={item => item.channel}>
            {(item) => (
              <Line title={channelNames[item().channel] + (item().version ? ' · ' + item().version : '')}
                hint={[item().message, item().checkedAt && '核验于 ' + time(item().checkedAt!, true),
                  item().frozenAt && '冻结于 ' + time(item().frozenAt!, true), item().by && '操作人 UID ' + item().by].filter(Boolean).join('　')}>
                <Chip label={versionNames[item().state]} ok={['ready', 'frozen'].includes(item().state)}
                  amber={['invalid', 'missing'].includes(item().state)} />
                <If when={item().canFreeze || item().canRelease}>
                  <Btn id={'center-cc-' + item().channel} primary={!item().canRelease} danger={item().canRelease}
                    label={item().canRelease ? '撤销冻结' : '提前冻结'} disabled={!request(item())}
                    press={() => confirm(item())} />
                </If>
              </Line>
            )}
          </Each>
        </Panel>
      </If>
    </View>
  )
}

function Services(p: Props & { deployment?: DeployOverview }) {
  const s = p.s, d = s.d, value = () => centerData(d).services
  const counts = (item: { total: number; online: number } | null) => item ? item.online + ' / ' + item.total + ' 在线' : '未核实'
  const printers = () => !d.feature('print') || !value().printEnabled ? '未启用' : value().printers === null ? '未核实' : value().printers + ' 台可用'
  const capture = () => {
    const status = value().captureState
    if (!d.feature('capture') || status === 'disabled') return '未启用'
    if (status === 'paused') return '已暂停'
    if (status === 'unknown') return '配置未核实'
    return ''
  }
  const recording = () => {
    const v = value()
    if (capture()) return capture()
    if (!v.recordingRequired && !v.recording?.gaps && !v.recording?.missing) return '本场无需录像'
    return [v.recording ? '中断 ' + v.recording.gaps + ' 段 · 不完整 ' + v.recording.missing + ' 个片段' : '录像未核实',
      '可用容量 ' + bytes(v.freeBytes)].join('　')
  }
  const lab = () => centerData(d).labs.find(item => item.siteId === d.siteId() && item.permissions.pair)
  const deployment = () => {
    const state = p.deployment
    if (!lab()) return '当前考点暂无可核验的装机数据。使用 Agent 的考点可在机房管理中接入。'
    if (!state) return '暂无有效摘要。请先在本机进入该考点的「配机和放行」接入装机服务。'
    return [time(state.updatedAt) + ' 更新', '共 ' + state.total + ' 台', '已完成 ' + state.done, '安装中 ' + state.installing,
      '失败 ' + state.failed, '内存不足 ' + state.ramShortages, '有风险的批次 ' + state.atRiskBatches].join('　')
  }
  return (
    <View style={{ gap: 12 }}>
      <H2>全场服务</H2>
      <Panel>
        <Line title="评测机" hint={counts(value().judges)}>
          <If when={d.allowed('monitor')}><Btn label="评测监控" press={() => s.go('monitor')} /></If>
        </Line>
        <Line title="打印机" hint={printers()}>
          <If when={d.allowed('devices')}><Btn label="打印机管理" press={() => s.go('devices')} /></If>
        </Line>
        <Line title="采集设备" hint={capture() || counts(value().capture)}>
          <If when={d.allowed('watch')}><Btn label="多路监看" press={() => s.go('watch')} /></If>
        </Line>
        <Line title="录像与存储" hint={recording()}>
          <If when={d.allowed('storage')}><Btn label="存储管理" press={() => s.go('storage')} /></If>
        </Line>
        <Line title="主备中转" hint={value().relayWarning || capture() || (!value().relayRequired ? '本场无需中转' :
          value().relays.length ? '按当前实际线路显示' : '未核实')} warn={!!value().relayWarning}>
          <If when={d.allowed('relay')}><Btn label="Relay 状态" press={() => s.go('relay')} /></If>
        </Line>
        <Each of={value().relays} key={item => item.role}>
          {(relay) => (
            <Line title={(relay().role === 'primary' ? '主线路' : '备用线路') + (relay().active ? ' · 正在使用' : '')}
              hint={[relay().recordable ? '可录制' : '不可录制', relay().reason].filter(Boolean).join('　')}>
              <Chip label={relay().online ? '在线' : '离线'} ok={relay().online} amber={!relay().online} />
            </Line>
          )}
        </Each>
      </Panel>
      <If when={d.allowed('lab')}>
        <H2>{'装机 · ' + (d.activeSite()?.name || '当前考点')}</H2>
        <Panel>
          <Line title="本机最近两分钟的装机摘要" hint={deployment()}>
            <Btn id="center-deploy" label={lab() ? '配机和放行' : '机房管理'} press={() => s.go('lab', 'all', lab() ? 'devices' : '')} />
          </Line>
        </Panel>
      </If>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Each of={(['preflight', 'control', 'diagnosis', 'audit'] as Page[]).filter(d.allowed)} key={page => page}>
          {page => <Btn label={pageNames[page()]} press={() => s.go(page())} />}
        </Each>
      </View>
    </View>
  )
}

const tabs = { teams: '队伍排查', services: '赛场服务', cc: 'CC 版本', host: '服务器资源' }

export function Center(p: Props) {
  const s = p.s, d = s.d, data = () => centerData(d)
  const tab = signal(Object.hasOwn(tabs, s.startTab()) ? s.startTab() : 'teams')
  const filters = teamFilters()
  const phase = () => data().checkedAt < data().contest.beginAt ? '赛前' : data().checkedAt >= data().contest.endAt ? '已结束' : '进行中'
  const deployment = computed(() => {
    const lab = data().labs.find(item => item.siteId === d.siteId())
    return lab && deployOverview(d, lab)
  })
  return (
    <View style={{ ...fill, gap: 12 }}>
      <Head title="办赛中心" hint={phase() + ' · 全场 ' + time(data().checkedAt) + ' 更新'}>
        <Tabs id="center-tab" options={tabs} active={tab()} select={tab.set} />
      </Head>
      <If when={tab() === 'teams'}>
        <CenterTeams s={s} filters={filters} deployment={deployment()} host={() => tab.set('host')} />
      </If>
      <If when={tab() !== 'teams'}>
        <SettingsBody section={tab()}>
          <If when={tab() === 'services'}><Services s={s} deployment={deployment()} /></If>
          <If when={tab() === 'cc'}><Versions s={s} /></If>
          <If when={tab() === 'host'}><HostResources s={s} /></If>
        </SettingsBody>
      </If>
    </View>
  )
}
