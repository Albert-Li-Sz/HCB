import { computed, signal, View } from 'nsh'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { needs, pageNames, type Page } from './navigation'
import { Head, Line, Note, Stats, type Props } from './parts'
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
const issue = (k: string) => ['blocked', 'attention', 'unknown'].includes(k)
export function Preflight(props: Props) {
  const s = props.s
  const d = s.d
  const report = () => d.health().report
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
            ? '检查于 ' + clock(report().checkedAt) + ' · 只读取现场状态，不发送打印任务或启动采集。'
            : '请先更新服务器插件以获取完整报告。'
        }
      >
        <Btn
          id="check-all"
          primary
          label={d.loading() ? '检查中…' : '重新检查'}
          disabled={d.loading()}
          press={() => void d.refresh()}
        />
      </Head>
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
