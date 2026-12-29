import { computed, signal, View } from 'nsh'
import { Btn, Panel, Small } from './kit'
import { Line, Note, Table, type Props } from './parts'
import { needs, type Page } from './navigation'
import { clock, rows, type RecordData } from './workspace'

// Use the same permission checks and destinations as normal navigation.
// Opening this section must not change the clock, the recording or a login.
export function Incident(p: Props) {
  const s = p.s, d = s.d
  const initial = s.startTab() === 'incident' && d.page() === 'control' && d.manager() && d.allowed('control')
  const opened = signal(initial ? d.owner() : ''), waiting = signal(false), error = signal(''), result = signal<RecordData>({})
  const open = () => !!d.owner() && d.owner() === opened()
  const authorized = () => d.allowed('control') && d.manager()
  const data = computed(() => open() && authorized() && result().contest === d.owner() ? result() : {})
  const available = (page: Page) => d.allowed(page) && (d.manager() || !needs[page] || d.feature(needs[page]!))
  const entryActions = () => available('configuration') || available('desk') || available('floor')
  const juryActions = () => available('jury') || available('monitor')
  const equipmentActions = () => available('documents') || available('recording') || available('watch')
  const snapshot = computed(() => {
    const r = data()
    if (!r.at) return ''
    if (r.at >= r.end) return '比赛已结束，请核对收件记录与尾段补传。'
    if (!r.hasCC && r.mode !== 'cc') return '浏览器参赛，请现场核对页面时间，逐队通知离线机位。'
    if (!r.stations) return '尚无绑定的 CC 机位，请核对入场情况。'
    return r.synced + ' / ' + r.stations + ' 台已同步 · ' + r.waiting + ' 台待回报 · ' + r.offline + ' 台失联'
  })
  const attention = computed(() => rows(data().attention).map(v => ({
    title: '队伍 ' + v.team + (v.offline ? ' · 失联' : ' · 待回报'),
    hint: v.seen ? '最后联系 ' + clock(v.seen) : '未收到心跳',
  })))
  let generation = 0
  async function inspect() {
    const seq = ++generation, contest = d.owner()
    error.set('')
    result.set({})
    if (!authorized() || !open()) return
    waiting.set(true)
    try {
      const next = await d.get('control/checks?view=incident')
      if (seq !== generation || !open() || contest !== d.owner()) return
      if (next.contest !== contest || !next.at) throw Error('请核对比赛与插件版本')
      result.set(next)
    } catch (e) {
      if (seq === generation && open()) error.set('未能核对，请联系现场负责人。' + (e as Error).message)
    } finally {
      if (seq === generation) waiting.set(false)
    }
  }
  if (initial) queueMicrotask(() => {
    if (d.page() === 'control' && open() && authorized()) void inspect()
  })
  const toggle = () => {
    if (!open()) {
      opened.set(d.owner())
      void inspect()
    } else {
      generation++
      opened.set('')
      result.set({})
      waiting.set(false)
    }
  }
  return (
    <Panel>
      <Line title="现场处置" hint="断网、换机、争议题、卡纸和监看中断">
        <If when={open() && available('audit')}>
          <Btn id="incident-log" label="查看处理记录" ghost press={() => s.go('audit')} />
        </If>
        <Btn id="incident-toggle" label={open() ? '收起处理步骤' : '处理意外'} press={toggle} />
      </Line>
      <If when={open()}>
        <If when={authorized()}>
          <Line title={waiting() ? '正在核对机位与回执…' : '开赛与截止时间'} hint={data().at ?
            clock(data().begin) + ' 至 ' + clock(data().end) + ' · 检查于 ' + clock(data().at) : '按本机时间显示'}>
            <Btn id="incident-refresh" disabled={waiting()} label="重新核对" press={() => void inspect()} />
          </Line>
          <If when={!!error()}><Note warn text={error()} /></If>
          <If when={!!data().at}>
            <View style={{ gap: 8, paddingTop: 12, paddingHorizontal: 12 }}>
              <Note warn={!!data().offline || !!data().waiting} text={snapshot()} />
              <If when={!!data().hasCC || data().mode === 'cc'}>
                <Small>CC 下次心跳会回报时间。超过 45 秒无联系计为失联。旧版可能无回报。公告送达需另查。</Small>
              </If>
              <If when={!!data().hasCC || data().mode === 'cc' || !!data().received || !!data().pending}>
                <Small>{'CC 提交已收件 ' + data().received + ' 份 · 待查收 ' + data().pending + ' 份。请按原回执核对。'}</Small>
              </If>
              <If when={data().attention === null && !!(data().offline || data().waiting)}>
                <Small>请让机位监控负责人核对失联队伍。</Small>
              </If>
            </View>
          </If>
        </If>
        <If when={entryActions()}>
          <Line title="断网或无法入场" hint="延时后通知离线队伍。单队故障先换机。">
            <If when={available('configuration')}>
              <Btn id="incident-time" label="调整赛程" press={() => s.go('configuration', 'all', 'schedule')} />
            </If>
            <If when={available('desk')}><Btn id="incident-desk" label="检查公告送达" press={() => s.go('desk')} /></If>
            <If when={available('floor')}><Btn id="incident-seat" label="安排换机" press={() => s.go('floor')} /></If>
            <If when={available('configuration')}>
              <Btn id="incident-entry" label="核对参赛入口" press={() => s.go('configuration', 'all', 'participation')} />
            </If>
          </Line>
        </If>
        <If when={juryActions()}>
          <Line title="题目或评测异常" hint="裁判可按题暂缓公布，修正后再决定是否重测。">
            <If when={available('jury')}><Btn id="incident-jury" label="处理争议题" press={() => s.go('jury')} /></If>
            <If when={available('monitor')}><Btn id="incident-judge" label="查看评测队列" press={() => s.go('monitor')} /></If>
          </Line>
        </If>
        <If when={equipmentActions()}>
          <Line title="打印或监看中断" hint={available('documents') ? '卡纸先暂停接单，核对出纸后再补打。' : '确认哪路画面中断，再检查主备中转。'}>
            <If when={available('documents')}><Btn id="incident-papers" label="核对打印队列" press={() => s.go('documents')} /></If>
            <If when={available('watch')}><Btn id="incident-watch" label="检查机位画面" press={() => s.go('watch')} /></If>
            <If when={available('recording')}><Btn id="incident-relay" label="核对主备中转" press={() => s.go('recording', 'all', 'relay')} /></If>
          </Line>
        </If>
        <If when={!entryActions() && !juryActions() && !equipmentActions()}>
          <Note text="请将队伍、座位和故障时间告知本场现场控制负责人。更换全场入口前提醒选手保存代码和回执。" />
        </If>
        <If when={!!attention().length}>
          <View style={{ padding: 12 }}>
            <Table items={attention()} hint="按队伍编号查待通知机位" empty="没有匹配的机位">
              {r => <Line title={r().title} hint={r().hint} />}
            </Table>
          </View>
        </If>
      </If>
    </Panel>
  )
}
