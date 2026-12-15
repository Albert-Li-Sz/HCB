import { computed, signal, Text, View } from 'nsh'
import { Btn, Chip, fill, H2, Panel, row, Small } from './kit'
import { time } from './model'
import { Field, Head, Line, Note, Pick, Table, type Props } from './parts'
import { rows, type RecordData } from './workspace'

const api = 'live/api/admin/'
const wrap = { ...row, flexWrap: 'wrap' } as const
const options = (pairs: string[][]) => pairs.map(([id, name]) => ({ id, name }))
const groups = options([
  ['teamView', '单队'],
  ['teamPVP', '双队对战'],
  ['splitScreen', '四分屏'],
])
const slots: Record<string, string[][]> = {
  teamView: [['SINGLE', '单队全屏']],
  teamPVP: [
    ['PVP_TOP', '上方'],
    ['PVP_BOTTOM', '下方'],
  ],
  splitScreen: [
    ['TOP_LEFT', '左上'],
    ['TOP_RIGHT', '右上'],
    ['BOTTOM_LEFT', '左下'],
    ['BOTTOM_RIGHT', '右下'],
  ],
}
const sources: Record<string, string> = {
  screen: '屏幕',
  camera: '摄像头',
  photo: '照片',
  record: '录制画面',
  reactionVideo: 'Reaction',
  backup: '备用画面',
}
const labels: Record<string, string> = {
  text: '文字',
  image: '图片',
  clock: '时钟',
  scoreboard: '榜单',
  empty: '留空',
}
const clockTypes = options([
  ['standard', '比赛用时'],
  ['countdown', '比赛倒计时'],
  ['global', '当地时间'],
])
const lower = options([
  ['card', '学校与队伍卡'],
  ['timeline', '曲线时间线'],
  ['none', '不显示'],
])
function Segments(p: { id: string; items: RecordData[]; value: string; set: (value: string) => void }) {
  return (
    <View style={wrap}>
      <Each of={p.items} key={(x) => x.id}>
        {(x) => (
          <Btn
            id={p.id + '-' + x().id}
            label={x().name}
            primary={p.value === x().id}
            press={() => p.set(x().id)}
          />
        )}
      </Each>
    </View>
  )
}
function Entry(p: { id: string; label: string; value: string; set: (v: string) => void; hint?: string }) {
  return (
    <View style={row}>
      <View style={{ width: 88 }}>
        <Small>{p.label}</Small>
      </View>
      <Field id={p.id} value={p.value} hint={p.hint || p.label} set={(v) => p.set(v)} />
    </View>
  )
}
function Clock(p: { settings: RecordData; change: (v: RecordData) => void }) {
  return (
    <View style={{ gap: 8 }}>
      <Segments
        id="clock"
        items={clockTypes}
        value={p.settings.clockType || 'standard'}
        set={(clockType) => p.change({ clockType })}
      />
      <View style={row}>
        <Btn
          label={p.settings.showSeconds === false ? '不显示秒' : '显示秒'}
          primary={p.settings.showSeconds !== false}
          press={() => p.change({ showSeconds: p.settings.showSeconds === false })}
        />
        <If when={p.settings.clockType === 'global'}>
          <Field
            id="clock-zone"
            value={p.settings.timeZone || ''}
            hint="时区，如 Asia/Shanghai"
            set={(timeZone) => p.change({ timeZone })}
          />
        </If>
      </View>
    </View>
  )
}

// Drafts are local until a single validated layout request. A new scene clears
// only the other team views, leaving the scoreboard, ticker and other widgets alone.
export function TeamMixer(p: Props) {
  const s = p.s,
    d = s.d
  const open = signal(false),
    catalog = signal<RecordData[]>([]),
    layout = signal('teamView')
  const chosen = signal('SINGLE'),
    draft = signal<RecordData>({}),
    revision = signal(''),
    loading = signal(false)
  const cells = computed(() => options(slots[layout()]))
  const teams = computed<RecordData[]>(() => catalog().map((t) => ({ ...t, name: t.name + ' · ' + t.id })))
  const byId = computed(() => new Map(teams().map((t) => [t.id, t])))
  const current = () => draft()[chosen()] || {}
  const media = () => byId().get(current().teamId)?.media || []
  const inputs = (skip: string) => [
    { id: '', name: '无' },
    ...Object.keys(sources)
      .filter((k) => k !== skip && media().includes(k))
      .map((id) => ({ id, name: sources[id] })),
  ]
  const active = () => cells().filter((c) => draft()[c.id]?.teamId)
  const set = (v: RecordData) => draft.set({ ...draft(), [chosen()]: { ...current(), ...v } })
  const select = (id: string) => {
    const m = byId().get(id)?.media || []
    const first = ['screen', 'camera', 'photo', 'record', 'backup'].find((k) => m.includes(k)) || ''
    set({ teamId: id, first, second: '', showTaskStatus: true, showAchievement: false, bottomBar: 'card' })
  }
  function restore() {
    const snapshot = d.data()
    const map: RecordData = {}
    let group = 'teamView'
    for (const g of groups)
      for (const [key] of slots[g.id]) {
        const pos = snapshot.positions?.[key],
          cfg = pos?.settings || {}
        if (pos?.shown) group = g.id
        if (pos?.shown && cfg.teamId)
          map[key] = { ...cfg, first: cfg.mediaTypes?.[0] || '', second: cfg.mediaTypes?.[1] || '' }
      }
    layout.set(group)
    chosen.set(slots[group][0][0])
    draft.set(map)
    revision.set(snapshot.layoutRevision || '')
  }
  async function fetchTeams(reset: boolean) {
    loading.set(true)
    try {
      const response = await d.get(api + 'workstation/catalog')
      catalog.set(rows(response.teams))
      if (reset) restore()
      open.set(true)
    } catch (e) {
      s.say((e as Error).message)
    } finally {
      loading.set(false)
    }
  }
  function apply(clear: boolean) {
    const entries = clear
      ? []
      : active().map((c) => {
          const v = draft()[c.id]
          return {
            position: c.id,
            teamId: v.teamId,
            mediaTypes: [v.first, v.second].filter(Boolean),
            showTaskStatus: v.showTaskStatus !== false,
            showAchievement: !!v.showAchievement,
            bottomBar: v.bottomBar || 'none',
          }
        })
    const summary = clear
      ? '只撤下队伍画面，其他导播组件继续显示。'
      : active()
          .map((c) => c.name + ' · ' + (byId().get(draft()[c.id].teamId)?.name || '队伍不可用'))
          .join('\n') + '\n未选择的位置和其他队伍布局将撤下。'
    const request = { group: layout(), slots: entries, revision: revision() }
    d.question(
      clear ? '撤下全部队伍画面' : '切换队伍画面',
      summary,
      () =>
        void d.act(api + 'workstation/layout', request, '已更新队伍画面').then((ok) => {
          if (ok) restore()
        }),
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <Head title="队伍画面" hint="单队、双队对战和四分屏可按队名选择。没有视频源时也能展示答题状态。">
        <Btn
          id="team-mixer"
          label={loading() ? '读取中…' : open() ? '收起编排' : '编排队伍'}
          disabled={loading()}
          primary={!open()}
          press={() => (open() ? open.set(false) : void fetchTeams(!revision()))}
        />
      </Head>
      <If when={open()}>
        <View class="bg-card border border-border" style={{ gap: 12, padding: 14, borderRadius: 9 }}>
          <Segments
            id="layout"
            items={groups}
            value={layout()}
            set={(g) => {
              layout.set(g)
              chosen.set(slots[g][0][0])
            }}
          />
          <View style={wrap}>
            <Each of={cells()} key={(c) => c.id}>
              {(c) => (
                <Btn
                  id={'slot-' + c().id}
                  label={
                    c().name +
                    ' · ' +
                    (byId().get(draft()[c().id]?.teamId)?.shortName || draft()[c().id]?.teamId || '空')
                  }
                  primary={chosen() === c().id}
                  press={() => chosen.set(c().id)}
                />
              )}
            </Each>
          </View>
          <Pick id="team-name" title="参赛队伍" items={teams()} value={current().teamId || ''} set={select} />
          <If when={!teams().length}>
            <Note text="暂无可公开展示的队伍，请检查直播数据与比赛可见性。" />
          </If>
          <If when={!!current().teamId}>
            <If when={inputs('').length > 1}>
              <Pick
                id="team-main"
                title="主画面"
                items={inputs(current().second)}
                value={current().first || ''}
                set={(first) => set({ first, second: first ? current().second : '' })}
              />
              <If when={!!current().first}>
                <Pick
                  id="team-secondary"
                  title="副画面"
                  items={inputs(current().first)}
                  value={current().second || ''}
                  set={(second) => set({ second })}
                />
              </If>
            </If>
            <If when={inputs('').length === 1}>
              <Small>该队暂无可直播的画面，可显示队伍信息。</Small>
            </If>
            <View style={wrap}>
              <Btn
                id="team-status"
                label={current().showTaskStatus === false ? '答题状态已关' : '答题状态已开'}
                primary={current().showTaskStatus !== false}
                press={() => set({ showTaskStatus: current().showTaskStatus === false })}
              />
              <If when={layout() === 'teamView' && media().includes('achievement')}>
                <Btn
                  label="成就"
                  primary={!!current().showAchievement}
                  press={() => set({ showAchievement: !current().showAchievement })}
                />
              </If>
              <Btn
                id="team-clear"
                label="清空此位置"
                press={() => draft.set({ ...draft(), [chosen()]: undefined })}
              />
            </View>
            <If when={layout() === 'teamView'}>
              <Pick
                id="team-lower"
                title="底部栏"
                items={lower}
                value={current().bottomBar || 'none'}
                set={(bottomBar) => set({ bottomBar })}
              />
            </If>
          </If>
          <If when={revision() !== d.data().layoutRevision}>
            <Note warn text="现场画面已变化，请重新载入当前编排。" />
          </If>
          <View style={wrap}>
            <Btn id="team-reset" label="重载现场" disabled={loading()} press={() => void fetchTeams(true)} />
            <Btn id="team-off" label="全撤队伍" disabled={!revision() || d.busy()} press={() => apply(true)} />
            <Btn
              id="team-show"
              label={'按编排上屏 · ' + active().length + ' 队'}
              disabled={!active().length || !revision() || d.busy() || revision() !== d.data().layoutRevision}
              primary
              press={() => apply(false)}
            />
          </View>
        </View>
      </If>
    </View>
  )
}

const kinds = options([
  ['tickerMessage', '滚动字幕'],
  ['advertisement', '公告卡片'],
  ['picture', '赞助图片'],
  ['title', '标题模板'],
])
const tickers = options(Object.entries(labels))
const titleOf = (value: RecordData) =>
  value.text ||
  value.name ||
  value.url ||
  value.preset ||
  value.path ||
  (value.type === 'clock'
    ? clockTypes.find((t) => t.id === value.clockType)?.name
    : value.type === 'scoreboard'
      ? '榜单 ' + value.from + ' – ' + value.to
      : '留空')
function validSeconds(value: string, min = 1) {
  const n = Number(value)
  return Number.isFinite(n) && n >= min && n <= 3600 && Number.isInteger(n * 1000)
}
function tickerClock(v: RecordData) {
  return {
    clockType: v.clockType || 'standard',
    showSeconds: v.showSeconds !== false,
    timeZone: v.timeZone || null,
  }
}
export function Materials(p: Props) {
  const s = p.s,
    d = s.d,
    kind = signal('tickerMessage'),
    editing = signal<RecordData | null>(null),
    form = signal<RecordData>({})
  const fields = signal<{ key: string; value: string }[]>([]),
    ttl = signal('30'),
    period = signal('10')
  const part = () => form().part || 'long',
    type = () => form().type || 'text'
  const ticker = () => kind() === 'tickerMessage'
  const patch = (v: RecordData) => form.set({ ...form(), ...v })
  const widget = () => rows(d.data().widgets).find((w) => w.id === 'ticker')
  const items = () => rows(d.data().presets?.[kind()])
  const short = () => part() === 'short'
  const stale = computed(() => {
    const item = editing()
    return !!item && !!d.data().presets && !items().some((x) => x.id === item.id && x.revision === item.revision)
  })
  const expires = (at: number) => time(at) + ' 到期'
  const catalog = signal<string[] | null>(null),
    fetching = signal(false)
  const chooseMedia = async () => {
    fetching.set(true)
    try {
      const result = await d.get(api + 'workstation/catalog')
      catalog.set(Array.isArray(result.media) ? result.media : [])
    } catch (e) {
      s.say((e as Error).message)
    } finally {
      fetching.set(false)
    }
  }
  const fileOptions = () =>
    (catalog() || [])
      .filter((n) => (kind() === 'title' ? /\.svg$/i.test(n) : /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(n)))
      .map((name) => ({ id: name, name }))
  const mediaKey = () => (kind() === 'picture' ? 'url' : kind() === 'title' ? 'preset' : 'path')
  const active = (bar: string) =>
    rows(d.data().presets?.tickerMessage)
      .filter((v) => v.shown && v.settings.part === bar)
      .map((v) => titleOf(v.settings))
      .join('  ·  ')
  const reset = (x?: RecordData) => {
    const v = x?.settings || {}
    editing.set(x || null)
    form.set({ ...v })
    period.set(String((v.periodMs || 10000) / 1000))
    fields.set(Object.keys(v.data || {}).map((key) => ({ key, value: v.data[key] })))
  }
  function build() {
    const v = form()
    if (kind() === 'picture') return { name: v.name || '', url: v.url?.trim() || '' }
    if (kind() === 'title') {
      const pairs = fields().map((f) => [f.key.trim(), f.value])
      if (pairs.some(([key]) => !key) || new Set(pairs.map(([key]) => key)).size !== pairs.length)
        throw Error('模板变量名不能为空或重复')
      return {
        preset: v.preset?.trim() || '',
        leftPreset: v.leftPreset || null,
        rightPreset: v.rightPreset || null,
        data: Object.fromEntries(pairs),
      }
    }
    if (!ticker()) return { text: v.text?.trim() || '' }
    if (!validSeconds(period(), 0.1)) throw Error('轮播时长为 0.1 至 3600 秒')
    const base = { part: part(), periodMs: Number(period()) * 1000, type: type() }
    if (type() === 'image') return { ...base, path: v.path?.trim() || '' }
    if (type() === 'clock') return { ...base, ...tickerClock(v) }
    if (type() === 'scoreboard') {
      const from = Number(v.from || 1),
        to = Number(v.to || 10)
      if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from)
        throw Error('请核对起止名次')
      return { ...base, from, to }
    }
    return type() === 'empty' ? base : { ...base, text: v.text?.trim() || '' }
  }
  const canSave = () =>
    kind() === 'picture'
      ? !!form().url?.trim()
      : kind() === 'title'
        ? !!form().preset?.trim()
        : ticker() && type() !== 'text'
          ? type() !== 'image' || !!form().path?.trim()
          : !!form().text?.trim()
  const auto = () => ticker() && !widget()?.shown
  const suffix = () => (auto() ? '，同时开启滚动字幕栏' : '')
  function save(temporary: boolean, copy = false) {
    if (temporary && !validSeconds(ttl())) {
      s.say('显示时长为 1 至 3600 秒')
      return
    }
    const item = copy ? null : editing()
    let settings: RecordData
    try {
      settings = build()
    } catch (e) {
      s.say((e as Error).message)
      return
    }
    const path =
      api +
      kind() +
      (temporary
        ? '/create_and_show_with_ttl?ttl=' + Number(ttl()) * 1000 + (auto() ? '&enableTicker=1' : '')
        : item
          ? '/' + item.id + '/edit'
          : '')
    const run = () =>
      void d
        .act(
          path,
          item ? { settings, revision: item.revision } : settings,
          temporary ? '已限时上屏' : item ? '已更新素材' : '已保存预设',
        )
        .then((ok) => {
          if (ok) reset()
        })
    if (temporary || item?.shown)
      d.question(
        temporary ? '限时上屏 ' + ttl() + ' 秒' : '更新正在播出的素材',
        titleOf(settings) + (temporary ? suffix() : '，画面会立即更新'),
        run,
      )
    else run()
  }
  function changeItem(x: RecordData, remove: boolean) {
    const show = !x.shown && !remove
    const path =
      api +
      kind() +
      '/' +
      x.id +
      (remove ? '/delete' : show ? '/show' + (auto() ? '?enableTicker=1' : '') : '/hide')
    d.question(
      remove ? (x.shown ? '下屏并删除素材' : '删除素材') : show ? '素材上屏' : '撤下素材',
      titleOf(x.settings) +
        (remove
          ? x.shown
            ? ' 正在播出，确认后将立即下屏并永久删除。'
            : ' 将从本场素材中移除。'
          : show
            ? suffix()
            : ''),
      () =>
        void d
          .act(path, { revision: x.revision }, remove ? '已删除素材' : show ? '已上屏' : '已下屏')
          .then((ok) => {
            if (ok && editing()?.id === x.id) reset()
          }),
    )
  }
  const updateField = (index: number, value: RecordData) =>
    fields.set(fields().map((f, i) => (i === index ? { ...f, ...value } : f)))
  return (
    <View style={{ gap: 12 }}>
      <Head title="字幕与素材" hint="限时上屏到期自动撤下，保存的预设可重复使用。" />
      <Segments
        id="material"
        items={kinds}
        value={kind()}
        set={(id) => {
          if (id !== kind()) {
            kind.set(id)
            reset()
          }
        }}
      />
      <View class="bg-card border border-border" style={{ padding: 14, gap: 11, borderRadius: 9 }}>
        <If when={!!editing()}>
          <Head
            title="编辑素材"
            hint={stale()
              ? '素材已到期、撤下或被其他人修改。可以将输入内容另存为新预设。'
              : editing()?.expiresAt
                ? '限时素材 · ' + expires(editing()?.expiresAt) + '，修改不会延长显示时间。'
                : editing()?.shown ? '正在播出，保存前将再次确认。' : '保存后保留原预设编号。'}
          >
            <Btn id="material-cancel" label="取消编辑" press={() => reset()} />
          </Head>
        </If>
        <If when={ticker()}>
          <View style={row}>
            <View style={{ width: 134, backgroundColor: '#C72E2B', padding: 10, borderRadius: 8 }}>
              <Text style={{ color: '#FFFFFF' }}>{active('short') || '左侧短栏'}</Text>
            </View>
            <View style={{ ...fill, backgroundColor: '#242426', padding: 10, borderRadius: 8 }}>
              <Text style={{ color: '#FFFFFF' }}>{active('long') || '右侧长栏'}</Text>
            </View>
          </View>
          <View style={wrap}>
            <Btn id="ticker-short" label="左侧短栏" primary={short()} press={() => patch({ part: 'short' })} />
            <Btn id="ticker-long" label="右侧长栏" primary={!short()} press={() => patch({ part: 'long' })} />
            <Chip label={widget()?.shown ? '字幕栏已开启' : '上屏时开启字幕栏'} ok={!!widget()?.shown} />
          </View>
          <Segments id="ticker-type" items={tickers} value={type()} set={(t) => patch({ type: t })} />
          <If when={type() === 'image'}>
            <Entry
              id="ticker-image"
              label="图片"
              hint="图片地址或已上传文件名"
              value={form().path || ''}
              set={(path) => patch({ path })}
            />
          </If>
          <If when={type() === 'clock'}>
            <Clock settings={form()} change={patch} />
          </If>
          <If when={type() === 'scoreboard'}>
            <View style={row}>
              <Small>起止名次</Small>
              <Field
                id="ticker-from"
                hint="1"
                value={String(form().from ?? '')}
                set={(from) => patch({ from })}
              />
              <Small>至</Small>
              <Field id="ticker-to" hint="10" value={String(form().to ?? '')} set={(to) => patch({ to })} />
            </View>
          </If>
        </If>
        <If when={kind() === 'advertisement' || (ticker() && type() === 'text')}>
          <Entry
            id="onair-text"
            label={ticker() ? (short() ? '左栏文字' : '右栏文字') : '公告文字'}
            hint="输入文字"
            value={form().text || ''}
            set={(text) => patch({ text })}
          />
        </If>
        <If when={kind() === 'picture'}>
          <Entry id="picture-name" label="素材名称" value={form().name || ''} set={(name) => patch({ name })} />
          <Entry
            id="picture-url"
            label="图片"
            hint="图片地址或已上传文件名"
            value={form().url || ''}
            set={(url) => patch({ url })}
          />
        </If>
        <If when={kind() === 'title'}>
          <Entry
            id="title-preset"
            label="SVG 模板"
            hint="模板文件名"
            value={form().preset || ''}
            set={(preset) => patch({ preset })}
          />
          <Entry
            id="title-left"
            label="左侧模板"
            hint="可选"
            value={form().leftPreset || ''}
            set={(leftPreset) => patch({ leftPreset })}
          />
          <Entry
            id="title-right"
            label="右侧模板"
            hint="可选"
            value={form().rightPreset || ''}
            set={(rightPreset) => patch({ rightPreset })}
          />
          <Each of={fields()}>
            {(f, i) => (
              <View style={row}>
                <Field
                  id={'key-' + i()}
                  hint="变量名"
                  value={f().key}
                  set={(key) => updateField(i(), { key })}
                />
                <Field
                  id={'value-' + i()}
                  hint="显示内容"
                  value={f().value}
                  set={(value) => updateField(i(), { value })}
                />
                <Btn danger label="移除" press={() => fields.set(fields().filter((_, n) => i() !== n))} />
              </View>
            )}
          </Each>
          <Btn
            label="添加模板变量"
            disabled={fields().length >= 50}
            press={() => fields.set([...fields(), { key: '', value: '' }])}
          />
        </If>
        <If when={kind() === 'title' || kind() === 'picture' || (ticker() && type() === 'image')}>
          <View style={row}>
            <Btn
              id="load-media"
              label={catalog() ? '刷新素材库' : '浏览素材库'}
              disabled={fetching()}
              press={() => void chooseMedia()}
            />
            <Small>{catalog() ? fileOptions().length + ' 个可用文件' : '可选择内置或已上传的素材'}</Small>
          </View>
          <If when={!!catalog()}>
            <Pick
              id="media-library"
              title="本场素材"
              items={fileOptions()}
              value={form()[mediaKey()] || ''}
              set={(v) => patch({ [mediaKey()]: v })}
            />
          </If>
        </If>
        <View style={wrap}>
          <If when={ticker()}>
            <Small>每轮秒数</Small>
            <Field id="ticker-period" hint="10" value={period()} set={(x) => period.set(x)} width={65} />
          </If>
          <If when={!editing()}>
            <Small>限时秒数</Small>
            <Field id="onair-time" hint="30" value={ttl()} set={(x) => ttl.set(x)} width={65} />
            <Btn
              id="material-air"
              label="限时上屏"
              disabled={d.busy() || !canSave()}
              press={() => save(true)}
            />
          </If>
          <If when={!!editing()?.expiresAt || stale()}>
            <Btn id="material-copy" label="另存为预设" disabled={d.busy() || !canSave()} press={() => save(false, true)} />
          </If>
          <Btn
            id="material-save"
            label={editing() ? '保存修改' : '存为预设'}
            disabled={d.busy() || stale() || !canSave()}
            primary
            press={() => save(false)}
          />
        </View>
      </View>
      <Table items={items()} empty="此类素材还没有预设">
        {(x) => (
          <Line
            title={titleOf(x().settings)}
            hint={
              (ticker()
                ? (x().settings.part === 'short' ? '左栏' : '右栏') +
                  ' · ' +
                  labels[x().settings.type] +
                  ' · ' +
                  x().settings.periodMs / 1000 +
                  ' 秒 · '
                : '') +
              (x().shown ? (ticker() && !widget()?.shown ? '字幕栏已关闭' : '已上屏') : '未显示') +
              (x().expiresAt ? ' · ' + expires(x().expiresAt) : '')
            }
          >
            <Btn id={'material-edit-' + x().id} label="编辑" disabled={d.busy()} press={() => reset(x())} />
            <Btn
              id={'material-toggle-' + x().id}
              label={x().shown ? '撤下' : '上屏'}
              disabled={d.busy()}
              press={() => changeItem(x(), false)}
            />
            <Btn
              id={'material-delete-' + x().id}
              danger
              label="删除"
              disabled={d.busy()}
              press={() => changeItem(x(), true)}
            />
          </Line>
        )}
      </Table>
    </View>
  )
}

const scrollOptions = options([
  ['FirstPage', '首页'],
  ['Back', '向上'],
  ['Pause', '暂停'],
  ['Forward', '向下'],
  ['LastPage', '末页'],
])
const optimismOptions = options([
  ['normal', '正常'],
  ['optimistic', '乐观'],
  ['pessimistic', '悲观'],
])
const medals = options([
  ['gold', '金牌'],
  ['silver', '银牌'],
  ['bronze', '铜牌'],
])
const overviewParts = options([
  ['showRanking', '排名'],
  ['showProblems', '题目'],
  ['showSchools', '学校'],
  ['showRecent', '近期提交'],
  ['showCharts', '图表'],
])
export const configurable = [
  'scoreboard',
  'fullScreenClock',
  'queue',
  'medalCutoff',
  'problemFocus',
  'teamLocator',
  'overview',
]
export function WidgetSettings(p: Props & { widget: RecordData; close: () => void }) {
  const s = p.s,
    d = s.d
  const item = p.widget,
    id = item.id
  const initial = item.settings || {}
  const form = signal<RecordData>({ ...initial })
  const change = (value: RecordData) => form.set({ ...form(), ...value })
  const regions = () => [
    { id: 'all', name: '全部队伍' },
    ...rows(d.data().regions)
      .filter((x) => x.id !== 'all')
      .map((x) => ({ id: x.id, name: x.displayName || x.name || x.id })),
  ]
  const problems = () =>
    rows(d.data().problems).map((x) => ({ id: x.id, name: [x.letter, x.name].filter(Boolean).join(' · ') }))
  const stale = () => item.revision !== rows(d.data().widgets).find((x) => x.id === id)?.revision
  const circles = () => rows(form().circles)
  const teams = signal<RecordData[]>([])
  const target = signal(-1),
    circle = signal<RecordData>({})
  const modify = (v: RecordData) => circle.set({ ...circle(), ...v })
  const editCircle = async (index: number) => {
    if (!teams().length) {
      try {
        teams.set(
          rows((await d.get(api + 'workstation/catalog')).teams).map((t) => ({
            id: t.id,
            name: t.name + ' · ' + t.id,
          })),
        )
      } catch (e) {
        s.say((e as Error).message)
        return
      }
    }
    circle.set({ ...(circles()[index] || { x: 960, y: 540, radius: 60 }) })
    target.set(index)
  }
  const applyCircle = () => {
    const v = circle(),
      x = Number(v.x),
      y = Number(v.y),
      radius = Number(v.radius)
    if (
      !v.teamId ||
      [v.x, v.y, v.radius].some((n) => String(n).trim() === '') ||
      ![x, y, radius].every(Number.isSafeInteger) ||
      radius <= 0
    ) {
      s.say('请选择队伍，输入整数坐标和正整数半径')
      return
    }
    const list = circles().slice()
    list[target()] = { teamId: v.teamId, x, y, radius }
    change({ circles: list })
    target.set(-1)
  }
  function save(show: boolean) {
    const settings = { ...form() }
    if (id === 'overview') {
      settings.topTeams = Number(settings.topTeams ?? 10)
      if (!Number.isInteger(settings.topTeams) || settings.topTeams < 3 || settings.topTeams > 10) {
        s.say('队伍数量须为 3 到 10 的整数')
        return
      }
    }
    const body = { id, revision: item.revision, settings, show }
    const run = () =>
      void d.act(api + 'workstation/widget', body, '已更新' + item.name).then((ok) => {
        if (ok) p.close()
      })
    if (item.shown || show) d.question('更新' + item.name, '设置将立即应用到正在播出的画面。', run)
    else run()
  }
  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <Head
          title={item.name + ' · 设置'}
          hint={item.shown ? '已上屏 · 保存时将同步到输出' : '可先保存设置，再单独上屏'}
        >
          <Btn id="widget-cancel" label="取消" press={() => p.close()} />
        </Head>
        <If when={id === 'fullScreenClock'}>
          <Clock settings={form()} change={change} />
        </If>
        <If when={id === 'scoreboard' || id === 'medalCutoff'}>
          <Pick
            id="widget-group"
            title="参赛组"
            items={regions()}
            value={form().group || 'all'}
            set={(group) => change({ group })}
          />
        </If>
        <If when={id === 'scoreboard'}>
          <Segments
            id="score-scroll"
            value={form().scrollDirection || 'Forward'}
            items={scrollOptions}
            set={(scrollDirection) => change({ scrollDirection })}
          />
          <View style={wrap}>
            <Segments
              id="score-mode"
              value={form().optimismLevel || 'normal'}
              items={optimismOptions}
              set={(optimismLevel) => change({ optimismLevel })}
            />
            <Btn
              label="时间线"
              primary={!!form().timeline}
              press={() => change({ timeline: !form().timeline })}
            />
          </View>
        </If>
        <If when={id === 'queue'}>
          <Segments
            id="queue"
            value={form().horizontal ? 'row' : 'column'}
            items={options([
              ['row', '横向队列'],
              ['column', '纵向队列'],
            ])}
            set={(v) => change({ horizontal: v === 'row' })}
          />
        </If>
        <If when={id === 'medalCutoff'}>
          <Segments
            id="cutoff"
            value={form().medal || 'gold'}
            items={medals}
            set={(medal) => change({ medal })}
          />
        </If>
        <If when={id === 'problemFocus'}>
          <Pick
            id="widget-problem"
            title="聚焦题目"
            items={problems()}
            value={form().problemId || '0'}
            set={(problemId) => change({ problemId })}
          />
        </If>
        <If when={id === 'overview'}>
          <Entry
            id="overview-title"
            label="标题"
            value={form().title || ''}
            hint="留空使用比赛名称"
            set={(title) => change({ title })}
          />
          <Entry
            id="overview-count"
            label="队伍数量"
            value={String(form().topTeams ?? 10)}
            set={(topTeams) => change({ topTeams })}
          />
          <Segments
            id="overview-lang"
            value={form().language || 'zh'}
            items={options([
              ['zh', '中文'],
              ['en', 'English'],
            ])}
            set={(language) => change({ language })}
          />
          <View style={wrap}>
            <Each of={overviewParts}>
              {(v) => (
                <Btn
                  id={v().id}
                  label={v().name}
                  primary={form()[v().id] !== false}
                  press={() => change({ [v().id]: form()[v().id] === false })}
                />
              )}
            </Each>
          </View>
        </If>
        <If when={id === 'teamLocator'}>
          <Entry
            id="locator-scene"
            label="场景"
            value={form().scene ?? 'default'}
            set={(scene) => change({ scene })}
          />
          <Each of={circles()}>
            {(v, i) => (
              <Line title={'队伍 ' + v().teamId + ' · (' + v().x + ', ' + v().y + ') · 半径 ' + v().radius}>
                <Btn label="编辑" disabled={target() >= 0} press={() => void editCircle(i())} />
                <Btn
                  label="移除"
                  disabled={target() >= 0}
                  press={() => change({ circles: circles().filter((_, k) => k !== i()) })}
                />
              </Line>
            )}
          </Each>
          <If when={target() >= 0}>
            <Pick
              id="locator-team"
              title="参赛队伍"
              items={teams()}
              value={circle().teamId || ''}
              set={(teamId) => modify({ teamId })}
            />
            <View style={wrap}>
              <Each of={['x', 'y', 'radius']}>
                {(k) => (
                  <View style={row}>
                    <Small>{k() === 'radius' ? '半径' : k().toUpperCase()}</Small>
                    <Field
                      id={'circle-' + k()}
                      width={80}
                      hint="像素"
                      value={String(circle()[k()] ?? '')}
                      set={(v) => modify({ [k()]: v })}
                    />
                  </View>
                )}
              </Each>
              <Btn label="放弃" press={() => target.set(-1)} />
              <Btn label="确认标记" press={applyCircle} />
            </View>
          </If>
          <If when={target() < 0}>
            <Btn
              label="添加标记"
              disabled={circles().length >= 100}
              press={() => void editCircle(circles().length)}
            />
          </If>
        </If>
        <If when={stale()}>
          <Note warn text="该组件已变化，请取消后重新打开设置。" />
        </If>
        <View style={wrap}>
          <Btn
            id="widget-save"
            label="保存设置"
            primary
            disabled={!item.revision || stale() || d.busy() || target() >= 0}
            press={() => save(false)}
          />
          <If when={!item.shown}>
            <Btn
              id="widget-show"
              label="保存并上屏"
              disabled={!item.revision || stale() || d.busy() || target() >= 0}
              press={() => save(true)}
            />
          </If>
        </View>
      </View>
    </Panel>
  )
}

export function Highlights(p: Props) {
  const d = p.s.d,
    open = signal(false),
    seconds = signal('30')
  const list = computed(() => rows(d.data().highlights))
  function toggle(item: RecordData, target: string, comment?: RecordData, source?: string) {
    const show = target === 'featuredRun' ? !item.featured : !comment?.[target],
      ttl = Number(seconds())
    if (show && comment && (!Number.isInteger(ttl) || ttl < 1 || ttl > 3600)) {
      p.s.say('请输入 1 到 3600 的整数秒数')
      return
    }
    const label = target === 'featuredRun' ? '焦点提交' : target === 'tickerMessage' ? '右栏字幕' : '公告卡片'
    const body = { target, id: item.id, revision: item.revision, comment: comment?.id, source, show, ttl }
    const hint = comment
      ? comment.message + (show ? ' · ' + ttl + ' 秒' : '')
      : item.name + (show ? ' · ' + sources[source!] + ' · 同时开启评测队列' : '')
    d.question(
      (show ? '上屏' : '撤下') + label,
      hint,
      () => void d.act(api + 'workstation/highlight', body, '已更新直播动态'),
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <Head title="直播动态" hint="最近 50 条赛况可转为限时公告或右栏字幕，有可用视频时可聚焦提交。">
        <Btn id="highlights" label={open() ? '收起' : '展开动态'} press={() => open.set(!open())} />
      </Head>
      <If when={open()}>
        <View style={wrap}>
          <Small>显示秒数</Small>
          <Field id="highlight-ttl" width={80} value={seconds()} set={(v) => seconds.set(v)} hint="30" />
        </View>
        <Table items={list()} empty="暂无可公开展示的赛况" hint="按队伍、题目或赛况查找">
          {(x) => (
            <View class="border-b border-border" style={{ padding: 12, gap: 8 }}>
              <View style={wrap}>
                <H2>{x().name}</H2>
                <If when={!!x().featured}>
                  <Btn label="撤下焦点" press={() => toggle(x(), 'featuredRun')} />
                </If>
                <If when={!x().featured}>
                  <Each of={x().media as string[]}>
                    {(id) => (
                      <Btn
                        label={'聚焦 · ' + sources[id()]}
                        press={() => toggle(x(), 'featuredRun', undefined, id())}
                      />
                    )}
                  </Each>
                </If>
              </View>
              <Each of={rows(x().comments)}>
                {(c) => (
                  <Line title={c().message}>
                    <Btn
                      label={c().tickerMessage ? '撤下字幕' : '字幕上屏'}
                      press={() => toggle(x(), 'tickerMessage', c())}
                    />
                    <Btn
                      label={c().advertisement ? '撤下公告' : '公告上屏'}
                      press={() => toggle(x(), 'advertisement', c())}
                    />
                  </Line>
                )}
              </Each>
            </View>
          )}
        </Table>
      </If>
    </View>
  )
}
