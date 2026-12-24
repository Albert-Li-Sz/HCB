import { computed, signal, View } from 'nsh'
import { Input } from 'nsh/base'
import { Btn, H2, Panel, row, Small } from './kit'
import { Head, Line, Note, Stats, Table, type Props } from './parts'
import { Choice, draft, Entry, Flag, Tabs } from './settings-form'
import { clock, rows, type RecordData } from './workspace'

const names: Record<string, string> = {
  enter: '入场', replacement: '换机', failed: '入场未完成', exit: '离场', help: '求助',
  gap: '共享异常', recovered: '共享恢复', return: '心跳恢复',
}
const duration = (ms: number) => ms ? (ms / 1000).toFixed(1) + ' 秒' : '—'
const asTime = (at: number) => at ? clock(at) : '—'
const options = (values: string[]) => Object.fromEntries(values.map(v => [v, v]))
const path = 'results/reconcile'

export function Reconciliation(p: Props) {
  const d = p.s.d
  const result = signal<RecordData>({})
  const initial = signal<RecordData>({})
  const tab = signal('issues')
  const editing = signal(false)
  const f = draft(d, initial, () => ({}))
  const data = computed(() => result().contest === d.owner() ? result() : {})
  const pending = () => rows(data().reports).filter(v => !v.closed).length
  const flags = computed(() => {
    const r = data()
    return [!r.ended && '比赛尚未结束', r.frozen && '仍在封榜', r.holds && r.holds + ' 项暂缓公布',
      rows(r.issues).length && r.issues.length + ' 条提交或成绩待查',
      r.print?.pending?.length && r.print.pending.length + ' 份打印待查',
      r.recording?.missing && r.recording.missing + ' 处录像缺段', pending() && pending() + ' 个问题未关闭'].filter(Boolean).join('，')
  })
  const issues = computed(() => rows(data().issues).map(v => ({
    title: v.area + ' · 队伍 ' + v.team + (v.pid ? ' · 题目 ' + v.pid : ''),
    hint: asTime(v.at) + ' · ' + v.problem,
  })))
  const paper = computed(() => rows(data().print?.pending).map(v => ({
    title: '账号 ' + v.uid + ' · ' + v.state, hint: (v.at ? asTime(v.at) + ' · ' : '') + (v.task ? '打印任务 ' + v.task : '请核对打印队列'),
  })))
  const media = computed(() => rows(data().recording?.tracks).slice().sort((a, b) => b.missingMs - a.missingMs).map(v => ({
    title: '队伍 ' + v.teamUid + (v.stream === 'screen' ? ' · 屏幕' : ' · 摄像头') + ' · ' + asTime(v.firstStart) + ' 至 ' + asTime(v.lastEnd),
    hint: ['缺失 ' + duration(v.missingMs), '补回 ' + duration(v.restoredMs),
      ...rows(v.gaps).map(g => clock(g.from) + ' 至 ' + clock(g.to))].join(' · '),
  })))
  const activity = computed(() => rows(data().activity).flatMap(a => rows(a.recent).map(e => ({
    at: e.at, title: '队伍 ' + a.team + ' · ' + names[e.kind],
    hint: [clock(e.at), e.detail, e.duration && '恢复用时 ' + duration(e.duration)].filter(Boolean).join(' · '),
  }))).sort((a, b) => b.at - a.at))
  const current = () => tab() === 'issues' ? issues() : tab() === 'paper' ? paper() : tab() === 'media' ? media() : activity()
  const refresh = () => d.perform(async () => {
    const r = await d.get(path)
    if (!r.at || r.contest !== d.owner()) throw Error('请核对当前比赛和插件版本')
    result.set(r)
  }, '', false)
  function edit(item?: RecordData) {
    if (editing() || d.busy()) return
    initial.set(item || { source: '选手', severity: '影响操作', closed: false })
    editing.set(true)
  }
  async function save() {
    const fields = f.value()
    if (!['title', 'owner', 'impact', 'reproduce', ...(fields.closed ? ['retest'] : [])].every(k => fields[k]?.trim())) {
      d.error.set('请写清问题、影响、复现步骤和负责人。复测通过后再填写结果并关闭。')
      return
    }
    const ok = await d.perform(() => d.post(path, { ...fields, action: 'report' }), '现场问题已保存', false)
    if (!ok) return
    f.reset()
    editing.set(false)
    await refresh()
  }
  function download() {
    d.question('保存核对报告', '将按当前权限重新核对本场，报告含队伍编号和可见的现场反馈。请妥善保管下载目录中的文件。',
      () => void d.exportFile('reconcile', 'all'))
  }
  return (
    <View style={{ gap: 12 }}>
      <Head title="赛后核对" hint="按当前记录核对，与所选成绩快照无关。赛中仅供排查。">
        <Btn id="reconcile-check" label={data().at ? '重新核对' : '开始核对'} disabled={d.busy() || editing()} press={() => void refresh()} />
      </Head>
      <If when={!!data().at}>
        <Stats items={[
          ['回执匹配', data().cc?.matched + ' / ' + data().cc?.total],
          ['计分一致', data().grades?.matched + ' / ' + data().grades?.total],
          ['已打印', data().print ? data().print.printed + ' / ' + data().print.total : '未检查'],
          ['录像缺段', data().recording?.tracks?.length ? data().recording.missing : '未检查'],
        ]} />
        <Note warn={!!flags()} text={flags() || '已检查的项目没有待办，请核对未检查的项目及现场反馈。'} />
        <Line title={asTime(data().at) + ' · ' + data().teams + ' 队'} hint={'已入库待查收 ' + data().cc?.recoverable +
          '，拒收 ' + data().cc?.rejected + '，未匹配 CC 回执 ' + data().cc?.other + '（含浏览器提交）。赛外或已移除题目 ' + data().grades?.outside}>
          <Btn id="save-reconcile" label="核对并保存报告" disabled={d.busy() || editing()} press={download} />
        </Line>
        <Tabs id="reconcile-tab" options={{ issues: '提交与成绩', paper: '打印', media: '录像', activity: '现场记录', reports: '问题与复测' }}
          active={tab()} select={v => { if (!editing()) tab.set(v) }} />
        <If when={tab() !== 'reports'}>
          <If when={tab() === 'media' && !!data().recording}>
            <Small>按当前录制要求和分段回执核对，补回时长只算已覆盖的上报缺段，未读取原片。</Small>
          </If>
          <If when={tab() === 'paper' && !!data().print}>
            <Small>{(data().print?.receipts ? 'CC 打印回执匹配 ' + data().print.matched + ' / ' + data().print.receipts + '，' : '') + '纸张送达需另行确认。'}</Small>
            <If when={!!data().print?.other}>
              <Small>{'另有 ' + data().print?.other + ' 份打印任务未匹配 CC 回执，可能来自网页或旧版客户端。'}</Small>
            </If>
          </If>
          <If when={tab() === 'activity' && !!data().activity}>
            <Small>每队最近 40 次事件，心跳间隔超过 45 秒后记录恢复。下载报告可查看累计次数。</Small>
          </If>
          <Table items={current()} hint="查找队伍编号或问题" empty={tab() === 'media' ? '未发现录像回执，请检查录制设置和回放岗位' :
            tab() === 'paper' && !data().print ? '请核对文档打印岗位和比赛设置' : tab() === 'activity' ?
              '暂无可见记录，请核对机位监控权限' : '没有待查项目'}>
            {item => <Line title={item().title} hint={item().hint} />}
          </Table>
        </If>
        <If when={tab() === 'reports'}>
          <If when={!data().reports}><Note text="请联系有现场控制和成绩导出岗位的比赛管理员。" /></If>
          <If when={!!data().reports && !editing()}>
            <Head title="现场问题与复测" hint={'待处理 ' + pending() + ' 项，按来源、负责人或问题搜索。'}>
              <Btn id="reconcile-new" label="登记问题" press={() => edit()} />
            </Head>
            <Table items={rows(data().reports)} empty="本场还没有登记问题">
              {v => <Line title={v().source + ' · ' + v().title} hint={[v().closed ? '已关闭' : v().severity, v().owner, v().impact].join(' · ')}>
                <Btn id={'reconcile-edit-' + v().id} label="查看与复测" press={() => edit(v())} />
              </Line>}
            </Table>
          </If>
          <If when={editing()}>
            <Note text="反馈仅供本场管理人员使用。不要填写密码、选手姓名或直播地址。" />
            <Panel>
              <Choice f={f} path="source" title="反馈来源" options={options(['选手','裁判','技术组','主办方'])} />
              <Choice f={f} path="severity" title="严重程度" options={options(['影响操作','阻断','建议'])} />
              <Entry f={f} path="owner" title="负责人" width={190} />
              <Entry f={f} path="title" title="问题简述" width={240} />
              <Entry f={f} path="impact" title="影响范围" width={240} />
            </Panel>
            <Each of={['reproduce', 'retest']}>{key => (
              <View style={{ gap: 8 }}>
                <H2>{key() === 'reproduce' ? '复现步骤' : '复测结果'}</H2>
                <Input testID={'issue-' + key()} multiline submitBehavior="newline" autoCorrect={false}
                  accessibilityLabel={key() === 'reproduce' ? '复现步骤' : '复测结果'}
                  value={f.get(key()) || ''} class="text-foreground border border-border"
                  style={{ height: 78, padding: 8, borderRadius: 7, fontSize: 14, lineHeight: 20 }}
                  onChange={e => f.set(key(), e.value)} />
              </View>
            )}</Each>
            <Flag f={f} path="closed" title="复测通过，关闭问题" />
            <View style={row}>
              <Btn primary id="reconcile-save" label="保存问题" disabled={d.busy()} press={() => void save()} />
              <Btn id="reconcile-cancel" label="取消编辑" disabled={d.busy()} press={() => { f.reset(); editing.set(false) }} />
            </View>
          </If>
        </If>
      </If>
    </View>
  )
}
