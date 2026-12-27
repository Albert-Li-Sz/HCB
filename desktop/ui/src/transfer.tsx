import { EnableService } from './service-access'
import { localTime, parseSchedule } from './management'
import { computed, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { Head, Line, Note, Pick, Stats, type Props } from './parts'
import { Switch } from './preferences'
import { draft, Entry, Flag, Tabs } from './settings-form'
import { clock, rows, type RecordData } from './workspace'

export function CopyContest(props: Props) {
  const s = props.s
  const d = s.d,
    data = d.data
  const from = data().source
  if (!from) return <Note warn text="暂时无法读取复制配置。请确认服务器已升级到支持比赛复制的版本。" />
  if (data().blocked) return (
    <View style={{ gap: 14 }}>
      <Head title="复用考点与分区" hint={from.title} />
      <Note text={data().blocked} />
      <If when={d.allowed('sites')}>
        <View style={row}>
          <Btn id="copy-template" primary label="打开考点模板" press={() => s.go('sites', 'all', 'templates')} />
        </View>
      </If>
    </View>
  )
  const points = from.rule === 'ioi' || from.rule === 'strictioi'
  const start = new Date(Date.now() + 86400000)
  start.setMinutes(0, 0, 0)
  const initial = {
    mode: data().canCreate ? 'create' : 'existing',
    target: '',
    title: (from.title || '') + ' · 副本',
    beginAt: localTime(start),
    endAt: localTime(new Date(+start + Math.max(60000, +new Date(from.endAt) - +new Date(from.beginAt)))),
    visible: false,
    problems: false,
  }
  const f = draft(
    d,
    () => initial,
    () => ({}),
  )
  const existing = () => f.get('mode') === 'existing'
  const extra = signal<{ items: RecordData[]; next: string } | null>(null)
  const cursor = () => extra()?.next ?? data().next
  const more = () =>
    d.perform(
      async () => {
        const batch = await d.get('control/copy?after=' + encodeURIComponent(cursor()))
        extra.set({ items: [...(extra()?.items || []), ...rows(batch.targets)], next: batch.next || '' })
      },
      '',
      false,
    )
  const targets = computed(() =>
    [...new Map([...rows(data().targets), ...(extra()?.items || [])].map((v) => [v.id, v])).values()].map((v) => ({
      id: v.id,
      problems: v.problems,
      name: v.title + ' · ' + clock(v.beginAt) + ' · ' + v.problems + ' 题',
    })),
  )
  const target = computed(() => targets().find((t) => t.id === f.get('target')))
  const pending = signal<RecordData | null>(null),
    done = signal<RecordData | null>(null)
  const preview = () => pending()?.preview
  const canReuse = () => !!from.problems && (!existing() || target()?.problems === 0)
  const check = () =>
    d.perform(
      async () => {
        const body = {
          mode: f.get('mode'),
          problems: canReuse() && f.get('problems'),
          ...(existing()
            ? { target: f.get('target') }
            : {
                title: f.get('title'),
                beginAt: parseSchedule(f.get('beginAt')),
                endAt: parseSchedule(f.get('endAt')),
                visible: f.get('visible'),
              }),
        }
        const result = await d.post('control/copy', { ...body, action: 'preview' })
        pending.set({ ...result, body })
      },
      '',
      false,
    )
  const apply = async () => {
    const entry = pending()
    if (!entry) return
    const ok = await d.perform(
      async () => {
        const result = await d.post('control/copy', { ...entry.body, action: 'apply', version: entry.version })
        f.reset()
        done.set(result)
      },
      '比赛配置已复制',
      false,
    )
    pending.set(null)
    if (!ok) d.unsaved.set(!!f.base())
  }
  return (
    <View style={{ gap: 14 }}>
      <Head title="复制比赛" hint={'来源　' + from.title + '　·　保留原比赛，目标限同域、同赛制。'}>
        <If when={!pending() && !done()}>
          <Btn
            primary
            id="copy-preview"
            label="预览复制"
            disabled={d.busy() || (existing() ? !target() : !f.get('title').trim())}
            press={() => void check()}
          />
        </If>
      </Head>
      <If when={!!done()}>
        <Note
          text={
            '已复制到「' +
            done()?.title +
            '」。请在目标比赛的「比赛配置 → 赛程与题单」核对题目和参赛范围，再配置岗位与采集授权。'
          }
        />
        <Small>{'比赛编号　' + done()?.id}</Small>
        <View style={row}>
          <Btn
            primary
            id="copy-open"
            label="核对目标赛程与题单"
            disabled={d.busy()}
            press={() => void d.openCopy(done()?.id)}
          />
          <Btn
            id="copy-list"
            label="打开比赛列表"
            press={() => {
              d.index.set(1)
              s.go('events')
            }}
          />
          <Btn
            id="copy-again"
            label="继续复制"
            press={() => {
              done.set(null)
              extra.set(null)
              void d.refresh()
            }}
          />
        </View>
      </If>
      <If when={!pending() && !done()}>
        <If when={data().canCreate}>
          <Tabs
            id="copy-mode"
            active={f.get('mode')}
            options={{ create: '新建比赛', existing: '套用到已有比赛' }}
            select={(mode) => f.change({ mode, problems: false })}
          />
        </If>
        <If when={!existing()}>
          <Panel>
            <Entry f={f} path="title" title="比赛标题" width={330} />
            <Entry
              f={f}
              path="beginAt"
              title="开始时间"
              width={196}
              hint="按本机时区填写，格式为 YYYY-MM-DD HH:mm"
            />
            <Entry f={f} path="endAt" title="结束时间" width={196} />
            <Flag
              f={f}
              path="visible"
              title="创建后立即向域内开放"
              hint="默认限制参赛范围，准备就绪后可在「赛程与题单」开放。"
            />
          </Panel>
        </If>
        <If when={existing()}>
          <Note text="保留目标的标题、时间、可见范围和已有题单。仅支持未开赛、尚未报名且没有参赛记录的空比赛。" />
          <If when={targets().length}>
            <Pick
              id="copy-target"
              title="目标比赛"
              items={targets()}
              value={f.get('target')}
              set={(id) => f.change({ target: id, problems: false })}
            />
          </If>
          <If when={!!cursor()}>
            <View style={row}>
              <Btn id="copy-more" label="加载更多比赛" disabled={d.busy()} press={() => void more()} />
              <Small>{'已加载 ' + targets().length + ' 场，按开赛时间排列'}</Small>
            </View>
          </If>
          <If when={!targets().length && !cursor()}>
            <Small>没有当前账号可编辑的同域空比赛。</Small>
          </If>
        </If>
        <If when={canReuse()}>
          <Panel>
            <Flag
              f={f}
              path="problems"
              title={'复用原题单的 ' + from.problems + ' 道题'}
              hint="默认只复制配置。勾选后直接引用同域原题。"
            />
          </Panel>
        </If>
      </If>
      <If when={!!preview()}>
        <H2>{(preview()?.existing ? '套用到 ' : '新建 ') + preview()?.title}</H2>
        <Small>
          {localTime(new Date(preview()?.beginAt)) +
            ' — ' +
            localTime(new Date(preview()?.endAt)) +
            '　' +
            (preview()?.existing ? '原可见范围不变' : preview()?.visible ? '域内开放' : '暂不开放')}
        </Small>
        <Stats
          items={points ? [['赛制', from.rule === 'strictioi' ? '严格 IOI' : 'IOI'], [preview()?.reused ? '复用题目' : '目标题目', preview()?.problems]] : [
            [preview()?.reused ? '复用题目' : '目标题目', preview()?.problems],
            ['分榜', preview()?.boards],
            ['特别奖', preview()?.awards],
            ['机房', preview()?.rooms],
            ['座位', preview()?.seats],
          ]}
        />
        <Panel>
          <If when={typeof preview()?.allowTeam === 'boolean'}>
            <Line title="组队报名" hint={preview()?.allowTeam ? '允许组队，开启后无法关闭。' : '个人参赛'} />
          </If>
          <Line title="参赛入口" hint={preview()?.mode === 'cc' ? 'HCB CC' : 'Web 与 Agent'} />
          <If when={!points}>
            <Line title="封榜时间" hint={preview()?.lockAt ? localTime(new Date(preview()?.lockAt)) : '未设置'} />
            <Line
              title="人员与权限"
              hint={'跳过 ' + preview()?.omitted + ' 个指定获奖队伍的特别奖，分榜保留规则并清空队伍。'}
            />
          </If>
        </Panel>
        <If when={preview()?.existing}>
          <Note
            warn
            text={points ? '将替换目标比赛的组队、参赛入口、功能开关、语言、个人限时与榜单可见性。请核对目标比赛。'
              : '将替换目标的比赛规则、功能开关、分榜与奖项、机房布局及气球设置。请确认选中了正确的目标比赛。'}
          />
        </If>
        <View style={row}>
          <Btn id="copy-edit" label="返回调整" disabled={d.busy()} press={() => pending.set(null)} />
          <Btn
            primary
            id="copy-apply"
            label={preview()?.existing ? '确认套用' : '确认新建'}
            disabled={d.busy()}
            press={() => void apply()}
          />
        </View>
      </If>
      <If when={!done()}>
        <Small>
          {points ? '复制组队、参赛入口、功能、语言、个人限时与榜单可见性。参赛账号、岗位、成绩和录像不随配置迁移。'
            : '复制赛制、功能、分榜、奖项规则和空座位。不带参赛账号、IP 绑定、密钥、岗位、成绩、录像和公开授权。'}
        </Small>
      </If>
    </View>
  )
}

const sensitive = ['code', 'dq', 'recordings']
export function Archive(props: Props) {
  const s = props.s
  const d = s.d,
    data = d.data
  const source = signal('current')
  const skipped = signal<string[]>([])
  const plan = signal<RecordData | null>(null)
  const choice = () =>
    Object.fromEntries(sensitive.map((k) => [k, !!data().rights?.[k] && !skipped().includes(k)]))
  const pending = () => (plan()?.source === source() && plan()?.scope === JSON.stringify(choice()) ? plan() : null)
  const preview = async () => {
    plan.set(null)
    d.file.set('')
    await d.perform(
      async () => {
        const body = { action: 'preview', source: source(), choice: choice() }
        const p = await d.post('results/bundle', body)
        plan.set({ ...p, source: body.source, scope: JSON.stringify(body.choice) })
      },
      '',
      false,
    )
  }
  function save() {
    const p = pending()
    if (!p || d.busy()) return
    if (+new Date(p.expires) <= Date.now()) {
      plan.set(null)
      d.error.set('预览已过期，请重新核对归档范围。')
      return
    }
    void d.exportFile('bundle', 'all', p.id)
  }
  return (
    <View style={{ gap: 14 }}>
      <Head title="一键归档" hint="从同一份成绩快照生成总榜、分榜、奖项、CDP 和校验清单。原片保留在 Relay。">
        <Btn
          id="bundle-preview"
          primary={!pending()}
          label={pending() ? '重新预览' : '预览归档'}
          disabled={d.busy()}
          press={() => void preview()}
        />
      </Head>
      <Pick
        id="bundle-source"
        title="成绩来源"
        items={rows(data().options)}
        value={source()}
        set={(id) => {
          source.set(id)
          plan.set(null)
          d.file.set('')
        }}
      />
      <If when={d.manager() && !d.feature('archive')}>
        <EnableService d={d} feature="archive" />
      </If>
      <H2>敏感内容</H2>
      <Panel>
        <Each of={sensitive} key={(k) => k}>
          {(k) => (
            <Line
              title={data().labels?.[k()] || k()}
              hint={data().rights?.[k()] ? '仅交给获授权的接收人' : '权限不足或功能未启用，将跳过'}
            >
              <If when={!!data().rights?.[k()]}>
                <Switch
                  name={data().labels[k()]}
                  id={'include-' + k()}
                  value={!!choice()[k()]}
                  press={() => {
                    if (d.busy()) return
                    plan.set(null)
                    d.file.set('')
                    skipped.set(choice()[k()] ? [...skipped(), k()] : skipped().filter((key) => key !== k()))
                  }}
                />
              </If>
            </Line>
          )}
        </Each>
      </Panel>
      <If when={!!pending()}>
        <Stats
          items={[
            [pending()?.final ? '已结算' : '尚未结算', clock(pending()?.at)],
            ['计分队伍', pending()?.teams],
            ['榜单', pending()?.boards],
          ]}
        />
        <If when={!pending()?.final}>
          <Note warn text="该快照尚未结算，请勿作为最终结果发布。" />
        </If>
        <Panel>
          <Line
            warn={!!pending()?.included?.length}
            title="本次下载包含的敏感项"
            hint={pending()?.included?.join('、') || '无'}
          />
          <Line title="不包含" hint={[...(pending()?.omitted || []), '录像原片'].join('、')} />
        </Panel>
        <View style={{ ...row, flexWrap: 'wrap' }}>
          <Btn id="bundle-export" primary label="确认下载 ZIP" disabled={d.busy()} press={save} />
          <Small>{'预览有效至 ' + clock(pending()?.expires) + '，下载时将再次核验权限。'}</Small>
        </View>
      </If>
      <If when={!!d.file()}>
        <Note text={'已保存到 ' + d.file()} />
      </If>
    </View>
  )
}
