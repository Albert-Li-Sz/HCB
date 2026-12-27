import { View } from 'nsh'
import { Btn, Panel, row } from './kit'
import { needs } from './navigation'
import { Line, Note } from './parts'
import { payload, type Desk } from './workspace'

// The profile used by a station is intentionally smaller than the settings form.
const services: Record<string, [string, string]> = {
  board: ['比赛榜单', '查看本场排名，核对计分和奖项。'],
  results: ['成绩快照与导出', '选择成绩版本，核对后导出。'],
  archive: ['比赛代码归档', '归档提交仍需查看源代码的权限。'],
  resolver: ['滚榜与颁奖', '预演并配置滚榜播放和颁奖顺序。'],
  screens: ['场馆大屏', '管理设备、画面和投屏。'],
  overview: ['赛况总览', '查看本场进度、提交量和解题情况。'],
  monitor: ['评测监控', '查看评测队列和评测机状态。'],
  desk: ['答疑与公告', '接收选手提问并发布公告。'],
  jury: ['裁判操作', '暂缓公布、核对判定。人工改判仍需相应权限。'],
  presence: ['机位监控', '在座位图上检查当前登录和在线状态。'],
  perspective: ['选手视角', '核对指定队伍能看到的内容。'],
  submit: ['Agent 命令行交题', '允许使用 Agent 的 submit 命令，选手仍可直接在网页交题。'],
  print: ['文档打印', '设置打印机、座区和接单范围。'],
  balloons: ['气球配送', '管理配送队列和气球小票。'],
  live: ['直播导播', '设置直播场景和 OBS 输出。'],
  capture: ['画面采集', '连接采集设备，检查摄像头和中转节点。'],
  recording: ['全程录制', '设置全程留档、画质和存储用量。'],
  reactions: ['反应视频', '设置提交片段、反应视频和渲染。'],
}

export function EnableService(p: { d: Desk; feature: string; id?: string }) {
  const d = p.d
  const title = () => p.feature === 'results' && d.points() ? '成绩导出' : services[p.feature]?.[0] || '此功能'
  const unavailable = () => d.profile().services?.unavailable?.[p.feature]
  const intake = () => p.feature === 'print' || p.feature === 'balloons'
  const disabled = () => d.busy() || d.loading() || d.unsaved()
  return (
    <View style={{ gap: 8 }}>
      <Panel>
        <Line title={title() + (unavailable() ? ' · 站点未提供' : ' · 本场未开启')}
          hint={unavailable() ? unavailable() + '，请联系站点管理员。'
            : !d.manager() ? '需要本场管理员开启。'
            : d.unsaved() ? '请先保存或放弃当前修改，避免丢失设置。'
            : d.points() && p.feature === 'results' ? '导出 Hydro 得分榜的总分和各题得分。'
            : d.points() && p.feature === 'board' ? '核对每题得分和总分。' : services[p.feature]?.[1]}>
          <If when={d.manager() && !unavailable()}>
            <View style={{ ...row, gap: 8, flexWrap: 'wrap' }}>
              <If when={intake()}>
                <Btn id={'prepare-' + p.feature} label="先配置" disabled={disabled()}
                  press={() => d.enableService(p.feature, title(), false)} />
              </If>
              <Btn id={p.id || 'enable-' + p.feature} primary label={'开启' + title()} disabled={disabled()}
                press={() => d.enableService(p.feature, title())} />
            </View>
          </If>
        </Line>
      </Panel>
    </View>
  )
}

export function RecordingChoices(p: { d: Desk }) {
  return (
    <View style={{ gap: 12 }}>
      <Note text={p.d.points() ? '开启后请核对录制授权和存储空间。' : '可以只开启一种录制方式。开启后仍需核对录制授权和存储空间。'} />
      <EnableService d={p.d} feature="recording" />
      <If when={!p.d.points()}><EnableService d={p.d} feature="reactions" /></If>
    </View>
  )
}

export function BlockedService(p: { d: Desk }) {
  const d = p.d
  const choose = () => ['storage', 'replay'].includes(d.page()) && !d.feature('recording') && !d.feature('reactions')
  return (
    <View style={{ gap: 12 }}>
      <If when={!d.allowed(d.page())}>
        <Note text="当前账号没有这个岗位的权限，请联系比赛管理员。" />
      </If>
      <If when={d.allowed(d.page()) && choose()}>
        <RecordingChoices d={d} />
      </If>
      <If when={d.allowed(d.page()) && !choose()}>
        <EnableService d={d} feature={needs[d.page()] || ''} />
      </If>
    </View>
  )
}

// Intake is independent from availability. Operators can prepare devices or
// change ticket rules without resuming service for contestants.
export function BalloonControls(p: { d: Desk; tickets?: boolean }) {
  const d = p.d
  const settings = () => d.profile().balloons
  const change = (key: 'enabled' | 'tickets') => {
    const selected = d.contest(), versions = d.profile().versions
    const enabled = !settings()?.[key]
    const name = (enabled ? '开启' : '暂停') + (key === 'enabled' ? '气球配送' : '气球小票')
    const effect = key === 'tickets'
      ? enabled ? '按已保存的分单规则打印气球小票。' : '停止分发新的小票，仍可手动配送。'
      : enabled ? '按本场已保存的规则开始配送，请先核对小票和已通过的题目。' : '暂停发放和补打，已有记录保留。'
    d.question(name, effect, () => {
      if (selected !== d.contest() || !d.manager() || d.unsaved()) return
      const patch = key === 'tickets' ? { tickets: { enabled } } : { enabled }
      void d.perform(() => d.post('control', payload('balloons', {
        ...patch, _versions: versions, _reason: name,
      })), '已' + name, 'profile')
    })
  }
  return (
    <View style={{ gap: 8 }}>
      <If when={!d.feature('balloons')}>
        <EnableService d={d} feature="balloons" />
      </If>
      <If when={d.feature('balloons') && !!settings() && !!d.profile().versions?.balloons}>
        <Panel>
          <Line title={settings()?.enabled ? '气球配送中' : '气球配送已暂停'}
            hint={(settings()?.tickets ? '已启用小票打印。' : '未启用小票，仍可手动配送。') +
              (!settings()?.enabled ? '可先配置，核对后再开始配送。' : '')}>
            <If when={p.tickets}>
              <Btn id="balloon-tickets" label={settings()?.tickets ? '暂停小票' : '开启小票'}
                disabled={d.busy() || d.unsaved()} press={() => change('tickets')} />
            </If>
            <Btn id="balloon-intake" label={settings()?.enabled ? '暂停配送' : '开始配送'}
              disabled={d.busy() || d.unsaved()} press={() => change('enabled')} />
          </Line>
        </Panel>
      </If>
    </View>
  )
}
