import { cleanup, computed, effect, signal, View } from 'nsh'
import { Input } from 'nsh/base'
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
function LoginChoice(p: { local?: boolean; scope?: string; value: string; set: (v: string) => void }) {
  return (
    <View style={{ ...row, flexWrap: 'wrap' }}>
      <If when={p.local}>
        <Btn id="seat-mode-inherit" label={'跟随' + (p.scope || '全场')} primary={!p.value} press={() => p.set('')} />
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
  const managed = () => data().labPublished === true
  const scope = () => data().siteId ? '本考点' : '全场'
  const sectors = computed(() => rows(data().sections))
  const onlyCC = () => sectors().length > 0 && sectors().every(item => item.policy === 'cc')
  const publishedLabel = (v: RecordData) => [v.seat, v.room, v.zone].filter(Boolean).join(' · ')
  const editing = signal(false),
    draft = signal<RecordData>({}),
    previous = signal<RecordData>({})
  const revision = signal(-1)
  const items = computed(() => rows(data().seats).map((v) => ({
    ...v, id: v.uid, ...(managed() ? { search: publishedLabel(v) } : {}),
  })))
  const importing = signal(false), bulk = signal(''), preview = signal<RecordData | null>(null)
  const code = signal(''), codeFor = signal(0)
  const update = (k: string, v: string) => {
    draft.set({ ...draft(), [k]: v })
    d.unsaved.set(true)
  }
  let active = true
  cleanup(() => {
    active = false
    d.unsaved.set(false)
  })
  const finish = () => {
    d.unsaved.set(false)
    editing.set(false)
    importing.set(false)
    preview.set(null)
    bulk.set('')
  }
  effect(() => {
    if (!managed()) return
    queueMicrotask(() => {
      if (!active || !managed()) return
      if (editing() || importing()) finish()
      if (code()) code.set('')
      if (codeFor()) codeFor.set(0)
    })
  })
  function cancel() {
    if (d.unsaved()) d.question('放弃机位修改', '当前填写的内容尚未保存。',finish)
    else finish()
  }
  async function importList() {
    if (managed() || d.busy() || revision() !== data().revision) return
    const input = {policy: onlyCC() ? 'manual' : data().policy, seats:bulk(), revision:revision()}
    if (!preview()) {
      await d.perform(async () => {
        const result = await d.post(api,{action:'preview_seats',...input})
        if (!result.preview || !result.total) throw Error('未读到有效机位，请核对表格。')
        if (!managed()) preview.set(result)
      },'',false)
    } else if (await d.act(api,{action:'venue',...input},'已更新' + scope() + '机位')) finish()
  }
  async function seatCode(item: RecordData) {
    if (managed()) return
    await d.perform(async () => {
      const result = await d.post(api,{action:'code',uid:item.uid,revision:data().revision})
      if (managed()) return
      code.set(result.code)
      codeFor.set(item.uid)
    },'',false)
  }
  const start = (item: RecordData = {}) => {
    if (managed()) return
    previous.set(item)
    draft.set({ ...item, uid: String(item.uid || '') })
    revision.set(data().revision)
    editing.set(true)
  }
  const initial = d.seatToEdit()
  if (initial) {
    d.seatToEdit.set(null)
    if (!managed()) {
      if (initial.revision !== data().revision) d.error.set('机房图已更新，请重新选择机位。')
      else start(initial.position)
    }
  }
  const change = (policy: string) => {
    if (managed() || policy === data().policy || d.busy()) return
    const body = { action: 'policy', revision: data().revision, policy }
    d.question(
      scope() + '改为' + names[policy],
      '已单独设置的机位继续沿用原方式。其余登录方式发生变化的机位需重新确认，旧授权将失效。',
      () => { if (!managed()) void d.act(api, body, '已更改' + scope() + '登录方式') },
    )
  }
  const save = () => {
    if (managed()) return
    const v: RecordData = onlyCC() ? { ...draft(), login: 'manual' } : draft(),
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
      if (!managed() && await d.act(api, body, '已保存机位')) finish()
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
    if (managed()) return
    const body = { action: 'unassign', originalUid: item.uid, revision: data().revision }
    d.question('移除机位', title(item) + '。' + warning,
      () => { if (!managed()) void d.act(api, body, '已移除机位') })
  }
  return (
    <View style={{ gap: 12, paddingBottom: 20 }}>
      <Head title="机位分配" hint={managed() ? '查看已发布的座位号、机房和座区。'
        : data().siteId ? '按本考点线下分区排座。现场 CC 统一使用手动登录。'
          : '点击登录方式可修改全场默认值。单台机位可独立设置，或恢复跟随全场。'}>
        <If when={!editing() && !importing()}>
          <Btn label="机房图" id="seat-map" press={() => s.go('floor')} />
        </If>
        <If when={(managed() || !!data().siteId) && d.allowed('lab')}>
          <Btn id="seat-lab" label="机房管理" primary press={() => s.go('lab')} />
        </If>
        <If when={!managed() && !editing() && !importing()}>
          <Btn label="批量导入" id="seat-import" press={() => {revision.set(data().revision);importing.set(true)}} />
        </If>
        <If when={!managed()}>
          <Btn
            id="seat-new"
            label="分配机位"
            primary
            disabled={editing() || importing() || data().revision === undefined}
            press={() => start()}
          />
        </If>
      </Head>
      <If when={managed()}>
        <Note text="本场已发布座位表。调整座位、队伍、登录或配机，请前往 Desktop「现场服务 → 机房管理」。" />
      </If>
      <If when={!managed() && !!code()}>
        <Panel>
          <Line title={'UID ' + codeFor() + '　机位码　' + code()} hint="生成后 10 分钟内有效，仅交给对应选手。">
            <Btn label="隐藏" press={() => code.set('')} />
          </Line>
        </Panel>
      </If>
      <If when={!managed() && importing()}>
        <Panel>
          <View style={{gap:10,padding:14}}>
            <H2>粘贴完整机位表</H2>
            <Small>{'依次填写 UID、机房、座区、座位、IP、计算机名、登录方式，用逗号或制表符分隔。' +
              (onlyCC() ? '现场 CC 请填 manual。' : '登录方式可填 manual、ip、mixed，留空跟随' + scope() + '。')}</Small>
            <View class="bg-card border border-border focus-within:border-primary" style={{borderRadius:7,padding:10}}>
              <Input testID="seat-bulk" accessibilityLabel="机位表" multiline submitBehavior="newline" autoCorrect={false}
                value={bulk()} placeholder="42,东楼 201,A,A-01,10.0.1.1,PC-01,manual" readonly={d.busy()}
                style={{height:122,fontSize:13,lineHeight:20}} class="text-foreground"
                onChange={e => {bulk.set(e.value);preview.set(null);d.unsaved.set(!!e.value)}}/>
            </View>
            <If when={!!preview()}>
              <Note warn text={'将替换本场机位表，共 ' + preview()?.total + ' 个机位，新增 ' + preview()?.added + ' 个，移除 ' + preview()?.removed + ' 个。' +
                (preview()?.affected ? '涉及 ' + preview()?.affected + ' 个账号，原授权将失效，需重新确认。' : '现有登录保持不变。')} />
            </If>
            <If when={revision() !== data().revision}><Note warn text="机位表已有修改，请重新核对。" /></If>
            <View style={row}>
              <Btn id="seat-apply" primary label={preview() ? '确认替换机位表':'检查并预览'} disabled={d.busy() || !bulk().trim() || revision() !== data().revision} press={() => void importList()} />
              <Btn label="取消" press={cancel} />
            </View>
          </View>
        </Panel>
      </If>
      <If when={!managed() && !editing() && !importing() && !onlyCC()}>
        <Panel>
          <View style={{ gap: 10, padding: 14 }}>
            <H2>{scope() + '默认 · ' + (names[data().policy] || '读取中')}</H2>
            <LoginChoice value={data().policy} set={change} />
          </View>
        </Panel>
      </If>
      <If when={!managed() && editing()}>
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
            <If when={!onlyCC()}>
              <Small>{'本机登录方式 · ' + scope() + '默认' + names[data().policy]}</Small>
              <LoginChoice local scope={scope()} value={draft().login || ''} set={(v) => update('login', v)} />
            </If>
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
              <Btn id="seat-cancel" label="取消" press={cancel} />
            </View>
          </View>
        </Panel>
      </If>
      <Table
        items={items()}
        empty={managed() ? '已发布座位表中暂无已分配机位。' : '暂无机位，点击右上角分配或批量导入。'}
        hint={managed() ? '搜索机房、座区或完整座位号' : '搜索 UID、机房、座位号、IP 或计算机名'}
      >
        {(item) => (
          <Line
            title={managed() ? publishedLabel(item()) : title(item())}
            hint={managed() ? undefined : [
              item().ip || '未指定 IP',
              item().host,
              (item().login ? '本机 · ' : scope() + ' · ') + names[item().login || data().policy],
            ]
              .filter(Boolean)
              .join('　')}
          >
            <If when={!managed()}>
              <Btn id={'seat-code-' + item().uid} label="机位码" disabled={editing() || importing() || d.busy()} press={() => void seatCode(item())} />
              <Btn id={'seat-edit-' + item().uid} label="编辑" disabled={editing() || importing()} press={() => start(item())} />
              <Btn
                id={'seat-remove-' + item().uid}
                label="移除"
                disabled={editing() || importing()}
                press={() => remove(item())}
              />
            </If>
          </Line>
        )}
      </Table>
    </View>
  )
}
