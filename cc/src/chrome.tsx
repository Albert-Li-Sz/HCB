import { Image, Text, View, colorScheme, reduceMotion, setTheme } from 'nsh'
import { Icon } from 'nsh-icon'
import { ClipboardList, CodeXml, FileCheck, FileText, History, MessagesSquare, MonitorPlay, Printer, Timer, Trophy } from 'nsh-icon-lucide'
import logo from './brand.png'
import type { MenuItem } from './navigation'

// Mirror the local WebView's palette. The Hydro, ranking and permission
// documents remain independent; none of these styles enter their pages.
setTheme({
  cssVars: {
    light: {
      background: '#f4f5f7', foreground: '#243341', card: '#ffffff', border: '#dce1e6',
      primary: '#1566aa', 'primary-foreground': '#ffffff', 'secondary-foreground': '#42576d', muted: '#f4f8fc',
      accent: '#e5f2ff', destructive: '#a52e23',
    },
    dark: {
      background: '#141b24', foreground: '#e5ecf4', card: '#202d3b', border: '#39485a',
      primary: '#93ceff', 'primary-foreground': '#141b24', 'secondary-foreground': '#b6c8db', muted: '#192534',
      accent: '#214665', destructive: '#ffada1',
    },
  },
})
const icons: Record<string, string> = {
  detail: FileText, problems: ClipboardList, question: CodeXml, board: Trophy, history: History,
  messages: MessagesSquare, print: Printer, share: MonitorPlay, summary: FileCheck,
}
const focus = 'focus-visible:ring-2 focus-visible:ring-primary'
export const button = 'hover:bg-muted active:bg-accent ' + focus
const feedback = {
  transitionProperty: 'background-color, opacity',
  get transitionDuration() { return reduceMotion() ? 0 : 120 },
} as const
const row = { flexDirection: 'row', alignItems: 'center' } as const
const small = { fontSize: 13, numberOfLines: 1, textOverflow: 'ellipsis' } as const

export function ContestHeader(p: {
  title: string
  sharing: string
  healthy: boolean
  canView: boolean
  view: () => void
  clock: string
  active: boolean
  leave: () => void
}) {
  return (
    <View class="bg-card border-border"
      style={{ ...row, height: 51, gap: 10, paddingHorizontal: 15, borderBottomWidth: 1 }}>
      <Image src={logo} style={{ width: 30, height: 30 }} />
      <Text class="text-foreground" style={{ fontSize: 16, fontWeight: 650 }}>HCB CC</Text>
      <Text class="text-secondary-foreground" style={{ ...small, flex: 1, minWidth: 0 }}>
        {p.title || 'Contest Center'}
      </Text>
      <If when={!!p.sharing}>
        <View role="button" focusable accessibilityLabel={p.sharing}
          accessibilityState={{ disabled: !p.canView }}
          class={p.canView ? button : focus}
          style={{ ...feedback, borderRadius: 5, padding: 6, maxWidth: '46%' }}
          onPress={() => { if (p.canView) p.view() }}>
          <Text style={{
            ...small, fontSize: 12, fontWeight: 600,
            color: p.healthy
              ? colorScheme() === 'dark' ? '#79dbac' : '#176c4b'
              : colorScheme() === 'dark' ? '#ffca84' : '#8b520e',
          }}>{p.sharing}</Text>
        </View>
      </If>
      <If when={!!p.clock}>
        <View class="bg-muted" testID="cc-clock"
          style={{ ...row, borderRadius: 6, paddingVertical: 6, paddingHorizontal: 9, gap: 6 }}>
          <Icon icon={Timer} size={15} class={p.clock.startsWith('00:00:') ? 'text-destructive' : 'text-primary'} />
          <Text class={p.clock.startsWith('00:00:') ? 'text-destructive' : 'text-primary'}
            style={{ fontSize: 15, fontWeight: 650 }}>{p.clock}</Text>
        </View>
      </If>
      <If when={p.active}>
        <View role="button" focusable testID="leave" accessibilityLabel="离场"
          class={button} style={{ ...feedback, padding: 8, borderRadius: 5 }} onPress={p.leave}>
          <Text class="text-secondary-foreground" style={small}>离场</Text>
        </View>
      </If>
    </View>
  )
}

export function ContestMenu(p: {
  items: MenuItem[]
  selected: string
  detached: boolean
  locked: boolean
  command: (action: string) => void
}) {
  const label = (item: MenuItem) => item[0] === 'board' && p.detached ? '唤回榜单' : item[1]
  return (
    <View class="bg-card border-border" style={{ width: 122, borderRightWidth: 1, padding: 7, gap: 3 }}>
      <Each of={p.items} key={(item) => item[0]}>
        {(item) => (
          <View role="button" testID={item()[0]} focusable
            accessibilityLabel={label(item()) + (item()[2] ? '，未读 ' + item()[2] + ' 条' : '')}
            accessibilityState={{ disabled: p.locked, selected: p.selected === item()[0] }}
            class={p.selected === item()[0] ? 'bg-accent ' + focus : button}
            onPress={() => { if (!p.locked) p.command(item()[0]) }}
            style={{
              ...row, ...feedback, gap: 6, paddingHorizontal: 6, height: 42,
              borderRadius: 6, opacity: p.locked ? .6 : 1,
            }}>
            <If when={!item()[2]}>
              <Icon icon={icons[item()[0]]} size={16}
                class={p.selected === item()[0] ? 'text-primary' : 'text-secondary-foreground'} />
            </If>
            <If when={!!item()[2]}>
              <View class="bg-primary" style={{ width: 22, height: 19, alignItems: 'center', justifyContent: 'center', borderRadius: 5 }}>
                <Text class="text-primary-foreground" style={{ fontSize: 10, fontWeight: 650 }}>
                  {(item()[2] ?? 0) > 99 ? '99+' : String(item()[2])}
                </Text>
              </View>
            </If>
            <Text class={p.selected === item()[0] ? 'text-primary' : 'text-foreground'}
              style={{ flex: 1, fontSize: 13, fontWeight: p.selected === item()[0] ? 650 : 500, numberOfLines: 2 }}>
              {label(item())}
            </Text>
          </View>
        )}
      </Each>
    </View>
  )
}
