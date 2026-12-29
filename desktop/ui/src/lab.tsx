import { signal, View } from 'nsh'
import { Btn, row } from './kit'
import { LabAreas } from './lab-areas'
import { LabDevices } from './lab-devices'
import { labData } from './lab-model'
import { LabRemote } from './lab-remote'
import { LabRoster } from './lab-roster'
import { LabSeats } from './lab-seats'
import { Head, Note, Stats, type Props } from './parts'

const tabs = [
  ['areas', '区域'],
  ['roster', '队伍'],
  ['seats', '排座'],
  ['devices', '配机和放行'],
  ['remote', '远程'],
] as const

type LabTab = typeof tabs[number][0]

export function Lab(p: Props) {
  const s = p.s, d = s.d
  const preferred = signal<LabTab>(tabs.find(([id]) => id === s.startTab())?.[0] || 'areas')
  const data = () => labData(d)
  const permissions = () => data().permissions
  const draft = () => data().draft
  const areas = () => draft()?.areas.length || 0
  const teams = () => draft()?.teams.length || 0
  const assigned = () => draft()?.teams.filter(team => !!team.seat).length || 0
  const issues = () => data().devices?.filter(device => device.state !== 'revoked' && device.state !== 'ended'
    && (device.online === false || !device.seat)).length ?? 0
  const cc = () => data().mode === 'cc'
  const agent = () => !data().managedAreas || !!data().agentAreas?.length
  const enabled = () => data().mode === 'web' && data().enabled === true
  const canRemote = () => {
    const access = permissions()
    return !!access && (access.manage || access.terminal || access.command || access.distribute || access.collect)
  }
  const canDevices = () => !!(permissions()?.manage || permissions()?.pair || permissions()?.release)
  const visible = (target: LabTab) => target === 'remote' ? agent() && canRemote()
    : target === 'devices' ? agent() && canDevices() : !!permissions()?.manage
  const allowsTab = (target: LabTab) => !cc() && visible(target)
    && (enabled() || (target !== 'devices' && target !== 'remote'))
  const tab = () => allowsTab(preferred()) ? preferred() : tabs.find(item => allowsTab(item[0]))?.[0]
  const select = (target: LabTab) => {
    if (target === tab() || d.busy() || !allowsTab(target)) return
    if (d.unsaved()) {
      const owner = d.owner()
      d.question('切换机房步骤', '当前步骤还有未保存的内容，切换后将放弃这些修改。', () => {
        if (d.owner() === owner && !d.busy() && allowsTab(target)) preferred.set(target)
      })
    } else preferred.set(target)
  }
  return (
    <View style={{ gap: 12, paddingBottom: 20 }}>
      <Head title="机房管理" hint={d.contest()?.title} />
      <If when={cc()}>
        <Note text={data().siteId ? '此考点只有线上分区，不需要分配机位。可切换到线下考点。'
          : '本场使用 CC 网络参赛，没有机房座位。若在机房使用 CC，可在考点与分区中选择「线下 · CC」。'} />
        <View style={row}>
          <If when={d.allowed('sites')}><Btn primary label="考点与分区" press={() => s.go('sites')} /></If>
          <Btn id="lab-choose-web" label="返回比赛列表" press={() => s.go('events')} />
        </View>
      </If>
      <If when={!cc() && !draft()}>
        <Note text={d.loading() ? '正在读取本场机房设置…' : '暂无机房数据，请刷新并核对当前岗位。'} />
      </If>
      <If when={!cc() && !!draft()}>
        <If when={!!data().needsRepublish}>
          <Note warn text="考点分区或报名有变，请同步名单、核对排座，再发布座位表。原有设备仍可放行、解绑或停用。" />
          <If when={permissions()?.manage && tab() !== 'roster'}>
            <View style={row}><Btn id="lab-review-roster" label="核对队伍" press={() => select('roster')} /></View>
          </If>
        </If>
        <If when={!agent()}>
          <Note text="本考点使用网页或现场 CC。可排座、发布、导出桌签，无需安装 Agent。" />
        </If>
        <If when={agent() && !enabled()}>
          <Note text={permissions()?.manage
            ? data().managedAreas ? '可以同步本考点报名、排座并发布。配机、放行和远程工具需要开启机位服务。'
              : '机位服务当前关闭。可以先维护区域、队伍和排座草稿。开启后可发布座位表、配机和放行，并使用当前岗位获准的远程工具。'
            : '机位服务当前关闭。请联系本场管理员在机房管理页开启。'} />
          <If when={d.manager() && !d.feature('presence')}>
            <View style={row}>
              <Btn
                id="lab-enable"
                label="开启机位服务"
                primary
                disabled={d.busy() || d.loading() || d.unsaved()}
                press={() => d.enableService('presence', '机位服务')}
              />
            </View>
          </If>
        </If>
        <If when={permissions()?.manage && !!data().previousSeats && !data().published}>
          <Note warn text={`本场仍有 ${data().previousSeats} 条旧机位记录。首次发布前，请在「排座 → 预览发布」核对旧编号和 IP 登录变化。`} />
        </If>
        <If when={canDevices()}>
          <Stats items={[
            ['区域', areas()],
            ['队伍', teams()],
            [permissions()?.manage ? '草稿已排座' : '已发布座位', assigned()],
            ['待核对设备', issues()],
          ]} />
        </If>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <Each of={tabs.filter(item => visible(item[0]))} key={item => item[0]}>
            {(item) => (
              <Btn
                id={'lab-tab-' + item()[0]}
                label={item()[1]}
                primary={tab() === item()[0]}
                disabled={d.busy() || !allowsTab(item()[0])}
                press={() => select(item()[0])}
              />
            )}
          </Each>
          <If when={permissions()?.manage && tab() === 'roster' && teams() > 0 && !d.unsaved()}>
            <Btn id="lab-next" label="下一步 · 排座" disabled={d.busy()} press={() => select('seats')} />
          </If>
        </View>
        <If when={tab() === 'areas'}><LabAreas s={s} onRoster={() => select('roster')} /></If>
        <If when={tab() === 'roster'}>
          <If when={!areas()}>
            <Note text="先建立区域，再维护队伍。包含区域表的 Excel 可以从本页导入。" />
            <View style={row}><Btn label="到区域管理" press={() => select('areas')} /></View>
          </If>
          <LabRoster s={s} />
        </If>
        <If when={tab() === 'seats'}>
          <LabSeats s={s} onDevices={() => select('devices')} />
        </If>
        <If when={tab() === 'devices' && enabled()}><LabDevices s={s} /></If>
        <If when={tab() === 'remote' && enabled() && canRemote()}><LabRemote s={s} /></If>
      </If>
    </View>
  )
}
