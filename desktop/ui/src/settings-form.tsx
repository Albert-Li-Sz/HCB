import { batch, cleanup, computed, effect, Scroll, signal, Text, View, type JSX, type ScrollRef } from 'nsh'
import { Btn, cut, fill, focus, hover, row, tint } from './kit'
import { Field, Head, Line, Note } from './parts'
import { Switch } from './preferences'
import type { Desk, RecordData } from './workspace'

type Value = number | string | boolean | null | RecordData
export type Options = Record<string, string>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export function changes(before: RecordData, after: RecordData) {
  return Object.fromEntries(Object.entries(after).filter(([key, v]) => !same(v, before[key])))
}

// Keep the base values and their revisions together, even if another desk
// refreshes the contest while the operator is typing. Nothing goes to disk.
export function draft(d: Desk, read: () => RecordData, version: () => RecordData) {
  const base = signal<{ value: RecordData; version: RecordData } | null>(null)
  const edited = signal<RecordData>({})
  const value = computed(() => (base() ? edited() : read()))
  const versions = () => base()?.version ?? version()
  const stale = computed(() => !!base() && !same(versions(), version()))
  const delta = () => changes(base()?.value ?? read(), value())
  const reset = () =>
    batch(() => {
      base.set(null)
      edited.set({})
      d.unsaved.set(false)
    })
  cleanup(() => d.unsaved.set(false))
  function change(patch: RecordData) {
    if (d.busy()) return
    const next = { ...value(), ...patch }
    const initial = base() ?? { value: read(), version: version() }
    if (same(next, initial.value)) {
      reset()
      return
    }
    batch(() => {
      edited.set(next)
      base.set(initial)
      d.unsaved.set(true)
    })
  }
  function set(key: string, v: Value) {
    const parts = key.split('.')
    function update(obj: RecordData, i: number): RecordData {
      const k = parts[i]
      return { ...obj, [k]: i === parts.length - 1 ? v : update(obj[k] || {}, i + 1) }
    }
    change(update(value(), 0))
  }
  const get = (key: string) => key.split('.').reduce((obj, k) => obj?.[k], value() as any)
  const leave = (run: () => void) => {
    if (d.busy()) return
    if (base())
      d.question('放弃未保存的设置', '确认后将恢复服务器上的设置。', () => {
        reset()
        run()
      })
    else run()
  }
  async function save(path: string, body: RecordData, success: string) {
    const ok = await d.perform(() => d.post(path, body), success, false)
    if (!ok) return
    reset()
    await d.refresh()
  }
  return { d, base, value, get, set, change, versions, stale, delta, reset, leave, save }
}
export type Draft = ReturnType<typeof draft>

export function Tabs(p: { id: string; options: Options; active: string; select: (key: string) => void }) {
  return (
    <View style={{ ...row, gap: 4, flexWrap: 'wrap' }}>
      <Each of={Object.keys(p.options)} key={(k) => k}>
        {(k) => (
          <View
            testID={p.id + '-' + k()}
            role="button"
            accessibilityLabel={p.options[k()]}
            accessibilityState={{ selected: p.active === k() }}
            class={p.active === k() ? focus : hover}
            style={{
              paddingHorizontal: 11,
              height: 32,
              justifyContent: 'center',
              borderRadius: 7,
              backgroundColor: p.active === k() ? tint() : undefined,
            }}
            onPress={() => {
              if (p.active !== k()) p.select(k())
            }}
          >
            <Text
              class={p.active === k() ? 'text-primary' : 'text-secondary-foreground'}
              style={{ ...cut, fontSize: 13, fontWeight: p.active === k() ? 600 : 500 }}
            >
              {p.options[k()]}
            </Text>
          </View>
        )}
      </Each>
    </View>
  )
}
export function SettingsBody(p: { section?: string; children: JSX.Element }) {
  let scroll: ScrollRef | undefined
  let previous = p.section
  effect(() => {
    if (p.section !== previous) scroll?.scrollTo({ y: 0, animated: false })
    previous = p.section
  })
  return (
    <Scroll
      ref={(node) => {
        scroll = node
      }}
      style={fill}
      contentStyle={{ paddingBottom: 20, gap: 12 }}
    >
      {p.children}
    </Scroll>
  )
}

export function Actions(p: {
  form: Draft
  title: string
  hint: string
  save: () => void
  disabled?: boolean
}) {
  const f = p.form
  return (
    <View style={{ gap: 10 }}>
      <Head title={p.title} hint={f.base() ? '有未保存的修改' : p.hint}>
        <If when={!!f.base()}>
          <Btn
            id="settings-reset"
            label={f.stale() ? '重新读取' : '还原'}
            disabled={f.d.busy()}
            press={() => f.leave(() => {})}
          />
        </If>
        <Btn
          id="settings-save"
          primary
          label={f.d.busy() ? '处理中…' : '保存设置'}
          disabled={!f.base() || f.d.busy() || f.d.loading() || f.stale() || p.disabled}
          press={() => p.save()}
        />
      </Head>
      <If when={f.stale()}>
        <Note warn text="其他管理员已更新设置。已保留你的输入，核对后请重新读取。" />
      </If>
    </View>
  )
}
type Setting = { f: Draft; path: string; title: string; hint?: string }
export function Flag(p: Setting & { stretch?: boolean; change?: (on: boolean) => void }) {
  const value = () => !!p.f.get(p.path)
  return (
    <Line title={p.title} hint={p.hint} stretch={p.stretch}>
      <Switch
        id={'set-' + p.path}
        name={p.title}
        value={value()}
        press={() => (p.change ? p.change(!value()) : p.f.set(p.path, !value()))}
      />
    </Line>
  )
}
export function Choice(p: Setting & { options: Options; numeric?: boolean }) {
  return (
    <View class="border-b border-border" style={{ ...row, flexWrap: 'wrap', padding: 13, gap: 8 }}>
      <View style={{ ...fill, minWidth: 130, gap: 3 }}>
        <Text class="text-foreground" style={{ fontSize: 13, lineHeight: 19, fontWeight: 500 }}>
          {p.title}
        </Text>
        <If when={p.hint}>
          <Text class="text-muted-foreground" style={{ fontSize: 12, lineHeight: 17 }}>
            {p.hint}
          </Text>
        </If>
      </View>
      <Tabs
        id={'set-' + p.path}
        options={p.options}
        active={String(p.f.get(p.path))}
        select={(k) => p.f.set(p.path, p.numeric ? Number(k) : k)}
      />
    </View>
  )
}
export function Entry(p: Setting & { width?: number; placeholder?: string }) {
  return (
    <Line title={p.title} hint={p.hint}>
      <Field
        id={'set-' + p.path}
        value={String(p.f.get(p.path) ?? '')}
        hint={p.placeholder || p.title}
        width={p.width || 132}
        set={(v) => p.f.set(p.path, v)}
      />
    </Line>
  )
}
export function numberField(v: unknown, name: string, min: number, max: number, whole = false) {
  const n = Number(v)
  if (
    v == null ||
    !String(v).trim() ||
    !Number.isFinite(n) ||
    n < min ||
    n > max ||
    (whole && !Number.isInteger(n))
  )
    throw Error(name + '请填写 ' + min + ' 到 ' + max + (whole ? ' 之间的整数' : ' 之间的数字'))
  return n
}
