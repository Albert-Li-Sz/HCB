import { mount } from 'nsh'
import { blank, createStore } from './src/model'
import { Shell } from './src/shell'

function AlertsHarness() {
  const s = createStore(async action => JSON.stringify(action === 'boot'
    ? { Error: '本地服务不可用' }
    : { View: { ...blank(), connected: true, revoked: true, notice: '打印授权已失效，请在 Desktop 的打印机管理中重新接入' } }))
  void s.send('boot')
  return <Shell s={s} />
}

mount(AlertsHarness)
