import { CoveragePanel } from './coverage'
import { streamStatus, type CoverageTeam } from '../../../resolver/public/js/capture-coverage'
import { BalloonControls } from './service-access'
import { computed, signal, Text, View } from 'nsh'
import { displays } from 'nsh/desktop'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Markdown, MessageEditor, Note, Pick, Stats, Table, size, type Props } from './parts'
import { clock, payload, rows, type RecordData } from './workspace'

function Delivery(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    finished = signal(false)
  const items = computed(() => {
    const teams = new Map(rows(v().teams).map((t) => [t.uid, t]))
    const problems = new Map(rows(v().problems).map((t) => [t.pid, t]))
    return rows(v().balloons)
      .filter((b) => b.state === 'active' && !!b.delivered === finished())
      .map((b) => {
        const t = teams.get(b.uid),
          p = problems.get(b.pid)
        return {
          ...b,
          title: [t?.seat, t?.name, p?.label + ' 题', b.color?.name || p?.color?.name, b.first ? '一血' : '']
            .filter(Boolean)
            .join(' · '),
        }
      })
  })
  const act = (b: RecordData, reprint = false) => {
    const text = reprint ? '补打小票' : b.delivered ? '撤销送达' : '确认送达'
    const submit = () => void d.act(
      'balloons',
      payload(reprint ? 'reprint' : 'deliver', { ids: [b.id], undo: !!b.delivered }),
      reprint ? '补打已提交' : b.title + (b.delivered ? ' · 已撤销送达' : ' · 已送达，可在「已送达」中撤销'),
    )
    if (reprint) d.question(text, b.title + '，将提交一张新的配送小票。', submit)
    else submit()
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="气球配送"
        hint={v().enabled ? '核对座位、题号和颜色后再标记送达。' : '本场尚未开启气球配送。'}
      >
        <Btn label="待配送" primary={!finished()} press={() => finished.set(false)} />
        <Btn label="已送达" primary={finished()} press={() => finished.set(true)} />
      </Head>
      <If when={d.manager()}>
        <BalloonControls d={d} tickets />
      </If>
      <If when={v().afterFreeze === 'stop' && v().contest?.locked}>
        <Note warn text="已封榜，暂停派送和补打。请核对已领小票及在途气球。" />
        <Each of={rows(v().backlog)} key={z => z.zone}>
          {z => <Line title={z().zone + ' · 待核对 ' + z().count + ' 个'}
            hint={'已领票或已打印 ' + z().inTransit + ' 个 · 最久等待 ' + z().minutes + ' 分钟'} />}
        </Each>
      </If>
      <Table items={items()} hint="按座位、队名、题号筛选" empty="当前分类没有配送任务">
        {(b) => (
          <Line
            title={b().title}
            hint={
              (b().held && !b().delivered ? '暂缓配送 · ' : '') +
              clock(b().at) +
              (b().ticket?.printer ? ' · ' + b().ticket.printer : '')
            }
          >
            <If when={v().tickets && !b().delivered && !b().held}>
              <Btn label="补打" disabled={b().ticket?.status === 'printing'} press={() => act(b(), true)} />
            </If>
            <Btn
              label={b().delivered ? '撤销送达' : '确认送达'}
              disabled={(!b().delivered && !!b().held) || !v().enabled}
              primary={!b().delivered}
              press={() => act(b())}
            />
          </Line>
        )}
      </Table>
    </View>
  )
}
function Presence(props: Props) {
  const s = props.s
  const v = s.d.data,
    only = signal(false)
  const current = signal(''), message = signal('')
  const reports = computed(() => rows(v().reports))
  const streams = computed(() => new Map<number, CoverageTeam>((v().coverage?.teams || [])
    .map((team: CoverageTeam) => [team.uid, team])))
  const checked = computed(() => reports().filter(r => r.check?.replies === 3).length)
  const send = async (r:RecordData, done:boolean) => {
    if (!message().trim() || message().length>240) return
    if (await s.d.act('presence/data', {action:'review',ref:r.ref,previous:r.review?.at||0,text:message().trim(),done},
      done ? '处理结果已发送' : '已发送给选手')) current.set('')
  }
  const alerts = computed(() => {
    const descriptions = new Map<number, string[]>()
    for (const item of rows(v().alerts)) {
      let messages = descriptions.get(item.uid)
      if (!messages) descriptions.set(item.uid, (messages = []))
      messages.push(item.text)
    }
    return descriptions
  })
  const seats = computed(() =>
    rows(v().zones)
      .flatMap((z) => rows(z.teams))
      .filter((t) => !only() || t.state !== 'online' || t.alerts?.length || streams().get(t.uid)?.missing.length),
  )
  return (
    <View style={{ gap: 14 }}>
      <Head title="机位监控" hint={v().alerts?.length ? '先看异常机位，换机后核对队名和新座位。' : '核对在线人数和座位。需要换机时先找到对应队伍。'}>
        <Btn label={only() ? '全部机位' : '只看异常'} press={() => only.set(!only())} />
      </Head>
      <Stats
        items={[
          ['机位', v().total],
          ['Agent 在线', v().agents],
          ['在线', v().counts?.online],
          ['异常', v().alerts?.length],
        ]}
      />
      <CoveragePanel s={s} />
      <If when={Array.isArray(v().reports)}>
        <Head title="HCB CC · 自测与现场处理" hint="按异常优先显示。网络通过表示三次检测均成功，缺少本机编译器仍可交题。"/>
        <Stats items={[
          ['已检测', reports().filter(r=>r.check).length],
          ['CC 构建', v().buildCount > 1 ? v().buildCount + ' 种 · 请核对' : v().buildCount || '—'],
          ['未上报', v().unverified || 0],
          ['网络通过', checked() + ' / ' + v().total],
          ['需跟进', reports().filter(r => r.attention).length],
        ]}/>
        <Table items={reports().filter(r=>!only()||r.attention)} empty="暂无符合条件的自测记录" hint="搜索座位、队伍或异常">
          {(r) => <View style={{ gap: 6 }}>
            <Line title={[r().seat,r().name,r().status].filter(Boolean).join(' · ')}
              hint={[r().client && 'CC '+r().client+' · '+r().build, r().check ? clock(r().check.at)+' 自测 · '+r().check.replies+'/3 · '+r().check.latency+' ms' : '未检测网络',
                r().check?.missing?.length && '本机缺少 '+r().check.missing.join('、'), r().media,
                r().gaps?.length && '本机异常记录 '+r().gaps.map((g: RecordData) => clock(g.from)+'–'+clock(g.to)+' '+g.issue).join('，'),
                r().gap && '最近异常 '+clock(r().gap.from)+' 至 '+(r().gap.to?clock(r().gap.to):'现在')+' · '+r().gap.issue,
                r().lastSeen && '最后联系 '+clock(+new Date(r().lastSeen)),
                r().replacement && clock(r().replacement)+' 换机',r().print && clock(r().print)+' 测试打印',
                r().review && (r().review.done?'已处理':'处理中')+' · '+r().review.text].filter(Boolean).join('  ')}>
              <Btn label={current()===r().ref?'收起':'跟进'} press={()=>{current.set(current()===r().ref?'':r().ref);message.set('')}}/>
            </Line>
            <If when={current()===r().ref}>
              <View style={row}>
                <Field id="cc-review" value={message()} set={v=>message.set(v.slice(0,240))} hint="给选手的操作指引或处理结果"/>
                <Btn label="发送指引" disabled={!message().trim()||s.d.busy()} press={()=>void send(r(),false)}/>
                <Btn label="处理完成" disabled={!message().trim()||s.d.busy()} primary press={()=>void send(r(),true)}/>
              </View>
            </If>
          </View>}
        </Table>
      </If>
      <Table items={seats()} empty="没有匹配的机位" hint="按座位、IP 或队名查找">
        {(x) => (
          <Line
            title={(x().seat || '未分配') + '   ' + x().name}
            hint={[
              x().zone,
              streamStatus(streams().get(x().uid)),
              x().host,
              x().agentOnline ? 'Agent 在线' : '',
              x().ip,
              x().browser?.name,
              x().lastSeen ? clock(x().lastSeen) : '尚未上线',
              ...(alerts().get(x().uid) || (x().alerts || []).map((a: any) => a.text || a.message || a)),
            ]
              .filter(Boolean)
              .join('  ')}
          >
            <Chip
              ok={x().state === 'online'}
              label={
                x().pendingConfirmation
                  ? '待重新确认'
                  : x().state === 'online'
                    ? '在线'
                    : x().lastSeen
                      ? '离线'
                      : '未上线'
              }
            />
          </Line>
        )}
      </Table>
    </View>
  )
}
function Monitor(props: Props) {
  const s = props.s
  const v = s.d.data,
    m = () => v().summary || {}
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="评测监控"
        hint={
          '累计通过 ' +
          m().accepted +
          ' / ' +
          m().total +
          '    ·    最长等待 ' +
          m().oldestPendingSeconds +
          ' 秒'
        }
      >
        <Btn label="处理异常" press={() => s.go('jury')} />
      </Head>
      <Stats
        items={[
          ['在线评测机', m().judgesOnline],
          ['队列', m().queueLength],
          ['待评测', m().pending],
          ['系统错误', m().systemErrors],
        ]}
      />
      <Each of={rows(v().alerts)}>{(a) => <Note warn text={a().text} />}</Each>
      <H2>评测机</H2>
      <Table items={rows(v().machines)} empty="没有评测机上报状态">
        {(m) => (
          <Line
            title={m().name}
            hint={
              '正在评测 ' +
              m().activeCount +
              '   ·   并发 ' +
              (m().concurrency ?? '—') +
              '   ·   最近 5 分钟 ' +
              m().judged5 +
              ' 次'
            }
          >
            <Chip
              label={m().online ? (m().state === 'busy' ? '评测中' : '在线') : '离线'}
              ok={m().online}
              amber={!m().online}
            />
          </Line>
        )}
      </Table>
      <H2>待评测与系统错误</H2>
      <Table items={[...rows(v().systemErrors), ...rows(v().pending)]} empty="目前没有积压或系统错误">
        {(x) => <Line title={[x().team, x().problem, x().lang].join(' · ')} hint={x().rid} />}
      </Table>
    </View>
  )
}
export function deliveryTitle(delivery: RecordData) {
  const c = delivery.channels
  if (c) return [
    c.web ? '网页确认 ' + c.webConfirmed + '/' + c.web : '',
    c.cc ? 'CC 送达 ' + c.ccDelivered + '/' + c.cc : '',
    c.waiting ? '待分区 ' + c.waiting + ' 队' : '',
  ].filter(Boolean).join(' · ')
  return (delivery.delivered == null ? '已确认 ' + delivery.confirmed : 'CC 已送达 ' + delivery.delivered) + ' / ' + delivery.total + ' 队'
}
export function webPending(delivery: RecordData) {
  const c = delivery.channels
  return c ? Math.max(0, c.web - c.webConfirmed) : delivery.delivered == null ? rows(delivery.missing).length : 0
}
function Questions(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    chosen = signal(''),
    drafts = d.drafts,
    tab = signal(s.startTab() === 'announcements' ? 'announcements' : 'pending')
  const write = (key: string, text: string) => drafts.set({ ...drafts(), [key]: text })
  const noticeKey = 'announcement'
  const showMissing = signal('')
  const important = signal(true)
  function remind(item: RecordData) {
    const count = webPending(item.delivery)
    if (!count) return
    d.question('提醒未确认队伍', '仅发送给仍未确认该版本的队伍（当前 ' + count + ' 队）。', () => {
      void d.perform(async () => {
        const result = await d.post('clarification-desk/data', payload('', {
          action: 'announcement-remind', id: item.id, version: item.delivery.version,
        }))
        warning.set(result.warning || '')
      }, '已处理提醒，请核对确认名单')
    }, item.text)
  }
  const editing = signal<RecordData | null>(null)
  const correction = () => drafts()['edit-' + editing()?.id] ?? editing()?.text ?? ''
  function finishEdit(id: string) {
    const next = { ...drafts() }
    delete next['edit-' + id]
    drafts.set(next)
    editing.set(null)
  }
  function changeNotice(item: RecordData, remove: boolean) {
    const key = 'edit-' + item.id
    const args = {
      action: remove ? 'announcement-remove' : 'announcement-edit',
      id: item.id,
      previous: item.text,
      version: item.delivery?.version,
      text: remove ? undefined : drafts()[key]?.trim(),
    }
    d.question(
      remove ? '撤下比赛页公告' : '更正比赛页公告',
      '系统将通知全部参赛队。更正后的公告会重新通知，原公告推送过直播时会同步发布更正或撤回通知。',
      () => {
        void d.perform(
          async () => {
            const result = await d.post('clarification-desk/data', payload('', args))
            warning.set(result.warning || '')
            finishEdit(item.id)
          },
          remove ? '已撤下公告' : '已更正公告',
        )
      },
      remove ? item.text : args.text,
    )
  }
  const warning = signal('')
  function send(action: string, id?: string) {
    const key = id || noticeKey
    const text = drafts()[key]?.trim() || ''
    const writing = action === 'announce' || action === 'reply'
    const requireConfirmation = action === 'announce' && important()
    const target = rows(v().pending).find((r) => r.id === id)
    const run = async () => {
      const args = writing ? { action, id, text, subject: 0, important: requireConfirmation } : { action, id }
      const ok = await d.perform(
        async () => {
          const result = await d.post('clarification-desk/data', payload('', args))
          warning.set(result.warning || '')
        },
        action === 'reply' ? '已私下回复' : action === 'announce' ? '已发布公告' : '答疑状态已更新',
      )
      if (ok && writing) {
        if (chosen() === id) chosen.set('')
        write(key, '')
      }
    }
    if (writing)
      d.question(
        action === 'reply' ? '私下回复 ' + target?.team?.name : '向全场发布公告',
        action === 'reply' ? '仅提问队伍可见，请核对回复内容。'
          : requireConfirmation ? '将通知全部参赛队，可在公告列表核对送达情况。'
            : '全场可见，仅通知已订阅的队伍，无需确认。',
        () => void run(),
        text,
      )
    else void run()
  }
  return (
    <View style={{ gap: 14 }}>
      <Head title="答疑与公告" hint={tab() === 'pending'
        ? (rows(v().pending).length ? '待回复 ' + rows(v().pending).length + ' 条，先认领再回复本队。' : '当前没有待回复的问题。')
        : tab() === 'announcements' ? '全场可见，发布前去掉队名、代码和个人信息。' : '回看本队提问和裁判回复。'}>
        <Each
          of={[
            ['pending', '待回复'],
            ['answered', '已回复'],
            ['announcements', '公告'],
          ]}
        >
          {(a) => (
            <Btn
              id={'desk-' + a()[0]}
              label={a()[1]}
              primary={a()[0] === tab()}
              press={() => tab.set(a()[0])}
            />
          )}
        </Each>
      </Head>
      <If when={!!warning()}>
        <Note warn text={warning()} />
      </If>
      <If when={tab() === 'announcements' && !!editing()}>
        <Panel>
          <Line title="更正比赛页公告" hint="已送达的私信和已发布的字幕会保留原内容。">
            <Btn
              id="cancel-correction"
              label="取消更正"
              disabled={d.busy()}
              press={() => finishEdit(editing()!.id)}
            />
          </Line>
          <MessageEditor
            id="correction"
            value={correction()}
            set={(v) => write('edit-' + editing()?.id, v)}
            disabled={d.busy()}
            unchanged={correction().trim() === editing()?.text?.trim()}
            submit={() => changeNotice(editing()!, false)}
          />
        </Panel>
      </If>
      <If when={tab() === 'announcements' && !editing()}>
        <Panel>
          <Line title="重要公告" hint={important() ? '通知全部参赛队，逐队核对送达情况' : '仅通知已订阅的队伍，无需确认'}>
            <Btn id="notice-important" label={important() ? '已开启' : '已关闭'} primary={important()} press={() => important.set(!important())} />
          </Line>
          <MessageEditor
            id="notice"
            value={drafts()[noticeKey] || ''}
            set={(v) => write(noticeKey, v)}
            disabled={d.busy()}
            submit={() => send('announce')}
          />
        </Panel>
      </If>
      <Table items={rows(v()[tab()])} empty="当前分类没有内容">
        {(q) => (
          <View style={{ gap: 6 }}>
            <If when={tab() === 'announcements' && !!q().delivery}>
              <Line title={deliveryTitle(q().delivery || {})}>
                <If when={!!rows(q().delivery?.missing).length}>
                  <Btn id={'missing-' + q().id}
                    label={showMissing() === q().id ? '收起名单' : (q().delivery?.channels ? '查看名单 ' : q().delivery?.delivered == null ? '待确认 ' : '未送达 ') + rows(q().delivery?.missing).length + ' 队'}
                    press={() => showMissing.set(showMissing() === q().id ? '' : q().id)} />
                  <If when={webPending(q().delivery || {}) > 0}>
                    <Btn id={'remind-' + q().id} label="提醒未确认队伍" disabled={d.busy()} press={() => remind(q())} />
                  </If>
                </If>
              </Line>
              <If when={showMissing() === q().id}>
                <Note text={rows(q().delivery?.missing).map(t => [
                  t.channel === 'waiting' ? '待分区' : t.channel === 'cc' ? 'CC 未送达' : t.channel === 'web' ? '网页待确认' : '',
                  t.seat, t.name,
                ].filter(Boolean).join(' ')).join('、')} />
              </If>
            </If>
            <Line
              title={q().team?.name || q().label || '全场公告'}
              hint={[q().team?.seat, q().team && q().label, q().corrected && '更正', clock(q().at), q().claim?.name]
                .filter(Boolean)
                .join(' · ')}
            >
              <If when={tab() === 'announcements'}>
                <Btn
                  id={'edit-announcement-' + q().id}
                  label="更正"
                  disabled={d.busy() || !!editing()}
                  press={() => editing.set(q())}
                />
                <Btn
                  id={'remove-announcement-' + q().id}
                  label="撤下"
                  danger
                  disabled={d.busy() || !!editing()}
                  press={() => changeNotice(q(), true)}
                />
              </If>
              <If when={tab() === 'pending'}>
                <Btn
                  label={q().claim?.mine ? '释放' : '认领'}
                  disabled={q().claim && !q().claim.mine}
                  press={() => send(q().claim?.mine ? 'release' : 'claim', q().id)}
                />
                <Btn
                  primary
                  id={'reply-' + q().id}
                  label={chosen() === q().id ? '收起' : '回复'}
                  disabled={q().claim && !q().claim.mine}
                  press={() => chosen.set(chosen() === q().id ? '' : q().id)}
                />
              </If>
            </Line>
            <View style={{ paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}>
              <Markdown text={q().text} />
              <If when={!!q().reply?.text}>
                <View style={{ gap: 6, borderRadius: 7, padding: 12 }} class="bg-muted">
                  <Small>{'裁判回复 · ' + clock(q().reply?.at)}</Small>
                  <Markdown text={q().reply?.text || ''} />
                </View>
              </If>
            </View>
            <If when={tab() === 'pending' && chosen() === q().id}>
              <MessageEditor
                id="reply"
                value={drafts()[q().id] || ''}
                set={(v) => write(q().id, v)}
                disabled={d.busy() || (!!q().claim && !q().claim.mine)}
                submit={() => send('reply', q().id)}
              />
            </If>
          </View>
        )}
      </Table>
    </View>
  )
}
function JuryTreatment(p: { s: Props['s']; hold: RecordData; close: () => void }) {
  const d = p.s.d
  const message = signal(''), reason = signal(''), mode = signal('all')
  const preview = signal<RecordData | null>(null)
  const h = () => p.hold
  const status = () => h().batch ? ' · 已处理 ' + h().batch.sent + '/' + h().batch.total + ' 份，跳过 ' + h().batch.skipped + ' 份' : ''
  const current = () => h().current?.version || ''
  const revised = () => h().statement && current() !== h().statement
  const waiting = () => '仍在评测 ' + (h().waiting || 0) + ' 份' + status() +
    (d.data().frozen ? '。恢复后仍按封榜规则显示。' : '。核对送评和成绩后再恢复公布。')
  const publish = () => {
    const text = message().trim()
    if (!text || !current() || text.length > 1000) return
    const request = payload('correction', { id: h().id, version: current(), confirm: true, text })
    d.question('发布 ' + h().label + ' 题全场更正', '所有队伍都会收到提醒。题面 ' + current() + '。\n' + text, () => {
      void d.perform(async () => {
        const result = await d.post('jury', request)
        if (result.ok) message.set('')
        if (result.warning) throw Error('公告已发布。' + result.warning)
      }, '已发布全场更正，请核对重测范围。')
    })
  }
  const inspect = () => {
    preview.set(null)
    const id = h().id
    void d.perform(async () => {
      const info = await d.post('jury', payload('review', { id, mode: mode(), preview: true }))
      if (info.version && id === h().id) {
        mode.set(info.mode)
        preview.set(info)
      }
    }, '', false)
  }
  const scope = () => (preview()?.resuming ? '接续上次批次，剩余 ' : '重测 ') + preview()?.count +
    ' 份，涉及 ' + preview()?.accounts + ' 个账号，其中 ' + preview()?.accepted + ' 份已通过。' +
    '本范围仍有 ' + preview()?.waiting + ' 份在评测。'
  const confirm = () => {
    const info = preview()
    if (!info?.count || !reason().trim()) return
    const request = payload('review', { mode: info.mode, id: h().id, version: info.version,
      through: info.through, confirm: true, reason: reason().trim() })
    d.question('确认重测 ' + h().label + ' 题', scope() +
      (info.resuming ? '沿用原快照和名单。' : '送评前保存成绩快照。') + '暂缓仍生效。原因是' + reason().trim() + '。', () => {
      preview.set(null)
      void d.perform(async () => {
        await d.post('jury', request)
        reason.set('')
      }, '已处理重测批次，请核对队列与操作记录。')
    })
  }
  return (
    <View style={{ gap: 12 }}>
      <Panel>
        <Line title={h().label + ' 题 · ' + (revised() ? '题面已更新 ' : '当前题面 ') + (current() || '暂无法核对')}
          hint={'请出题人在 Hydro 修订后刷新核对。' + waiting()}>
          <Btn label="刷新核对" disabled={d.busy()} press={() => { preview.set(null); void d.refresh() }} />
          <Btn label="收起" disabled={d.busy()} press={p.close} />
        </Line>
        <If when={!!d.data().canPublish && !!current()}>
          <MessageEditor id="jury-correction" value={message()} set={v => message.set(v)} submit={publish} disabled={d.busy()} />
        </If>
        <If when={!d.data().canPublish}>
          <Line title="请联系答疑与公告负责人发布更正" />
        </If>
      </Panel>
      <If when={!!d.data().canReview}>
        <Panel>
          <Line title="仅处理本题暂缓范围内的已评测记录" hint="跳过取消、仍在评测与预览后新增的提交。续办时沿用原名单。">
            <If when={!h().batch || h().batch.done}>
              <Pick id="jury-scope" title="重测范围" value={mode()} set={v => { mode.set(v); preview.set(null) }}
                items={[{ id: 'all', name: '全部已评测' }, { id: 'failed', name: '仅未通过' }, { id: 'accepted', name: '仅已通过' }]} />
            </If>
            <Btn id="jury-inspect" label={h().batch && !h().batch.done ? '预览剩余提交' : '预览重测范围'}
              press={inspect} disabled={d.busy()} />
          </Line>
          <If when={!!preview()}>
            <Line title={scope()}>
              <Field id="jury-why" hint="重测原因" width={175} value={reason()} set={v => reason.set(v)} />
              <Btn id="jury-queue" label={preview()?.resuming ? '继续送评' : '保存快照并重测'} primary press={confirm}
                disabled={d.busy() || !reason().trim() || !preview()?.count} />
            </Line>
          </If>
        </Panel>
      </If>
      <If when={!d.data().canReview}><Note text="批量重测需要 Hydro 题目重测权限。" /></If>
    </View>
  )
}

function Jury(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    reason = signal(''),
    pid = signal(''),
    since = signal('0'), treating = signal('')
  function change(hold?: RecordData) {
    if (!reason().trim()) return
    const problem = rows(v().problems).find(row => String(row.pid) === pid())
    const sentence = hold ? '解除 ' + hold.label + ' 题的暂缓' : '暂缓公布 ' + problem?.label + ' 题'
    const impact = hold ? '仍有 ' + (hold.waiting || 0) + ' 份在评测。' + (hold.batch && !hold.batch.done ? '重测中断，建议先续办。' : '') +
      '仅解除本条暂缓，继续遵守其他暂缓和封榜规则。'
      : '从开赛后第 ' + since() + ' 秒起对所有队伍隐藏本题的公开判定。提交和评测继续。'
    d.question(
      sentence,
      impact + ' 原因是' + reason().trim(),
      () =>
        void d.perform(async () => {
          await d.post(
            'jury',
            payload(hold ? 'release' : 'hold', {
              pid: Number(pid()),
              since: Number(since()),
              reason: reason().trim(),
              id: hold?.id,
            }),
          )
          reason.set('')
        }, '裁判操作已记录'),
    )
  }
  return (
    <View style={{ gap: 14 }}>
      <Head title="异常处理" hint="暂缓只影响成绩公布，评测继续。每次操作都要填写原因。" />
      <Pick
        title="题目"
        id="problem"
        value={pid()}
        items={rows(v().problems).map((r) => ({ id: String(r.pid), name: r.label + ' 题' }))}
        set={(v) => pid.set(v)}
      />
      <View style={row}>
        <Small>从开赛后第</Small>
        <Field id="since" width={78} hint="0" value={since()} set={(v) => since.set(v)} />
        <Small>秒起</Small>
        <Field id="reason" hint="处理原因" value={reason()} set={(v) => reason.set(v)} />
        <Btn
          label="暂缓公布"
          disabled={!pid() || !reason().trim() || !/^\d+$/.test(since())}
          press={() => change()}
        />
      </View>
      <Panel>
        <Each of={rows(v().holds)} key={(v) => v.id}>
          {(h) => (
            <View style={{ gap: 10 }}>
              <Line title={h().label + ' 题 · ' + h().reason} hint={h().operator + ' · ' + clock(h().at) + ' · 第 ' + h().since + ' 秒起'}>
                <Btn id={'jury-treat-' + h().id} label="更正与重测" disabled={d.busy()} press={() => treating.set(h().id)} />
                <Btn label="解除暂缓" disabled={d.busy() || !reason().trim()} press={() => change(h())} />
              </Line>
              <If when={treating() === h().id}>
                <JuryTreatment s={s} hold={h()} close={() => treating.set('')} />
              </If>
            </View>
          )}
        </Each>
      </Panel>
      <H2>操作记录</H2>
      <Table items={rows(v().log).map((x, i) => ({ ...x, id: i }))} empty="没有操作记录">
        {(l) => <Line title={l().text} hint={[l().reason, l().operator, clock(l().at)].join(' · ')} />}
      </Table>
      <H2>最近提交</H2>
      <Table items={rows(v().submissions)} empty="没有提交">
        {(v) => (
          <Line title={v().team + ' · ' + v().label} hint={v().rid}>
            <Small>{String(v().status)}</Small>
          </Line>
        )}
      </Table>
    </View>
  )
}
export function Operations(props: Props) {
  const s = props.s
  return (
    <View>
      <If when={s.area() === 'balloons'}>
        <Delivery s={s} />
      </If>
      <If when={s.area() === 'presence'}>
        <Presence s={s} />
      </If>
      <If when={s.area() === 'monitor'}>
        <Monitor s={s} />
      </If>
      <If when={s.area() === 'desk'}>
        <Questions s={s} />
      </If>
      <If when={s.area() === 'jury'}>
        <Jury s={s} />
      </If>
    </View>
  )
}
export function Service(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data,
    r = () => v().relay || {},
    probe = signal(''),
    loading = () => d.busy() || d.loading()
  const usage = () => rows(v().usage)
  const label = (k: string) => (k === 'reaction' ? '反应视频' : k === 'archive' ? '全程留档' : '提交片段')
  async function remove(item: RecordData) {
    const args = { teamUid: item.teamUid, kind: item.kind }
    let plan: RecordData = {}
    if (
      !(await d.perform(
        async () => {
          plan = await d.post('live/capture/recordings', payload('preview_delete', args))
        },
        '',
        false,
      ))
    )
      return
    if (!plan.count || !plan.confirmation) {
      s.say('没有可清理的文件')
      return
    }
    d.question(
      '永久清理队伍 ' + item.teamUid + ' 的' + label(item.kind),
      '共 ' + plan.count + ' 个文件，' + size(plan.bytes) + '。本地文件与远端备份都会删除，操作无法撤销。',
      () =>
        void d.perform(async () => {
          const result = await d.post(
            'live/capture/recordings',
            payload('delete', { ...args, confirmation: plan.confirmation }),
          )
          probe.set(
            '已删除 ' +
              result.deleted +
              ' 个文件，失败 ' +
              result.failed +
              ' 个，跳过 ' +
              result.skipped +
              ' 个。',
          )
        }, '清理任务结束'),
    )
  }
  return (
    <View style={{ gap: 15 }}>
      <If when={s.area() === 'relay'}>
        <Head title="Relay 状态" hint={r().nodeName ? '本场节点 · ' + r().nodeName + '　统计覆盖该节点的所有比赛。' : '统计覆盖整个中转节点。'}>
          <Chip
            label={!r().enabled ? '本站未接入中转' : r().online ? '已连接' : r().missing ? '缺少配置' : '离线'}
            ok={r().online}
            amber={r().enabled && !r().online}
          />
        </Head>
        <If when={!r().enabled}>
          <Note text="实时观看可直连。试录、全程留档或 Reaction 片段需要先在 Hydro 的「系统管理 → HCB 视频中转」接入 Relay。" />
        </If>
        <If when={!!r().warning}><Note warn text={r().warning} /></If>
        <If when={r().enabled && !r().online && !r().warning}>
          <Note warn text="中转不可用。已接入的比赛不会回退直连，请检查节点与站点配置。" />
        </If>
        <If when={r().online}>
          <Stats
            items={[
              ['推流连接', r().publishers],
              ['观看连接', r().viewers],
              ['可用空间', size(r().free)],
              ['远端备份', r().remote ? '开启' : '关闭'],
            ]}
          />
          <Panel>
            <Line
              title="备份队列"
              hint={
                '待复制 ' +
                r().pending +
                ' · 失败 ' +
                r().failed +
                ' · 已复制 ' +
                r().replicated +
                ' · 已恢复 ' +
                r().restored
              }
            />
            <Line
              title="传输统计"
              hint={
                '接收 ' +
                size(r().ingress) +
                ' · 转发 ' +
                size(r().forwarded) +
                ' · 保留空间 ' +
                size(r().reserve)
              }
            />
          </Panel>
        </If>
      </If>
      <If when={s.area() === 'diagnosis'}>
        <Head title="服务诊断" hint="重新读取工作台、赛前检查与本机设备。">
          <Btn
            label="重新诊断"
            primary
            disabled={loading()}
            press={() => {
              void d.refresh()
              void s.send(s.offline() ? 'restart' : 'refresh')
            }}
          />
        </Head>
        <Panel>
          <Line
            title={d.base()}
            hint={'最近一轮检查耗时 ' + d.latency() + ' ms · 授权至 ' + clock(d.expires())}
          >
            <Chip label="已连接" ok />
          </Line>
          <Line title="本机打印后台" hint={s.view().worker || '独立服务'}>
            <Chip label={s.status()} amber={s.offline()} />
          </Line>
          <Line
            title="本机显示器"
            hint={displays().length + ' 块 · 正在输出 ' + (d.projection().length + (d.award() ? 1 : 0)) + ' 路'}
          />
          <Line
            title="比赛设备"
            hint={
              '评测机 ' +
              (d.health().judges?.online ?? '—') +
              '  ·  在线大屏 ' +
              (d.health().screens?.online ?? '—') +
              '  ·  采集设备 ' +
              (d.health().capture?.online ?? '—')
            }
          >
            <Btn label="查看告警" press={() => s.go('alerts')} />
          </Line>
        </Panel>
      </If>
      <If when={s.area() === 'storage'}>
        <Head title="存储管理" hint="按本场比赛核对录像占用。远端备份位置由中转节点配置。">
          <Btn
            id="probe"
            label="存储读写测试"
            disabled={loading()}
            press={() =>
              void d.perform(async () => {
                const { storage } = await d.post('live/capture/tests', { operation: 'storage' })
                probe.set(
                  clock(storage.at) +
                    ' · 写入 ' +
                    storage.writeMBps.toFixed(1) +
                    ' MB/s · 读回 ' +
                    storage.readMBps.toFixed(1) +
                    ' MB/s',
                )
              }, '测试完成')
            }
          />
        </Head>
        <Stats
          items={[
            ['可用空间', size(v().freeBytes)],
            ['预计留档', size(v().estimate?.storageBytes)],
            ['当前用量', size(usage().reduce((n, x) => n + x.bytes, 0))],
          ]}
        />
        <If when={probe()}>
          <Note text={probe()} />
        </If>
        <If when={!v().canClean}>
          <Note text="比赛结束后，系统管理员可在 Relay 管理页预览并清理录像。" />
        </If>
        <Table items={usage()} empty="没有录像文件">
          {(x) => (
            <Line
              title={'队伍 ' + x().teamUid + ' · ' + label(x().kind)}
              hint={x().count + ' 个文件 · ' + size(x().bytes)}
            >
              <If when={v().canClean}>
                <Btn label="预览清理" danger disabled={loading()} press={() => void remove(x())} />
              </If>
            </Line>
          )}
        </Table>
      </If>
    </View>
  )
}
