import { batch, cleanup, computed, signal, View } from 'nsh'
import { Input } from 'nsh/base'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { LabSelect } from './lab-select'
import { Field, Head, Line, Note, type Props } from './parts'
import { SettingsBody, Tabs } from './settings-form'
import { EnableService } from './service-access'
import { SiteRoster } from './site-roster'
import {
  applyTemplate, changeEntry, entryOptions, entryTitle, entryValue, newSite, ordinaryDesks, siteEntry, nextSection, parseOnlineUids, recordingOptions, saveSites, siteCapacity, siteChanges, siteDraft, staleSiteDraft,
  type CCSettings, type ContestSite, type SiteAction, type SiteData, type SiteDraft, type SiteSection, type SiteTemplate,
} from './sites-model'

const wrap = { ...row, flexWrap: 'wrap' } as const
const card = { padding: 14, gap: 10 }
const field = { ...fill, minWidth: 110, gap: 4 }

function Groups(p: {
  id: string; title: string; hint: string; selected: string[]; groups: string[]; change: (items: string[]) => void
}) {
  return (
    <View style={{ gap: 7 }}>
      <Small>{p.title}</Small>
      <View style={wrap}>
        <Each of={p.selected} key={name => name}>
          {(name) => <Btn label={name() + ' ×'} press={() => p.change(p.selected.filter(item => item !== name()))} />}
        </Each>
        <If when={p.groups.some(item => !p.selected.includes(item))}>
          <LabSelect id={p.id} label={p.title} placeholder="添加 Hydro 用户组"
            items={p.groups.filter(item => !p.selected.includes(item)).map(name => ({ value: name, title: name }))}
            value="" select={name => { if (name && !p.selected.includes(name)) p.change([...p.selected, name]) }} />
        </If>
        <If when={!p.groups.length}><Small>域内暂无用户组</Small></If>
      </View>
      <Small>{p.hint}</Small>
    </View>
  )
}

function CCFields(p: { id: string; value?: CCSettings; defaults?: CCSettings; change: (value: CCSettings) => void }) {
  return (
    <View style={wrap}>
      <View style={{ ...field, maxWidth: 185 }}>
        <Small>公开自测题号</Small>
        <Field id={p.id + '-warmup'} value={String(p.value?.warmup ?? '')}
          hint={p.defaults?.warmup ? '继承 ' + p.defaults.warmup : '填写数字编号'}
          set={value => { if (/^\d{0,16}$/.test(value)) p.change({ ...p.value, warmup: value ? Number(value) : undefined }) }} />
      </View>
      <View style={{ ...field, flex: 2 }}>
        <Small>录像保留期限</Small>
        <Field id={p.id + '-retention'} value={p.value?.retention ?? ''}
          hint={p.defaults?.retention ? '继承 ' + p.defaults.retention : '例如赛后 30 天'}
          set={retention => p.change({ ...p.value, retention })} />
      </View>
    </View>
  )
}

function Section(p: {
  section: SiteSection; index: number; removable: boolean; used: number; entered: boolean
  change: (patch: Partial<SiteSection>) => void; duplicate: () => void; remove: () => void
}) {
  const id = (name: string) => 'section-' + name + '-' + p.index
  return (
    <View class="border-t border-border" style={card}>
      <View style={wrap}>
        <H2>{'分区 ' + (p.index + 1)}</H2>
        <Small>{'已安排 ' + p.used + ' 队' + (p.entered ? ' · 已入场' : '')}</Small>
        <View style={fill} />
        <Btn id={id('copy')} label="复制分区" press={p.duplicate} />
        <If when={p.removable && !p.used}>
          <Btn id={id('remove')} label="移除" danger press={p.remove} />
        </If>
      </View>
      <View style={wrap}>
        <View style={{ ...field, maxWidth: 115 }}>
          <Small>分区号</Small>
          <If when={!p.used}>
            <Field id={id('code')} value={p.section.code} hint="例如 A"
              set={code => p.change({ code: code.toUpperCase() })} />
          </If>
          <If when={!!p.used}><H2>{p.section.code}</H2></If>
        </View>
        <View style={{ ...field, flex: 2 }}>
          <Small>分区名称</Small>
          <Field id={id('name')} value={p.section.name} hint="例如 东楼 201" set={name => p.change({ name })} />
        </View>
        <View style={{ ...field, maxWidth: 115 }}>
          <Small>名额（队）</Small>
          <Field id={id('capacity')} value={Number.isFinite(p.section.capacity) ? String(p.section.capacity) : ''}
            hint={p.section.kind === 'onsite' && !!p.section.desks ? '0 至 5000' : '1 至 5000'}
            set={value => { if (/^\d{0,4}$/.test(value)) p.change({ capacity: value ? Number(value) : NaN }) }} />
        </View>
      </View>
      <If when={p.section.kind === 'onsite' && !!p.section.desks}>
        <Small>{'机位共 ' + p.section.desks?.count + ' 个 · 备用 ' + p.section.desks?.reserved.length +
          ' · 停用 ' + p.section.desks?.disabled.length + ' · 普通机位 ' + ordinaryDesks(p.section) + ' 个'}</Small>
        <Small>{p.section.capacity === 0 ? '本分区已停止报名。' : '名额设为 0 可关闭本分区报名。'}</Small>
        <If when={!ordinaryDesks(p.section) && !!p.section.capacity}>
          <Note warn text="没有普通机位，请将本分区名额设为 0。" />
        </If>
        <If when={!!ordinaryDesks(p.section) && ordinaryDesks(p.section) < p.section.capacity}>
          <Note warn text="名额超过普通机位数，实际报名以普通机位数为上限。请核对名额。" />
        </If>
      </If>
      <If when={p.section.policy === 'cc'}>
        <View style={wrap}>
          <Small>{p.section.kind === 'online' ? '线上不排座，不装 Agent。' : '现场有座位，使用 CC。'}</Small>
          <Btn id={id('rear')} label={p.section.rear ? '已要求后置机位' : '要求后置机位'}
            primary={!!p.section.rear} disabled={p.entered} press={() => p.change({ rear: !p.section.rear })} />
        </View>
      </If>
    </View>
  )
}

export function Sites(p: Props) {
  const d = p.s.d
  const data = () => d.data() as SiteData
  const legacyLocked = () => !data().enabled && data().locked
  const full = () => data().scope.contest
  const editing = signal<SiteDraft | null>(null)
  const current = computed(() => editing() ?? siteDraft(data()))
  const sites = () => current().sites
  const active = signal(d.siteId())
  const site = computed(() => sites().find(item => item.id === active()) || sites()[0])
  const stale = computed(() => editing() && staleSiteDraft(editing()!, data()))
  const busy = () => d.busy() || d.loading()
  const start = p.s.startTab()
  const tab = signal(start === 'templates' && full() ? 'templates' : /^roster(?::-?[1-9]\d*)?$/.test(start) ? 'roster' : 'settings')
  const title = signal('')
  const template = signal('')
  const selectedTemplate = () => data().templates.find(item => item.id === template())
  const mixed = computed(() => new Set(sites().flatMap(item => item.sections.map(section => section.kind))).size > 1)
  const showOnlineUids = signal(false)
  const onlineUidText = computed(() => current().onlineUidText)
  const online = computed(() => {
    const text = onlineUidText()
    return text === undefined ? { uids: data().onlineUids ?? [], duplicates: 0, error: '' } : parseOnlineUids(text)
  })
  const onlineEligibility = () => full() && (mixed() || !!data().onlineUids?.length || !!data().onlineGroups.length ||
    current().onlineUidText !== undefined || !!current().onlineGroups.length)
  const assigned = computed(() => data().roster.filter(team => team.siteId === site().id))
  const held = computed(() => (data().reserved || []).filter(row => row.siteId === site().id).reduce((n, row) => n + row.count, 0))
  // Keep the saved identity across immutable edits, even when rows shift after a removal.
  const originalCodes = new WeakMap<SiteSection, string>()
  const originalCode = (section: SiteSection) => originalCodes.get(section) ?? section.code
  const sectionCounts = computed(() => {
    const counts = new Map<string, { used: number; entered: boolean }>()
    for (const team of assigned()) {
      if (!team.section) continue
      const count = counts.get(team.section) || { used: 0, entered: false }
      count.used++
      count.entered ||= !!team.entered
      counts.set(team.section, count)
    }
    return counts
  })
  const entry = computed(() => siteEntry(site()))
  const entered = computed(() => assigned().some(team => team.entered))
  const choices = computed(() => {
    const locked = new Set<string>(site().sections.filter(section => sectionCounts().get(originalCode(section))?.entered).map(entryValue))
    const kinds = new Set(assigned().map(team => team.kind).filter(Boolean))
    for (const hold of data().reserved || []) if (hold.siteId === site().id) kinds.add(hold.kind)
    return entryOptions.filter(item => (!locked.size || locked.size === 1 && locked.has(item.value)) &&
      (!kinds.size || kinds.size === 1 && kinds.has(item.value === 'online' ? 'online' : 'onsite')))
  })
  const onsite = () => site().sections.some(section => section.kind === 'onsite')
  const usesCC = () => entry() === 'cc' || entry() === 'online'
  const agent = () => site().sections.some(section => section.policy === 'agent')
  const monitored = () => site().sections.some(section => section.policy === 'cc' || section.policy === 'agent')
  const pending = () => data().roster.filter(team => !team.section).length
  const canSeat = () => !editing() && data().enabled && site().sections.some(item => item.kind === 'onsite') && d.allowed('lab')
  cleanup(() => { if (editing()) d.unsaved.set(false) })
  function change(patch: Partial<SiteDraft>) {
    if (d.busy() || legacyLocked()) return
    editing.set({ ...current(), ...patch })
    d.unsaved.set(true)
  }
  function reset() {
    editing.set(null)
    showOnlineUids.set(false)
    d.unsaved.set(false)
    d.error.set('')
  }
  function editSite(patch: Partial<ContestSite>) {
    change({ sites: sites().map(item => item.id === site().id ? { ...item, ...patch } : item) })
  }
  function editSection(index: number, patch: Partial<SiteSection>) {
    const previous = site().sections[index]
    const next = { ...previous, ...patch }
    originalCodes.set(next, originalCode(previous))
    editSite({ sections: site().sections.map((item, i) => i === index ? next : item) })
  }
  function selectEntry(value: string) {
    if (!choices().some(item => item.value === value) || entry() === value) return
    editSite({ sections: site().sections.map(section => {
      const next = changeEntry(section, value)
      originalCodes.set(next, originalCode(section))
      return next
    }) })
  }
  function addSite(source?: ContestSite) {
    const item = newSite(sites(), source)
    if (source) {
      item.cc = source.cc
      item.printEnabled = source.printEnabled
      item.recording = source.recording
    }
    change({ sites: [...sites(), item] })
    active.set(item.id)
  }
  function removeSite() {
    const previous = site()
    d.question('移除「' + previous.name + '」', '保存后将移除此考点及其分区和授权。', () => {
      const remaining = sites().filter(item => item.id !== previous.id)
      if (!remaining.length) return
      change({ sites: remaining })
      active.set(remaining[0].id)
    })
  }
  function addSection(source?: SiteSection) {
    editSite({ sections: [...site().sections, nextSection(site().sections, source)] })
  }
  async function submit(action: SiteAction, message: string) {
    if (action.action === 'save' && legacyLocked()) return false
    const canMerge = action.action === 'save' && action.settingsKey && action.settingsKey === data().settingsKey && !stale()
    if (action.revision !== data().revision && !canMerge || busy()) {
      d.error.set('名单或设置已变化，请核对后再试。')
      return false
    }
    let accessEnded = false
    const ok = await d.perform(async () => {
      const result = await d.post('sites', action)
      if (action.action === 'save' && result.accessEnded === true && Number.isSafeInteger(result.revision)) {
        accessEnded = true
        return
      }
      if (!result.scope || !result.sites?.length) throw Error('考点数据不完整，请刷新后再试。')
      d.data.set(result)
      if (action.action === 'save') reset()
    }, '', false)
    if (ok && accessEnded) {
      batch(() => {
        d.resetContest()
        d.list.set([])
        p.s.go('events')
      })
      p.s.say('已保存考点与分区，你已无本场管理权限。')
      return true
    }
    if (ok) p.s.say(message)
    if (ok && action.action === 'save') await d.refresh(false, true)
    return !!ok
  }
  function save() {
    try {
      const request = saveSites(current(), data())
      const summary = siteChanges(request, data())
      if (!data().enabled) summary.push('启用后由考点决定入口，已有报名队伍需在「报名分配」核对。')
      if (mixed() && full() && !request.onlineGroups?.length && !request.onlineUids?.length)
        summary.push('线上用户组和 UID 名单均为空，只开放线下报名。')
      d.question(data().enabled ? '保存考点设置' : '启用分区参赛', summary.join('\n'),
        () => void submit(request, '已保存考点与分区'))
    } catch (error) {
      d.error.set((error as Error).message)
    }
  }
  function enableTeam() {
    if (busy() || !full() || data().allowTeam !== false) return
    const request: SiteAction = { action: 'enableTeam', revision: data().revision }
    d.question('开启团队报名', '「' + data().title + '」将允许参赛者在 Hydro 创建队伍并报名。开启后无法关闭。'
      + (data().enabled ? '原考点和分区设置保持不变。' : '本次操作不会启用分区参赛。'),
      () => { if (full() && data().allowTeam === false) void submit(request, '已开启 Hydro 团队报名') })
  }
  function loadTemplate(item: SiteTemplate) {
    const existing = !data().enabled && !editing() ? [] : sites()
    const next = applyTemplate(existing, item)
    change({ sites: next })
    active.set(next[existing.length].id)
    tab.set('settings')
  }
  const tabs = (): Record<string, string> => full() ? { settings: '考点设置', roster: '报名分配', access: '管理员', templates: '常用模板' }
    : { settings: '考点设置', roster: '报名分配' }
  return (
    <View style={{ ...fill, gap: 12 }}>
      <Head title="考点与分区" hint={data().title + ' · ' + sites().length + ' 个考点 · 待分区 ' + pending() + ' 队'}>
        <If when={canSeat() && tab() === 'settings'}>
          <Btn id="site-lab" label="管理本考点机房" disabled={busy()} press={() => d.switchSite(site().id, 'lab')} />
        </If>
      </Head>
      <If when={!!stale()}>
        <Note warn text="名单或设置已更新。当前草稿已保留，请还原后核对最新设置。" />
      </If>
      <If when={!legacyLocked() || !!editing()}>
        <View style={{ ...wrap, justifyContent: 'space-between' }}>
          <If when={!legacyLocked()}>
            <Tabs id="sites" options={tabs()} active={tab()} select={value => { if (!d.busy()) tab.set(value) }} />
          </If>
          <View style={wrap}>
            <If when={!!editing()}>
              <Btn id="sites-reset" label="还原" disabled={busy()} press={() => d.question('还原草稿', '将放弃本次未保存的修改。', reset)} />
            </If>
            <If when={!legacyLocked() && (!data().enabled || !!editing())}>
              <Btn id="sites-save" primary label={data().enabled ? '保存修改' : '启用分区参赛'}
                disabled={busy() || !!stale()} press={save} />
            </If>
          </View>
        </View>
      </If>
      <SettingsBody section={tab()}>
        <If when={(legacyLocked() || tab() === 'settings' || tab() === 'roster') && typeof data().allowTeam === 'boolean'}>
          <Panel>
            <Line title={data().allowTeam ? '团队报名已开启' : '当前仅个人报名'} hint={
              data().allowTeam ? (data().enabled ? '队伍在 Hydro 报名时选择符合资格的考点。' : '队伍可在 Hydro 比赛页创建并报名。')
                : full() ? '可单独开启 Hydro 团队报名，开启后无法关闭。' : '团队报名由比赛管理员开启。'}>
              <If when={full() && !data().allowTeam}>
                <Btn id="site-team-enable" label="开启团队报名" disabled={busy()} press={enableTeam} />
              </If>
            </Line>
          </Panel>
        </If>
        <If when={!data().enabled}>
          <Note text={data().locked ? '已有选手正式入场，本场保留原参赛方式，无法编辑考点与分区或套用模板。'
            : d.profile().services?.current?.kind === 'mixed' ? '已预填线下和线上考点。请核对考点、名额和线上资格，再启用分区参赛。'
              : '当前沿用全场入口。需要多个考点或不同参赛方式时，核对下方设置后启用。普通周赛可保持原样。'} />
        </If>
        <If when={data().locked && data().enabled}>
          <Note text="已入场队伍如需换区，可在「报名分配 → 已入场」逐队办理应急调区。未入场队伍仍可正常分配。" />
        </If>
        <If when={!legacyLocked() && (tab() === 'settings' || tab() === 'access')}>
          <View style={wrap}>
            <Small>当前考点</Small>
            <If when={sites().length <= 4 && sites().every(item => item.name.length <= 12)}>
              <Each of={sites()} key={item => item.id}>
                {(item) => <Btn id={'site-pick-' + item().id} label={item().name || '待命名考点'}
                  disabled={busy()} primary={site().id === item().id} press={() => active.set(item().id)} />}
              </Each>
            </If>
            <If when={sites().length > 4 || sites().some(item => item.name.length > 12)}>
              <LabSelect id="site-select" label="考点" placeholder="请选择考点" value={site().id}
                items={sites().map(item => ({ value: item.id, title: item.name || '待命名考点' }))}
                disabled={busy()} select={active.set} />
            </If>
            <If when={full() && tab() === 'settings'}>
              <Btn id="site-add" label="新增考点" disabled={busy()} press={() => addSite()} />
              <Btn id="site-copy" label="复制考点" disabled={busy()} press={() => addSite(site())} />
              <If when={sites().length > 1 && !assigned().length && !held()}>
                <Btn id="site-remove" danger label="移除" disabled={busy()} press={removeSite} />
              </If>
            </If>
          </View>
        </If>
        <If when={!legacyLocked() && tab() === 'settings'}>
          <Panel>
            <View style={card}>
              <View style={wrap}>
                <View style={{ ...field, flex: 2 }}>
                  <Small>考点名称</Small>
                  <Field id="site-name" hint="例如 东校区" value={site().name} set={name => editSite({ name })} />
                </View>
                <View style={{ gap: 4, width: 180 }}>
                  <Small>考点参赛方式</Small>
                  <LabSelect id="site-entry" label="考点参赛方式" placeholder="需要统一参赛方式" items={choices()}
                    value={entry()} disabled={busy() || !choices().length || (!!entry() && choices().length === 1)}
                    select={selectEntry} />
                </View>
              </View>
              <Small>考点录像范围 · 需先启用全场对应功能和 Relay，不影响实时监考</Small>
              <LabSelect id="site-recording" label="考点录像范围" placeholder="沿用全场设置" items={recordingOptions}
                value={site().recording || 'inherit'} disabled={busy() || entered()}
                select={value => editSite({ recording: value as ContestSite['recording'] })} />
              <If when={!entry()}>
                <Note warn text={'旧配置中各分区的参赛方式不同。' + site().sections.map(s => s.code + ' 区 ' + entryTitle(s)).join('，') +
                  (choices().length ? '。请明确选择统一方式，或拆为不同考点。' : '。已有队伍的入口冲突，请先在「报名分配」调整队伍。')} />
              </If>
              <Small>{entered() ? '已有队伍入场，已锁定其参赛方式和生效的 CC 设置。' :
                '本考点所有分区使用同一参赛方式。其他考点可单独设置。'}</Small>
              <View style={wrap}>
                <Small>{'报名 ' + assigned().length + ' / ' + siteCapacity(site()) + ' 队' +
                  (held() ? ' · 预留 ' + held() + ' 队' : '') +
                  (assigned().length + held() >= siteCapacity(site()) ? ' · 名额已满，停止报名' : ' · 满额即停止报名')}</Small>
                <View style={fill} />
                <Btn id="section-add" label="新增分区" primary disabled={busy() || !entry()} press={() => addSection()} />
              </View>
            </View>
            <Each of={site().sections} key={(_, i) => i}>
              {(section, index) => (
                <Section section={section()} index={index()} removable={site().sections.length > 1}
                  used={sectionCounts().get(originalCode(section()))?.used || 0}
                  entered={!!sectionCounts().get(originalCode(section()))?.entered}
                  change={patch => editSection(index(), patch)} duplicate={() => addSection(section())}
                  remove={() => editSite({ sections: site().sections.filter((_, i) => i !== index()) })} />
              )}
            </Each>
          </Panel>
          <If when={onsite()}>
            <Panel>
              <Line title={site().printEnabled === false ? '本考点打印已关闭' : '本考点允许打印'}
                hint={data().services?.print === false ? '全场文档打印未开启，可先设置本考点。' : '关闭后停止接收本考点的新打印请求，仍可管理打印设置。'}>
                <Btn id="site-print" label={site().printEnabled === false ? '开启本考点打印' : '关闭本考点打印'}
                  disabled={busy()} press={() => editSite({ printEnabled: site().printEnabled === false })} />
              </Line>
            </Panel>
            <If when={data().enabled && data().services?.print === false}>
              <EnableService d={d} feature="print" />
            </If>
          </If>
          <If when={usesCC()}>
            <Panel>
              <View style={card}>
                <If when={full()}>
                  <H2>全场 CC 默认设置</H2>
                  <Small>自测题须公开，且不能出现在正赛题单中。录像保留期限供选手查看。</Small>
                  <CCFields id="contest-cc" value={current().ccDefaults} change={ccDefaults => change({ ccDefaults })} />
                </If>
                <H2>{site().name + ' · CC 设置'}</H2>
                <Small>留空的项目继承全场设置。全场也未填写时，该项不启用。</Small>
                <CCFields id="site-cc" value={site().cc} defaults={current().ccDefaults} change={cc => editSite({ cc })} />
              </View>
            </Panel>
          </If>
          <Panel>
            <View style={card}>
              <H2>报名资格</H2>
              <If when={full()}>
                <Small>全场报名截止时间 · 本地时间，留空不限</Small>
                <Field id="site-deadline" hint="YYYY-MM-DD HH:mm" value={current().deadline || ''} set={deadline => change({ deadline })} />
                <If when={!!data().allowTeam}>
                  <Small>邀请队伍 · 填负数队伍 ID，允许截止后报名，仍需满足资格和名额要求</Small>
                  <If when={!!data().admissionUntil}><Small>如需预留名额或直接补录，请在「报名分配」办理。</Small></If>
                  <Field id="site-invitations" hint="例如 -102, -108" value={current().invitations || ''} set={invitations => change({ invitations })} />
                </If>
              </If>
              <Groups id="site-groups" title="本考点可报名的用户组" hint="留空时不限制组别。队员都需符合考点要求。"
                selected={site().groups} groups={data().groups} change={groups => editSite({ groups })} />
              <If when={onlineEligibility()}>
                <Groups id="online-groups" title="全场线上资格" hint={mixed()
                  ? '属于所选用户组或在 UID 名单内的选手可线上参赛，其余按线下报名。队员的线上、线下资格须一致。'
                  : '当前只有一种参赛方式。保留的线上资格仅在线上线下并行时生效。'}
                  selected={current().onlineGroups} groups={data().groups} change={onlineGroups => change({ onlineGroups })} />
                <View style={wrap}>
                  <Btn id="online-uids-toggle" label={showOnlineUids() ? '收起 UID 名单' : online().uids.length ? '编辑线上 UID 名单' : '粘贴线上 UID 名单'}
                    disabled={busy()} press={() => showOnlineUids.set(!showOnlineUids())} />
                  <If when={!online().error && (showOnlineUids() || !!online().uids.length)}>
                    <Small>{'名单 ' + online().uids.length + ' 人' + (online().duplicates ? ' · 已去重 ' + online().duplicates + ' 项' : '')}</Small>
                  </If>
                  <If when={showOnlineUids() && (!!online().uids.length || !!online().error)}>
                    <Btn id="online-uids-clear" danger label="清空名单" disabled={busy()} press={() => change({ onlineUidText: '' })} />
                  </If>
                </View>
                <If when={showOnlineUids()}>
                  <View class="border border-border focus-within:border-primary" style={{ borderRadius: 7, padding: 10 }}>
                    <Input testID="online-uids" accessibilityLabel="线上选手 Hydro UID 名单" multiline submitBehavior="newline"
                      autoCorrect={false} readonly={busy()} value={onlineUidText() ?? online().uids.join('\n')}
                      placeholder="例如 1024，1025，1026" class="text-foreground" style={{ height: 104, fontSize: 13, lineHeight: 20 }}
                      onChange={e => change({ onlineUidText: e.value })} />
                  </View>
                  <Small>粘贴选手的 Hydro UID，用换行、空格或逗号分隔。每人一个 UID，至少为 2，最多 50000 人。</Small>
                </If>
                <If when={!!online().error}><Note warn text={online().error} /></If>
                <If when={mixed() && !current().onlineGroups.length && !online().uids.length && !online().error}>
                  <Note warn text="线上用户组和 UID 名单均为空，只开放线下报名。" />
                </If>
              </If>
            </View>
          </Panel>
          <If when={agent() && data().services?.presence === false}>
            <Note warn text="本站使用 Agent。请开启机位监控后配机。" />
            <EnableService d={d} feature="presence" />
          </If>
          <If when={monitored() && data().services?.capture === false}>
            <Note text="需要监考画面时，请开启画面采集并核对采集范围。" />
            <EnableService d={d} feature="capture" />
          </If>
          <If when={agent() && data().services?.submit === false}>
            <EnableService d={d} feature="submit" />
          </If>
          <View style={wrap}>
            <If when={data().enabled && !editing()}>
              <Btn id="site-next" primary label={'报名分配 · 待安排 ' + pending()} press={() => tab.set('roster')} />
            </If>
          </View>
        </If>
        <If when={!legacyLocked() && tab() === 'roster' && (!data().enabled || !!editing())}>
          <Note text="请先保存上方考点设置，再安排报名队伍。" />
        </If>
        <If when={!legacyLocked() && tab() === 'roster' && data().enabled && !editing()}>
          <SiteRoster s={p.s} data={data()} submit={submit} />
        </If>
        <If when={!legacyLocked() && tab() === 'access' && full()}>
          <Panel>
            <View style={card}>
              <H2>管理员授权</H2>
              <Small>Hydro 和域管理员在各自范围内拥有全部权限。多个 UID 用逗号隔开。</Small>
              <Small>比赛管理员 · 管理整场比赛及所有考点</Small>
              <View style={row}>
                <Field id="contest-admins" hint="填写 Hydro UID" value={current().admins} set={admins => change({ admins })} />
              </View>
              <Small>{'考点管理员 · 只管理「' + site().name + '」的事务'}</Small>
              <View style={row}>
                <Field id="site-admins" hint="填写 Hydro UID" value={current().localAdmins[site().id] || ''}
                  set={value => change({ localAdmins: { ...current().localAdmins, [site().id]: value } })} />
              </View>
            </View>
          </Panel>
        </If>
        <If when={!legacyLocked() && tab() === 'templates' && full()}>
          <Note text="模板复用考点、分区、机位编号及备用和停用设置。名额最多按普通机位数载入。账号、管理权限、用户组和报名名单不会复制。" />
          <Panel>
            <View style={card}>
              <View style={wrap}>
                <Field id="template-name" value={title()} hint="常用考点模板名称" set={title.set} />
                <Btn id="template-save" label="保存为模板" disabled={!title().trim() || !!editing() || !data().enabled || busy()}
                  press={async () => {
                    if (await submit({ action: 'save-template', name: title().trim(), revision: data().revision }, '已保存考点模板')) title.set('')
                  }} />
              </View>
              <If when={!!editing() || !data().enabled}><Small>启用并保存考点后即可另存模板。</Small></If>
              <If when={!!data().templates.length}>
                <View style={wrap}>
                  <LabSelect id="template-select" label="常用模板" placeholder="选择模板"
                    items={data().templates.map(t => ({ value: t.id, title: t.name }))} value={template()} select={template.set} />
                  <If when={!!selectedTemplate()}>
                    <Btn id="template-apply" label={data().enabled || !!editing() ? '追加到草稿' : '载入草稿'}
                      disabled={busy()} press={() => loadTemplate(selectedTemplate()!)} />
                    <If when={data().enabled && selectedTemplate()?.canRemove !== false}>
                      <Btn id="template-remove" label="删除" danger disabled={busy() || !!editing()} press={() => {
                        const item = selectedTemplate()!
                        d.question('删除「' + item.name + '」', '已使用模板的比赛不受影响。', () => void submit({
                          action: 'remove-template', id: item.id, revision: data().revision,
                        }, '已删除考点模板'))
                      }} />
                    </If>
                  </If>
                </View>
              </If>
            </View>
          </Panel>
        </If>
      </SettingsBody>
    </View>
  )
}
