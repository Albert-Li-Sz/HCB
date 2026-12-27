import { signal, Text, View } from 'nsh'
import { Btn, H2, hover, Panel, row, tint } from './kit'
import { Line, Note } from './parts'
import { payload, type Desk } from './workspace'

export type ScenarioId = 'xcpc-onsite' | 'xcpc-online' | 'mixed' | 'daily-onsite' | 'casual'
export interface Scenario {
  id: ScenarioId
  name: string
  entry: 'web' | 'cc'
  participants: string
  staff: string
  media: string
}
interface ScenarioPreview extends Scenario {
  changes: { label: string; before: string; after: string }[]
  blockers: string[]
  warnings: string[]
}
export interface ScenarioOptions {
  current: ScenarioId | null
  canApply: boolean
  version: string
  presets: ScenarioPreview[]
}

export function ScenarioCards(p: {
  items: Scenario[]
  selected: ScenarioId | ''
  select: (id: ScenarioId) => void
  prefix: string
}) {
  return (
    <View style={{ ...row, alignItems: 'stretch', flexWrap: 'wrap' }}>
      <Each of={p.items} key={(item) => item.id}>
        {(item) => (
          <View
            testID={p.prefix + '-' + item().id}
            role="button"
            focusable
            accessibilityLabel={item().name}
            accessibilityState={{ selected: p.selected === item().id }}
            class={(p.selected === item().id ? 'border-primary ' : 'border-border bg-card ') + 'border ' + hover}
            style={{ flexGrow: 1, flexBasis: '47%', minWidth: 190, gap: 5, borderRadius: 8, padding: 12,
              backgroundColor: p.selected === item().id ? tint() : undefined }}
            onPress={() => p.select(item().id)}
          >
            <H2>{item().name}</H2>
            <Text class="text-secondary-foreground" style={{ fontSize: 12, lineHeight: 17 }}>
              {'选手　' + item().participants + '\n工作人员　' + item().staff + '\n机房与视频　' + item().media}
            </Text>
          </View>
        )}
      </Each>
    </View>
  )
}

export function ScenarioSettings(p: {
  d: Desk
  options: ScenarioOptions
  unsaved: boolean
  emergency: () => void
}) {
  const d = p.d
  const selected = signal<ScenarioId | ''>('')
  const active = () => p.options.presets.find((item) => item.id === p.options.current)
  const preview = () => p.options.presets.find((item) => item.id === selected())
  const participation = () => d.data().participation
  const handover = () => !!participation()?.locked && preview()?.entry !== participation()?.mode
  const disabled = () => d.loading() || d.busy() || p.unsaved || !p.options.canApply ||
    !preview() || !!preview()?.blockers.length || handover() ||
    (selected() === p.options.current && !preview()?.changes.length)
  const summary = (change: ScenarioPreview['changes'][number]) => change.before + ' → ' + change.after
  function apply() {
    const item = preview()
    if (!item || disabled()) return
    const version = p.options.version
    const detail = [...item.changes.map((change) => change.label + '　' + summary(change)), ...item.warnings]
    d.question('套用「' + item.name + '」', detail.join('\n') || '将保存本场比赛的场景。', () => {
      void d.perform(async () => {
        await d.post('control', payload('contest_scenario', { id: item.id, version, _reason: 'Desktop · 比赛场景' }))
        selected.set('')
      }, '已套用「' + item.name + '」')
    })
  }
  return (
    <View style={{ gap: 10 }}>
      <View style={{ ...row, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <H2>比赛场景</H2>
        <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
          {active() ? '当前 · ' + active()!.name : '当前 · 既有配置'}
        </Text>
      </View>
      <ScenarioCards items={p.options.presets} selected={selected()} select={selected.set} prefix="scenario" />
      <If when={!!preview()}>
        <Panel>
          <Line title={'预览「' + preview()?.name + '」'} hint="核对设备、功能和权限变化后再套用。" />
          <Each of={preview()?.changes || []} key={(change) => change.label}>
            {(change) => <Line title={change().label} hint={summary(change())} />}
          </Each>
          <If when={!preview()?.changes.length}>
            <Line title="当前设置与此预设一致" />
          </If>
          <View style={{ padding: 12, gap: 8 }}>
            <Each of={preview()?.warnings || []} key={(message) => message}>
              {(message) => <Note text={message()} />}
            </Each>
            <Each of={preview()?.blockers || []} key={(message) => message}>
              {(message) => <Note warn text={message()} />}
            </Each>
            <If when={p.unsaved}>
              <Note warn text="请先保存或还原未保存的功能设置，再套用场景。" />
            </If>
            <View style={{ ...row, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <Btn id="scenario-dismiss" label="收起预览" press={() => selected.set('')} />
              <If when={handover() && !!participation()?.canSwitch}>
                <Btn id="scenario-emergency" label="前往应急交接" press={p.emergency} disabled={d.busy()} />
              </If>
              <Btn id="scenario-apply" primary label="套用场景" disabled={disabled()} press={apply} />
            </View>
          </View>
        </Panel>
      </If>
    </View>
  )
}
