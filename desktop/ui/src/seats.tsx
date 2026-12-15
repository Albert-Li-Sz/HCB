import { computed, signal, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Table, type Props } from './parts'
import { rows, type RecordData } from './workspace'

const api = 'workstations/seats'
const names: Record<string, string> = { manual: '手动登录', ip: '仅 IP 自动登录', mixed: '混合登录' }
const warning = '原电脑将下线，比赛访问与 Submit、Agent 授权失效，需重新确认机位。'
const labels: Record<string, string> = {
  uid: '账号 UID',
  ip: 'IP 地址',
  room: '机房',
  seat: '座位号',
  zone: '座区',
  host: '计算机名',
}
const formRows = [
  ['uid', 'ip'],
  ['room', 'seat'],
  ['zone', 'host'],
]
const title = (v: RecordData) => ['UID ' + v.uid, v.room, v.zone, v.seat].filter(Boolean).join(' · ')
function LoginChoice(p: { local?: boolean; value: string; set: (v: string) => void }) {
  return (
    <View style={{ ...row, flexWrap: 'wrap' }}>
      <If when={p.local}>
        <Btn id="seat-mode-inherit" label="跟随全场" primary={!p.value} press={() => p.set('')} />
      </If>
      <Each of={Object.keys(names)}>
        {(k) => (
          <Btn
            id={(p.local ? 'seat-mode-' : 'policy-') + k()}
            label={names[k()]}
            primary={p.value === k()}
            press={() => p.set(k())}
          />
        )}
      </Each>
    </View>
  )
}
export function Seats(p: Props) {
  const s = p.s,
    d = s.d,
    data = d.data
  const editing = signal(false),
    draft = signal<RecordData>({}),
    previous = signal<RecordData>({})
  const revision = signal(-1)
  const items = computed(() => rows(data().seats).map((v) => ({ ...v, id: v.uid })))
  const update = (k: string, v: string) => draft.set({ ...draft(), [k]: v })
  const start = (item: RecordData = {}) => {
    previous.set(item)
    draft.set({ ...item, uid: String(item.uid || '') })
    revision.set(data().revision)
    editing.set(true)
  }
  const change = (policy: string) => {
    if (policy === data().policy || d.busy()) return
    const body = { action: 'policy', revision: data().revision, policy }
    d.question(
      '全场改为' + names[policy],
      '已单独设置的机位继续沿用原方式。其余登录方式发生变化的机位需重新确认，旧授权将失效。',
      () => void d.act(api, body, '已更改全场登录方式'),
    )
  }
  const save = () => {
    const v = draft(),
      old = previous()
    if (
      !/^[1-9]\d*$/.test(v.uid) ||
      !v.room?.trim() ||
      !v.seat?.trim() ||
      ((v.login || data().policy) === 'ip' && !v.ip?.trim())
    ) {
      s.say('请填写账号 UID、机房和座位号。仅 IP 登录还需填写唯一 IP。')
      return
    }
    const body = {
      action: 'assign',
      uid: Number(v.uid),
      originalUid: old.uid,
      revision: revision(),
      room: v.room.trim(),
      zone: v.zone?.trim() || '',
      seat: v.seat.trim(),
      ip: v.ip?.trim() || '',
      host: v.host?.trim() || '',
      login: v.login || '',
    }
    const apply = async () => {
      if (await d.act(api, body, '已保存机位')) editing.set(false)
    }
    if (
      old.uid &&
      (old.uid !== body.uid ||
        old.ip !== body.ip ||
        (old.login || data().policy) !== (body.login || data().policy))
    )
      d.question(
        '确认改派机位',
        title(old) + ' → ' + title(body) + ' · ' + (body.ip || '无 IP') + '。' + warning,
        () => void apply(),
      )
    else void apply()
  }
  const remove = (item: RecordData) => {
    const body = { action: 'unassign', originalUid: item.uid, revision: data().revision }
    d.question('移除机位', title(item) + '。' + warning, () => void d.act(api, body, '已移除机位'))
  }
  return (
    <View style={{ gap: 12, paddingBottom: 20 }}>
      <Head title="机位分配" hint="点击登录方式可修改全场默认值。单台机位可独立设置，或恢复跟随全场。">
        <Btn
          id="seat-new"
          label="分配机位"
          primary
          disabled={editing() || data().revision === undefined}
          press={() => start()}
        />
      </Head>
      <If when={!editing()}>
        <Panel>
          <View style={{ gap: 10, padding: 14 }}>
            <H2>{'全场默认 · ' + (names[data().policy] || '读取中')}</H2>
            <LoginChoice value={data().policy} set={change} />
          </View>
        </Panel>
      </If>
      <If when={editing()}>
        <Panel>
          <View style={{ gap: 12, padding: 14 }}>
            <H2>{previous().uid ? '编辑机位 · UID ' + previous().uid : '分配新机位'}</H2>
            <Each of={formRows}>
              {(pair) => (
                <View style={row}>
                  <Each of={pair()}>
                    {(k) => (
                      <View style={{ ...fill, gap: 6 }}>
                        <Small>{labels[k()]}</Small>
                        <View style={row}>
                          <Field
                            id={'seat-' + k()}
                            value={draft()[k()] || ''}
                            hint={['zone', 'host'].includes(k()) ? '选填' : labels[k()]}
                            set={(v) => update(k(), v)}
                          />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
            <Small>{'本机登录方式 · 全场默认' + names[data().policy]}</Small>
            <LoginChoice local value={draft().login || ''} set={(v) => update('login', v)} />
            <Note
              text={
                revision() !== data().revision
                  ? '机位表已有更新，请取消后重新编辑。'
                  : '仅改名称、机房或座位不会中断连接。改账号、IP 或实际登录方式时需重新确认机位。'
              }
              warn={revision() !== data().revision}
            />
            <View style={row}>
              <Btn
                id="seat-save"
                primary
                label="保存机位"
                disabled={d.busy() || revision() !== data().revision}
                press={save}
              />
              <Btn id="seat-cancel" label="取消" press={() => editing.set(false)} />
            </View>
          </View>
        </Panel>
      </If>
      <Table
        items={items()}
        empty="暂无机位，点击右上角分配，或在网页批量导入。"
        hint="搜索 UID、机房、座位号、IP 或计算机名"
      >
        {(item) => (
          <Line
            title={title(item())}
            hint={[
              item().ip || '未指定 IP',
              item().host,
              (item().login ? '本机 · ' : '全场 · ') + names[item().login || data().policy],
            ]
              .filter(Boolean)
              .join('　')}
          >
            <Btn id={'seat-edit-' + item().uid} label="编辑" disabled={editing()} press={() => start(item())} />
            <Btn
              id={'seat-remove-' + item().uid}
              label="移除"
              disabled={editing()}
              press={() => remove(item())}
            />
          </Line>
        )}
      </Table>
    </View>
  )
}
