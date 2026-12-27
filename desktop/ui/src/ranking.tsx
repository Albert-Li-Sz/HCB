import { EnableService } from './service-access'
import { computed, openUrl, signal, Text, View } from 'nsh'
import { Reconciliation } from './reconciliation'
import { guard, screenNumber } from './display'
import { displays } from 'nsh/desktop'
import { Btn, body, Chip, cut, fill, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pick, Stats, Table, type Props } from './parts'
import { clock, rows, type RecordData } from './workspace'

function PointsRanking(props: Props) {
  const s = props.s, d = s.d
  const v = d.data
  const strict = () => d.rule() === 'strictioi'
  const exporting = () => s.area() === 'exports'
  const labels = () => (v().points?.labels ?? []) as string[]
  const standings = computed(() => rows(v().points?.rows).map((team, index) => ({
    ...team, id: index, search: team.name,
    detail: (team.points as string[]).map((value, i) => (labels()[i] || i + 1) + ' ' + value).join('    '),
  })))
  function openBoard() {
    if (!d.base() || !d.owner()) return
    void openUrl(d.base() + '/contest/' + d.owner() + '/scoreboard')
      .catch(() => d.error.set('无法打开 Hydro 榜单，请检查系统默认浏览器。'))
  }
  return (
    <View style={{ gap: 12 }}>
      <Head title={exporting() ? '成绩导出' : '得分榜'} hint={strict()
        ? '严格 IOI · 合并各子任务历次最高分，排名以 Hydro 为准。'
        : 'IOI · 每题取历次提交的最高分，排名以 Hydro 为准。'} />
      <If when={v().locked || v().publicVisible === false}>
        <Note warn text="当前显示的是本账号可见的成绩。请先核对公开范围，再分享榜单或文件。" />
      </If>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Btn id="points-board" label="打开 Hydro 榜单" press={openBoard} />
        <If when={d.allowed('exports') && d.feature('results') && !!v().points}>
          <Btn id="points-csv" primary label="导出成绩 CSV" disabled={d.busy()}
            press={() => void d.exportFile('standings', 'all')} />
        </If>
        <Small>{standings().length + ' 条成绩'}</Small>
      </View>
      <If when={d.manager() && !d.feature('results')}><EnableService d={d} feature="results" /></If>
      <If when={!!d.file()}><Note text={'已保存到 ' + d.file()} /></If>
      <Table items={standings()} hint="搜索队伍或选手" empty="暂无可见成绩">
        {(team) => (
          <Line title={[team().rank, team().name].filter(Boolean).join('  ·  ')} hint={team().detail}>
            <H2>{team().score + ' 分'}</H2>
          </Line>
        )}
      </Table>
    </View>
  )
}

export function Ranking(props: Props) {
  const s = props.s
  if (s.d.points()) return <PointsRanking s={s} />
  const d = s.d,
    v = d.data,
    mode = signal('all')
  function change(id: string, src = false) {
    if (src) {
      d.source.set(id)
      d.board.set('all')
    } else d.board.set(id)
    void d.refresh()
  }
  function save(format: string, name: string) {
    if (format === 'standings' || format === 'awards') return void d.exportFile(format, mode())
    d.question(
      '导出' + name,
      (format === 'cdp' ? 'CDP 包可能含封榜后的真实判定。' : format === 'code' ? '包含选手源代码。' : '') +
        '文件将保存在用户下载目录的 HCB 文件夹。',
      () => void d.exportFile(format, mode()),
    )
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title={s.area() === 'ranking' ? '实时榜单' : '成绩导出'}
        hint={
          s.area() === 'exports'
            ? (v().isFinal ? '先核对成绩来源和分榜，再选择导出格式。' : '成绩尚未结算。先核对待评测和暂缓公布记录。')
            : d.source() === 'current'
            ? '管理员成绩可能包含封榜后判定。请用观众视角投屏。'
            : '正在查看已保存的成绩版本。'
        }
      >
        <Chip label={v().isFinal ? '已结算' : '暂定'} ok={!!v().isFinal} />
        <Btn
          disabled={!d.feature(s.area() === 'ranking' ? 'results' : 'board')}
          label={s.area() === 'ranking' ? '导出' : '查看榜单'}
          press={() => s.go(s.area() === 'ranking' ? 'exports' : 'ranking')}
        />
      </Head>
      <If when={d.manager() && s.area() === 'ranking' && !d.feature('results') && d.allowed('exports')}>
        <EnableService d={d} feature="results" />
      </If>
      <If when={d.manager() && s.area() === 'exports' && !d.feature('board') && d.allowed('ranking')}>
        <EnableService d={d} feature="board" />
      </If>
      <Pick
        title="成绩来源"
        id="source"
        items={rows(v().options)}
        value={d.source()}
        set={(id) => change(id, true)}
      />
      <Pick title="榜单" id="board" items={rows(v().boards)} value={d.board()} set={(id) => change(id)} />
      <Stats
        items={[
          ['参赛队伍', v().rows?.length],
          ['奖项', v().awards?.length],
          ['首位过题', v().rows?.[0]?.solved],
        ]}
      />
      <If when={s.area() === 'ranking'}>
        <Table items={rows(v().rows)} hint="搜索队名、学校或奖项" empty="还没有成绩">
          {(team) => (
            <View style={{ ...row, paddingHorizontal: 14, paddingVertical: 11 }} class="border-b border-border">
              <Text class="text-primary" style={{ ...body, width: 44 }}>
                {team().dq ? 'DQ' : team().rank > 0 ? '#' + team().rank : '★'}
              </Text>
              <View style={{ ...fill, gap: 3 }}>
                <Text style={{ ...body, ...cut }} class="text-foreground">
                  {team().name}
                </Text>
                <Small>{team().school || '—'}</Small>
              </View>
              <Small>
                {[
                  ...(team().trophies || []),
                  ...(team().medals || []),
                  ...(team().firsts || []),
                  ...(team().specials || []),
                ].join(' · ')}
              </Small>
              <Text class="text-primary" style={{ ...body, width: 64, textAlign: 'right' }}>
                {team().dq ? '—' : team().solved + ' 题'}
              </Text>
              <Text class="text-muted-foreground" style={{ ...body, width: 95, textAlign: 'right' }}>
                {team().dq ? '—' : team().penalty + ' 罚时'}
              </Text>
            </View>
          )}
        </Table>
      </If>
      <If when={s.area() === 'exports'}>
        <Reconciliation s={s} />
        <Note text="保存到下载目录的 HCB 文件夹。导出前请核对成绩版本和所选榜单。" />
        <Panel>
          <Each
            of={[
              ['standings', '成绩 CSV'],
              ['awards', '获奖名单 CSV'],
              ['cdp', 'CDP 滚榜包'],
            ]}
          >
            {(v) => (
              <Line title={v()[1]}>
                <Btn
                  id={'save-' + v()[0]}
                  label="保存"
                  disabled={d.busy()}
                  press={() => save(v()[0], v()[1])}
                />
              </Line>
            )}
          </Each>
        </Panel>
        <If when={d.manager() && !d.feature('archive')}>
          <EnableService d={d} feature="archive" />
        </If>
        <If when={v().canArchive}>
          <Pick
            title="代码归档"
            id="scope"
            value={mode()}
            items={[
              { id: 'all', name: '全部提交' },
              { id: 'accepted', name: '全部通过提交' },
              { id: 'last', name: '每队每题最后一次通过' },
            ]}
            set={(v) => mode.set(v)}
          />
          <Btn label="按学校和队伍导出代码 ZIP" disabled={d.busy()} press={() => save('code', '代码归档')} />
        </If>
        <If when={d.file()}>
          <Note text={'已保存到 ' + d.file()} />
        </If>
      </If>
    </View>
  )
}
export function Rolling(props: Props) {
  const s = props.s
  const d = s.d,
    v = d.data
  const renaming = signal<RecordData | null>(null),
    label = signal('')
  function rename() {
    const target = renaming()
    if (!target) return
    void d
      .act(
        'resolver/sessions/' + target.id + '/rename',
        { label: label().trim(), revision: target.revision },
        '已更新会话名称',
      )
      .then((ok) => {
        if (ok) renaming.set(null)
      })
  }
  const practice = signal(false),
    minutes = signal('60'),
    style = signal('ccpcoj2')
  const pb = () => v().playback || {}
  const config = () => v().config || {}
  const rehearsal = () => !config().ended || !!config().juryBlock || practice()
  const move = (step: number) => {
    const current = pb(),
      index = v().actions?.[current.currentAction - 1 + step]
    if (Number.isInteger(index))
      void d.act(d.stage() + '/playback', { index, revision: current.revision }, '进度已同步')
  }
  function create() {
    const freeze = config().contestFreezeAtSeconds == null
    if (
      freeze &&
      (!/^\d+$/.test(minutes()) || Number(minutes()) <= 0 || Number(minutes()) * 60 > config().durationSeconds)
    ) {
      s.say('封榜分钟数须大于零且不超过赛程')
      return
    }
    const text = JSON.stringify({
      mode: 'board',
      boardId: d.board(),
      rehearsal: rehearsal(),
      renderer: style(),
      source: d.source() === 'current' ? '' : d.source(),
      freezeMode: freeze ? 'custom' : 'contest',
      freezeAtSeconds: freeze ? config().durationSeconds - Number(minutes()) * 60 : null,
    })
    void d.perform(() => d.launch(text), rehearsal() ? '彩排已就绪' : '滚榜已就绪，请绑定观众屏')
  }
  return (
    <View style={{ gap: 15 }}>
      <Head
        title={s.area() === 'resolver' ? '滚榜控制' : '颁奖控制'}
        hint={
          d.session()
            ? '与 Hydro 中的会话同步。发生进度冲突时请核对后再继续。'
            : '在滚榜控制中开始滚榜，或载入已有会话继续播放。'
        }
      >
        <If when={d.session()}>
          <Btn
            label="切换会话"
            press={() => {
              d.closeSession()
              void d.refresh()
            }}
          />
        </If>
      </Head>
      <If when={!d.session()}>
        <If when={s.area() === 'resolver' && config().boards}>
          <Pick
            title="滚榜范围"
            id="roll-board"
            value={d.board()}
            items={rows(config().boards)}
            set={(id) => d.board.set(id)}
          />
          <Pick
            title="观众画面"
            id="roll-style"
            value={style()}
            items={[
              { id: 'ccpcoj2', name: 'CCPCOJ 二代' },
              { id: 'ccpcoj', name: 'CCPCOJ 一代' },
              { id: '2d', name: '经典 2D' },
            ]}
            set={(id) => style.set(id)}
          />
          <View style={row}>
            <If when={config().contestFreezeAtSeconds == null}>
              <Small>最后几分钟封榜</Small>
              <Field width={75} id="freeze" value={minutes()} hint="分钟" set={(v) => minutes.set(v)} />
            </If>
            <View style={fill} />
            <Btn label="彩排" primary={rehearsal()} press={() => practice.set(true)} />
            <Btn
              label="正式"
              primary={!rehearsal()}
              disabled={!config().ended || !!config().juryBlock}
              press={() => practice.set(false)}
            />
            <Btn primary label={rehearsal() ? '开始彩排' : '开始正式滚榜'} disabled={d.busy()} press={create} />
          </View>
          <If when={!!config().juryBlock}><Small>{config().juryBlock}</Small></If>
          <Small>
            {d.source() === 'current'
              ? '开始时读取最新成绩，之后重测不影响本次播放。观众屏需单独绑定。'
              : '已选用成绩快照 ' + d.source()}
          </Small>
        </If>
        <If when={!!renaming()}>
          <View style={row}>
            <Field
              id="session-label"
              hint="会话名称，留空恢复比赛标题"
              value={label()}
              set={(v) => label.set(v)}
            />
            <Btn label="取消" press={() => renaming.set(null)} />
            <Btn
              id="save-session-label"
              label="保存名称"
              primary
              disabled={d.busy() || label().trim().length > 80}
              press={rename}
            />
          </View>
        </If>
        <Table items={rows(v().sessions)} empty="尚未创建滚榜会话">
          {(x) => (
            <Line
              title={(x().config?.rehearsal ? '彩排 · ' : '正式 · ') + (x().label || x().overview.title)}
              hint={x().deleting ? '删除未完成，请重试' : x().stale ? '参赛资格已变更，请新建会话'
                : clock(x().createdAt) + '   ·   ' + (x().overview.boardName || x().config.boardId)}
            >
              <Btn
                label="载入"
                disabled={d.busy() || !!x().stale || !!x().deleting}
                id={'load-' + x().id}
                press={() => void d.perform(() => d.openSession(x().id), '已载入会话')}
              />
              <If when={d.allowed('resolver')}>
                <Btn
                  id={'rename-session-' + x().id}
                  label="改名"
                  disabled={d.busy() || !!x().stale || !!x().deleting}
                  press={() => {
                    renaming.set(x())
                    label.set(x().label || '')
                  }}
                />
                <Btn
                  danger
                  id={'delete-session-' + x().id}
                  label="删除"
                  disabled={d.busy()}
                  press={() => d.deleteSession(x())}
                />
              </If>
            </Line>
          )}
        </Table>
      </If>
      <If when={d.session() && v().playback}>
        <Panel>
          <Line
            title={'步骤 ' + pb().currentAction + ' / ' + pb().totalActions}
            hint={rows(v().sessions).find((r) => r.id === d.session())?.overview?.title}
          >
            <Btn
              id="back-step"
              label="上一步"
              disabled={d.busy() || pb().currentAction <= 1}
              press={() => move(-1)}
            />
            <Btn
              id="next-step"
              label="下一步"
              primary
              disabled={d.busy() || pb().currentAction >= pb().totalActions}
              press={() => move(1)}
            />
          </Line>
          <View
            style={{ height: 4, width: `${(100 * pb().currentAction) / pb().totalActions}%` }}
            class="bg-primary"
          />
        </Panel>
        <If when={s.area() === 'resolver'}>
          <If when={d.manager() && !d.feature('screens') && d.allowed('screens')}>
            <EnableService d={d} feature="screens" />
          </If>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Btn
              disabled={!d.feature('screens') || !d.allowed('screens')}
              label="绑定到滚榜观众屏"
              press={() =>
                d.question(
                  '绑定观众屏',
                  '使用滚榜画面的现场大屏会同步到当前会话。',
                  () =>
                    void d.act(
                      'screens',
                      { operation: 'bind_resolver', sessionId: d.session() },
                      '观众屏已绑定',
                    ),
                )
              }
            />
            <If when={d.allowed('displays') && d.feature('screens')}>
              <Btn label="本机显示器输出" press={() => s.go('displays')} />
            </If>
            <If when={d.allowed('ceremony')}>
              <Btn label="颁奖台本" press={() => s.go('ceremony')} />
            </If>
            <If when={rows(v().sessions).some((x) => x.id === d.session())}>
              <Btn
                danger
                id="delete-current"
                label="删除会话"
                disabled={d.busy()}
                press={() => d.deleteSession(rows(v().sessions).find((x) => x.id === d.session())!)}
              />
            </If>
          </View>
        </If>
        <If when={s.area() === 'ceremony'}>
          <Ceremony s={s} />
        </If>
      </If>
    </View>
  )
}
function Ceremony(props: Props) {
  const s = props.s
  const d = s.d,
    pos = signal(0),
    screen = signal('')
  const winners = computed(() =>
    rows(d.data().script?.segments).flatMap((t) =>
      rows(t.teams).map((x) => ({ ...x, title: t.citation }) as RecordData),
    ),
  )
  const current = () => winners()[pos()] || {}
  const targets = () => displays().map((x) => ({ id: x.id, name: x.name + (x.primary ? ' · 主屏' : '') }))
  const confirmWinner = () => {
    const w = current()
    const display = screen()
    const session = d.session()
    d.question('公布获奖队伍', w.title + ' · ' + w.name, () =>
      void d.publishAward(session, () => {
        if (!targets().some((x) => x.id === display) || d.projection().some((x) => x.display === display))
          throw Error('显示器已断开或正在使用，请重新选择')
        d.award.set({
          display,
          ...guard(display, d.award()),
          title: w.title,
          name: w.name,
          school: w.school,
          extras: (w.extras || []).join(' · '),
        })
      }),
    )
  }
  return (
    <View style={{ gap: 14 }}>
      <If when={winners().length}>
        <Head title={current().title} hint={'候场  ' + (pos() + 1) + ' / ' + winners().length} />
        <Panel>
          <Line title={current().name} hint={[current().school, ...(current().extras || [])].join('   ')}>
            <Btn label="上一队" disabled={!pos()} press={() => pos.set(pos() - 1)} />
            <Btn label="下一队" disabled={pos() >= winners().length - 1} press={() => pos.set(pos() + 1)} />
          </Line>
        </Panel>
        <Pick
          title="颁奖屏"
          id="award-display"
          items={targets()}
          value={screen()}
          set={(id) => screen.set(id)}
        />
        <View style={row}>
          <Btn
            primary
            label="公布到所选显示器"
            disabled={
              !screen() ||
              !targets().some((x) => x.id === screen()) ||
              d.projection().some((x) => x.display === screen())
            }
            press={confirmWinner}
          />
          <If when={d.award()?.confirm}>
            <Btn label={'确认 ' + screenNumber(d.award()!.display) + ' 号屏'} press={() => d.award.set({ ...d.award()!, confirm: false })} />
          </If>
          <If when={d.award()}>
            <Btn label="撤下颁奖画面" press={() => d.award.set(null)} />
          </If>
        </View>
        <Table items={winners()} empty="无获奖记录">
          {(x) => (
            <Line title={x().title + ' · ' + x().name} hint={x().school}>
              <Btn label="候场" press={() => pos.set(winners().indexOf(x()))} />
            </Line>
          )}
        </Table>
      </If>
      <If when={!winners().length}>
        <Note text="所选会话没有可颁发的奖项。" />
      </If>
    </View>
  )
}
