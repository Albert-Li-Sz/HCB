import { cleanup, computed, effect, signal, View } from 'nsh'
import { coverageChanges, coverageSummary, streamStatus, teamLocation, type Coverage } from '../../../resolver/public/js/capture-coverage'
import { Btn, row } from './kit'
import { Line, Note, Table, type Props } from './parts'

// The workspace remounts the current page on a site change. Keep transitions
// local to this view, including when the user is rotating live pictures.
export function CoveragePanel(props: Props) {
  const data = () => props.s.d.data().coverage as Coverage | undefined
  const open = signal(false), only = signal(true)
  const notice = signal({ text: '', warn: false })
  let previous: Coverage | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(timer))
  effect(() => {
    const current = data()
    const event = coverageChanges(previous, current)
    previous = current
    if (!current?.teams.length || event.text) {
      clearTimeout(timer)
      notice.set(event)
      if (event.text) timer = setTimeout(() => notice.set({ text: '', warn: false }), 20000)
    }
  })
  const items = computed(() => ((only() ? data()?.missing : data()?.teams) || [])
    .map(team => ({ id: team.uid, title: teamLocation(team), hint: streamStatus(team), warn: !!team.missing.length })))
  return (
    <If when={!!data()?.teams.length}>
      <View style={{ gap: 8 }}>
        <Note warn={!!data()?.missing.length} text={coverageSummary(data()!)} />
        <If when={notice().text}>
          <Note warn={notice().warn} text={notice().text} />
        </If>
        <View style={row}>
          <Btn label={open() ? '收起监考队伍' : '查看监考队伍'} press={() => open.set(!open())} />
          <If when={open()}>
            <Btn label={only() ? '全部监考队伍' : '只看画面缺失'} press={() => only.set(!only())} />
          </If>
        </View>
        <If when={open()}>
          <Table items={items()} hint="查找座位、队名或画面状态" empty="暂无画面缺失">
            {(item) => <Line title={item().title} hint={item().hint} warn={item().warn} />}
          </Table>
        </If>
      </View>
    </If>
  )
}
