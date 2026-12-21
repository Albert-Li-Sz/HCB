import { changeMembers } from './management'
import { computed, signal, View } from 'nsh'
import { Awards, validateAwards } from './contest-setup'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pick, Table, type Props } from './parts'
import { Choice, draft, Entry, Flag, numberField, SettingsBody, Tabs, type Draft } from './settings-form'
import { payload, rows, type RecordData } from './workspace'

const kinds: Record<string, string> = {
  rank: '榜单名次',
  lastAccept: '最后通过',
  lastSolver: '末位解题队',
  firstSolution: '首个通过',
  honorable: '荣誉提名',
  manual: '指定队伍',
}
const blank = { name: '', teamIds: [], identityOnly: false }
const special = {
  name: '',
  board: 'all',
  kind: 'rank',
  rank: 1,
  count: 1,
  teamIds: [],
  minTeams: 0,
  minSolved: 1,
  unofficial: false,
  ties: true,
  floor: 'none',
  excludeMedalists: false,
}
function countAwards(r: RecordData) {
  return !!(
    r?.firstSolve ||
    r?.podiumEnabled ||
    r?.honors?.enabled ||
    Object.values(r?.medals || {}).some((n) => Number(n) > 0)
  )
}
function Members(p: { f: Draft; limit?: string[]; manual?: boolean }) {
  const f = p.f
  const picked = computed(() => new Set<string>(f.get('teamIds') || []))
  const filter = signal(''),
    group = signal('')
  const teams = computed(() => {
    const ids = p.limit && new Set(p.limit)
    return rows(f.d.data().teams)
      .filter((t) => !ids || ids.has(t.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        username: t.username,
        organization: t.organization,
        unofficial: t.group?.includes('unofficial'),
        search: [t.id, t.name, t.username, t.organization].join(' ').toLowerCase(),
      }))
  })
  const matches = computed(() => {
    const q = filter().trim().toLowerCase()
    return teams().filter(
      (t) =>
        (!q || t.search.includes(q)) &&
        (!group() || (group() === 'in' ? picked().has(t.id) : t.unofficial === (group() === 'star'))),
    )
  })
  const select = (on: boolean, list = matches().map((t) => t.id)) => {
    const next = changeMembers([...picked()], list, on)
    if (p.manual && next.length > 100) {
      f.d.error.set('指定队伍特别奖最多可选 100 支队伍。')
      return
    }
    f.d.error.set('')
    f.change({ teamIds: next })
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <H2>{'已选 ' + picked().size + ' / ' + teams().length + ' 队'}</H2>
        <View style={fill} />
        <Tabs
          id="team-view"
          options={{ '': '全部', regular: '正式', star: '打星', in: '已选' }}
          active={group()}
          select={(v) => group.set(v)}
        />
      </View>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Field id="team-search" hint="搜索学校、队伍、用户名或 UID" value={filter()} set={(v) => filter.set(v)} />
        <Btn
          id="teams-add"
          label={'加入匹配的 ' + matches().length + ' 队'}
          disabled={!matches().length}
          press={() => select(true)}
        />
        <Btn
          id="teams-remove"
          label="移除匹配"
          disabled={!picked().size || !matches().length}
          press={() => select(false)}
        />
      </View>
      <Table items={matches()} empty="当前条件下没有参赛队伍" hideSearch>
        {(team) => (
          <Line
            title={team().name + (team().unofficial ? '　★' : '')}
            hint={[team().organization, team().username, 'UID ' + team().id].filter(Boolean).join('　')}
          >
            <Btn
              id={'choose-' + team().id}
              primary={picked().has(team().id)}
              label={picked().has(team().id) ? '已选 · 移除' : '加入'}
              press={() => select(!picked().has(team().id), [team().id])}
            />
          </Line>
        )}
      </Table>
    </View>
  )
}

function Special(p: { f: Draft; boards: RecordData[] }) {
  const f = p.f
  const kind = () => f.get('kind')
  const options = computed(() => [
    { id: 'all', name: '主榜' },
    ...p.boards.map((b) => ({ id: 'manual-' + b.id, name: b.name })),
  ])
  const selected = computed(() => p.boards.find((b) => 'manual-' + b.id === f.get('board')))
  return (
    <View style={{ gap: 12 }}>
      <Pick
        id="award-board"
        title="所属榜单"
        items={options()}
        value={f.get('board')}
        set={(id) => {
          if (id !== f.get('board')) f.change({ board: id, teamIds: [] })
        }}
      />
      <Panel>
        <Entry f={f} path="name" title="特别奖名称" width={260} />
        <Choice f={f} path="kind" title="产生方式" options={kinds} />
        <If when={kind() === 'rank'}>
          <Entry f={f} path="rank" title="获奖名次" />
        </If>
        <If when={kind() === 'lastAccept' || kind() === 'lastSolver'}>
          <Entry f={f} path="count" title="获奖队数（1 至 10）" />
        </If>
        <If when={kind() !== 'manual'}>
          <Entry f={f} path="minTeams" title="最少参赛队数" />
          <Entry f={f} path="minSolved" title="最少通过题数" />
          <Choice
            f={f}
            path="floor"
            title="最低成绩线"
            options={{ none: '不限', gold: '金牌', silver: '银牌', bronze: '铜牌' }}
          />
          <If when={kind() !== 'honorable'}>
            <Flag f={f} path="excludeMedalists" title="排除已获奖牌的队伍" />
          </If>
          <Flag f={f} path="unofficial" title="允许打星队伍参与" />
          <If when={kind() !== 'honorable'}>
            <Flag f={f} path="ties" title="并列同奖" />
          </If>
        </If>
      </Panel>
      <If when={kind() === 'manual'}>
        <Note text="选择本榜内的获奖队伍，切换榜单后需重新选择。最多 100 队。" />
        <Members f={f} limit={selected()?.teamIds} manual />
      </If>
    </View>
  )
}

export function Divisions(p: Props) {
  const d = p.s.d,
    data = d.data
  const tab = signal('boards'),
    mode = signal(''),
    key = signal('')
  const boards = computed(() => rows(data().manualBoards))
  const awards = computed(() => rows(data().specialAwards))
  const titles = computed(() => new Map(boards().map((b) => ['manual-' + b.id, b.name])))
  const selected = () => boards().find((b) => b.id === key())
  const current = () => (mode() === 'special' ? awards().find((a) => a.id === key()) : selected())
  const read = () =>
    mode() === 'awards'
      ? data().boardAwards?.['manual-' + key()] || {}
      : mode() === 'special'
        ? current() || special
        : selected() || blank
  const f = draft(d, read, () => ({ version: data().version }))
  const edit = (type = '', id = '') =>
    f.leave(() => {
      key.set(id)
      mode.set(type)
    })
  const scopes = computed(() => {
    const extras = new Set(awards().map((a) => a.board))
    return boards().map((b) => ({
      ...b,
      ready: extras.has('manual-' + b.id) || countAwards(data().boardAwards?.['manual-' + b.id]),
    }))
  })
  const stale = () => f.stale() || (!!key() && !current())
  const remove = (action: string, entry: RecordData) => {
    const version = data().version
    const hint =
      action === 'remove'
        ? '该分榜的独立奖项与特别奖将一起删除，参赛记录保留。'
        : action === 'reset'
          ? '清空本榜的奖牌、奖杯、一血和荣誉规则。单独创建的特别奖保留。'
          : '取消此奖项，不会影响队伍的成绩。'
    d.question(
      (action === 'reset' ? '重置奖项' : '删除') + '「' + entry.name + '」',
      hint,
      () => void d.act('control', payload('divisions', { action, id: entry.id, version }), '分榜设置已更新'),
    )
  }
  async function save() {
    if (d.busy() || stale()) return
    const v = f.value(),
      patch: RecordData = { version: f.versions().version, id: key() || undefined, action: mode() }
    try {
      if (mode() === 'awards') {
        patch.rules = f.delta()
        validateAwards(patch.rules, v)
      } else {
        if (!v.name?.trim()) throw Error('请填写名称')
        if (mode() === 'special') {
          const award = { ...v }
          for (const [k, name, min, max] of [
            ['rank', '获奖名次', 1, 1000],
            ['count', '获奖队数', 1, 10],
            ['minTeams', '最少参赛队数', 0, 100000],
            ['minSolved', '最少通过题数', 1, 1000],
          ] as const) {
            const used =
              k === 'rank'
                ? v.kind === 'rank'
                : k === 'count'
                  ? ['lastSolver', 'lastAccept'].includes(v.kind)
                  : v.kind !== 'manual'
            award[k] = used ? numberField(v[k], name, min, max, true) : special[k]
          }
          if (v.kind === 'manual' && !v.teamIds.length) throw Error('请选择获奖队伍')
          patch.award = award
        } else Object.assign(patch, { name: v.name.trim(), teamIds: v.teamIds, identityOnly: !!v.identityOnly })
      }
    } catch (error) {
      d.error.set((error as Error).message)
      return
    }
    if (await d.perform(() => d.post('control', payload('divisions', patch)), '分榜设置已保存', false)) {
      f.reset()
      key.set('')
      mode.set('')
      await d.refresh()
    }
  }
  return (
    <View style={fill}>
      <View style={{ gap: 10, paddingBottom: 12 }}>
        <Head
          title={
            mode()
              ? mode() === 'awards'
                ? '独立奖项'
                : mode() === 'special'
                  ? '特别奖'
                  : '分榜成员'
              : '分榜与奖项'
          }
          hint={
            mode()
              ? current()?.name || '尚未保存'
              : '手动划分参赛队伍。新分榜默认不发奖，主榜规则在比赛配置中设置。'
          }
        >
          <If when={!mode()}>
            <Btn label="主榜规则" id="main-board" press={() => p.s.go('configuration', 'all', 'awards')} />
            <Btn
              label={tab() === 'boards' ? '新建分榜' : '新建特别奖'}
              id="division-new"
              primary
              press={() => edit(tab() === 'boards' ? 'create' : 'special')}
            />
          </If>
          <If when={!!mode()}>
            <Btn label="返回列表" id="division-back" press={() => edit()} />
            <Btn
              label="保存"
              id="division-save"
              primary
              disabled={!f.base() || d.busy() || d.loading() || stale()}
              press={() => void save()}
            />
          </If>
        </Head>
        <If when={!mode()}>
          <Tabs
            id="division"
            options={{ boards: '手动分榜', special: '特别奖' }}
            active={tab()}
            select={(v) => tab.set(v)}
          />
        </If>
        <If when={!!mode() && stale()}>
          <Note warn text="其他管理员已修改分榜，请返回列表重新核对。当前输入不会覆盖新的设置。" />
        </If>
      </View>
      <SettingsBody section={mode() || tab()}>
        <If when={!mode() && tab() === 'boards'}>
          <Table items={scopes()} empty="还没有手动分榜，可按学校或参赛身份筛选并批量加入。">
            {(b) => (
              <Line
                title={b().name}
                hint={b().teamIds.length + ' 队' + (b().identityOnly ? ' · 隐藏身份时不可见' : '')}
              >
                <Chip ok={b().ready} amber={!b().ready} label={b().ready ? '已设奖' : '未设奖'} />
                <Btn id={'members-' + b().id} label="成员与名称" press={() => edit('edit', b().id)} />
                <Btn id={'awards-' + b().id} label="奖项" press={() => edit('awards', b().id)} />
                <If when={b().ready}>
                  <Btn label="重置" press={() => remove('reset', b())} />
                </If>
                <Btn danger id={'delete-' + b().id} label="删除" press={() => remove('remove', b())} />
              </Line>
            )}
          </Table>
        </If>
        <If when={!mode() && tab() === 'special'}>
          <Table items={awards()} empty="可为主榜或任一分榜设置特别奖。">
            {(a) => (
              <Line title={a().name} hint={(titles().get(a().board) || '主榜') + '　' + kinds[a().kind]}>
                <Btn id={'edit-prize-' + a().id} label="修改" press={() => edit('special', a().id)} />
                <Btn
                  danger
                  id={'delete-prize-' + a().id}
                  label="删除"
                  press={() => remove('removeSpecial', a())}
                />
              </Line>
            )}
          </Table>
        </If>
        <If when={mode() === 'awards'}>
          <Awards f={f} division={selected()?.name} />
        </If>
        <If when={mode() === 'create' || mode() === 'edit'}>
          <Panel>
            <Entry f={f} path="name" title="分榜名称" width={260} />
            <Flag f={f} path="identityOnly" title="匿名时隐藏本榜" hint="避免通过学校等分组推断队伍身份。" />
          </Panel>
          <Members f={f} />
        </If>
        <If when={mode() === 'special'}>
          <Special f={f} boards={boards()} />
        </If>
      </SettingsBody>
    </View>
  )
}
