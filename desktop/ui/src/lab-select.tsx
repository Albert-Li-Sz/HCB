import { Text, View } from 'nsh'
import { Select, type SelectItem } from 'nsh/base'
import { cut, focus, row, Small } from './kit'

export function LabSelect(p: {
  id: string
  items: SelectItem[]
  value: string
  label: string
  placeholder: string
  select: (id: string) => void
  disabled?: boolean
}) {
  const display = () => p.items.find(item => item.value === p.value)?.title || p.placeholder
  return (
    <Select
      testID={p.id} accessibilityLabel={p.label} items={p.items} value={p.value || null} disabled={p.disabled}
      searchable searchPlaceholder={'搜索' + p.label} searchTestID={p.id + '-search'}
      onChange={e => p.select(e.value || '')}
      popupClass="bg-card border border-border" popupStyle={{ borderRadius: 8, minWidth: 210 }}
      listStyle={{ maxHeight: 250 }} itemClass="text-foreground focus:bg-muted selected:bg-muted"
      itemStyle={{ minHeight: 32, paddingHorizontal: 10, fontSize: 13 }}
      searchClass="text-foreground border-b border-border" searchStyle={{ height: 36, paddingHorizontal: 10 }}
      trigger={
        <View class={'bg-card border border-border' + focus}
          style={{ ...row, height: 32, borderRadius: 7, paddingHorizontal: 11, maxWidth: 280, opacity: p.disabled ? 0.5 : 1 }}>
          <Text class="text-foreground" style={{ ...cut, fontSize: 13, flexShrink: 1 }}>{display()}</Text>
          <Small>▾</Small>
        </View>
      }
      empty={<View style={{ padding: 10 }}><Small>无匹配项</Small></View>}
    />
  )
}
