import { EnableService } from './service-access'
import { computed, signal, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { Switch } from './preferences'
import { Field, Line, Note, Pick, type Props } from './parts'
import { ScenarioSettings, type ScenarioOptions } from './contest-scenarios'
import {
  Actions,
  Choice,
  draft,
  Entry,
  Flag,
  numberField,
  SettingsBody,
  Tabs,
  type Draft,
} from './settings-form'
import { localTime, parseSchedule } from './management'
import { payload, rows, type RecordData } from './workspace'

const categories = {
  features: '比赛场景与功能',
  schedule: '赛程与题单',
  participation: '参赛方式',
  board: '赛制与榜单',
  awards: '奖项',
  print: '打印',
  balloons: '气球',
}
const medals: Record<string, string> = { gold: '金牌', silver: '银牌', bronze: '铜牌' }
const basis = { team: '队伍', school: '学校' }

export function toggleFeature(current: RecordData, dependencies: RecordData, key: string, on: boolean) {
  const next = { ...current, [key]: on }
  if (on && dependencies[key]) next[dependencies[key]] = true
  if (!on) for (const child of Object.keys(dependencies)) if (dependencies[child] === key) next[child] = false
  return next
}

const sections = [
  { title: '成绩与展示', keys: ['board', 'resolver', 'screens', 'overview', 'results', 'archive'] },
  { title: '采集与直播', keys: ['capture', 'recording', 'reactions', 'live'] },
  { title: '现场与选手', keys: ['print', 'balloons', 'presence', 'submit'] },
  { title: '裁判与赛务', keys: ['monitor', 'jury', 'desk', 'perspective'] },
]
const known = new Set(sections.flatMap((s) => s.keys))
function Features(p: Props & { f: Draft; emergency: () => void }) {
  const f = p.f,
    d = f.d,
    services = () => d.data().services
  const scenarios = () => services().scenarios as ScenarioOptions | undefined
  const name = signal(''),
    preset = signal(''),
    managing = signal(false),
    advanced = signal(false)
  const groups = computed(() => {
    const names = services().names || {}
    const extra = Object.keys(names).filter((k) => !known.has(k))
    return [...sections, { title: '其他功能', keys: extra }]
      .map((g) => ({ title: g.title, keys: g.keys.filter((k) => names[k] &&
        (!d.points() || !['resolver', 'screens', 'balloons', 'live', 'archive', 'jury', 'reactions'].includes(k))) }))
      .filter((g) => g.keys.length)
  })
  const own = () => rows(services().presets)
  const current = () => own().find((x) => x.id === preset())
  const select = (v: RecordData) => {
    preset.set(v.id)
    name.set(v.revision ? v.name : '')
    f.change({ kind: v.kind, features: { ...v.features } })
  }
  const update = (action: string) => {
    const item = current()
    const input = {
      action,
      name: name().trim(),
      id: item?.id,
      revision: item?.revision,
      kind: f.value().kind,
      features: f.value().features,
    }
    const run = async () => {
      if (await d.act('control', payload('feature_preset', input), '已更新域内预设')) {
        name.set('')
        preset.set('')
        managing.set(false)
      }
    }
    if (action === 'create') void run()
    else
      d.question(
        (action === 'delete' ? '删除' : '覆盖') + '域内预设「' + item?.name + '」',
        '此预设在域内共享，已使用它的比赛保持原设置。',
        () => void run(),
      )
  }
  return (
    <View style={{ gap: 12 }}>
      <If when={d.allowed('sites') && (d.siteAccess().length > 0 || services().current?.kind === 'mixed')}>
        <Panel>
          <Line title="按分区参赛" hint={d.siteAccess().length ? '设置考点、参赛方式和报名资格，安排各分区的队伍。'
            : '请先核对线上和线下分区，保存后再开放报名。'}>
            <Btn id="sites-from-features" primary label="考点与分区" press={() => p.s.go('sites')} />
          </Line>
        </Panel>
      </If>
      <If when={!!scenarios()}>
        <ScenarioSettings d={d} options={scenarios()!} unsaved={!!f.base()} emergency={p.emergency} />
        <View style={{ ...row, flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <H2>自定义功能</H2>
          <Btn ghost id="advanced-presets" label={advanced() ? '收起自定义预设' : '类型与域内预设'} press={() => advanced.set(!advanced())} />
        </View>
      </If>
      <If when={!scenarios() || advanced()}>
        <Panel>
        <Choice
          f={f}
          path="kind"
          title="比赛类型"
          hint="单独改变类型保留下方的功能选择。"
          options={services().kinds}
        />
        <View style={{ padding: 13, gap: 10 }}>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <H2>套用预设</H2>
            <If when={!scenarios()}>
              <Each of={rows(services().builtins)} key={(x) => x.id}>
                {(x) => <Btn id={'builtin-' + x().id} label={x().name} press={() => select(x())} />}
              </Each>
            </If>
            <If when={services().canManage}>
              <Btn
                ghost
                id="edit-presets"
                label={managing() ? '收起管理' : '管理预设'}
                press={() => managing.set(!managing())}
              />
            </If>
          </View>
          <If when={!!own().length}>
            <Pick
              id="shared-presets"
              title="域内共享"
              items={own()}
              value={preset()}
              set={(id) => {
                const item = own().find((x) => x.id === id)
                if (item) select(item)
              }}
            />
          </If>
          <If when={managing() && services().canManage}>
            <Field id="preset-name" value={name()} hint="预设名称，最多 48 字" set={(v) => name.set(v)} />
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <Btn
                id="preset-create"
                label="另存为新预设"
                disabled={!name().trim() || name().trim().length > 48 || d.busy()}
                press={() => update('create')}
              />
              <If when={!!current()}>
                <Btn
                  id="preset-update"
                  label="更新所选预设"
                  disabled={!name().trim() || d.busy()}
                  press={() => update('update')}
                />
                <Btn
                  danger
                  id="preset-delete"
                  label="删除预设"
                  disabled={d.busy()}
                  press={() => update('delete')}
                />
              </If>
            </View>
            <Small>只保存类型和功能开关。应用到本场请点「保存设置」。</Small>
          </If>
        </View>
        </Panel>
      </If>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Small>打印接单和气球配送在对应设置中单独开启。录像与公开直播需单独授权。</Small>
      </View>
      <View style={{ gap: 12 }}>
        <Each of={groups()} key={(g) => g.title}>
          {(g) => (
            <View style={{ gap: 8 }}>
              <View style={{ ...row, flexWrap: 'wrap' }}>
                <View style={fill}>
                  <H2>{g().title}</H2>
                </View>
                <If when={g().keys.includes('capture') && d.feature('capture')}>
                  <Btn ghost label="采集与录像" press={() => p.s.go('recording')} />
                </If>
                <If when={g().keys.includes('reactions') && d.feature('reactions')}>
                  <Btn ghost label="Reaction 公开设置" press={() => p.s.go('publication')} />
                </If>
              </View>
              <Panel>
                <Each
                  of={Array.from({ length: Math.ceil(g().keys.length / 2) }, (_, i) =>
                    g().keys.slice(i * 2, i * 2 + 2),
                  )}
                  key={(pair) => pair[0]}
                >
                  {(pair) => (
                    <View style={{ ...row, gap: 0, alignItems: 'stretch' }}>
                      <Each of={pair()} key={(k) => k}>
                        {(k, i) => (
                          <View style={fill} class={i() ? 'border-l border-border' : ''}>
                            <Flag
                              stretch
                              f={f}
                              path={'features.' + k()}
                              title={services().names[k()]}
                              hint={
                                services().prerequisites?.[k()]
                                  ? '依赖' + services().names[services().prerequisites[k()]]
                                  : ''
                              }
                              change={(on) =>
                                f.change({
                                  features: toggleFeature(
                                    f.value().features,
                                    services().prerequisites || {},
                                    k(),
                                    on,
                                  ),
                                })
                              }
                            />
                          </View>
                        )}
                      </Each>
                      <If when={pair().length === 1}>
                        <View style={fill} />
                      </If>
                    </View>
                  )}
                </Each>
              </Panel>
            </View>
          )}
        </Each>
      </View>
    </View>
  )
}

function Board(p: { f: Draft }) {
  const f = p.f,
    d = f.d
  function apply(x: RecordData) {
    const summary = rows(x.changes)
      .map((c) => c.label + '  ' + c.before + ' → ' + c.after)
      .join('\n')
    const request = payload('preset', { id: x.id, _versions: d.data().versions })
    d.question(
      '套用「' + x.name + '」赛制',
      summary || '同时更新本场的榜单规则与气球设置。',
      () => void d.act('control', request, '已套用赛制'),
    )
  }
  return (
    <View style={{ gap: 12 }}>
      <Panel>
        <View style={{ padding: 12, ...row, flexWrap: 'wrap' }}>
          <H2>套用赛制</H2>
          <Each of={rows(d.data().presets)} key={(x) => x.id}>
            {(x) => (
              <Btn
                id={'rules-' + x().id}
                label={x().name}
                primary={d.data().preset === x().id}
                disabled={!!f.base() || d.busy() || !rows(x().changes).length}
                press={() => apply(x())}
              />
            )}
          </Each>
        </View>
        <Choice
          f={f}
          path="tieBreak"
          title="同分规则"
          hint="Hydro 按秒，ICPC 比最后通过时间，CCPC 同分并列。"
          options={{ hydro: 'Hydro', icpc: 'ICPC', ccpc: 'CCPC' }}
        />
        <Flag f={f} path="ccpcBoard.enabled" title="封榜前隐藏题号" />
        <If when={f.get('ccpcBoard.enabled')}>
          <Choice
            f={f}
            path="ccpcBoard.revealBasis"
            title="公布题号的条件"
            hint="按每题通过的队伍数判断，达到门槛后公开题号。"
            options={{ count: '队伍数', percent: '参赛队比例', min: '两者取小' }}
          />
          <Entry
            f={f}
            path="ccpcBoard.reveal"
            title={f.get('ccpcBoard.revealBasis') === 'percent' ? '通过比例（%）' : '通过队伍数'}
          />
          <If when={f.get('ccpcBoard.revealBasis') === 'min'}>
            <Entry f={f} path="ccpcBoard.revealPercent" title="通过比例（%）" />
          </If>
        </If>
        <Flag f={f} path="ignoreAfterAccept" title="过题后忽略再次提交" />
        <Entry
          f={f}
          path="autoUnfreezeMinutes"
          title="结束后自动解封（分钟）"
          hint="填 0 从比赛结束时开始检查。"
          placeholder="留空关闭"
        />
        <Choice
          f={f}
          path="unfreezePolicy"
          title="解封条件"
          options={{ scheduled: '到时解封', judged: '评测完成', reviewed: '复核完成' }}
        />
      </Panel>
      <H2>观众与数据</H2>
      <Panel>
        <Flag f={f} path="publicAccess" title="开放观众榜单" hint="允许未登录的观众访问，仍遵守封榜规则。" />
        <Flag f={f} path="showIdentity" title="公开队伍名称和学校" />
        <Flag f={f} path="ccsApi" title="开放 CCS API" hint="按权限读取比赛数据，下载 CDP 无需开启。" />
      </Panel>
    </View>
  )
}

function Trophies(p: { f: Draft }) {
  const f = p.f
  const names = (): string[] => f.get('podiumNames') || []
  const counts = (): (number | string)[] => f.get('podiumCounts') || []
  const indexes = computed(() => names().map((_, i) => i))
  function set(i: number, key: 'podiumNames' | 'podiumCounts', text: string) {
    const next = (key === 'podiumNames' ? names() : counts()).slice()
    next[i] = text
    f.change({ [key]: next })
  }
  function remove(i: number) {
    f.change({
      podiumNames: names().filter((_, n) => n !== i),
      podiumCounts: counts().filter((_, n) => n !== i),
    })
  }
  return (
    <View style={{ gap: 8, padding: 13 }}>
      <View style={row}>
        <View style={fill}>
          <H2>奖杯档次</H2>
          <Small>按顺序填写名称与每档名额，最多 10 档。</Small>
        </View>
        <Btn
          id="add-tier"
          label="添加一档"
          disabled={names().length >= 10}
          press={() =>
            f.change({
              podiumNames: [...names(), '第' + (names().length + 1) + '名'],
              podiumCounts: [...counts(), 1],
            })
          }
        />
      </View>
      <Each of={indexes()} key={(n) => n}>
        {(i) => (
          <View style={row}>
            <Small>{'第 ' + (i() + 1) + ' 档'}</Small>
            <View style={fill}>
              <Field
                id={'tier-name-' + i()}
                value={names()[i()] || ''}
                hint="奖杯名称"
                set={(v) => set(i(), 'podiumNames', v)}
              />
            </View>
            <Field
              id={'tier-count-' + i()}
              width={90}
              value={String(counts()[i()] ?? 1)}
              hint="名额"
              set={(v) => set(i(), 'podiumCounts', v)}
            />
            <Btn
              id={'delete-tier-' + i()}
              label="移除"
              disabled={names().length <= 1}
              press={() => remove(i())}
            />
          </View>
        )}
      </Each>
    </View>
  )
}
export function validateAwards(patch: RecordData, v: RecordData) {
  if (patch.honors) {
    const { highest, high, standard } = v.honors
    patch.honors = {
      enabled: v.honors.enabled,
      highest: numberField(highest, 'Highest Honors', 1, 100000, true),
      high: numberField(high, 'High Honors', 1, 100000, true),
      standard: numberField(standard, 'Honors', 1, 100000, true),
    }
    if (patch.honors.highest > patch.honors.high || patch.honors.high > patch.honors.standard)
      throw Error('请按从小到大的顺序填写荣誉名次。')
  }
  if (patch.medals)
    patch.medals = Object.fromEntries(
      Object.keys(medals).map((k) => [k, numberField(v.medals[k], medals[k], 0, 100000, true)]),
    )
  if (patch.podiumNames || patch.podiumCounts) {
    patch.podiumNames = v.podiumNames.map((name: string, i: number) => {
      if (!name.trim() || name.trim().length > 40)
        throw Error('第 ' + (i + 1) + ' 档奖杯名称应为 1 到 40 个字')
      return name.trim()
    })
    patch.podiumCounts = v.podiumCounts.map((count: number | string, i: number) =>
      numberField(count, '第 ' + (i + 1) + ' 档名额', 0, 100000, true),
    )
  }
}

export function Awards(p: { f: Draft; division?: string }) {
  const f = p.f
  const ratio = () => f.get('medalBasis') === 'ratio'
  const unit = (k: string) =>
    ratio()
      ? f.get('medalFixed.' + k)
        ? '队'
        : '%'
      : f.get('medalBasis') === 'multiple'
        ? k === 'gold'
          ? '%'
          : '倍'
        : '队'
  return (
    <View style={{ gap: 12 }}>
      <Note text={p.division ? "仅设置「" + p.division + "」的奖项，不继承主榜名额。" : "这里修改主榜奖项。手动分榜保留各自的奖项规则。"} />
      <Panel>
        <Choice f={f} path="medalRanking" title="奖牌排名" options={basis} />
        <Choice
          f={f}
          path="medalBasis"
          title="名额计算"
          options={{ count: '固定名额', ratio: '百分比', multiple: '金牌倍数' }}
        />
        <If when={f.get('medalBasis') !== 'count'}>
          <Choice
            f={f}
            path="medalBase"
            title="计算范围"
            options={{ solved: '通过题目', submitted: '有提交', registered: '全部' }}
          />
          <Choice
            f={f}
            path="medalRounding"
            title="向上取整"
            options={{ tier: '各档独立', cumulative: '按累计' }}
          />
        </If>
        <Each of={Object.keys(medals)}>
          {(k) => (
            <Line title={medals[k()] + '（' + unit(k()) + '）'}>
              <If when={ratio()}>
                <Btn
                  ghost
                  label={f.get('medalFixed.' + k()) ? '改用百分比' : '改用固定名额'}
                  press={() => f.set('medalFixed.' + k(), !f.get('medalFixed.' + k()))}
                />
              </If>
              <Field
                id={'medal-' + k()}
                width={108}
                hint={medals[k()]}
                value={String(f.get('medals.' + k()) ?? '')}
                set={(v) => f.set('medals.' + k(), v)}
              />
            </Line>
          )}
        </Each>
        <Each of={Object.keys(medals)}>
          {k => <Entry f={f} title={medals[k()] + '名称'} path={k() + 'Citation'} width={210} />}
        </Each>
        <Flag f={f} path="medalSameScore" title="并列同奖" />
        <Flag f={f} path="unofficialMedals" title="打星队伍参与奖牌" />
      </Panel>
      <Panel>
        <Flag f={f} path="firstSolve" title="一血奖" />
        <Flag f={f} path="unofficialFirstSolve" title="打星队伍参与一血奖" />
        <Flag f={f} path="podiumEnabled" title="冠亚季军奖杯" />
        <If when={f.get('podiumEnabled')}>
          <Choice f={f} path="podiumBasis" title="奖杯排名" options={basis} />
          <Choice
            f={f}
            path="podiumTie"
            title="同分处理"
            options={{ shared: '并列同奖', lastAccept: '最后通过较早优先' }}
          />
          <Trophies f={f} />
        </If>
      </Panel>
      <Panel>
        <Flag
          f={f}
          path="honors.enabled"
          title="ICPC 总决赛荣誉等级"
          hint="按名次划分三个等级，依次填写各档的最后一名。"
        />
        <If when={f.get('honors.enabled')}>
          <Entry f={f} path="honors.highest" title="Highest Honors" />
          <Entry f={f} path="honors.high" title="High Honors" />
          <Entry f={f} path="honors.standard" title="Honors" />
        </If>
      </Panel>
    </View>
  )
}

function EntryEmergency(p: { f: Draft }) {
  const d = p.f.d
  const entry = () => d.data().participation
  const mode = () => entry()?.mode === 'cc' ? 'web' : 'cc'
  const target = () => mode() === 'cc' ? 'HCB CC' : '浏览器'
  const preview = signal<RecordData | null>(null), reason = signal('')
  const rear = signal(false)
  const options = () => mode() === 'cc' ? { rear: rear() } : {}
  const extra = () => rear() ? '本次允许独立后置机位。' : '本次关闭独立后置机位。'
  const current = () => preview()?.revision === entry()?.revision && preview()?.mode === mode()
    && Object.entries(options()).every(([key, value]) => !!preview()?.[key] === value)
  const bound = () => '报名 ' + preview()?.attend + ' 队，已绑定 ' + preview()?.machines + ' 台，Agent 授权 ' +
    preview()?.agents + ' 个，CC 共享机位 ' + preview()?.cameras + ' 个。'
  const risks = () => '待核对回执 ' + preview()?.pending + ' 份，待上传画面 ' + preview()?.backlog +
    ' 个机位。切换可能中断上传。请先保存代码、核对回执，未确认的提交请勿重复发送。'
  const inspect = () => {
    preview.set(null)
    void d.perform(async () => {
      const info = await d.post('control', payload('emergency', { mode: mode(), revision: entry()?.revision, ...options(), preview: true }))
      if (!info.version || info.mode !== mode()) throw Error('请刷新后重新预览')
      preview.set(info)
    }, '', false)
  }
  const confirm = () => {
    const info = preview()
    if (!info || !current() || !reason().trim()) return
    const request = payload('emergency', { mode: info.mode, ...options(), revision: info.revision, expires: info.expires,
      version: info.version, confirm: true, _reason: reason().trim() })
    const name = target()
    d.question('确认全场改用' + name, bound() + risks() + extra() + '确认已通知全场保存代码，安排重新入场与监考。原因是' + reason().trim() + '。', () => {
      preview.set(null)
      void d.perform(async () => {
        const result = await d.post('control', request)
        if (!result.ok || result.warning) throw Error(result.warning || '请刷新核对当前入口')
        reason.set('')
        rear.set(false)
      }, '已切换到' + name + '，请核对首队重新入场、交题和共享。')
    })
  }
  return (
    <View style={{ gap: 10 }}>
      <Panel>
        <If when={mode() === 'cc'}>
          <Line title="本次允许后置机位" hint="本场还需开启画面采集，后置仅供实时监考">
            <Switch id="entry-rear" name="后置机位" value={rear()} press={() => rear.set(!rear())} />
          </Line>
        </If>
        <Line title={'全场无法入场时可改用' + target()} hint="单队故障请先换机。预览不会改变本场设置。">
          <Btn id="entry-preview" label={current() ? '重新预览' : '预览全场切换'} press={inspect} disabled={d.busy()} />
        </Line>
      </Panel>
      <If when={current()}>
        <Note text={bound() + risks()} warn={!!preview()?.pending || !!preview()?.backlog} />
        <Panel>
          <Line title="保留队伍、座位、已有提交和成绩，计时继续。旧授权失效，切回也须重新入场。"
            hint={mode() === 'cc' ? '需安装 CC，重新登录并确认共享。' + extra()
              : '请退出 CC 并打开比赛网页。CC 监考中断，使用 Agent 的队伍需重新登录。'} />
          <Line title="切换原因" hint="写入操作记录">
            <Field id="entry-reason" hint="例如 机房网络故障" width={200} value={reason()} set={v => reason.set(v)} />
            <Btn id="entry-confirm" label={'切换到' + target()} disabled={d.busy() || !reason().trim()} press={confirm} />
          </Line>
        </Panel>
      </If>
    </View>
  )
}

function ClockAdjustment(p: { f: Draft; kind: 'delay' | 'extend' | 'freeze' }) {
  const f = p.f, d = f.d
  const schedule = () => d.data().schedule
  const delay = p.kind === 'delay', freeze = p.kind === 'freeze'
  const title = delay ? '整体顺延' : freeze ? '调整封榜' : '延长比赛'
  const minutes = signal(freeze ? '30' : '10'), reason = signal(''), notify = signal(false), warning = signal('')
  const offset = () => Number(minutes()) * 60000
  const start = () => Date.parse(schedule()?.beginAt)
  const end = () => Date.parse(schedule()?.endAt)
  const lock = () => Date.parse(schedule()?.lockAt)
  const next = () => freeze ? (offset() ? end() - offset() : 0) : delay ? lock() + offset() : lock()
  const valid = () => (freeze ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/).test(minutes()) &&
    Number.isFinite(+new Date(end() + offset())) && (!freeze || !next() || next() > start())
  const exposing = () => freeze && schedule()?.frozen && (!next() || next() > lock())
  const effect = () => {
    if (!valid()) return freeze ? '请填写少于全场时长的分钟数，取消封榜填 0。' : '请用正整数填写分钟数。'
    const when = next() ? '封榜 ' + localTime(new Date(next())) : '不封榜'
    const change = freeze ? '最后几分钟封榜，取消填 0。调整后' + when
      : delay ? '开赛 ' + localTime(new Date(start() + offset())) + '，结束 ' + localTime(new Date(end() + offset())) + '，' + when
      : '截止时间延至 ' + localTime(new Date(end() + offset())) + '，封榜时刻不变，按结束时间解封的计划顺延'
    return '影响 ' + (schedule()?.entrants ?? schedule()?.extension?.entrants ?? 0) + ' 队。' + change + '。' +
      (exposing() ? '部分已封榜的成绩将立即公开。' : freeze && next() && next() < Date.now() ? '立即封榜，已经公开的成绩无法收回。' : '')
  }
  const confirm = () => {
    if (!valid() || !reason().trim() || f.base()) return
    const announce = notify() && !!schedule()?.canAnnounce
    const request = payload('schedule', { version: schedule().version, [p.kind + 'Minutes']: Number(minutes()),
      announce, confirmExposure: !!exposing(), _reason: reason().trim() })
    d.question('确认' + title, effect() + '内部原因是' + reason().trim() + '。' +
      (announce ? '将公告新时间。' : '需另行通知全场。'), () => {
      void d.perform(async () => {
        const result = await d.post('control', request)
        warning.set(result.warning || '')
        reason.set('')
        notify.set(false)
      }, '赛程已调整。请核对倒计时，人工通知离线机位。')
    })
  }
  return (
    <Panel>
      <Line title={title} hint={effect()} warn={!!exposing()}>
        <Field id={p.kind + '-minutes'} hint="分钟数" width={90} value={minutes()} set={v => minutes.set(v)} />
      </Line>
      <If when={!!schedule()?.canAnnounce}>
        <Line title="同步全场公告" hint="只发布开赛、结束与封榜安排，内部原因不公开">
          <Switch id={p.kind + '-notify'} name="同步全场公告" value={notify()} press={() => notify.set(!notify())} />
        </Line>
      </If>
      <Line title="调整原因" hint={f.base() ? '先处理未保存的设置' : '写入操作记录'}>
        <Field id={p.kind + '-reason'} hint="填写原因" width={185} value={reason()} set={v => reason.set(v)} />
        <Btn id={p.kind + '-contest'} label={title} primary disabled={d.busy() || !!f.base() || !valid() || !reason().trim()} press={confirm} />
      </Line>
      <If when={!!warning()}><Note text={warning()} warn /></If>
    </Panel>
  )
}

function Schedule(p: { f: Draft }) {
  const f = p.f
  const value = () => f.d.data().schedule
  const locked = () => !value() || !!value()?.locked
  const scope = () => value()?.staged ? '副本尚未开放' : value()?.restricted ? '沿用 Hydro 用户组限制' : '没有用户组限制'
  return (
    <View style={{ gap: 12 }}>
      <If when={!value()}>
        <Note warn text="请先升级 Hydro 插件，再读取赛程与题单。" />
      </If>
      <If when={!!value() && locked()}>
        <If when={!!value()?.extension && !value()?.extension.blocked}><ClockAdjustment f={f} kind="extend" /></If>
        <If when={!!value()?.delay}><ClockAdjustment f={f} kind="delay" /></If>
        <If when={!!value()?.freeze}><ClockAdjustment f={f} kind="freeze" /></If>
        <Note text={value()?.extension?.blocked || value()?.locked} />
        <Panel>
          <Line title={f.get('title')} hint={scope()} />
          <Line title="本机时间" hint={f.get('beginAt') + ' 至 ' + f.get('endAt')} />
          <If when={!!f.get('lockAt')}><Line title="封榜" hint={f.get('lockAt')} /></If>
          <Line title="题目数字编号" hint={f.get('pids') || '尚未添加题目'} />
        </Panel>
      </If>
      <If when={!locked()}>
        <Note text="按本机时区填写日期和时间，例如 2027-04-18 09:30。报名和开赛前可在此修改。" />
        <Panel>
          <Entry f={f} path="title" title="比赛标题" width={330} />
          <Entry f={f} path="beginAt" title="开始时间" width={196} />
          <Entry f={f} path="endAt" title="结束时间" width={196} />
          <If when={!value()?.duration}>
            <Entry f={f} path="lockAt" title="封榜时间" placeholder="留空不封榜" width={196} />
          </If>
          <Entry f={f} path="pids" title="题目数字编号" hint="按题单顺序填写同域题目，用逗号或空格分隔。" width={260} placeholder="例如 101, 98, 125" />
        </Panel>
        <Panel>
          <If when={!!value()?.staged}>
            <Flag f={f} path="open" title="开放此副本" hint="勾选并保存后解除用户组限制。只对指定组开放请在 Hydro 设置。" />
          </If>
          <If when={!value()?.staged}>
            <Line title="参赛范围" hint={scope() + ' · 更改用户组请在 Hydro 设置。'} />
          </If>
        </Panel>
      </If>
    </View>
  )
}

export function ContestSetup(p: Props) {
  const s = p.s,
    d = s.d,
    data = d.data,
    tab = signal(d.points() && ['awards', 'balloons'].includes(s.startTab()) ? 'features' : s.startTab() || 'features')
  const availableTabs = () => d.points()
    ? Object.fromEntries(Object.entries(categories).filter(([name]) => !['awards', 'balloons'].includes(name)))
    : categories
  const grouped = () => !!d.siteAccess().length || data().services?.current?.kind === 'mixed'
  const section = () => (tab() === 'awards' ? 'board' : tab())
  const source = () => {
    const v = data()
    if (section() === 'features') return v.services?.current || {}
    if (section() === 'schedule' && v.schedule) {
      const { title, beginAt, endAt, lockAt, pids } = v.schedule
      return { title, beginAt:localTime(new Date(beginAt)), endAt:localTime(new Date(endAt)),
        lockAt:lockAt ? localTime(new Date(lockAt)) : '', pids:pids.join(', '), open:false }
    }
    if (section() === 'print') return { allowPrint: v.contest?.allowPrint }
    return v[section()] || {}
  }
  const f = draft(d, source, () => {
    const v = data()
    if (section() === 'features')
      return {
        revision: v.services?.current?.revision,
        print: v.versions?.print,
        balloons: v.versions?.balloons,
      }
    if (section() === 'schedule') return { version:v.schedule?.version, locked:v.schedule?.locked }
    if (section() === 'participation')
      return { revision: v.participation?.revision, locked: v.participation?.locked }
    return { [section()]: v.versions?.[section()] }
  })
  const blocked = () => ['print', 'balloons'].includes(section()) && !d.feature(section())
  const locked = () =>
    section() === 'participation' && (data().participation?.locked || !data().participation)
  function save() {
    const op = section(),
      patch = f.delta(),
      v = f.value()
    let detail = ''
    try {
      if (op === 'features') {
        Object.assign(patch, { kind: v.kind, features: v.features, revision: v.revision })
        const services = data().services
        const diff = Object.keys(v.features).filter((k) => v.features[k] !== services.current.features[k])
        detail = diff.map((k) => (v.features[k] ? '开启' : '关闭') + services.names[k]).join('，')
        const paused = diff.filter((k) => v.features[k] && (k === 'print' || k === 'balloons'))
        if (paused.length)
          detail += '。' + paused.map((k) => services.names[k]).join('、') + '开启后暂不接单，可在对应设置中开启接单。'
      }
      if (op === 'schedule') {
        const now = data().schedule
        const time = (key: string) => key in patch ? parseSchedule(v[key]) : now[key]
        const pids = String(v.pids).trim() ? String(v.pids).trim().split(/[，,\s]+/) : []
        if (pids.some(pid => !/^[1-9]\d*$/.test(pid)) || new Set(pids).size !== pids.length)
          throw Error('请按题号顺序填写不重复的数字编号，使用逗号或空格分隔。')
        if (v.open && !pids.length) throw Error('请先添加比赛题目再开放。')
        Object.assign(patch,{version:f.versions().version,title:v.title.trim(),beginAt:time('beginAt'),endAt:time('endAt'),
          lockAt:v.lockAt.trim() ? time('lockAt') : null,pids:pids.map(Number),open:v.open})
        if (v.open) detail = '即将解除副本的用户组限制。请确认题单、时间和报名范围均已核对。'
      }
      if (op === 'participation') {
        Object.assign(patch, {
          mode: v.mode,
          revision: v.revision,
          rear: !!v.rear,
          contact: v.contact,
          retention: v.retention,
          warmup: String(v.warmup ?? '').trim()
            ? numberField(v.warmup, '自测题号', 1, 2147483647, true)
            : null,
        })
        if (patch.mode !== data().participation.mode)
          detail = '本场将使用' + (v.mode === 'cc' ? ' HCB CC' : '网页') + ' 参赛，另一种入口将关闭。'
      }
      if (op === 'board') {
        if (patch.ccpcBoard) {
          const board = v.ccpcBoard
          const percent = board.revealBasis === 'percent'
          patch.ccpcBoard = {
            ...board,
            reveal: numberField(
              board.reveal,
              percent ? '通过比例' : '通过队伍数',
              1,
              percent ? 100 : 100000,
              true,
            ),
            revealPercent: numberField(board.revealPercent, '通过比例', 1, 100, true),
          }
        }
        validateAwards(patch, v)
        if ('autoUnfreezeMinutes' in patch)
          patch.autoUnfreezeMinutes = String(v.autoUnfreezeMinutes).trim()
            ? numberField(v.autoUnfreezeMinutes, '解封分钟数', 0, 5256000, true)
            : null
        if (patch.publicAccess || patch.showIdentity || patch.ccsApi || patch.autoUnfreezeMinutes != null)
          detail = '修改会影响观众可见的比赛信息或解封时间，请确认公开范围。'
      }
      if (op === 'balloons' && 'tickets' in patch) patch.tickets = { enabled: v.tickets }
      if (op === 'balloons' && 'encourageCount' in patch)
        patch.encourageCount = numberField(v.encourageCount, '鼓励气球数量', 1, 20, true)
      const body = payload(op, {
        ...patch,
        _versions: f.versions(),
        _reason: 'Desktop · ' + (categories as Record<string, string>)[tab()],
      })
      const run = () => void f.save('control', body, '比赛配置已更新')
      if (detail) d.question('保存本场设置', detail, run)
      else run()
    } catch (e) {
      d.error.set((e as Error).message)
    }
  }
  return (
    <View style={{ flex: 1, gap: 12 }}>
      <Actions
        form={f}
        title="比赛配置"
        hint={d.contest()?.title || ''}
        save={save}
        disabled={blocked() || !!locked() || (tab() === 'participation' && grouped()) ||
          (section() === 'schedule' && (!data().schedule || !!data().schedule.locked))}
      />
      <Tabs id="config" options={availableTabs()} active={tab()} select={(key) => f.leave(() => tab.set(key))} />
      <SettingsBody section={tab()}>
        <If when={blocked()}>
          <EnableService d={d} feature={section()} />
        </If>
        <If when={tab() === 'features'}>
          <Features f={f} s={s} emergency={() => f.leave(() => tab.set('participation'))} />
        </If>
        <If when={tab() === 'schedule'}>
          <Schedule f={f} />
        </If>
        <If when={section() === 'board' && !d.feature('board')}>
          <EnableService d={d} feature="board" />
        </If>
        <If when={tab() === 'board' && d.points()}>
          <Panel>
            <Line title={d.rule() === 'strictioi' ? '严格 IOI' : 'IOI'}
              hint={d.rule() === 'strictioi' ? '按每个子任务的历次最高分合并，全场沿用 Hydro 的排名和可见时间。'
                : '按每题历次提交的最高分计分，全场沿用 Hydro 的排名和可见时间。'}>
              <If when={d.allowed('ranking') && d.feature('board')}>
                <Btn id="config-points" label="查看得分榜" press={() => s.go('ranking')} />
              </If>
            </Line>
          </Panel>
        </If>
        <If when={tab() === 'board' && !d.points()}>
          <Board f={f} />
        </If>
        <If when={tab() === 'awards'}>
          <Awards f={f} />
        </If>
        <If when={tab() === 'participation' && grouped()}>
          <Panel>
            <Line title="按分区参赛" hint="线上统一使用 CC。线下可按机房选择 Web、Web + Agent 或 CC。">
              <Btn id="entry-sites" label="考点与分区" primary press={() => s.go('sites')} />
            </Line>
          </Panel>
        </If>
        <If when={locked() && !grouped()}>
          <Note
            text={
              data().participation
                ? '已有选手入场，参赛方式锁定为' +
                  (data().participation.mode === 'cc' ? ' HCB CC。' : '网页。')
                : '请升级 HCB Plugin 后设置参赛方式。'
            }
          />
        </If>
        <If when={locked() && !grouped() && !!data().participation?.canSwitch}>
          <EntryEmergency f={f} />
        </If>
        <If when={tab() === 'participation' && !grouped() && !locked()}>
          <Panel>
            <Choice
              f={f}
              path="mode"
              title="参赛入口"
              hint="所有队伍使用同一入口。选手正式入场后锁定。"
              options={{ web: '网页', cc: 'HCB CC' }}
            />
            <Line title="需要多考点或不同入口？" hint="可按分区设置线上、线下及参赛方式。">
              <Btn id="entry-sites" label="考点与分区" press={() => s.go('sites')} />
            </Line>
            <If when={f.get('mode') === 'cc'}>
              <Entry
                f={f}
                path="warmup"
                title="赛前自测题号"
                placeholder="可选"
                hint="请使用本场之外的公开编程题。"
              />
              <Flag f={f} path="rear" title="独立后置机位" hint="允许入场后用手机扫码。先开启画面采集，后置仅供实时监考。" />
              <Entry f={f} path="retention" title="录像保留期限" placeholder="例如赛后 30 天" width={260} />
              <Entry
                f={f}
                path="contact"
                title="选手求助方式"
                placeholder="例如联系所在机房裁判"
                width={260}
              />
            </If>
          </Panel>
        </If>
        <If when={tab() === 'participation' && !grouped() && f.get('mode') === 'web' && !d.feature('submit')}>
          <EnableService d={d} feature="submit" />
        </If>
        <If when={tab() === 'participation' && !grouped() && f.get('mode') === 'web' && d.profile().services?.current?.features?.submit === true}>
          <Note text="已允许使用 Agent 命令行交题，选手仍可直接在网页提交。" />
        </If>
        <If when={tab() === 'participation' && !grouped() && f.get('mode') === 'cc'}>
          <If when={!d.feature('capture') && !!f.get('rear')}>
            <EnableService d={d} feature="capture" />
          </If>
        </If>
        <If when={tab() === 'print' && !blocked()}>
          <Panel>
            <Flag
              f={f}
              path="allowPrint"
              title="允许选手打印"
              hint="关闭后停止接收新的选手申请，已创建的任务仍保留。"
            />
            <Line title="打印机与接单范围" hint="管理纸张用途、座位前缀、暂停和试打。">
              <Btn label="打印机管理" press={() => s.go('devices')} />
            </Line>
          </Panel>
        </If>
        <If when={tab() === 'balloons' && !blocked()}>
          <Panel>
            <Flag f={f} path="enabled" title="发放气球" />
            <Choice
              f={f}
              path="afterFreeze"
              title="封榜后的发放"
              options={{ stop: '封榜即停发（含积压）', hold: '暂缓封榜后通过的气球', continue: '继续发放', encourage: '鼓励发放' }}
            />
            <If when={f.get('afterFreeze') === 'encourage'}>
              <Entry f={f} path="encourageCount" title="每队鼓励气球数" hint="1 到 20 个" />
            </If>
            <Choice
              f={f}
              path="first.style"
              title="一血气球"
              options={{ problem: '题目颜色', uniform: '统一颜色', sequence: '按顺序编号' }}
            />
            <If when={f.get('first.style') === 'uniform'}>
              <Entry f={f} path="first.color.name" title="颜色名称" />
              <Entry f={f} path="first.color.hex" title="色值" placeholder="#d4af37" />
            </If>
            <If when={f.get('first.style') === 'sequence'}>
              <Choice
                f={f}
                path="first.labels"
                title="编号方式"
                options={{ number: '数字', letter: '字母' }}
              />
            </If>
            <Flag f={f} path="teamColors" title="每队独立配色" />
            <Flag f={f} path="tickets" title="打印气球小票" />
            <Line title="小票内容与分发" hint="设置打印内容和各座区的小票机。">
              <Btn label="气球小票" press={() => s.go('receipts')} />
            </Line>
          </Panel>
        </If>
      </SettingsBody>
    </View>
  )
}

export function Publication(p: Props) {
  const d = p.s.d,
    v = d.data
  const f = draft(
    d,
    () => v().config || {},
    () => v().versions || {},
  )
  const invalid = computed(() => !!v().ccpc && f.get('enabled') && f.get('timing') === 'live')
  function save() {
    const body = { action: 'public', settings: f.value(), versions: f.versions() }
    const run = () => void f.save('reactions/manage', body, 'Reaction 公开设置已更新')
    if (f.get('enabled'))
      d.question(
        '公开 Reaction 成片',
        '符合当前范围和版式的成片将按所选时间对外公开。' + (f.get('download') ? '观众还可以下载视频。' : ''),
        run,
      )
    else run()
  }
  return (
    <View style={{ flex: 1, gap: 12 }}>
      <Actions
        form={f}
        title="Reaction 公开设置"
        hint="只影响完成渲染的成片，原始录像仍按岗位授权。"
        save={save}
        disabled={invalid() || !v().versions}
      />
      <SettingsBody>
        <If when={!v().versions}>
          <Note warn text="请升级 HCB Plugin 后管理公开设置。" />
        </If>
        <If when={invalid()}>
          <Note warn text="CCPC 隐藏题号时无法赛中公开，请选择赛后或解封后。" />
        </If>
        <Panel>
          <Flag f={f} path="enabled" title="公开成片" />
          <Choice
            f={f}
            path="scope"
            title="公开范围"
            options={{ first: '一血', accepted: '通过', all: '全部' }}
          />
          <Choice
            f={f}
            path="timing"
            title="公开时间"
            options={{ unlock: '解封后', end: '赛后', live: '赛中' }}
          />
          <Choice
            f={f}
            path="screen"
            title="赛中含选手屏幕的成片"
            options={{ none: '不公开', capture: '跟随采集授权' }}
          />
          <Choice
            f={f}
            path="school"
            title="学校与标志"
            options={{ board: '跟随榜单', show: '显示', hide: '隐藏' }}
          />
          <Flag f={f} path="download" title="允许观众下载成片" />
        </Panel>
        <Pick
          id="reaction-layout"
          title="公开版式"
          items={rows(v().layouts)}
          value={f.get('layoutId')}
          set={(id) => f.set('layoutId', id)}
        />
        <Note text="封榜期间隐藏的提交，以及与学校、屏幕公开限制冲突的版式，均不会公开。" />
      </SettingsBody>
    </View>
  )
}
