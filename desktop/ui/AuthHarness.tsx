// NSH test entry only. Exercise the pending connection without opening an external
// browser, granting a session or replacing the operator's clipboard.
import { mount } from 'nsh'
import { blank, createStore } from './src/model'
import { Shell } from './src/shell'

function AuthHarness() {
  const s = createStore(
    async () => JSON.stringify({ View: blank() }),
    undefined,
    async () => JSON.stringify({ data: { active: false } }),
  )
  const copy = s.d.copyCode
  s.d.copyCode = () => copy(async text => text === '00123456' ? 'written' : 'failed')
  void s.send('boot')
  s.d.base.set('https://example.invalid/d/trial')
  s.d.code.set('00123456')
  s.d.expires.set(Date.now() + 180000)
  s.d.remaining.set(180)
  s.go('services')
  return <Shell s={s} />
}
mount(AuthHarness)
