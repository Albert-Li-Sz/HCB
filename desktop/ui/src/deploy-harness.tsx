import { computed, mount, Scroll, signal, Text, View } from 'nsh'
import { demoDeployment, demoLab, demoScope, limitedDeployment } from './deploy-fixture'
import { deployOverview } from './deploy-overview'
import { Btn } from './kit'
import { LabDevices } from './lab-devices'
import type { Store } from './model'
import { workspace } from './workspace'

function Harness() {
  const sent = signal('')
  const tools = signal(true)
  const page = signal<'lab' | 'center'>('lab')
  let offline = false, changed = false, limited = false
  const d = workspace(async (action, call) => {
    const { body, siteId, path } = JSON.parse(call)
    if (action === 'desk.labDeployConnect' || action === 'desk.labDeployList') {
      if (offline) return JSON.stringify({ error: 'Deploy 连接中断', code: 502 })
      if (path !== demoScope.tid || siteId !== demoScope.siteId) return JSON.stringify({ error: '错误的考点', code: 403 })
      if (limited) return JSON.stringify({ data: limitedDeployment })
      return JSON.stringify({ data: changed ? { ...demoDeployment,
        machines: demoDeployment.machines.map(m => ({ ...m, revision: m.revision + 1 })) } : demoDeployment })
    }
    if (action !== 'desk.labDeployDisconnect') sent.set(JSON.stringify({ action, body, siteId }))
    return JSON.stringify({ data: { cleared: true } })
  }, page, () => {}, () => {})
  d.base.set(demoScope.server)
  d.contest.set({ id: demoScope.tid, manager: true, title: '校赛', count: 0, beginAt: '', endAt: '', siteAccess: [{ id: 'east', name: '东校区' }] })
  d.data.set(demoLab)
  const summary = computed(() => page() === 'center' ? deployOverview(d, demoLab) : undefined)
  return (
    <Scroll testID="fixture-scroll" style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
      <If when={tools()}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Btn id="fixture-confirm" label="确认" disabled={!d.decision()} press={() => {
            const current = d.decision()
            d.decision.set(null)
            current?.run()
          }} />
          <Btn id="fixture-permission" label="只读" press={() => d.data.set({ ...d.data(), permissions: { release: true } })} />
          <Btn id="fixture-site" label="考点变动" press={() => d.data.set({ ...d.data(), siteRevision: 9 })} />
          <Btn id="fixture-legacy" label="旧版" press={() => d.data.set({ ...d.data(), deployBatches: undefined })} />
          <Btn id="fixture-offline" label="连接中断" press={() => { offline = !offline }} />
          <Btn id="fixture-change" label="设备变动" press={() => { changed = true }} />
          <Btn id="fixture-limit" label="容量预警" press={() => { limited = true }} />
          <Btn id="fixture-center" label="办赛中心" press={() => { page.set('center'); d.navigate() }} />
          <Btn id="fixture-hide" label="隐藏测试项" press={() => tools.set(false)} />
        </View>
        <Text testID="fixture-sent">{sent() || '未发送'}</Text>
        <Text>{d.error()}</Text>
        <Text>{d.decision()?.detail || ''}</Text>
      </If>
      <If when={page() === 'lab'}><LabDevices s={{ d } as Store} /></If>
      <If when={page() === 'center'}>
        <Text>{summary()?.byMachineId(demoLab.devices[0].machineId)?.stage ?? '未知'}</Text>
      </If>
    </Scroll>
  )
}
mount(Harness)
