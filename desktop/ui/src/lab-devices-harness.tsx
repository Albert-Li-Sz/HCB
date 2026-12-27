import { mount, Scroll, signal, Text, View } from 'nsh'
import { Btn } from './kit'
import { LabDevices } from './lab-devices'
import type { LabDevice, LabDeviceData } from './lab-devices-model'
import type { Store } from './model'
import { workspace } from './workspace'

const now = 1_830_000_000_000
const device = (id: string, state: LabDevice['state'], seat = '', online = true, override: LabDevice['override'] = ''): LabDevice =>
  ({ id, state, seat, online, override, lastSeen: now, host: id, ip: '192.0.2.10', os: 'Ubuntu' })
const team = (id: string, area: string, name: string, english: string) =>
  ({ id, uid: 42, team: -42, username: 'team', name, english, school: '测试学校', area, seat: area + '-01', fixed: true })
const fixture: LabDeviceData = {
  revision: 5, enabled: true, permissions: { manage: true, pair: true, release: true }, beginAt: now + 60_000, now, pairingUntil: 0,
  settings: { title: '样例比赛', english: 'Testing Contest', policy: 'mixed', gate: 'manual', minutes: 0 },
  agentAreas: ['A', 'AA', 'B'],
  published: {
    areas: ['W', 'C', 'A', 'AA', 'B'].map(code => ({ code, name: code + ' 机房', start: 1, count: 2, reserved: [], disabled: [] })),
    teams: [team('web', 'W', '网页队', 'Web'), team('cc', 'C', '客户端队', 'CC'), team('one', 'A', '甲队', 'Alpha'),
      { ...team('two', 'AA', '乙队', 'Beta'), school: '乙校' },
      team('three', 'B', '丙队', 'Gamma')],
  },
  devices: [
    device('a', 'waiting', 'A-01', true, 'hold'), device('aa', 'waiting', 'AA-01'),
    device('b', 'opened', 'B-01', false), device('new1', 'pending'), device('new2', 'pending'), device('spare1', 'unbound'),
  ],
  logos: { 测试学校: { status: 'matched', url: '/xcpcio-school-logos/demo.png' }, 乙校: { status: 'missing' } },
}
function Harness() {
  const sent = signal('')
  const d = workspace(async (_, call) => {
    const body = JSON.parse(call).body
    sent.set(JSON.stringify(body))
    return JSON.stringify({ data: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgzuwEAAGAAP6IIDSAAAAAAElFTkSuQmCC' } })
  }, () => 'home', () => {}, () => {})
  d.contest.set({ id: 'test', title: '样例比赛', count: 0, beginAt: '', endAt: '' })
  d.data.set(fixture)
  return (
    <Scroll testID="fixture-scroll" style={{ flex: 1 }} contentStyle={{ padding: 12, gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Btn id="fixture-confirm" label="确认测试操作" disabled={!d.decision()} press={() => {
          const current = d.decision(); d.decision.set(null); current?.run()
        }} />
        <Btn id="fixture-readonly" label="改为只读" press={() => d.data.set({ ...d.data(), permissions: { pair: false, release: false, manage: false } })} />
        <Btn id="fixture-revise" label="换版本" press={() => d.data.set({ ...d.data(), revision: d.data().revision + 1 })} />
        <Btn id="fixture-launch" label="启动回报" press={() => d.data.set({ ...d.data(), devices: [
          { ...device('a', 'released', 'A-01'), launch: 'browser' },
          { ...device('aa', 'released', 'AA-01'), launch: 'desktop' },
          { ...device('b', 'released', 'B-01'), launch: 'failed' },
          device('spare1', 'pending', '', false),
        ] })} />
      </View>
      <Text testID="fixture-sent">{sent() || '未发送'}</Text>
      <Text>{d.error()}</Text>
      <Text>{d.decision()?.detail || ''}</Text>
      <LabDevices s={{ d } as Store} />
    </Scroll>
  )
}
mount(Harness)
