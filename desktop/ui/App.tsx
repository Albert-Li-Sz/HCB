import { cleanup, computed, effect, mount } from 'nsh'
import { Application, currentWindow, Tray } from 'nsh/desktop'
import { Station } from 'hcb/native'
import { linuxUpdates, linux } from './src/linux'
import { createStore } from './src/model'
import { Shell } from './src/shell'
import trayIcon from './src/tray.png'

function App() {
  const s = createStore(
    (action, arg) => Station.request(action, arg),
    linux ? linuxUpdates((action, arg) => Station.request(action, arg)) : undefined,
    (action, arg) => Station.request(action, arg),
  )
  const win = currentWindow()
  const show = () => {
    win.show()
    win.focus()
  }
  win.set({ closeOnPress: false })
  Application.setQuitMode('explicit')
  cleanup(Application.on('reopen', show))
  cleanup(Application.on('secondInstance', show))
  cleanup(win.on('closePress', () => {
    if (!linux) return win.hide()
    if (s.modal() || s.busy() || s.installing()) return show()
    s.open('background')
  }))
  const connected = computed(() => s.view().connected)
  const paused = computed(() => s.view().paused)
  effect(() => {
    Tray.set({
      icon: trayIcon,
      tooltip: 'HCB Desktop · ' + s.status(),
      onClick: show,
      menu: [
        { label: '打开 HCB Desktop', onSelect: show },
        { label: s.status(), disabled: true },
        connected() && {
          label: paused() ? '开始接单' : '暂停接单',
          disabled: paused() && !s.canResume(),
          onSelect: () => {
            if (s.view().paused) {
              show()
              s.ask('resume')
            } else void s.send('pause')
          },
        },
        { type: 'separator' },
        {
          label: '退出界面，保留打印服务',
          onSelect: async () => {
            if (s.d.base()) await s.d.disconnect('', true)
            Application.quit()
          },
        },
        {
          label: '停止后台并退出…',
          onSelect: () => {
            show()
            s.ask('stop')
          },
        },
      ],
    })
  })
  cleanup(() => Tray.set(null))
  s.start()
  return <Shell s={s} />
}
mount(App)
