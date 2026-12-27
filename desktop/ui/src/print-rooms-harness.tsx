import { mount } from 'nsh'
import { createStore, blank } from './model'
import { Shell } from './shell'

const ok = (data: unknown) => JSON.stringify({ data })
function TestApp() {
  const contest = { title: '机房打印', id: 'a'.repeat(24), manager: false, siteManager: true, count: 1, beginAt: '', endAt: '', jobs: ['documents'] }
  const site = { id: 'west', name: '西校区' }
  let revision = 3, printEnabled = true
  const printer = { name: 'Laser', kind: 'document', enabled: true, weight: 3, queue: 0, status: 'idle', sections: ['A'] as string[] | null }
  const host = { id: 'host', name: '教室主机', prefixes: ['B'], revision: 6, online: true, jobs: ['documents'], enabled: true, printers: [printer] }
  const s = createStore(async () => JSON.stringify({ View: blank() }), undefined, async (action, raw) => {
    const { path, body } = JSON.parse(raw)
    const endpoint = path?.split('/').slice(3).join('/')
    if (endpoint === 'control/data?view=profile') return ok({
      contest, manager: false, siteManager: true, jobs: contest.jobs, siteAccess: [site],
    })
    if (endpoint === 'station?siteId=west') return ok({
      siteId: site.id, siteName: site.name, revision, manager: true, printEnabled, hosts: [host], roles: contest.jobs,
      rooms: [
        { section: 'A', sectionName: '西楼 201', available: 0, dedicated: true, offline: ['教室主机 / Laser'] },
        { section: 'B', sectionName: '西楼 301', available: 1, dedicated: false, offline: [] },
      ],
    })
    if (endpoint === 'station' && body?.siteId === 'west') {
      if (body.action === 'printEnabled' && body.revision === revision) {
        printEnabled = body.printEnabled
        return ok({ revision: ++revision })
      }
      if (body.action === 'printer' && body.revision === host.revision && body.id === host.id &&
          body.printer === printer.name && body.preference.weight === 3) {
        printer.sections = body.preference.sections
        return ok({ revision: ++host.revision })
      }
    }
    return JSON.stringify({ error: '非预期的考点打印请求 ' + action + path, code: 409 })
  })
  void s.send('boot')
  s.d.base.set('https://example.invalid/d/test')
  s.d.expires.set(Date.now() + 60000)
  s.d.user.set('考点管理员')
  s.d.contest.set(contest)
  s.go('documents')
  return <Shell s={s} />
}
mount(TestApp)
