import { computed, effect, Scroll, signal, Text, View, type JSX, type ScrollRef } from 'nsh'
import { Icon } from 'nsh-icon'
import { Input, TextView } from 'nsh/base'
import { body, Btn, cut, dark, ease, fill, H2, Panel, row, Small, tint } from './kit'
import type { Store } from './model'
import type { RecordData } from './workspace'
export type Props = { s: Store }
export function PageScroll(p: Props & { padding: number; children: JSX.Element }) {
  let scroll: ScrollRef | undefined
  let previous = p.s.area(), focus = p.s.printFocus()
  // The page body is shared across tabs. Preserve the reading position on a data refresh.
  effect(() => {
    const current = p.s.area()
    if (current !== previous || focus !== p.s.printFocus()) scroll?.scrollTo({ y: 0, animated: false })
    previous = current
    focus = p.s.printFocus()
  })
  return (
    <Scroll ref={(node) => { scroll = node }} style={{ flex: 1 }} contentStyle={{ padding: p.padding }}>
      {p.children}
    </Scroll>
  )
}
export function Head(p: { title: string; hint?: string; children?: JSX.Element }) {
  return (
    <View style={{ ...row, gap: 12 }}>
      <View style={{ ...fill, gap: 5 }}>
        <Text role="header" accessibilityLevel={1} class="text-foreground" style={{ ...cut, fontSize: 20, fontWeight: 650 }}>
          {p.title}
        </Text>
        <If when={p.hint}>
          <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 18 }}>
            {p.hint}
          </Text>
        </If>
      </View>
      {p.children}
    </View>
  )
}
export function Note(p: { text: string; warn?: boolean }) {
  return (
    <View role={p.warn ? 'alert' : 'status'} accessibilityLiveRegion="polite" style={{ backgroundColor: p.warn ? (dark() ? '#452522' : '#FFF1EF') : tint(), paddingHorizontal: 14, paddingVertical: 12, borderRadius: 8 }}>
      <Text class={p.warn ? 'text-destructive' : 'text-primary'} style={{ fontSize: 13, lineHeight: 19 }}>
        {p.text}
      </Text>
    </View>
  )
}
export function Line(p: { title: string; hint?: string; children?: JSX.Element; warn?: boolean; stretch?: boolean }) {
  return (
    <View class="border-b border-border" style={{ ...row, padding: 13, gap: 8, flexGrow: p.stretch ? 1 : 0 }}>
      <View style={{ ...fill, gap: 4 }}>
        <Text class={p.warn ? 'text-destructive' : 'text-foreground'} style={{ ...body, lineHeight: 19 }}>
          {p.title}
        </Text>
        <If when={p.hint}>
          <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 17 }}>
            {p.hint}
          </Text>
        </If>
      </View>
      {p.children}
    </View>
  )
}
export function Stats(p: { items: [string, unknown, string?][] }) {
  return (
    <Panel>
      <View style={{ ...row, gap: 0 }}>
        <Each of={p.items} key={(r) => r[0]}>
          {(r, index) => (
            <View
              style={{ ...fill, paddingHorizontal: 16, gap: 7, marginVertical: 14 }}
              class={index() ? 'border-l border-border' : ''}
            >
              <View style={{ ...row, gap: 6 }}>
                <If when={r()[2]}>
                  <Icon icon={r()[2]!} size={15} class="text-primary" />
                </If>
                <Small>{r()[0]}</Small>
              </View>
              <Text class="text-foreground" style={{ ...cut, fontSize: 23, fontWeight: 650 }}>
                {String(r()[1] ?? '—')}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </Panel>
  )
}
// Questions can contain untrusted markup. Never fetch participant-supplied images
// or open links automatically from a workstation.
export function Markdown(p: { text: string }) {
  return (
    <TextView
      markdown={p.text}
      selectable
      links="report"
      options={{ html: false, images: false }}
      class="text-foreground text-sm"
      style={{ minWidth: 0 }}
    />
  )
}

export function MessageEditor(p: {
  id: string
  value: string
  set: (text: string) => void
  submit: () => void
  disabled: boolean
  unchanged?: boolean
}) {
  const notice = () => p.id === 'notice' || p.id === 'correction' || p.id === 'jury-correction'
  const limit = () => p.id === 'jury-correction' ? 1000 : 2000
  const prompt = () => (notice() ? '公告内容 · 全场可见' : '私下回复 · 仅此队可见')
  return (
    <View style={{ padding: 14, gap: 10 }}>
      <View style={row}>
        <H2>{prompt()}</H2>
        <View style={fill} />
        <Small>{'Markdown   ' + p.value.length + ' / ' + limit()}</Small>
      </View>
      <View
        class="bg-card border border-border focus-within:border-primary"
        style={{ borderRadius: 7, padding: 10 }}
      >
        <Input
          testID={p.id}
          value={p.value}
          multiline
          submitBehavior="newline"
          autoCorrect={false}
          readonly={p.disabled}
          accessibilityLabel={prompt()}
          maxLength={limit() + 1}
          placeholder="支持 **加粗**、列表、引用和代码块，按回车换行"
          class="text-foreground"
          style={{ height: 96, fontSize: 14, lineHeight: 21 }}
          onChange={(e) => p.set(e.value)}
        />
      </View>
      <If when={!!p.value.trim() && p.value.length <= limit()}>
        <View testID={p.id + '-preview'} class="bg-muted" style={{ gap: 6, borderRadius: 7, padding: 12 }}>
          <Small>实时预览</Small>
          <Markdown text={p.value.trim()} />
        </View>
      </If>
      <View style={{ ...row, justifyContent: 'flex-end' }}>
        <If when={p.value.length > limit()}>
          <Small>{'内容超过 ' + limit() + ' 字，请缩短后再发送'}</Small>
        </If>
        <Btn
          id={p.id + '-send'}
          primary
          disabled={p.disabled || p.unchanged || !p.value.trim() || p.value.length > limit()}
          label={p.id === 'jury-correction' ? '发布全场更正' : p.id === 'correction' ? '保存更正' : notice() ? '发布公告' : '发送回复'}
          press={p.submit}
        />
      </View>
    </View>
  )
}

export function Field(p: {
  id: string
  hint: string
  value: string
  set: (value: string) => void
  submit?: () => void
  width?: number
}) {
  return (
    <View
      class="border border-border focus-within:border-primary"
      style={{
        ...row,
        ...ease,
        height: 36,
        paddingHorizontal: 10,
        borderRadius: 7,
        flex: p.width ? undefined : 1,
        width: p.width,
        minWidth: 0,
      }}
    >
      <Input
        testID={p.id}
        value={p.value}
        placeholder={p.hint}
        accessibilityLabel={p.hint}
        class="text-foreground"
        style={{ ...fill, height: 32, fontSize: 13 }}
        onChange={(e) => p.set(e.value)}
        onSubmit={() => p.submit?.()}
      />
    </View>
  )
}
export function Pager(p: { at: number; next: boolean; set: (n: number) => void }) {
  return (
    <View style={{ ...row, justifyContent: 'flex-end' }}>
      <Btn label="上一页" disabled={p.at <= 1} press={() => p.set(p.at - 1)} />
      <Small>{'第 ' + p.at + ' 页'}</Small>
      <Btn label="下一页" disabled={!p.next} press={() => p.set(p.at + 1)} />
    </View>
  )
}
export function Table(p: {
  items: RecordData[]
  empty: string
  hint?: string
  hideSearch?: boolean
  children: (item: () => RecordData, index: () => number) => JSX.Element
}) {
  const q = signal(''),
    at = signal(1)
  const index = computed(() => p.items.map((item) =>
    String(item.search ?? JSON.stringify(item)).toLowerCase()))
  const filtered = computed(() => {
    const needle = q().trim().toLowerCase()
    if (!needle) return p.items
    const keys = index()
    return p.items.filter((_, i) => keys[i].includes(needle))
  })
  const n = () => Math.min(at(), Math.max(1, Math.ceil(filtered().length / 20)))
  const visible = computed(() => filtered().slice((n() - 1) * 20, n() * 20))
  return (
    <View style={{ gap: 9 }}>
      <If when={!p.hideSearch && (p.items.length > 0 || q())}>
        <View style={row}>
          <Field
            id="filter"
            value={q()}
            hint={p.hint || '搜索列表'}
            set={(v) => {
              q.set(v)
              at.set(1)
            }}
          />
          <If when={!!q()}>
            <Btn ghost label="清空" press={() => { q.set(''); at.set(1) }} />
          </If>
          <Small>{(q() ? filtered().length + ' / ' : '') + p.items.length + ' 项'}</Small>
        </View>
      </If>
      <If when={!visible().length}>
        <Note text={q() ? '没有匹配的记录' : p.empty} />
      </If>
      <If when={visible().length}>
        <Panel>
          <Each of={visible()} key={(v, i) => String(v.id ?? v.key ?? v.rid ?? i)}>
            {(v, i) => p.children(v, i)}
          </Each>
        </Panel>
      </If>
      <If when={filtered().length > 20}>
        <Pager at={n()} next={n() * 20 < filtered().length} set={(v) => at.set(v)} />
      </If>
    </View>
  )
}
export function Pick(p: {
  items: RecordData[]
  value: string
  set: (id: string) => void
  title: string
  id: string
}) {
  const open = signal(false)
  const value = () => p.items.find((v) => v.id === p.value)?.name || p.title
  return (
    <View style={{ gap: 6 }}>
      <View style={row}>
        <H2>{p.title}</H2>
        <View style={fill}>
          <Small>{value()}</Small>
        </View>
        <Btn id={p.id} label={open() ? '收起' : '切换'} press={() => open.set(!open())} />
      </View>
      <If when={open()}>
        <Table items={p.items} empty="没有可选项">
          {(v) => (
            <Line title={v().name}>
              <Btn
                id={p.id + '-' + v().id}
                label={v().id === p.value ? '已选中' : '选择'}
                press={() => {
                  open.set(false)
                  p.set(v().id)
                }}
              />
            </Line>
          )}
        </Table>
      </If>
    </View>
  )
}
export function size(n: number) {
  return !Number.isFinite(n)
    ? '—'
    : n >= 1073741824
      ? (n / 1073741824).toFixed(1) + ' GB'
      : (n / 1048576).toFixed(1) + ' MB'
}
