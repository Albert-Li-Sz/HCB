import { cleanup, computed, effect, signal, View } from 'nsh'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { needs, pageNames, type Page } from './navigation'
import { Field, Head, Line, Note, Stats, type Props } from './parts'
import { Tabs } from './settings-form'
import { clock, rows } from './workspace'

export function Workbench(props: Props) {
  const s = props.s
  const d = s.d
  const usable = (page: Page) =>
    (!needs[page] || d.feature(needs[page]!)) &&
    (!['replay', 'storage'].includes(page) || d.feature('recording') || d.feature('reactions'))
  const active = computed(() => d.stationsForUser().find((t) => t.id === d.station()))
  const views = computed(() => (active() ? [active()!] : d.stationsForUser()))
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="岗位工作台"
        hint={
          '本机 · ' + d.contest()?.title + '　' + d.user() + '　切换视图只改变本机入口，打印和投屏会继续运行。'
        }
      >
        <If when={!!d.station()}>
          <Btn id="role-all" label="显示全部岗位" press={() => d.station.set('')} />
        </If>
      </Head>
      <Tabs
        id="role"
        options={{ '': '全部岗位', ...Object.fromEntries(d.stationsForUser().map((t) => [t.id, t.name])) }}
        active={d.station()}
        select={(id) => d.station.set(id)}
      />
      <If when={!!active()}>
        <Note text={'正在使用「' + active()?.name + '」。点击右上角的岗位名称可切换视图。'} />
      </If>
      <Each of={views()} key={(v) => v.id}>
        {(v) => (
          <Panel>
            <Line title={v().name} hint={v().pages.filter(usable).length + ' 个可用入口'}>
              <If when={!active()}>
                <Btn id={'focus-' + v().id} label="只看此岗位" press={() => d.station.set(v().id)} />
              </If>
            </Line>
            <View style={{ ...row, padding: 12, gap: 10, flexWrap: 'wrap' }}>
              <Each of={v().pages} key={(page) => page}>
                {(page) => (
                  <Btn
                    id={'open-' + v().id + '-' + page()}
                    label={pageNames[page()] + (usable(page()) ? '' : ' · 未启用')}
                    disabled={!d.manager() && !usable(page())}
                    press={() => s.go(page())}
                  />
                )}
              </Each>
            </View>
          </Panel>
        )}
      </Each>
      <If when={!views().length}>
        <Note text="尚未获授本场岗位，请联系域比赛管理员。" />
      </If>
    </View>
  )
}

const states = { blocked: '需处理', attention: '提醒', unknown: '未核实', ok: '通过', off: '未启用' }
const trialStates: Record<string, string> = {
  idle: '未试交', pending: '判题中', passed: '通过', failed: '失败', timeout: '超时',
}
const issue = (k: string) => ['blocked', 'attention', 'unknown'].includes(k)
export function Preflight(props: Props) {
  const s = props.s
  const d = s.d
  const report = () => d.health().report
  const trial = () => d.health().judgeTrial
  const pending = () => trial()?.state === 'pending'
  const canSubmit = () => d.manager() && d.allowed('control') && trial()?.available === true
  const pid = signal(''), problem = signal('')
  const owner = d.owner()
  let stopped = false
  cleanup(() => { stopped = true })
  const current = () => !stopped && d.owner() === owner && d.page() === 'preflight'
  const detail = () => {
    const t = trial()
    return [t?.rid && '记录 ' + t.rid, t?.pid && '题号 ' + t.pid, t?.lang, t?.at && clock(t.at)].filter(Boolean).join(' · ')
  }
  function submit(value: string) {
    if (!current() || !canSubmit() || pending() || d.busy() || d.loading()) return
    if (!/^[1-9]\d*$/.test(value) || Number(value) > 2147483647) {
      problem.set('请填写公开编程题的数字编号。')
      return
    }
    problem.set('')
    void d.perform(async () => {
      try {
        const next = await d.post('control/checks', { pid: Number(value) })
        if (!current()) return
        if (!next.judgeTrial) throw Error('未收到试交结果，请检查服务器插件版本。')
        d.health.set({ ...d.health(), judgeTrial: next.judgeTrial })
      } catch (e) {
        if (current()) problem.set('题号 ' + value + ' 未确认投递成功。' + (e as Error).message)
      }
    }, '', false)
  }
  // A visit via the navigation menu or a status refresh never submits code.
  effect(() => {
    if (s.startTab() !== 'run' || d.loading()) return
    const timer = setTimeout(() => {
      if (!current() || s.startTab() !== 'run') return
      s.startTab.set('')
      if (trial()?.warmup) submit(String(trial().warmup))
    }, 0)
    cleanup(() => clearTimeout(timer))
  })
  async function checkAll() {
    const previous = d.health()
    const refreshOnly = pending()
    problem.set('')
    await d.refresh()
    if (refreshOnly || !current() || d.error() || d.health() === previous) return
    const value = pid().trim() || String(trial()?.warmup || '')
    if (value) submit(value)
  }
  effect(() => {
    const snapshot = d.health()
    if (snapshot.judgeTrial?.state !== 'pending') return
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await d.get('control/checks?view=trial')
        if (cancelled || !current() || d.health() !== snapshot) return
        if (!result.judgeTrial) throw Error('未收到判题状态。')
        d.health.set({ ...snapshot, judgeTrial: result.judgeTrial })
        if (!pending()) void d.refresh(true)
      } catch (e) {
        if (!cancelled && current()) problem.set('无法获取试交结果，请刷新状态。' + (e as Error).message)
      }
    }, 3000)
    cleanup(() => {
      cancelled = true
      clearTimeout(timer)
    })
  })
  const counts = () => report()?.counts || {}
  const filter = signal('all')
  const problems = () => (counts().blocked || 0) + (counts().unknown || 0) + (counts().attention || 0)
  const items = computed(() => {
    const order = Object.keys(states)
    return rows(report()?.items)
      .filter((i) => filter() === 'all' || (filter() === 'issues' ? issue(i.state) : i.state === filter()))
      .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
  })
  const target = (page: Page): Page | '' => {
    if (!pageNames[page]) return ''
    if (page === 'devices' && d.allowed('documents')) return 'documents'
    if (d.allowed(page) && (d.manager() || !needs[page] || d.feature(needs[page]!))) return page
    return ''
  }
  return (
    <View style={{ gap: 14 }}>
      <Head
        title="一键检查"
        hint={
          report()
            ? '检查于 ' + clock(report().checkedAt) + ' · 自动核对配置。打印、机房和监考请现场演练。'
            : '请先更新服务器插件以获取完整报告。'
        }
      >
        <Btn
          id="check-all"
          primary
          label={d.loading() || d.busy() ? '检查中…' : pending() ? '刷新状态' : '重新检查'}
          disabled={d.loading() || d.busy()}
          press={() => void checkAll()}
        />
      </Head>
      <If when={!!trial()}>
        <Panel>
          <Line title={trial()?.at ? '独立试交 · 最近记录' : '独立试交'} hint={trial()?.text} warn={['failed', 'timeout'].includes(trial()?.state)}>
            <Chip label={trialStates[trial()?.state] || '未核实'} ok={trial()?.state === 'passed'}
              amber={['failed', 'timeout'].includes(trial()?.state)} />
          </Line>
          <View style={{ padding: 13, gap: 8 }}>
            <If when={!!detail()}><Small>{detail()}</Small></If>
            <If when={canSubmit() && !pending()}>
              <Small>使用本场题单外的公开编程题运行 A+B 自测，只检查评测通路，不计入比赛成绩。无需启用 CC。</Small>
              <Small>{trial()?.warmup ? '重新检查时默认试交题号 ' + trial().warmup + '，可临时改用其他题。'
                : '未配置自测题。可临时填写题号试交，留空只检查配置。'}</Small>
              <View style={{ ...row, gap: 10, flexWrap: 'wrap' }}>
                <Field id="trial-pid" hint={String(trial()?.warmup || '公开编程题号')} width={168}
                  value={pid()} set={value => { pid.set(value); problem.set('') }} />
                <Btn id="trial-submit" label="单独试交" disabled={d.busy() || d.loading()}
                  press={() => submit(pid().trim() || String(trial()?.warmup || ''))} />
              </View>
            </If>
            <If when={!canSubmit() && !pending()}>
              <Small>仅开赛前可试交，需比赛管理、现场控制及题目查看和提交权限。</Small>
            </If>
            <If when={!!problem()}><Note warn text={problem()} /></If>
          </View>
        </Panel>
      </If>
      <If when={!!report()}>
        <Stats
          items={[
            [states.blocked, counts().blocked],
            [states.attention, counts().attention],
            [states.unknown, counts().unknown],
            [states.ok, counts().ok],
            ['未开或暂停', counts().off],
          ]}
        />
        <If when={!!counts().blocked || !!counts().unknown}>
          <Note
            warn
            text={'需要处理 ' + counts().blocked + ' 项，尚未核实 ' + counts().unknown + ' 项。处理后请重新检查。'}
          />
        </If>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <H2>检查明细</H2>
          <View style={fill} />
          <Tabs
            id="check-view"
            options={{ all: '全部', issues: '仅待核对 ' + problems(), ok: '通过', off: '未开或暂停' }}
            active={filter()}
            select={(v) => filter.set(v)}
          />
        </View>
        <Panel>
          <Each of={items()} key={(v) => v.title}>
            {(v) => (
              <Line title={v().title} hint={v().detail} warn={v().state === 'blocked'}>
                <Chip
                  label={v().paused ? '已暂停' : states[v().state as keyof typeof states] || states.unknown}
                  ok={v().state === 'ok'}
                  amber={issue(v().state)}
                />
                <If when={!!target(v().page) && (issue(v().state) || (d.manager() && v().state === 'off'))}>
                  <Btn
                    id={'fix-' + v().title}
                    label={pageNames[target(v().page) as Page]}
                    press={() => {
                      const next = target(v().page)
                      if (next) s.go(next, 'all', next === v().page ? v().section || '' : '')
                    }}
                  />
                </If>
              </Line>
            )}
          </Each>
        </Panel>
        <If when={!items().length}>
          <Small>没有符合筛选条件的项目。</Small>
        </If>
      </If>
    </View>
  )
}
