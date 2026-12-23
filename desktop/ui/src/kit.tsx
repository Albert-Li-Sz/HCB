import { colorScheme, reduceMotion, setTheme, Text, View, type JSX } from 'nsh'
import { Tooltip } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { X } from 'nsh-icon-lucide'

setTheme({
  cssVars: {
    theme: { radius: '8px' },
    light: {
      background: '#F4F4F5',
      foreground: '#16161A',
      card: '#FFFFFF',
      border: '#E4E4E7',
      primary: '#0B6989',
      'primary-foreground': '#FFFFFF',
      'secondary-foreground': '#52525B',
      'muted-foreground': '#71717A',
      muted: '#F5F5F6',
      accent: '#E6E6E9',
      destructive: '#B42318',
    },
    dark: {
      background: '#17171A',
      foreground: '#F4F4F5',
      card: '#202024',
      border: '#39393F',
      primary: '#71D3EB',
      'primary-foreground': '#0F2A33',
      'secondary-foreground': '#C7C7CF',
      'muted-foreground': '#A7A7B2',
      muted: '#2B2B30',
      accent: '#393940',
      destructive: '#FDA29B',
    },
  },
})

export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const
export const fill = { flex: 1, minWidth: 0 } as const
export const cut = { numberOfLines: 1, textOverflow: 'ellipsis' } as const
export const focus = ' focus-visible:ring-2 focus-visible:ring-primary'
export const hover = 'hover:bg-muted active:bg-accent' + focus
export const body = { fontSize: 13, fontWeight: 500 } as const
export const dark = () => colorScheme() === 'dark'
export const tint = () => (dark() ? '#123D4C' : '#E7F5FA')
export const blue = () => (dark() ? '#60C2E3' : '#107B9D')
export const mint = () => (dark() ? '#5AC7AD' : '#47B99E')
export const warn = () => (dark() ? '#FDC67B' : '#9F550D')
export const good = () => (dark() ? '#60D7AC' : '#0F805A')

export const ease = { transitionProperty: 'background-color, opacity', get transitionDuration() { return reduceMotion() ? 0 : 120 } } as const
export function hint(label: string, key = '', side: 'bottom' | 'right' = 'bottom') {
  return (
    <Tooltip placement={side}>
      <View
        class="bg-foreground"
        style={{ ...row, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 }}
      >
        <Text class="text-background" style={{ fontSize: 12 }}>
          {label + (key ? '    ' + key : '')}
        </Text>
      </View>
    </Tooltip>
  )
}
export function Btn(p: {
  id?: string
  label: string
  icon?: string
  press: () => void
  primary?: boolean
  ghost?: boolean
  danger?: boolean
  disabled?: boolean
  large?: boolean
  wide?: boolean
}) {
  return (
    <View
      role="button"
      testID={p.id}
      accessibilityLabel={p.label}
      accessibilityState={{ disabled: !!p.disabled }}
      focusable={!p.disabled}
      onPress={() => {
        if (!p.disabled) p.press()
      }}
      class={
        (p.primary
          ? 'bg-primary hover:opacity-90 active:opacity-75'
          : p.ghost
            ? hover
            : 'bg-card border border-border ' + hover) + focus
      }
      style={{
        ...row,
        justifyContent: 'center',
        height: p.large ? 40 : 32,
        paddingHorizontal: p.large ? 18 : 12,
        gap: 6,
        borderRadius: 7,
        ...ease,
        opacity: p.disabled ? 0.5 : 1,
        flex: p.wide ? 1 : undefined,
      }}
    >
      <If when={p.icon}>
        <Icon
          icon={p.icon!}
          size={p.large ? 17 : 15}
          class={
            p.primary
              ? 'text-primary-foreground'
              : p.danger
                ? 'text-destructive'
                : 'text-secondary-foreground'
          }
        />
      </If>
      <Text
        class={p.primary ? 'text-primary-foreground' : p.danger ? 'text-destructive' : 'text-foreground'}
        style={{ fontWeight: 500, fontSize: p.large ? 14 : 13 }}
      >
        {p.label}
      </Text>
    </View>
  )
}
export function Tool(p: { id?: string; icon?: string; label: string; press: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      tooltip={hint(p.label)}
      testID={p.id}
      onPress={p.press}
      class={hover}
      style={{ height: 30, width: 30, justifyContent: 'center', alignItems: 'center', borderRadius: 6 }}
    >
      <Icon icon={p.icon || X} class="text-secondary-foreground" size={16} />
    </View>
  )
}
export function Small(p: { children: JSX.Element }) {
  return (
    <Text class="text-muted-foreground" style={{ fontSize: 12, ...cut }}>
      {p.children}
    </Text>
  )
}
export function H2(p: { children: JSX.Element }) {
  return (
    <Text class="text-foreground" style={{ fontSize: 15, fontWeight: 600, ...cut }}>
      {p.children}
    </Text>
  )
}
export function Panel(p: { children: JSX.Element }) {
  return (
    <View class="border border-border bg-card" style={{ borderRadius: 10, overflow: 'hidden' }}>
      {p.children}
    </View>
  )
}
export function Chip(p: { label: string; ok?: boolean; amber?: boolean }) {
  return (
    <View style={{ ...row, gap: 5 }}>
      <View
        style={{
          height: 7,
          width: 7,
          borderRadius: 4,
          backgroundColor: p.amber ? warn() : p.ok ? good() : '#94949D',
        }}
      />
      <Text
        class="text-secondary-foreground"
        style={{ fontSize: 12, fontWeight: 500, color: p.amber ? warn() : p.ok ? good() : undefined }}
      >
        {p.label}
      </Text>
    </View>
  )
}
