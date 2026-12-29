import { Text, type JSX } from 'nsh'
import { Checkbox } from 'nsh/base'
import { ease, focus, row } from './kit'

export function DeviceCheck(p: {
  id: string
  label: string
  checked: boolean
  mixed?: boolean
  disabled?: boolean
  set: (checked: boolean) => void
  children?: JSX.Element
}) {
  return (
    <Checkbox testID={p.id} accessibilityLabel={p.label} checked={p.checked} indeterminate={p.mixed} disabled={p.disabled}
      class={focus} style={{ ...row, alignSelf: 'flex-start', minHeight: 32, paddingHorizontal: 5, borderRadius: 5 }}
      indicatorClass={p.checked || p.mixed ? 'bg-primary border border-primary' : 'bg-card border border-border'}
      indicatorStyle={{ ...ease, width: 18, height: 18, borderRadius: 4, alignItems: 'center', justifyContent: 'center' }}
      indicator={<Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: 700 }}>{p.mixed ? '−' : p.checked ? '✓' : ''}</Text>}
      onChange={e => p.set(e.checked)}>{p.children}</Checkbox>
  )
}
