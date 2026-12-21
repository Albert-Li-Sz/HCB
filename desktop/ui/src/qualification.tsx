import { computed, signal, View } from 'nsh'
import { Input } from 'nsh/base'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { Head, Line, Note, Table, type Props } from './parts'
import { draft, Tabs } from './settings-form'
import { clock, rows } from './workspace'

export function Qualification(props: Props) {
  const d = props.s.d
  const id = signal(''),
    filter = signal('all')
  const teams = computed(() => {
    const { teams, decisions } = d.data()
    return rows(teams).map((t) => ({
      id: t.id,
      name: t.name,
      decision: decisions?.[t.id],
      hint: [t.organization, t.username, 'UID ' + t.id].filter(Boolean).join('　'),
      search: [t.name, t.organization, t.username, t.id].join(' '),
    }))
  })
  const team = computed(() => teams().find((t) => t.id === id()))
  const revoked = computed(() => teams().filter((t) => !!t.decision))
  const f = draft(
    d,
    () => ({ reason: '' }),
    () => ({ revision: d.data().revision }),
  )
  const reason = () => String(f.get('reason') || '')
  const canSave = () => !d.busy() && !f.stale() && !!reason().trim() && reason().length <= 500
  const decision = () => team()?.decision
  function apply(restore: boolean) {
    const current = team()
    if (!current || !!current.decision !== restore || (!restore && !canSave())) return
    const request = {
      uid: Number(id()),
      revision: f.versions().revision,
      action: restore ? 'restore' : 'disqualify',
      ...(!restore ? { reason: reason().trim() } : {}),
    }
    d.question(
      restore ? '恢复参赛资格' : '取消参赛资格',
      current.name +
        '（UID ' +
        current.id +
        '）' +
        (restore
          ? '将按全部历史提交重新计算成绩、奖项和一血。已打开的滚榜需要重新创建。'
          : '仍可提交。榜单末尾将显示 DQ，成绩不再计入排名、奖项、一血和题目统计。已打开的滚榜需要重新创建。'),
      async () => {
        const ok = await d.perform(
          () => d.post('qualification', request),
          restore ? '已恢复参赛资格' : '已取消参赛资格',
          false,
        )
        if (ok) {
          f.reset()
          id.set('')
          await d.refresh()
        }
      },
    )
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="参赛资格"
        hint={'共 ' + teams().length + ' 支队伍，已取消资格 ' + revoked().length + ' 支。处理原因仅管理员可见。'}
      >
        <If when={!id()}>
          <Tabs
            id="ruling"
            options={{ all: '全部', dq: '仅 DQ' }}
            active={filter()}
            select={(v) => filter.set(v)}
          />
        </If>
        <If when={!!id()}>
          <Btn id="ruling-back" label="返回名单" press={() => f.leave(() => id.set(''))} />
        </If>
      </Head>
      <If when={!id()}>
        <Table
          items={filter() === 'dq' ? revoked() : teams()}
          hint="搜索队伍、用户名、学校或 UID"
          empty="没有符合条件的队伍"
        >
          {(t) => (
            <Line title={(t().decision ? 'DQ　' : '') + t().name} hint={t().hint} warn={!!t().decision}>
              <Btn
                id={'inspect-' + t().id}
                label={t().decision ? '查看处理' : '管理'}
                press={() => id.set(t().id)}
              />
            </Line>
          )}
        </Table>
      </If>
      <If when={!!id() && !team()}>
        <Note warn text="队伍已不在当前名单中，请返回重新选择。" />
      </If>
      <If when={!!team()}>
        <Panel>
          <Line title={team()?.name} hint={team()?.hint} />
        </Panel>
        <If when={f.stale()}>
          <Note warn text="另一位管理员已修改参赛资格，请重新核对后操作。" />
        </If>
        <If when={!!decision()}>
          <Note warn text={'DQ　处理人 UID ' + decision()?.by + '　' + clock(decision()?.at)} />
          <H2>取消资格原因</H2>
          <Small>{decision()?.reason}</Small>
          <View style={row}>
            <Btn
              id="restore-qualification"
              label="恢复资格"
              disabled={f.stale() || d.busy()}
              press={() => apply(true)}
            />
          </View>
        </If>
        <If when={!decision()}>
          <View style={row}>
            <H2>取消资格原因</H2>
            <View style={fill} />
            <Small>{reason().length + ' / 500'}</Small>
          </View>
          <View
            class="bg-card border border-border focus-within:border-primary"
            style={{ borderRadius: 7, padding: 10 }}
          >
            <Input
              testID="ruling-reason"
              multiline
              submitBehavior="newline"
              autoCorrect={false}
              accessibilityLabel="取消资格原因"
              placeholder="请填写裁判决定和依据，仅管理员可见"
              value={reason()}
              class="text-foreground"
              style={{ height: 90, fontSize: 14, lineHeight: 21 }}
              onChange={(e) => f.set('reason', e.value)}
            />
          </View>
          <View style={row}>
            <Btn danger id="disqualify" label="取消资格" disabled={!canSave()} press={() => apply(false)} />
          </View>
        </If>
      </If>
    </View>
  )
}
