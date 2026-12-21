import { computed, signal, View } from 'nsh'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pick, Table, type Props } from './parts'
import { Switch } from './preferences'
import { draft, Tabs } from './settings-form'
import { clock, rows } from './workspace'

const sections = [
  ['赛事执行', 'overview', 'control', 'board', 'resolver', 'ceremony', 'exports', 'screens'],
  ['转播与监考', 'director', 'watch', 'replay', 'render', 'storage'],
  ['现场服务', 'presence', 'documents', 'receipts', 'balloons'],
  ['裁判工作台', 'monitor', 'desk', 'jury'],
]
export function Staff(props: Props) {
  const s = props.s
  const d = s.d,
    data = d.data
  const uid = signal('')
  const editing = signal(false)
  const staff = computed(() =>
    rows(data().staff).map((v) => ({
      ...v,
      id: String(v.uid),
      uid: v.uid,
      jobs: v.jobs as string[],
      name: v.name,
      labels: v.jobs.map((k: string) => data().jobs[k]).join('、'),
    })),
  )
  const selected = computed(() => staff().find((v) => v.uid === Number(uid())))
  const f = draft(
    d,
    () => ({ jobs: selected()?.jobs || [] }),
    () => ({ revision: data().revision }),
  )
  const jobs = () => f.get('jobs') as string[]
  function edit(id: string) {
    f.leave(() => {
      uid.set(id)
      editing.set(true)
    })
  }
  function grant(revoke: boolean) {
    const payload = {
      action: 'grant',
      uid: Number(uid()),
      jobs: revoke ? [] : jobs(),
      revision: f.versions().revision,
    }
    const removed =
      selected()
        ?.jobs.filter((k) => !payload.jobs.includes(k))
        .map((k) => data().jobs[k]) || []
    const save = async () => {
      const ok = await d.perform(
        () => d.post('workstations/staff', payload),
        revoke ? '已撤销授权' : '已保存本场岗位',
        false,
      )
      if (ok) {
        f.reset()
        editing.set(false)
        uid.set('')
        await d.refresh()
      }
    }
    if (removed.length)
      d.question(
        '确认收回岗位',
        '将影响 UID ' + uid() + ' 在本场使用的所有工作站。收回 ' + removed.join('、') + '。',
        () => void save(),
      )
    else void save()
  }
  return (
    <View style={{ gap: 14 }}>
      <Head title="岗位授权" hint="按比赛分配 Hydro 账号。同一账号可在多台电脑值守。域 root 始终拥有全部岗位。">
        <If when={!editing()}>
          <Btn id="grant-add" primary label="分配岗位" press={() => edit('')} />
        </If>
        <If when={editing()}>
          <Btn id="grant-back" label="返回列表" press={() => f.leave(() => editing.set(false))} />
        </If>
      </Head>
      <If when={!editing()}>
        <Table items={staff()} hint="搜索账号、UID 或岗位" empty="还没有分配岗位。点击「分配岗位」开始。">
          {(v) => (
            <Line title={v().name + '　UID ' + v().uid} hint={v().labels}>
              <Btn id={'grant-edit-' + v().id} label="编辑授权" press={() => edit(v().id)} />
            </Line>
          )}
        </Table>
      </If>
      <If when={editing()}>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <If when={!f.base()}>
            <Field
              id="grant-uid"
              hint="输入 Hydro 账号 UID"
              width={200}
              value={uid()}
              set={(v) => uid.set(v.trim())}
            />
          </If>
          <If when={!!f.base()}>
            <Btn id="grant-change" label={'UID ' + uid() + ' · 换账号'} press={() => edit('')} />
          </If>
          <Small>{(selected()?.name || '新授权') + ' · 已选 ' + jobs().length + ' 项'}</Small>
          <View style={fill} />
          <If when={!!selected()}>
            <Btn
              id="grant-revoke"
              danger
              disabled={d.busy() || f.stale()}
              label="撤销全部"
              press={() => grant(true)}
            />
          </If>
          <Btn
            id="grant-save"
            primary
            label="保存授权"
            disabled={
              d.busy() ||
              f.stale() ||
              !f.base() ||
              !jobs().length ||
              !/^[1-9]\d*$/.test(uid()) ||
              Number(uid()) <= 1
            }
            press={() => grant(false)}
          />
        </View>
        <If when={f.stale()}>
          <Note warn text="本场授权或机位已更新，请返回列表并重新核对。" />
        </If>
        <If when={!!uid() && Number(uid()) > 1}>
          <Each of={sections.filter((g) => g.slice(1).some((k) => !!data().jobs?.[k]))} key={(g) => g[0]}>
            {(g) => (
              <View style={{ gap: 8 }}>
                <H2>{g()[0]}</H2>
                <Panel>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                    <Each
                      of={g()
                        .slice(1)
                        .filter((k) => !!data().jobs?.[k])}
                      key={(k) => k}
                    >
                      {(k) => (
                        <View style={{ width: '50%' }}>
                          <Line title={data().jobs[k()]}>
                            <Switch
                              name={data().jobs[k()]}
                              id={'grant-' + k()}
                              value={jobs().includes(k())}
                              press={() =>
                                f.change({
                                  jobs: jobs().includes(k()) ? jobs().filter((j) => j !== k()) : [...jobs(), k()],
                                })
                              }
                            />
                          </Line>
                        </View>
                      )}
                    </Each>
                  </View>
                </Panel>
              </View>
            )}
          </Each>
          <Small>比赛管理权由 Hydro 决定。管理者默认可处理本场机位、打印和小票，监看与回放需单独授权。</Small>
        </If>
      </If>
    </View>
  )
}

const results: Record<string, string> = { ok: '成功', denied: '拒绝', failed: '失败' }
export function Audit(props: Props) {
  const s = props.s
  const d = s.d,
    data = d.data
  const scope = signal(''),
    outcome = signal(''),
    uid = signal(''),
    pages = signal([''])
  const options = computed(() => [
    { id: '', name: '全部范围' },
    ...Object.entries(data().scopes || {}).map(([id, name]) => ({ id, name })),
  ])
  const valid = () => /^\d{0,15}$/.test(uid())
  function read(next = ['']) {
    if (!valid() || d.busy()) return
    pages.set(next)
    const params = { scope: scope(), outcome: outcome(), uid: uid(), before: next[next.length - 1] }
    const query = Object.entries(params)
      .filter(([, v]) => !!v)
      .map(([k, v]) => k + '=' + encodeURIComponent(v))
      .join('&')
    d.auditQuery.set(query ? '?' + query : '')
    void d.refresh()
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="操作审计"
        hint="记录本场关键操作的时间、账号、设备、对象及结果。设备标识仅供追溯，不包含授权凭据。"
      />
      <Pick
        id="log-scope"
        title="操作范围"
        value={scope()}
        items={options()}
        set={(id) => {
          scope.set(id)
          read()
        }}
      />
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Tabs
          id="log-state"
          options={{ '': '全部结果', ...results }}
          active={outcome()}
          select={(id) => {
            outcome.set(id)
            read()
          }}
        />
        <View style={fill} />
        <Field
          id="log-uid"
          hint="操作人 UID"
          width={135}
          value={uid()}
          set={(v) => uid.set(v.trim())}
          submit={() => read()}
        />
        <Btn id="log-filter" primary disabled={!valid() || d.loading()} label="查询" press={() => read()} />
        <Btn
          id="log-clear"
          label="重置"
          press={() => {
            scope.set('')
            outcome.set('')
            uid.set('')
            read()
          }}
        />
      </View>
      <If when={!valid()}>
        <Note warn text="请填写数字 UID，系统操作可查询 0。" />
      </If>
      <If when={!rows(data().entries).length && !d.loading()}>
        <Note text="没有匹配的操作记录。" />
      </If>
      <If when={rows(data().entries).length > 0}>
        <Panel>
          <Each of={rows(data().entries)} key={(v) => v.id}>
            {(v) => (
              <Line
                title={data().scopes?.[v().scope] + '　' + v().action}
                hint={[
                  clock(v().at),
                  v().uid ? 'UID ' + v().uid : '系统',
                  v().device,
                  v().target && '对象 ' + v().target,
                ]
                  .filter(Boolean)
                  .join('　')}
              >
                <Chip
                  label={results[v().outcome] + ' ' + v().status}
                  ok={v().outcome === 'ok'}
                  amber={v().outcome !== 'ok'}
                />
              </Line>
            )}
          </Each>
        </Panel>
      </If>
      <View style={{ ...row, justifyContent: 'flex-end' }}>
        <Btn
          id="log-prev"
          label="上一页"
          disabled={d.loading() || pages().length < 2}
          press={() => read(pages().slice(0, -1))}
        />
        <Small>{'第 ' + pages().length + ' 页'}</Small>
        <Btn
          id="log-next"
          label="下一页"
          disabled={d.loading() || !data().next}
          press={() => read([...pages(), data().next])}
        />
      </View>
    </View>
  )
}
