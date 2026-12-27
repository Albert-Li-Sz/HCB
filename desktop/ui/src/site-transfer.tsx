import { cleanup, computed, effect, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { LabSelect } from './lab-select'
import { Field, Note, type Props } from './parts'
import {
  entryTitle, matchesTransfer, transferTargets, validTransferReason,
  type SiteAction, type SiteData, type TransferImpact, type TransferQuery,
} from './sites-model'

const wrap = { ...row, flexWrap: 'wrap' } as const
const retry = '预览已失效，请核对目标和原因后重新预览。'
const consequences = '原参赛授权将失效。请先通知队伍保存代码，调区后核对机位和监考，安排重新入场。'
const impact = (info: TransferImpact) => '已绑定 ' + info.machines + ' 台电脑，Agent 授权 ' + info.agents +
  ' 个，CC 共享机位 ' + info.cameras + ' 个，未决提交回执 ' + info.pending + ' 份。'

export function SiteTransfer(p: Props & { data: SiteData; uid: number; close: (message?: string) => void }) {
  const d = p.s.d, owner = d.owner()
  const busy = () => d.busy() || d.loading()
  const team = computed(() => p.data.roster.find(item => item.uid === p.uid && item.entered))
  const from = computed(() => {
    const item = team()
    const site = p.data.sites.find(s => s.id === item?.siteId)
    const section = site?.sections.find(s => s.code === item?.section)
    return section ? [site?.name, section.code + ' 区', section.name, entryTitle(section)].join(' · ') : ''
  })
  const targets = computed(() => transferTargets(p.data, p.uid))
  const selected = signal(''), reason = signal(''), notice = signal('')
  const target = computed(() => targets().find(item => item.value === selected()))
  const preview = signal<{ request: TransferQuery; reason: string; info: TransferImpact } | null>(null)
  const info = () => preview()?.info
  let timer: ReturnType<typeof setTimeout> | undefined, approval: (() => void) | undefined
  let generation = 0, closed = false

  // A preview is private to this form. Never place its version in the shared
  // workspace or in the confirmation dialog's callback.
  function invalidate(message = '') {
    generation++
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    if (approval && d.decision()?.run === approval) d.decision.set(null)
    approval = undefined
    preview.set(null)
    notice.set(message)
  }
  cleanup(() => { closed = true; invalidate() })
  function matches(request: TransferQuery, text: string) {
    return !closed && owner === d.owner() && request.revision === p.data.revision && request.uid === p.uid &&
      request.siteId === target()?.siteId && request.section === target()?.section && text === reason() && validTransferReason(text)
  }
  effect(() => {
    const state = preview()
    if (state && !matches(state.request, state.reason))
      queueMicrotask(() => { if (!closed && preview() === state) invalidate(retry) })
  })

  async function run(action: SiteAction, receive: (result: SiteData) => void) {
    let refresh = false
    const ok = await d.perform(async () => {
      try {
        const result = await d.post('sites', action) as SiteData
        if (closed || owner !== d.owner()) return
        if (!result?.scope || !result.sites?.length || !Array.isArray(result.roster))
          throw Error('未能确认调区结果，请刷新名单后核对。')
        receive(result)
      } catch (error) {
        const status = (error as { status?: number }).status
        refresh = status === 409 || status === 403
        throw error
      }
    }, '', false)
    if (!ok && refresh && !closed && owner === d.owner()) {
      const detail = d.error()
      invalidate()
      await d.refresh(false, true)
      if (!closed && owner === d.owner()) notice.set([detail, retry].filter(Boolean).join(' '))
    }
  }
  function inspect() {
    const to = target(), text = reason()
    if (!to || busy() || !validTransferReason(text)) return
    invalidate()
    const attempt = generation
    const request: TransferQuery = {
      action: 'preview-transfer', revision: p.data.revision, uid: p.uid, siteId: to.siteId, section: to.section,
    }
    void run(request, result => {
      if (attempt !== generation || !matches(request, text) || !matchesTransfer(result, request, Date.now())) {
        invalidate(retry)
        return
      }
      const record = result.transfer!
      preview.set({ request, reason: text, info: record })
      timer = setTimeout(() => invalidate('预览已过期，请重新预览。'), Math.max(0, record.expires - Date.now()))
    })
  }
  function authorized(attempt: number) {
    const state = preview()
    return !busy() && attempt === generation && !!state && matches(state.request, state.reason) &&
      state.info.pending === 0 && state.info.expires > Date.now()
  }
  function commit(attempt: number) {
    if (!authorized(attempt)) return invalidate(retry)
    const { request, info: record, reason: text } = preview()!
    const message = '已将「' + team()?.name + '」调至' + record.to + '。请重新核对机位并安排队伍入场。'
    invalidate()
    void run({ ...request, action: 'transfer', confirm: true, reason: text.trim(),
      version: record.version, expires: record.expires }, result => {
      if (result.transfer) throw Error('调区结果未确认，请刷新名单核对。')
      d.data.set(result)
      p.close(message)
    })
  }
  function confirm() {
    if (!authorized(generation)) return invalidate(retry)
    const record = info()!, attempt = generation
    const detail = [record.from + ' → ' + record.to, impact(record),
      record.backlog ? record.backlog + ' 个机位仍有录像待上传，调区可能中断上传。' : '',
      consequences, '原因 · ' + reason().trim()].filter(Boolean).join('\n')
    approval = () => commit(attempt)
    d.question('确认调动「' + team()?.name + '」', detail, approval)
  }
  return (
    <Panel>
      <View style={{ gap: 10, padding: 14 }}>
        <View style={{ ...wrap, justifyContent: 'space-between' }}>
          <H2>{'应急调区 · ' + (team()?.name || '名单已变更')}</H2>
          <Btn id="transfer-cancel" label="返回名单" disabled={busy()} press={() => p.close()} />
        </View>
        <If when={!!notice()}><Note warn text={notice()} /></If>
        <If when={!team()}><Note warn text="这支队伍已不在当前入场名单，请返回核对。" /></If>
        <If when={!!team()}>
          <Small>{'UID ' + p.uid + ' · 当前 ' + from()}</Small>
          <If when={!targets().length}>
            <Note text="没有可用的同类分区。请核对线下或线上资格、分区名额和考点权限。" />
          </If>
          <If when={!!targets().length}>
            <View style={wrap}>
              <Small>调往</Small>
              <LabSelect id="transfer-target" label="目标分区" placeholder="选择同类分区" items={targets()}
                value={selected()} disabled={busy()} select={value => { invalidate(); selected.set(value) }} />
              <If when={!!target()}><Small>{'分区剩余 ' + target()?.remaining + ' 个名额'}</Small></If>
            </View>
            <View style={wrap}>
              <Small>原因</Small>
              <Field id="transfer-reason" hint="请填写单行原因，最多 160 字，记入操作记录" value={reason()}
                set={value => { if (!busy() && value !== reason()) { invalidate(); reason.set(value) } }} />
              <Btn id="transfer-preview" label={info() ? '重新预览' : '预览影响'} disabled={busy() || !target() || !validTransferReason(reason())} press={inspect} />
            </View>
            <If when={!!reason() && !validTransferReason(reason())}>
              <Note warn text="请输入 1 至 160 个可见字符，原因不能换行。" />
            </If>
            <If when={!!info()}>
              <H2>{info()?.from + ' → ' + info()?.to}</H2>
              <Small>{info() ? impact(info()!) : ''}</Small>
              <If when={!!info()?.backlog}>
                <Note warn text={info()?.backlog + ' 个机位仍有录像待上传，调区可能中断上传。'} />
              </If>
              <If when={!!info()?.pending}>
                <Note warn text="仍有未决提交回执，暂不能调区。请先核对提交状态，再重新预览。" />
              </If>
              <If when={info()?.pending === 0}>
                <Note warn text={consequences} />
                <View style={wrap}>
                  <Btn id="transfer-confirm" danger label="确认应急调区" disabled={busy()} press={confirm} />
                  <Small>预览有效期 3 分钟，修改原因或目标后需重新预览。</Small>
                </View>
              </If>
            </If>
          </If>
        </If>
      </View>
    </Panel>
  )
}
