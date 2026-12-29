import { cleanup, computed, signal, View } from 'nsh'
import type { SiteProfile } from '../../../lib/contest-site-types'
import { Btn, H2, Panel, row, Small } from './kit'
import { LabSelect } from './lab-select'
import { Line, Note, Table, type Props } from './parts'
import { SiteTransfer } from './site-transfer'
import { SiteAdmission } from './site-admission'
import { assignmentPlan, entryTitle, sectionCapacity, type SiteAction, type SiteData, type SiteRosterRow, type SiteSection } from './sites-model'

const sectionLabel = (section: SiteSection) => section.code + ' 区 · ' + section.name + ' · ' + entryTitle(section)
const wrap = { ...row, flexWrap: 'wrap' } as const

const field = (value: string | null) => value?.trim() || '未填写'

function Members(p: Props & { uid: number; close: () => void }) {
  const d = p.s.d, data = d.data(), owner = d.owner(), uid = p.uid
  const members = signal<SiteProfile[]>([]), notice = signal('正在读取队员资料…')
  let closed = false
  cleanup(() => {
    closed = true
    members.set([])
    p.close()
  })
  const current = () => !closed && owner === d.owner() && data === d.data() && data.canViewProfiles === true &&
    uid === p.uid && !d.busy() && !d.loading()
  async function read() {
    if (!current()) return
    try {
      const result = await d.get('sites/data?profile=' + uid)
      if (!current()) return
      if (!Array.isArray(result.profiles)) throw Error()
      members.set(result.profiles)
      notice.set(result.profiles.length ? '' : '未填写')
    } catch (error) {
      if (!current()) return
      if ([401, 403].includes((error as { status?: number }).status || 0)) {
        d.data.set({ ...data, canViewProfiles: false })
        d.error.set('报名名单或权限已变化，请刷新名单后再查看。')
      } else notice.set('未能读取队员资料，请收起后重试。')
    }
  }
  void read()
  return (
    <View class="bg-muted" style={{ padding: 14, gap: 10 }}>
      <If when={!!notice()}><Small>{notice()}</Small></If>
      <Each of={members()} key={m => m.uid}>
        {(m) => <View style={{ gap: 4 }}>
          <H2>{field(m().uname) + ' · UID ' + m().uid}</H2>
          <Small>{'姓名 ' + field(m().displayName) + '　性别 ' + (m().gender === 0 ? '男' : m().gender === 1 ? '女' : '未填写')}</Small>
          <Small>{'学校 ' + field(m().school) + '　专业 ' + field(m().major)}</Small>
          <Small>{'入学年份 ' + field(m().enrollmentYear) + '　学号 ' + field(m().studentId)}</Small>
        </View>}
      </Each>
    </View>
  )
}

export function SiteRoster(p: Props & { data: SiteData; submit: (action: SiteAction, message: string) => Promise<boolean> }) {
  const d = p.s.d
  const locked = () => d.busy() || d.loading()
  const profile = signal<{ uid: number; data: SiteData; site: string; owner: string } | null>(null)
  const expanded = computed(() => {
    const item = profile()
    return item && item.data === p.data && item.site === d.siteId() && item.owner === d.owner() ? item.uid : null
  })
  const closeProfiles = () => profile.set(null)
  function toggleProfiles(uid: number) {
    if (expanded() === uid) closeProfiles()
    else profile.set({ uid, data: p.data, site: d.siteId(), owner: d.owner() })
  }
  const filter = signal('*')
  const requested = Number(/^roster:(-?[1-9]\d*)$/.exec(p.s.startTab())?.[1])
  const focus = signal(Number.isSafeInteger(requested) ? requested : 0)
  const mode = signal<'pending' | 'entered' | 'all'>(!focus() && p.data.roster.some(team => !team.section) ? 'pending' : 'all')
  const transferring = signal<number | null>(null), transferred = signal('')
  const selected = signal(new Set<number>())
  const targetSite = signal(''), targetSection = signal('')
  const sites = () => p.data.sites
  const bySite = computed(() => new Map(sites().map(site => [site.id, site])))
  const chosen = computed(() => p.data.roster.filter(row => selected().has(row.uid)))
  const capacity = computed(() => {
    const used = new Map<string, number>()
    for (const row of p.data.roster) {
      const key = row.siteId + '/' + row.section
      used.set(key, (used.get(key) || 0) + 1)
    }
    return used
  })
  const siteChoices = computed(() => sites().map(site => ({ value: site.id, title: site.name })))
  const current = () => bySite().get(filter())
  const inScope = computed(() => p.data.roster.filter(row => filter() === '*' || row.siteId === filter()))
  const pending = computed(() => inScope().filter(row => !row.section))
  const entered = computed(() => inScope().filter(row => row.entered && row.section))
  const auto = computed(() => pending().filter(row => !!row.siteId && !row.entered))
  const describe = (team: SiteRosterRow) => {
    const site = bySite().get(team.siteId)
    const section = site?.sections.find(item => item.code === team.section)
    return [site?.name || '未指定考点', section ? sectionLabel(section)
      : team.kind === 'online' ? '线上 · 待分区' : team.kind === 'onsite' ? '线下 · 待分区' : '待核定资格',
      team.entered && '已入场', 'UID ' + team.uid].filter(Boolean).join(' · ')
  }
  const visible = computed(() => (mode() === 'pending' ? pending() : mode() === 'entered' ? entered() : inScope())
    .filter(team => !focus() || team.uid === focus()).map(team => ({
    id: team.uid, team, detail: describe(team), search: team.name + ' ' + describe(team),
  })))
  const target = () => bySite().get(targetSite())
  const options = computed(() => (target()?.sections || []).map(section => {
    const used = capacity().get(targetSite() + '/' + section.code) || 0
    return { value: section.code, title: sectionLabel(section) + ' · ' + used + '/' + sectionCapacity(section) }
  }))
  const destination = () => target()?.sections.find(section => section.code === targetSection())
  const canRevoke = () => !!chosen().length && chosen().every(team => team.section && team.siteId === targetSite())
  function clear() {
    closeProfiles()
    selected.set(new Set())
    targetSite.set('')
    targetSection.set('')
    transferred.set('')
  }
  function closeTransfer(message?: string) {
    transferring.set(null)
    if (!message) return
    mode.set('all')
    filter.set('*')
    transferred.set(message)
  }
  function choose(team: SiteRosterRow) {
    if (team.entered || locked()) return
    closeProfiles()
    const next = new Set(selected())
    if (next.has(team.uid)) next.delete(team.uid)
    else {
      if (!next.size) targetSite.set(team.siteId || p.data.reservations?.find(row => row.uid === team.uid)?.siteId || current()?.id || sites()[0].id)
      next.add(team.uid)
    }
    if (next.size) selected.set(next)
    else clear()
  }
  function distribute() {
    const request: SiteAction = { action: 'auto', revision: p.data.revision, ...(current() && { siteId: current()!.id }) }
    const summary = (current()?.name || '所管考点') + ' · ' + auto().length + ' 队。按原考点和线上、线下资格安排，已分区队伍保持原位。'
    d.question('自动分区', summary, async () => {
      if (await p.submit(request, '已完成自动分区')) mode.set(pending().length > 0 ? 'pending' : 'all')
    })
  }
  function assign(revoke = false) {
    const site = target()
    if (!site || (!revoke && !destination())) return
    const section = revoke ? undefined : destination()
    try {
      const request = assignmentPlan(p.data, chosen(), site, section)
      const location = [site.name, section && sectionLabel(section)].filter(Boolean).join(' · ')
      const names = chosen().slice(0, 5).map(team => team.name).join('、') + (chosen().length > 5 ? '等' : '')
      const changed = chosen().some(team => !!team.section || (team.siteId && team.siteId !== site.id))
      const detail = names + '，共 ' + chosen().length + ' 队。' + (revoke ? '保留考点和报名资格。' : '分入「' + location + '」。')
        + (changed ? '原分区授权将失效，请同步核对座位与设备。' : '')
      d.question(revoke ? '撤销所选队伍分区' : '确认分配', detail, async () => {
        if (await p.submit(request, revoke ? '队伍已返回待分区名单' : '已分配到' + location)) {
          clear()
          if (!pending().length) mode.set('all')
        }
      })
    } catch (error) {
      d.error.set((error as Error).message)
    }
  }
  return (
    <View style={{ gap: 10 }}>
      <If when={transferring() !== null}>
        <SiteTransfer s={p.s} data={p.data} uid={transferring()!} close={closeTransfer} />
      </If>
      <If when={transferring() === null}>
        <If when={!!transferred()}><Note text={transferred()} /></If>
        <If when={!!p.data.warning}><Note warn text={p.data.warning!} /></If>
        <If when={!!focus()}>
          <View style={wrap}>
            <Small>{'当前仅显示 UID ' + focus()}</Small>
            <Btn id="roster-show-all" label="清除筛选" disabled={locked()} press={() => { clear(); focus.set(0) }} />
          </View>
        </If>
        <If when={p.data.scope.contest && !chosen().length && (!!p.data.admissionUntil || !!p.data.reservations?.length)}>
          <SiteAdmission s={p.s} data={p.data} submit={p.submit}
            initialUid={focus() < 0 && !p.data.roster.some(row => row.uid === focus()) ? String(focus()) : ''} />
        </If>
        <View style={wrap}>
          <LabSelect id="roster-site" label="考点范围" placeholder="全部考点" disabled={locked()}
            items={[{ value: '*', title: '全部考点' }, ...siteChoices()]} value={filter()}
            select={id => { clear(); filter.set(id) }} />
          <Btn id="roster-pending" label={'待安排 ' + pending().length} primary={mode() === 'pending'}
            press={() => { clear(); mode.set('pending') }} />
          <Btn id="roster-all" label={'全部 ' + inScope().length} primary={mode() === 'all'}
            press={() => { clear(); mode.set('all') }} />
          <If when={!!entered().length || mode() === 'entered'}>
            <Btn id="roster-entered" label={'已入场 ' + entered().length} primary={mode() === 'entered'}
              press={() => { clear(); mode.set('entered') }} />
          </If>
          <If when={mode() !== 'entered' && !focus()}>
            <Btn id="roster-auto" label={'自动分区 · ' + auto().length + ' 队'} disabled={locked() || !auto().length || !!chosen().length}
              primary={!!auto().length} press={distribute} />
          </If>
        </View>
        <If when={mode() !== 'entered' && pending().length > auto().length}>
          <Note text="未选考点的队伍需人工核定。选择队伍后指定考点和分区。" />
        </If>
        <If when={!!chosen().length}>
          <Panel>
            <View style={{ padding: 14, gap: 10 }}>
              <H2>{'安排 ' + chosen().length + ' 队'}</H2>
              <View style={wrap}>
                <LabSelect id="assignment-site" label="目标考点" placeholder="目标考点" items={siteChoices()}
                  disabled={locked() || !p.data.scope.contest} value={targetSite()}
                  select={id => { closeProfiles(); targetSite.set(id); targetSection.set('') }} />
                <LabSelect id="assignment-section" label="目标分区" placeholder="选择分区" items={options()}
                  disabled={locked()} value={targetSection()} select={targetSection.set} />
                <Btn id="assignment-apply" label="确认分配" primary disabled={locked() || !destination()} press={() => assign()} />
                <If when={canRevoke()}>
                  <Btn id="assignment-clear" label="撤销分区" disabled={locked()} press={() => assign(true)} />
                </If>
                <Btn id="assignment-cancel" label="清空选择" disabled={locked()} press={clear} />
              </View>
              <Small>已选队伍的线上、线下资格保持不变。分区统一决定参赛入口。</Small>
            </View>
          </Panel>
        </If>
        <Table items={visible()} hint="搜索队名、UID、考点或分区" empty={mode() === 'pending' ? '已无待安排队伍。' : mode() === 'entered' ? '暂无已入场队伍。' : '暂无报名记录。'}>
          {(item) => <View>
            <Line title={item().team.name} hint={item().detail}>
              <If when={p.data.canViewProfiles === true}>
                <Btn id={'roster-profile-' + item().id} label={expanded() === item().id ? '收起资料' : '队员资料'}
                  disabled={locked()} press={() => toggleProfiles(item().id)} />
              </If>
              <If when={item().team.entered && !!item().team.section}>
                <Btn id={'roster-emergency-' + item().id} label="应急调区" disabled={locked() || !!chosen().length}
                  press={() => { if (!locked() && !chosen().length) { clear(); transferring.set(item().id) } }} />
              </If>
              <If when={!item().team.entered}>
                <Btn id={'roster-choose-' + item().id} label={selected().has(item().id) ? '已选' : '选择'}
                  primary={selected().has(item().id)} disabled={locked() || (!p.data.scope.contest && !!chosen().length &&
                    targetSite() !== item().team.siteId)} press={() => choose(item().team)} />
              </If>
            </Line>
            <If when={p.data.canViewProfiles === true && !locked() && expanded() === item().id}>
              <Members s={p.s} uid={item().id} close={() => { if (profile()?.uid === item().id) closeProfiles() }} />
            </If>
          </View>}
        </Table>
      </If>
    </View>
  )
}
