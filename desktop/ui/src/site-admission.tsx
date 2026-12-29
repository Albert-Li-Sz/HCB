import { cleanup, computed, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { LabSelect } from './lab-select'
import { Field, Line, Note, type Props } from './parts'
import { localTime, validTransferReason, type SiteAction, type SiteData } from './sites-model'

const wrap = { ...row, flexWrap: 'wrap' } as const
type Hold = NonNullable<SiteData['reservations']>[number]
type Candidate = NonNullable<SiteData['admission']>

export function SiteAdmission(p: Props & { data: SiteData; initialUid: string; submit: (action: SiteAction, message: string) => Promise<boolean> }) {
  const d = p.s.d, owner = d.owner()
  const busy = () => d.busy() || d.loading()
  const open = signal(!!p.initialUid), uid = signal(p.initialUid), siteId = signal(''), reserve = signal(false)
  const reason = signal(''), until = signal(''), notice = signal('')
  const preview = signal<{ revision: number; candidate: Candidate } | null>(null)
  const holds = () => p.data.reservations || []
  const enrolled = computed(() => new Set(holds().length ? p.data.roster.map(row => row.uid) : []))
  const canAdd = () => p.data.allowTeam && (p.data.admissionUntil || 0) > Date.now()
  const team = computed(() => preview()?.revision === p.data.revision ? preview()?.candidate : undefined)
  const held = computed(() => holds().some(item => item.uid === team()?.uid))
  const target = computed(() => team()?.sites.find(site => site.id === siteId()))
  const title = (item: { name: string; uid: number }) => item.name + '（' + item.uid + '）'
  const place = (item: Hold) => p.data.sites.find(site => site.id === item.siteId)?.name || item.siteId
  const outcome = () => reserve() ? '需队伍在到期前自行报名，预留仅限所选考点，到期自动释放。'
    : target()?.section ? '补录后分入 ' + target()?.section + ' 区。' : '多分区考点补录后，还需在本页安排分区。'
  let closed = false, approval: (() => void) | undefined
  const current = (revision: number) => !closed && d.owner() === owner && p.data.scope.contest && revision === p.data.revision
  cleanup(() => {
    closed = true
    if (approval && d.decision()?.run === approval) d.decision.set(null)
  })
  function reset(value = '') {
    preview.set(null)
    uid.set(value)
    siteId.set('')
    reserve.set(false)
    until.set('')
    reason.set('')
    notice.set('')
  }
  async function inspect(text = uid()) {
    if (busy() || !canAdd()) return
    reset(text.trim())
    const id = Number(uid()), revision = p.data.revision
    if (!/^-[1-9]\d*$/.test(uid()) || !Number.isSafeInteger(id)) return notice.set('请填写 Hydro 队伍的负数 ID。')
    await d.perform(async () => {
      const data = await d.post('sites', { action: 'preview-admission', uid: id, revision }) as SiteData
      if (!current(revision) || !open() || uid() !== String(id)) return
      const candidate = data.admission
      if (data.revision !== revision || !data.scope?.contest || candidate?.uid !== id || !candidate.sites?.length || !candidate.version)
        throw Error('未能核对这支队伍，请刷新名单后重试。')
      preview.set({ revision, candidate })
      if (candidate.sites.length === 1) siteId.set(candidate.sites[0].id)
    }, '', false)
  }
  function cancel(hold: Hold) {
    const revision = p.data.revision
    approval = () => {
      if (current(revision) && holds().some(item => item.id === hold.id))
        void p.submit({ action: 'cancel-reservation', id: hold.id, confirm: true, revision }, '已取消预留并释放名额').then(ok => { if (ok) reset() })
    }
    d.question('取消考点预留', title(hold) + ' · ' + place(hold) + '。将释放一个名额，原邀请名单保持不变。', approval)
  }
  function confirm() {
    const candidate = team(), site = target(), revision = p.data.revision
    if (!candidate || !site || busy() || !canAdd()) return
    if (!validTransferReason(reason())) return notice.set('请填写 1 至 160 个可见字符的单行办理原因。')
    const expires = new Date(until().trim().replace(' ', 'T')).getTime()
    if (reserve() && (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > p.data.admissionUntil! || localTime(expires) !== until().trim()))
      return notice.set('请按 YYYY-MM-DD HH:mm 填写晚于当前时间且不晚于比赛结束的本地时间。')
    const fields = { revision, uid: candidate.uid, siteId: site.id, version: candidate.version, reason: reason().trim(), confirm: true as const }
    const action: SiteAction = reserve() ? { ...fields, action: 'reserve-team', expires } : { ...fields, action: 'admit-team' }
    const summary = title(candidate) + ' · ' + candidate.memberCount + ' 人 · ' + site.name + '\n' +
      (reserve() ? '预留一个名额至 ' + localTime(expires) + '。' : '将替本队在 Hydro 正式报名。') + outcome() + '\n原因 · ' + fields.reason
    const message = reserve() ? '已为' + candidate.name + '预留名额，请通知队伍在到期前报名。' : '已将' + candidate.name + '补录至' + site.name + '。' + outcome()
    approval = () => {
      if (!current(revision) || !canAdd() || team() !== candidate || site.id !== siteId() || reason().trim() !== fields.reason ||
        reserve() !== (action.action === 'reserve-team') || reserve() && localTime(expires) !== until().trim())
        return notice.set('名单或选择已变化，请重新核对队伍。')
      void p.submit(action, message).then(ok => { if (ok) reset() })
    }
    d.question(reserve() ? '确认预留' : '确认补录', summary, approval)
  }
  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ ...wrap, justifyContent: 'space-between' }}>
          <H2>{'队伍补录与考点预留' + (holds().length ? ' · 已预留 ' + holds().length + ' 队' : '')}</H2>
          <Btn id="admission-toggle" label={open() ? '收起' : '办理补录或预留'} disabled={busy()}
            press={() => { reset(); open.set(!open()) }} />
        </View>
        <If when={open()}>
          <If when={canAdd()}>
            <Small>请填写已有的 Hydro 队伍 ID，或从邀请名单选择。核对队伍后，可直接报名或仅为该队预留考点名额。</Small>
            <View style={wrap}>
              <If when={!!p.data.invitedTeams?.length}>
                <LabSelect id="admission-invited" label="受邀队伍" placeholder="从邀请名单选择" disabled={busy()}
                  items={(p.data.invitedTeams || []).map(id => ({ value: String(id), title: '队伍 ' + id }))}
                  value={uid()} select={value => reset(value)} />
              </If>
              <Field id="admission-uid" hint="Hydro 队伍 ID，例如 -102" value={uid()} set={value => { if (!busy()) reset(value) }}
                submit={() => void inspect()} />
              <Btn id="admission-preview" label="核对队伍" disabled={busy() || !uid().trim()} press={() => void inspect()} />
            </View>
            <If when={!!team()}>
              <H2>{team() ? title(team()!) + ' · ' + team()!.memberCount + ' 人' : ''}</H2>
              <View style={wrap}>
                <LabSelect id="admission-target" label="目标考点" placeholder="选择考点" disabled={busy()} value={siteId()}
                  items={(team()?.sites || []).map(site => ({ value: site.id, title: site.name + (held() ? ' · 已预留' : ' · 余 ' + site.remaining + ' 个名额') }))}
                  select={siteId.set} />
                <Btn id="admission-enroll" label="直接补录" primary={!reserve()} disabled={busy()} press={() => reserve.set(false)} />
                <If when={!held()}>
                  <Btn id="admission-reserve" label="仅预留名额" primary={reserve()} disabled={busy()} press={() => reserve.set(true)} />
                </If>
              </View>
              <If when={reserve()}>
                <Small>{'预留到期时间 · 最晚 ' + localTime(p.data.admissionUntil)}</Small>
                <Field id="admission-until" hint="YYYY-MM-DD HH:mm" value={until()} set={until.set} />
              </If>
              <Small>{outcome()}</Small>
              <View style={wrap}>
                <Field id="admission-reason" hint="填写办理原因，记入操作记录" value={reason()} set={reason.set} />
                <Btn id="admission-confirm" primary label={reserve() ? '确认预留' : '确认补录'}
                  disabled={busy() || !target() || !reason().trim() || reserve() && !until().trim()} press={confirm} />
              </View>
            </If>
          </If>
          <If when={!!notice()}><Note warn text={notice()} /></If>
          <Each of={holds()} key={item => item.id}>
            {(item) => <Line title={title(item())} hint={place(item()) + ' · 预留至 ' + localTime(item().expires) +
              (enrolled().has(item().uid) ? ' · Hydro 已报名，请在名单中分配到预留考点。' : '')}>
              <If when={canAdd() && !enrolled().has(item().uid)}>
                <Btn id={'admission-use-' + item().uid} label="办理补录" disabled={busy()}
                  press={() => void inspect(String(item().uid))} />
              </If>
              <Btn id={'admission-cancel-' + item().uid} danger label="取消预留" disabled={busy()} press={() => cancel(item())} />
            </Line>}
          </Each>
        </If>
      </View>
    </Panel>
  )
}
