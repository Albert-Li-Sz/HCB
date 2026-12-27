import { mount, Scroll, signal, Storage, Text, View } from 'nsh'
import { Floor } from './floor'
import { Btn } from './kit'
import { blank, createStore } from './model'
import { Confirm } from './pages'
import { Seats } from './seats'
import type { RecordData } from './workspace'

const contest = { id: 'a'.repeat(24), title: '机位兼容测试', manager: true, beginAt: '', endAt: '', count: 2 }
const prefix = '/contest/' + contest.id + '/'
const room = '东楼 201', zone = '甲区'
const seat = { uid: 42, room, zone, seat: 'A-01', ip: '192.0.2.42', host: 'PC42' }
const respond = (data: RecordData) => JSON.stringify({ data })
const reject = (error: string) => JSON.stringify({ error, code: 400 })

function LegacySeatHarness() {
  let labPublished = false, revision = 5
  const sent = signal('')
  let positions = [
    { ...seat, row: 1, column: 1, assignment: seat },
    { room, zone, seat: 'A-02', row: 1, column: 2 },
  ]
  const transport = async (action: string, input: string) => {
    const { path, body } = JSON.parse(input)
    if (action !== 'desk.api' || !path?.startsWith(prefix)) return reject('不支持的测试请求')
    const route = path.slice(prefix.length).split('?')[0]
    if (route === 'control/data') return respond({ contest, manager: true })
    if (route === 'presence/data') return respond({})
    if (route === 'workstations/seats' && !body) {
      return respond({ labPublished, revision, policy: 'manual', seats: [seat] })
    }
    if (route === 'workstations/map' && !body) return respond({ labPublished, revision, positions })
    if (route !== 'workstations/map' || !labPublished || body.revision !== revision
        || body.action !== 'layout' || body.room !== room || body.zone !== zone || 'name' in body)
      return reject('发布后只能调整图上位置')
    if (body.mode === 'move' && body.seat === 'A-02') {
      positions = positions.map(v => v.seat === body.seat ? { ...v, row: body.row, column: body.column } : v)
    } else if (body.mode === 'arrange' && body.columns === 1) {
      positions = positions.map((v, index) => ({ ...v, row: index + 1, column: 1 }))
    } else return reject('意外的机房图请求')
    revision++
    sent.set(JSON.stringify(body))
    return respond({})
  }
  const s = createStore(async () => JSON.stringify({ View: blank() }), undefined, transport)
  const d = s.d
  async function open() {
    labPublished = await Storage.getItem('test-managed-seats') === 'true'
    d.user.set('技术组')
    d.contest.set(contest)
    s.go(labPublished ? 'floor' : 'seats')
  }
  void open()
  function publish() {
    labPublished = true
    revision++
    void d.refresh()
  }
  return (
    <View style={{ flex: 1 }}>
      <Btn id="fixture-publish-seats" label="模拟发布" press={publish} />
      <Text>{sent()}</Text>
      <Text>{d.error()}</Text>
      <Scroll style={{ flex: 1 }} contentStyle={{ padding: 12 }}>
        <If when={s.area() === 'seats'}><Seats s={s} /></If>
        <If when={s.area() === 'floor'}><Floor s={s} /></If>
      </Scroll>
      <If when={!!d.decision()}><Confirm s={s} /></If>
    </View>
  )
}

mount(LegacySeatHarness)
