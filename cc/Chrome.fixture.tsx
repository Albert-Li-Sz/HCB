// Native controls only. No contest session, WebView, camera or remote data.
import { mount, signal, Text, View } from 'nsh'
import { ContestHeader, ContestMenu } from './src/chrome'
import { menu } from './src/navigation'

function Fixture() {
  const selected = signal('detail')
  const items = menu({
    stage: 'running', unread: 12, can: { board: true, desk: true, print: true },
    sharing: { ready: true },
  })
  return (
    <View class="bg-background" style={{ flex: 1 }}>
      <ContestHeader title="校园程序设计竞赛 · 热身赛   /   水豚队   /   东楼 201 · A-07"
        sharing="共享 · 屏幕 + 摄像头 + 麦克风" healthy canView view={() => selected.set('share')}
        clock="00:00:59" active leave={() => selected.set('exit')} />
      <View style={{ flexDirection: 'row', flex: 1 }}>
        <ContestMenu items={items} selected={selected()} detached locked={selected() === 'exit'}
          command={(key) => selected.set(key)} />
        <Text class="text-foreground" style={{ padding: 12 }}>{selected()}</Text>
      </View>
    </View>
  )
}
mount(Fixture)
