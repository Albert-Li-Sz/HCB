import { batch, computed, signal, Text, View } from 'nsh'
import { Icon } from 'nsh-icon'
import { ArrowLeft, ChevronRight } from 'nsh-icon-lucide'
import type { CenterState, CenterTeam, CenterTopic } from '../../../lib/ops-center-types'
import { body, Btn, Chip, cut, fill, focus, good, H2, hover, Panel, row, Small, tint, warn } from './kit'
import { LabSelect } from './lab-select'
import { time } from './model'
import { pageNames } from './navigation'
import { Field, Line, Note, Pager, type Props } from './parts'
import { SettingsBody } from './settings-form'
import { HostSummary } from './center-host'
import { centerData, destination, filterTeams, indexTeams, modeNames, stateNames, topicNames, venue } from './center-model'
import type { DeployOverview } from './deploy-overview'

const pageSize = 20
const statuses = ['total', 'blocked', 'unknown', 'attention', 'ok'] as const
const topics = [{ value: '*', title: '不限问题' }, ...Object.entries(topicNames).map(([value, title]) => ({ value, title }))]
const stateTitle = (key: typeof statuses[number]) => key === 'total' ? '全部队伍' : stateNames[key]

function Status(p: { value: CenterState }) {
  return <Chip label={stateNames[p.value]} ok={p.value === 'ok'} amber={p.value === 'blocked' || p.value === 'attention'} />
}

function Team(p: Props & { team: CenterTeam; deployment?: DeployOverview }) {
  const s = p.s, d = s.d
  const target = (topic: CenterTopic) => destination(d, p.team, topic)
  const machine = () => p.team.siteId === d.siteId() ? p.deployment?.byMachineId(p.team.machineId) : undefined
  const details = () => {
    const t = p.team, state = machine()
    return [
      t.school, 'UID ' + t.uid, venue(t), modeNames[t.mode],
      t.lastSeen && '最后联系 ' + time(t.lastSeen, true),
      t.mode === 'cc' && 'CC 回执已确认 ' + (t.received ?? '—') + ' 份，待核对 ' + (t.pending ?? '—') + ' 份',
      t.mode === 'agent' && (state ? '装机 · ' + state.stage + (state.progress >= 0 ? ' ' + state.progress + '%' : '') +
        ' · ' + time(p.deployment!.updatedAt) + ' 更新' : '暂无匹配的装机记录'),
    ].filter(Boolean).join('　')
  }
  return (
    <Panel>
      <View style={{ gap: 6, padding: 14, backgroundColor: tint() }}>
        <View style={row}>
          <Text class="text-foreground" style={{ ...fill, fontSize: 16, fontWeight: 600 }}>{p.team.name}</Text>
          <Status value={p.team.state} />
        </View>
        <Text class="text-secondary-foreground" style={{ fontSize: 13, lineHeight: 19 }}>{details()}</Text>
      </View>
      <Each of={p.team.checks} key={check => check.topic}>
        {(check) => (
          <Line title={topicNames[check().topic]} hint={check().detail} warn={check().state === 'blocked'}>
            <Status value={check().state} />
            <If when={check().topic === 'admission' && d.allowed('qualification')}>
              <Btn label="参赛资格" disabled={d.busy()} press={() => s.go('qualification')} />
            </If>
            <If when={check().state !== 'off' && !!target(check().topic)}>
              <Btn id={'center-go-' + check().topic} disabled={d.busy()}
                label={check().topic === 'submission' ? '核对回执' : pageNames[target(check().topic)!.page]} icon={ChevronRight}
                press={() => {
                  const link = target(check().topic)
                  if (!link || d.page() !== 'center') return
                  if (link.siteId) d.switchSite(link.siteId, link.page, link.tab)
                  else s.go(link.page, 'all', link.tab)
                }} />
            </If>
          </Line>
        )}
      </Each>
      <If when={!p.team.checks.length}><Note text="暂时没有可核对的项目。" /></If>
    </Panel>
  )
}

export function teamFilters() {
  return { query: signal(''), site: signal(''), status: signal(''), topic: signal(''), page: signal(1), selected: signal<number | null>(null) }
}

export function CenterTeams(p: Props & { filters: ReturnType<typeof teamFilters>; deployment?: DeployOverview; host: () => void }) {
  const d = p.s.d, data = () => centerData(d)
  const { query, site, status, topic, page, selected } = p.filters
  const index = computed(() => indexTeams(data().teams))
  const choices = computed(() => [{ value: '*', title: '全部考点' }, ...index().sites])
  const results = computed(() => filterTeams(index(), query(), site(), status(), topic()))
  const at = () => Math.min(page(), Math.max(1, Math.ceil(results().length / pageSize)))
  const visible = computed(() => results().slice((at() - 1) * pageSize, at() * pageSize))
  const current = computed(() => data().teams.find(t => t.uid === selected()))
  function detail(entry: ReturnType<typeof indexTeams>['list'][number]) {
    const check = entry.issues.find(item => topic() ? item.topic === topic() : item.state === entry.team.state)
    return check?.detail || entry.issues[0]?.detail || (entry.team.lastSeen ? '最后联系 ' + time(entry.team.lastSeen) : '')
  }
  const filtering = () => !!(query() || site() || status() || topic())
  function choose(set: (value: string) => void, value: string) {
    batch(() => { set(value); page.set(1) })
  }
  function reset() {
    batch(() => { query.set(''); status.set(''); site.set(''); topic.set(''); page.set(1) })
  }
  return (
    <SettingsBody section={selected() === null ? 'page-' + at() : 'team-' + selected()}>
      <If when={selected() !== null}>
        <View style={row}>
          <Btn ghost id="center-back" icon={ArrowLeft} label="返回名单" press={() => selected.set(null)} />
          <H2>队伍详情</H2>
        </View>
        <If when={!!current()}><Team s={p.s} team={current()!} deployment={p.deployment} /></If>
        <If when={!current()}><Note warn text="这支队伍已不在当前名单，请返回重新核对。" /></If>
      </If>
      <If when={selected() === null}>
        <Panel>
          <View style={{ ...row, gap: 0 }}>
            <Each of={statuses} key={key => key}>
              {(key) => (
                <View role="button" testID={'center-state-' + key()}
                  accessibilityLabel={stateTitle(key()) + ' ' + data().summary[key()] + ' 队'}
                  accessibilityState={{ selected: (status() || 'total') === key() }}
                  class={(status() || 'total') === key() ? focus : hover}
                  onPress={() => choose(status.set, key() === 'total' || key() === status() ? '' : key())}
                  style={{ ...fill, paddingHorizontal: 14, paddingVertical: 10, gap: 4,
                    backgroundColor: (status() || 'total') === key() ? tint() : undefined }}>
                  <Small>{stateTitle(key())}</Small>
                  <Text class={key() === 'blocked' && data().summary.blocked ? 'text-destructive' : 'text-foreground'}
                    style={{ fontSize: 23, fontWeight: 650, color: key() === 'ok' ? good() :
                      key() === 'attention' && data().summary.attention ? warn() : undefined }}>{String(data().summary[key()])}</Text>
                </View>
              )}
            </Each>
          </View>
        </Panel>
        <HostSummary s={p.s} open={p.host} />
        <If when={data().warnings.length > 0}><Note warn text={data().warnings.join('　')} /></If>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <View style={{ ...fill, flexBasis: 205 }}>
            <Field id="center-query" hint="搜索队名、学校、UID 或座位" value={query()} set={v => choose(query.set, v)} />
          </View>
          <LabSelect id="center-site" label="考点" placeholder="考点已变更" items={choices()} value={site() || '*'}
            select={v => choose(site.set, v === '*' ? '' : v)} />
          <LabSelect id="center-topic" label="问题" placeholder="不限问题" items={topics} value={topic() || '*'}
            select={v => choose(topic.set, v === '*' ? '' : v)} />
          <Small>{results().length + ' 队'}</Small>
          <If when={filtering()}><Btn id="center-reset" ghost label="重置" press={reset} /></If>
        </View>
        <If when={!visible().length}>
          <Note text={data().teams.length ? '没有匹配的队伍，请更换筛选条件。' : '当前没有参赛队伍。'} />
        </If>
        <If when={!!visible().length}>
          <Panel>
            <View class="bg-muted" style={{ ...row, height: 32, paddingHorizontal: 14 }}>
              <View style={fill}><Small>队伍 / 学校</Small></View>
              <View style={{ ...fill, flex: 1.3 }}><Small>考点 / 座位</Small></View>
              <View style={{ ...fill, flex: 1.3 }}><Small>待核对项目</Small></View>
              <View style={{ width: 92 }}><Small>状态</Small></View>
            </View>
            <Each of={visible()} key={entry => entry.team.uid}>
              {(entry) => (
                <View role="button" testID={'center-team-' + entry().team.uid}
                  accessibilityLabel={'查看' + entry().team.name + '，' + stateNames[entry().team.state]}
                  class={'border-t border-border ' + hover} style={{ ...row, paddingHorizontal: 14, minHeight: 61 }}
                  onPress={() => selected.set(entry().team.uid)}>
                  <View style={{ ...fill, gap: 4 }}>
                    <Text class="text-foreground" style={{ ...body, ...cut }}>{entry().team.name}</Text>
                    <Small>{entry().team.school || 'UID ' + entry().team.uid}</Small>
                  </View>
                  <View style={{ ...fill, flex: 1.3, gap: 4 }}>
                    <Text class="text-foreground" style={{ ...body, ...cut }}>{venue(entry().team) || '—'}</Text>
                    <Small>{modeNames[entry().team.mode]}</Small>
                  </View>
                  <View style={{ ...fill, flex: 1.3, gap: 4 }}>
                    <Text class="text-foreground" style={{ ...body, ...cut }}>
                      {entry().issues.map(item => topicNames[item.topic]).join('、') || '—'}
                    </Text>
                    <Small>{detail(entry())}</Small>
                  </View>
                  <View style={{ ...row, width: 92, justifyContent: 'space-between' }}>
                    <Status value={entry().team.state} />
                    <Icon icon={ChevronRight} size={15} class="text-muted-foreground" />
                  </View>
                </View>
              )}
            </Each>
          </Panel>
        </If>
        <If when={results().length > pageSize}>
          <Pager at={at()} next={at() * pageSize < results().length} set={page.set} />
        </If>
      </If>
    </SettingsBody>
  )
}
