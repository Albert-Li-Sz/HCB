import { cleanup, Image, signal, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { logoDataURL } from './lab-devices-model'
import { confirmLab, labPath } from './lab-model'
import { Field, Line, Note, Pager, type Props } from './parts'

type Option = { id: string; names: string[]; url: string }
type Choice = { url: string; catalogId?: string; assetUrl?: string; image?: string; name: string }
const wrap = { ...row, flexWrap: 'wrap' } as const

export function LabEmblem(p: Props & { school: string; close: () => void }) {
  const d = p.s.d, owner = d.owner(), revision = d.data().revision, school = p.school
  const choice = signal<Choice | null>(null)
  const query = signal(school), results = signal<Option[]>([]), at = signal(0), pages = signal(0)
  const current = () => d.owner() === owner && d.data().revision === revision && !!d.data().permissions?.manage
  const blocked = () => !current() || d.busy()
  const trusted = () => d.data().permissions?.create === true
  const status = () => d.data().logos?.[school]
  let active = true
  cleanup(() => { active = false })
  function search(page = 1) {
    const value = query().trim()
    if (blocked() || !value) return
    void d.perform(async () => {
      const response = await d.post(labPath, { action: 'logo-search', revision, query: value, page })
      if (!active || !current() || value !== query().trim()) return
      results.set(response.rows || [])
      at.set(response.page)
      pages.set(response.pages)
    }, '', false)
  }
  function preview(option?: Option) {
    if (blocked()) return
    void d.perform(async () => {
      const response = await d.post(labPath, { action: 'logo', revision, draft: true, school, catalogId: option?.id })
      const url = logoDataURL(response.url)
      if (!active || !current()) return
      if (!url || (option && response.assetUrl !== option.url)) throw Error('校徽已变化或图片不可用，请重新查找。')
      choice.set({ url, catalogId: option?.id, assetUrl: response.assetUrl, name: option?.names[0] || '当前草稿' })
    }, '', false)
  }
  function upload() {
    if (blocked() || !trusted()) return
    void d.perform(async () => {
      const result = await d.rpc('labBadge', { path: owner, body: {} })
      if (!active || !current() || !trusted() || result.canceled) return
      const url = logoDataURL(result.url)
      if (!url.startsWith('data:image/png;base64,')) throw Error('校徽图片无法预览，请重新选择。')
      choice.set({ url, image: url.split(',')[1], name: '本地校徽' })
    }, '', false)
  }
  function save(reset: boolean) {
    const next = choice()
    if (blocked() || (!reset && !next?.catalogId && !next?.image)) return
    const payload = reset ? { reset } : next?.image ? { image: next.image } : { catalogId: next?.catalogId, assetUrl: next?.assetUrl }
    const change = reset ? '恢复按校名匹配' : '使用所选校徽'
    const warning = !reset && next?.image ? '确认后图片可通过公开链接访问，请勿上传含有个人资料的图片。' : ''
    confirmLab(d, revision, change, '本场名单里校名为「' + school + '」的队伍将' + change + '。发布座位表后候赛屏生效。' + warning, async () => {
      if (!active || blocked() || (!reset && next !== choice())) return
      if (await d.act(labPath, { action: 'logo-set', school, revision, ...payload }, '已更新本场候赛校徽草稿')) p.close()
    })
  }
  return (
    <Panel>
      <View style={{ gap: 12, padding: 14 }}>
        <View style={wrap}>
          <View style={fill}><H2>{'候赛校徽 · ' + school}</H2></View>
          <Btn id="lab-logo-close" label="返回队伍" disabled={d.busy()} press={p.close} />
        </View>
        <Small>仅调整本场同校名队伍的候赛画面，保留全站校徽库和学校别名。修改后请重新发布座位表。</Small>
        <If when={!current()}><Note warn text="名单或权限已变化，请返回队伍后重新核对。" /></If>
        <View style={wrap}>
          <If when={status()?.status === 'matched'}>
            <Btn id="lab-logo-current" label="查看当前校徽" disabled={blocked()} press={() => preview()} />
          </If>
          <If when={!!status()?.custom}>
            <Btn id="lab-logo-reset" label="恢复自动匹配" disabled={blocked()} press={() => save(true)} />
          </If>
          <If when={trusted()}>
            <Btn id="lab-logo-upload" label="选择本地图片" disabled={blocked()} press={upload} />
            <Small>PNG / JPEG，长边最多 1024 像素</Small>
          </If>
        </View>
        <View style={wrap}>
          <View style={{ ...fill, minWidth: 200 }}>
            <Field id="lab-logo-query" hint="按学校名或别名查找" value={query()} set={v => {
              query.set(v)
              at.set(0)
              results.set([])
            }} />
          </View>
          <Btn id="lab-logo-search" label="查找校徽" primary disabled={blocked() || !query().trim()} press={() => search()} />
        </View>
        <If when={!!choice()}>
          <View style={wrap}>
            <Each of={choice() ? [choice()!.url] : []} key={v => v}>
              {url => <Image testID="lab-logo-image" src={url()} accessibilityLabel={school} style={{ width: 98, height: 98, objectFit: 'contain' }} />}
            </Each>
            <Small>{choice()?.name || ''}</Small>
            <If when={!!choice()?.catalogId || !!choice()?.image}>
              <Btn id="lab-logo-apply" label="保存到本场草稿" primary disabled={blocked()} press={() => save(false)} />
            </If>
          </View>
        </If>
        <If when={at() > 0 && !results().length}><Note text="没有找到校徽。可以更换关键词，或请系统管理员在此选择本地图片。" /></If>
        <Each of={results()} key={v => v.id}>
          {item => <Line title={item().names[0]} hint={item().names.slice(1).join(' · ')}>
            <Btn id={'lab-logo-option-' + item().id} label="预览" disabled={blocked()} press={() => preview(item())} />
          </Line>}
        </Each>
        <If when={at() > 0 && pages() > 1}><Pager at={at()} next={at() < pages()} set={search} /></If>
      </View>
    </Panel>
  )
}
