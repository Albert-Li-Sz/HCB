import { mount, Storage } from 'nsh'
import { blank, createStore } from './model'
import { Shell } from './shell'
import { exampleCenter } from './center-fixture'

function TestCenter() {
  const data = exampleCenter(Date.now())
  const contest = { id: 'a'.repeat(24), manager: true, title: data.contest.title, count: 3,
    beginAt: new Date(data.contest.beginAt).toISOString(), endAt: new Date(data.contest.endAt).toISOString() }
  const ok = (result: unknown) => JSON.stringify({ data: result })
  const fail = (error: string) => JSON.stringify({ error, code: 409 })
  const s = createStore(async () => JSON.stringify({ View: blank() }), undefined, async (key, args) => {
    const { path, body } = JSON.parse(args)
    const scenario = await Storage.getItem('access')
    if (key === 'desk.labScope') return ok({})
    const prefix = '/contest/' + contest.id + '/'
    if (key !== 'desk.api' || !path.startsWith(prefix)) return fail('意外的比赛')
    const route = path.slice(prefix.length)
    if (route === 'control/data' || route === 'control/data?view=profile') return ok({
      contest, manager: scenario !== 'site', siteManager: scenario === 'site',
      jobs: scenario === 'site' ? ['overview'] : undefined, services: { current: { features: {} } },
      siteAccess: [{ id: 'east', name: '东校区' }, { id: 'west', name: '西校区' }],
    })
    if (route === 'control/history') return ok({ entries: [] })
    if (route === 'control/checks?view=incident') return ok({
      contest: contest.id, at: Date.now(), begin: data.contest.beginAt, end: data.contest.endAt, mode: 'web',
      hasCC: true, stations: 4, synced: 3, waiting: 1, offline: 0, received: 27, pending: 1, attention: [],
    })
    if (route === 'control/checks') return ok({ roster: { count: 3 } })
    if (route === 'overview/data') return ok({ teams: 3, submissions: 42, accepted: 2, pending: 0 })
    if (route === 'control/center' && scenario !== 'site') {
      if (!body) return ok(scenario === 'manager'
        ? { ...data, host: null, systemAdmin: false, hostReason: '仅系统管理员可查看资源' } : data)
      const cc = data.cc!, item = cc.channels[0]
      if (scenario === 'bad-ack') return ok({ cc })
      const release = body.action === 'release'
      if (body.channel !== 'stable' || body.beginAt !== cc.beginAt || Object.keys(body).length !== (release ? 4 : 3)
        || (release ? !item.canRelease || body.frozenAt !== item.frozenAt : body.action !== 'freeze' || !item.canFreeze))
        return fail('通道、冻结时间或参数不匹配')
      cc.channels[0] = release
        ? { channel: 'stable', state: 'pending', canFreeze: true, canRelease: false, message: '稳定版已恢复自动核验' }
        : { channel: 'stable', state: 'frozen', canFreeze: false, canRelease: true, message: '稳定版已核验',
          version: '0.9.0', by: 55, frozenAt: Date.now() }
      return ok({ cc })
    }
    if (route === 'workstations/lab?siteId=west') return ok({ siteId: 'west', siteName: '西校区', enabled: true,
      mode: 'web', permissions: { manage: true, pair: true }, draft: { areas: [], teams: [] }, devices: [] })
    return fail('意外的考点或操作 ' + route)
  })
  void s.send('boot')
  s.d.base.set('https://contest.invalid')
  s.d.user.set('模拟管理员')
  s.d.contest.set(contest)
  s.go('home')
  return <Shell s={s} />
}

mount(TestCenter)
