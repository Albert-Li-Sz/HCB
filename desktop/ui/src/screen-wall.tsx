import { computed, signal, Text, View } from 'nsh'
import { screenLayout } from '../../../resolver/public/js/screen-layout'
import { Btn, Chip, H2, row, Small } from './kit'
import { Field, Note, Pick, type Props } from './parts'
import { payload, rows, type RecordData } from './workspace'

type Pane = { type: string; options: RecordData; scale: number; blank: boolean }
export const layouts = ['单屏', '双屏', '三屏', '四屏']
const empty = (type: string, blank = false): Pane => ({ type, options: {}, scale: 1, blank })
function activePanes(device: RecordData, boardTypes?: string[]): Pane[] {
  const first = empty(device.type || 'scoreboard')
  if (device.boardId && (!boardTypes || boardTypes.includes(device.type))) first.options.boardId = device.boardId
  return device.wall?.layouts[device.wall.count] || [first]
}
export const wallRequest = (screen: RecordData) => ({
  id: screen.id,
  revision: screen.wall?.revision || 0,
  previous: { name: screen.name, type: screen.type, boardId: screen.boardId ?? null, scale: screen.scale },
})
export function wallHint(device: RecordData, labels: RecordData) {
  const report = device.client?.layout
  const feedback = !device.online ? '待上线' : report?.revision !== device.wall.revision ? '待同步' :
    report.warnings?.length ? '请核对画面' : '已显示'
  return layouts[device.wall.count - 1] + ' · ' + feedback + ' · ' +
    activePanes(device).map(p => p.blank ? '黑屏' : labels?.[p.type] || p.type).join(' / ')
}

export function WallEditor(p: Props & {
  device: RecordData
  choices: RecordData[]
  close: () => void
  apply: (panes: Pane[]) => void
}) {
  const d = p.s.d
  const data = d.data
  const device = p.device
  const width = device.client?.width || 1920
  const height = device.client?.height || 1080
  const factor = Math.min(390 / width, 220 / height)
  const plans = signal<Record<string, Pane[]>>(device.wall?.layouts || { 1: activePanes(device, data().standingsTypes) })
  const count = signal<number>(device.wall?.count || 1)
  const slot = signal(0)
  const panes = () => plans()[count()]
  const pane = () => panes()[slot()] || panes()[0]
  const arrangement = computed(() => screenLayout(width, height, panes().map(item => ({
    ...item, scale: (device.scale || 1) * item.scale,
  }))))
  const title = (item: Pane) => item.blank ? '黑屏' : (data().labels?.[item.type] || item.type)
  const desc = (item: Pane) => {
    if (item.blank) return data().labels?.[item.type] || item.type
    if (item.type === 'message') return item.options.text || '默认公告'
    if (data().standingsTypes?.includes(item.type)) return item.options.boardId ?
      rows(data().boards).find(b => b.id === item.options.boardId)?.name || '分榜已删除' : '默认分榜'
    return Math.round(item.scale * 100) + '%'
  }
  function choose(n: number) {
    if (!plans()[n]) plans.set({ ...plans(), [n]: Array.from({ length: n }, (_, i) =>
      i ? empty('scoreboard', true) : panes()[0]) })
    slot.set(0)
    count.set(n)
  }
  function edit(change: Partial<Pane>) {
    plans.set({ ...plans(), [count()]: panes().map((item, i) => i === slot() ? { ...item, ...change } : item) })
  }
  const option = (key: string, value: unknown) => edit({ options: { ...pane().options, [key]: value } })
  const types = (values: string[][]) => (values || []).map(([id, name]) => ({ id, name }))
  const interval = () => pane().type === 'scoreboard' || data().intervalTypes?.includes(pane().type)
  const localTime = (value?: string) => {
    if (!value || !Number.isFinite(Date.parse(value))) return value || ''
    const at = new Date(value)
    return new Date(+at - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ')
  }
  const clock = signal(localTime(pane().options.targetTime))
  const valid = () => panes().every(v => v.scale >= 0.6 && v.scale <= 2 &&
    (v.options.interval == null || (v.options.interval >= 2 && v.options.interval <= 600)) &&
    (v.options.target !== 'custom' || Number.isFinite(Date.parse(v.options.targetTime))))
  const open = (i: number) => { slot.set(i); clock.set(localTime(pane().options.targetTime)) }
  const slotList = () => panes().map((item, i) => ({
    id: String(i), i, title: title(item), detail: desc(item), name: arrangement().positions[i],
  }))
  const apply = () => {
    const items = panes()
    const what = slotList().map(it => it.name + ' · ' + it.title + '  ' + it.detail).join('\n')
    d.question('应用到「' + device.name + '」', layouts[count() - 1] + '\n' + what, () => p.apply(items))
  }
  return (
    <View style={{ gap: 12, padding: 12 }} class="bg-muted">
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <H2>{device.name + ' · 分屏设置'}</H2>
        <Small>{width + ' × ' + height + (device.client ? '' : ' · 模拟尺寸')}</Small>
        <Each of={layouts} key={name => name}>
          {(name) => (
            <Btn id={'wall-count-' + (layouts.indexOf(name()) + 1)} label={name()}
              primary={name() === layouts[count() - 1]} press={() => { choose(layouts.indexOf(name()) + 1); open(0) }} />
          )}
        </Each>
      </View>
      <View style={{ alignItems: 'center', padding: 8, borderRadius: 8, backgroundColor: '#091524' }}>
        <View style={{ width: width * factor, height: height * factor, position: 'relative' }}>
          <Each of={slotList()} key={value => value.id}>
            {(v) => (
              <View role="button" testID={'wall-slot-' + v().id} accessibilityLabel={v().name + ' · ' + v().title}
                focusable onPress={() => open(v().i)}
                style={{
                  position: 'absolute', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
                  top: factor * arrangement().sizes[v().i].y,
                  left: factor * arrangement().sizes[v().i].x,
                  width: factor * arrangement().sizes[v().i].w,
                  height: factor * arrangement().sizes[v().i].h,
                  backgroundColor: panes()[v().i].blank ? '#000000' : '#172F49',
                  borderWidth: 2, borderColor: slot() === v().i ? '#59DAC6' : '#091524', gap: 3,
                }}>
                <Text style={{ color: '#87DCCA', fontSize: 11 }}>{v().name}</Text>
                <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: 600 }}>{v().title}</Text>
                <Text style={{ numberOfLines: 1, textOverflow: 'ellipsis', color: '#C4D4E5', fontSize: 11 }}>{v().detail}</Text>
              </View>
            )}
          </Each>
        </View>
      </View>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Each of={slotList()} key={value => value.id}>
          {(v) => <Btn id={'wall-target-' + v().id} label={v().name} primary={slot() === v().i} press={() => open(v().i)} />}
        </Each>
        <Chip label={pane().blank ? '黑屏' : '显示中'} ok={!pane().blank} />
        <Btn id="wall-blank" label={pane().blank ? '恢复显示' : '临时黑屏'} press={() => edit({ blank: !pane().blank })} />
      </View>
      <Pick title="显示页面" id="wall-kind" items={p.choices} value={pane().type}
        set={kind => { edit({ ...empty(kind), scale: data().scalableTypes?.includes(kind) ? pane().scale : 1 }); clock.set('') }} />
      <If when={!!data().standingsTypes?.includes(pane().type)}>
        <Pick title="所属分榜" id="wall-board" items={[{ id: 'follow', name: '跟随默认分榜' }, ...rows(data().boards)]}
          value={pane().options.boardId || 'follow'} set={id => option('boardId', id === 'follow' ? undefined : id)} />
      </If>
      <If when={pane().type === 'resolver' && count() > 1}><Small>ICPC Tools · 原版 2D</Small></If>
      <If when={!!data().variants?.[pane().type] && (pane().type !== 'resolver' || count() === 1)}>
        <Pick title="显示样式" id="wall-variant" items={[{ id: 'default', name: '跟随默认' }, ...types(data().variants?.[pane().type])]}
          value={pane().options.variant ?? 'default'} set={id => option('variant', id === 'default' ? undefined : id)} />
      </If>
      <If when={pane().type === 'groups'}>
        <Pick title="分组方式" id="wall-source" items={[{ id: 'default', name: '跟随默认' }, ...types(data().groupSources)]}
          value={pane().options.source ?? 'default'} set={id => option('source', id === 'default' ? undefined : id)} />
      </If>
      <If when={pane().type === 'message'}>
        <View style={row}><Field id="wall-message" value={pane().options.text || ''} hint="公告文字，留空跟随默认"
          set={v => option('text', v || undefined)} /></View>
      </If>
      <If when={pane().type === 'countdown'}>
        <Pick title="倒计时目标" id="wall-time" items={types([['follow', '跟随默认'], ['start', '开赛'], ['end', '结束'], ['custom', '指定时间']])}
          value={pane().options.target || 'follow'} set={id => {
            edit({ options: { ...pane().options, target: id === 'follow' ? undefined : id, targetTime: undefined } })
            clock.set('')
          }} />
        <If when={pane().options.target === 'custom'}>
          <View style={row}><Field id="wall-datetime" hint="本地时间 YYYY-MM-DD HH:mm" value={clock()}
            set={v => {
              clock.set(v)
              const at = Date.parse(v.trim().replace(' ', 'T'))
              option('targetTime', Number.isFinite(at) ? new Date(at).toISOString() : undefined)
            }} /></View>
        </If>
      </If>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <If when={data().scalableTypes?.includes(pane().type)}>
          <Small>缩放 %</Small>
          <Field id="wall-scale" width={76} hint="100" value={String(Math.round(pane().scale * 100) || '')}
            set={v => edit({ scale: Number(v) / 100 })} />
        </If>
        <If when={interval()}>
          <Small>轮播秒数</Small>
          <Field id="wall-interval" width={88} hint={pane().type === 'scoreboard' ? '12' : '默认'}
            value={String(pane().options.interval ?? '')} set={v => option('interval', v ? Number(v) : undefined)} />
        </If>
      </View>
      <If when={!valid()}><Note warn text="请检查分区缩放、轮播间隔和指定时间。" /></If>
      <If when={arrangement().score < 0.4}><Note warn text="部分分区空间较小，请核对字号和显示内容。" /></If>
      <View style={row}>
        <Btn id="wall-save" primary disabled={d.busy() || !valid()} label="应用到此设备" press={apply} />
        <Btn label="取消" press={p.close} />
      </View>
    </View>
  )
}

export function WallRemote(p: Props & { device: RecordData }) {
  const slot = signal(0)
  const panes = () => activePanes(p.device)
  const index = () => Math.min(slot(), panes().length - 1)
  const position = (i: number) => p.device.client?.layout?.positions?.[i] || '第' + (i + 1) + '区'
  const send = (args: RecordData) => p.s.d.act('screens/devices', payload('', args), '已发送至「' + p.device.name + '」')
  function blank() {
    const items = panes().map((pane, i) => i === index() ? { ...pane, blank: !pane.blank } : pane)
    void send({ ...wallRequest(p.device), action: 'layout', panes: items })
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Each of={panes().map((pane, i) => ({ i, type: pane.type }))} key={item => String(item.i)}>
          {v => <Btn id={'wall-remote-' + v().i} label={position(v().i) + ' · ' + (p.s.d.data().labels?.[v().type] || v().type)}
            primary={index() === v().i} press={() => slot.set(v().i)} />}
        </Each>
      </View>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Btn id="wall-remote-blank" label={panes()[index()]?.blank ? '恢复显示' : '临时黑屏'} press={blank} />
        <Each of={['prev', 'pause', 'next', 'fullscreen', 'exit-fullscreen']} key={k => k}>
          {key => (
            <Btn label={({ prev: '上一页', pause: '暂停 / 继续', next: '下一页', fullscreen: '全屏', 'exit-fullscreen': '退出全屏' } as RecordData)[key()]}
              disabled={!p.device.online}
              press={() => void send({ action: 'key', id: p.device.id, revision: p.device.wall.revision, key: key(), pane: index() })} />
          )}
        </Each>
      </View>
      <If when={!!p.device.ack}>
        <Small>{(p.device.ack?.pane == null ? '整屏' : position(p.device.ack.pane)) + ' · ' +
          (p.device.ack?.message || (p.device.ack?.ok ? '已执行' : '未执行'))}</Small>
      </If>
    </View>
  )
}
