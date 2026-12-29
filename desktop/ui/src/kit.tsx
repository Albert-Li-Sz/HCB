import { colorScheme, reduceMotion, setTheme, Text, View, type JSX } from 'nsh'
import { Tooltip } from 'nsh/base'
import { Icon } from 'nsh-icon'
import { LoaderCircle, X } from 'nsh-icon-lucide'

setTheme({
  cssVars: {
    theme: { radius: '8px' },
    light: {
      background: '#F3F6F8',
      foreground: '#16161A',
      card: '#FFFFFF',
      border: '#DCE3E8',
      primary: '#0B6989',
      'primary-foreground': '#FFFFFF',
      'secondary-foreground': '#52525B',
      'muted-foreground': '#5F6874',
      muted: '#F2F6F9',
      accent: '#E1EBF0',
      destructive: '#B42318',
    },
    dark: {
      background: '#14191F',
      foreground: '#F4F4F5',
      card: '#1C232B',
      border: '#34414C',
      primary: '#71D3EB',
      'primary-foreground': '#0F2A33',
      'secondary-foreground': '#C7C7CF',
      'muted-foreground': '#A7A7B2',
      muted: '#25303B',
      accent: '#334453',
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
export const good = () => (dark() ? '#60D7AC' : '#0A7450')

export const ease = {
  transitionProperty: 'background-color, opacity, border-color',
  transitionTimingFunction: 'ease-out',
  get transitionDuration() { return reduceMotion() ? 0 : 130 },
} as const

// Native, low-rate motion only while a real operation is pending.
export function Busy(p: { label: string }) {
  return (
    <View style={{ ...row, gap: 7 }} role="status" accessibilityLabel={p.label} accessibilityLiveRegion="polite">
      <View style={{ animationName: reduceMotion() ? 'none' : 'spin', animationIterationCount: 'infinite',
        animationDuration: 950, animationTimingFunction: 'linear', animationFrameRate: 24 }}>
        <Icon icon={LoaderCircle} class="text-primary" size={16} />
      </View>
      <Small>{p.label}</Small>
    </View>
  )
}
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
        (p.primary ? 'bg-primary' : p.ghost ? '' : 'bg-card border border-border') +
        (p.disabled ? '' : p.primary ? ' hover:opacity-90 active:opacity-75' + focus : ' ' + hover)
      }
      style={{
        ...row,
        justifyContent: 'center',
        height: p.large ? 40 : 32,
        paddingHorizontal: p.large ? 18 : 12,
        gap: 6,
        borderRadius: 7,
        ...ease,
        opacity: p.disabled ? 0.56 : undefined,
        cursor: p.disabled ? 'not-allowed' : 'pointer',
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
      style={{ ...ease, cursor: 'pointer', height: 30, width: 30, justifyContent: 'center', alignItems: 'center', borderRadius: 6 }}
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
    <Text role="header" accessibilityLevel={2} class="text-foreground" style={{ fontSize: 15, fontWeight: 600, ...cut }}>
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
          ...ease,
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
