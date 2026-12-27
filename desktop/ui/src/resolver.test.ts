import { test, expect } from 'nsh/test'
import { workspace } from './workspace'

test('each resolver start sends only its selected configuration and loads the newly returned session', async () => {
  const paths: string[] = []
  const configs: string[] = []
  const d = workspace(
    async (_, args) => {
      const { path, body } = JSON.parse(args)
      paths.push(path)
      if (body) {
        configs.push(body.config)
        expect(body.version === undefined).toBe(true)
        return JSON.stringify({ data: { id: 'show' + configs.length } })
      }
      return JSON.stringify({ data: { id: 'show' + configs.length, controlToken: 'key' + configs.length } })
    },
    () => 'resolver',
    () => {},
    () => {},
  )
  d.user.set('operator')
  d.contest.set({ id: 'spring', title: '春季赛', count: 1, beginAt: '', endAt: '' })
  for (const source of ['', '', 'spring/manual']) {
    const config = JSON.stringify({ source, boardId: 'all', rehearsal: false })
    await d.launch(config)
    const id = configs.length
    expect(configs[id - 1]).toBe(config)
    expect(paths.length).toBe(id * 2)
    expect(paths[id * 2 - 2]).toBe('/contest/spring/resolver/sessions')
    expect(paths[id * 2 - 1]).toBe('/contest/spring/resolver/sessions/show' + id)
    expect(d.session()).toBe('show' + id)
    expect(d.token()).toBe('key' + id)
    d.closeSession()
  }
})
