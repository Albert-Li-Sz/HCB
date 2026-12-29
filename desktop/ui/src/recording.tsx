import { EnableService, RecordingChoices } from './service-access'
import { cleanup, computed, signal, View } from 'nsh'
import { Btn, H2, Panel, row, Small } from './kit'
import { Field, Head, Line, Note, Pick, size, Stats, type Props } from './parts'
import {
  Actions,
  Choice,
  draft,
  Entry,
  Flag,
  numberField,
  SettingsBody,
  Tabs,
  type Draft,
} from './settings-form'
import { clock, payload, rows, type RecordData } from './workspace'

const endpoint = 'live/capture'
const fps = { 5: '5', 10: '10', 15: '15', 30: '30' }
const qualityNames: Record<string, string> = {
  low: '节省',
  standard: '标准',
  high: '高清',
  archiveHd: '高帧率',
}
const qualityHint = (q: RecordData) => q.height + 'p  ·  ' + q.fps + ' 帧/秒  ·  ' + q.kbps + ' kbps'
const rate = (v: number) => (Number.isFinite(v) ? v.toFixed(1) + ' Mbps' : '—')

// Send only changed sections. A disabled module can retain settings made when it was enabled.
export function capturePatch(changed: RecordData, current: RecordData, archive: boolean, clips: boolean) {
  const patch = { ...changed }
  if (patch.recording) {
    const saved = patch.recording
    patch.recording = { ...saved }
    for (const key of ['archive', 'clips']) {
      if (!(key === 'archive' ? archive : clips) && !current.monitorOnly) {
        delete patch.recording[key]
        continue
      }
      const track = saved[key]
      if (!track?.enabled) continue
      for (const source of ['screen', 'webcam']) {
        const q = track[source]
        if (q && (source === 'screen' || current.webcam) && Number(q.height) > current[source + 'Height'])
          throw Error(
            (key === 'archive' ? '全程录制' : '提交片段') +
              '的' +
              (source === 'screen' ? '屏幕' : '摄像头') +
              '画质超过采集分辨率。请调整后保存。',
          )
      }
    }
  }
  return patch
}

function Capture(p: { f: Draft }) {
  const f = p.f
  function screenProfile(archive: boolean) {
    const r = f.get('recording')
    f.change({
      enabled: true, webcam: false, webcamAudio: false, monitorOnly: !archive, allowBroadcast: false, screenDuringContest: false,
      recording: { ...r, clips: { ...r.clips, enabled: false }, archive: { ...r.archive, enabled: archive } },
    })
  }
  function restrict(on: boolean) {
    const r = f.get('recording')
    if (!on) {
      f.set('monitorOnly', false)
      return
    }
    f.change({
      monitorOnly: true,
      allowBroadcast: false,
      screenDuringContest: false,
      recording: { ...r, archive: { ...r.archive, enabled: false }, clips: { ...r.clips, enabled: false } },
    })
  }
  return (
    <View style={{ gap: 12 }}>
      <Panel>
        <Line title="仅使用屏幕" hint={'关闭正面摄像头、麦克风、提交片段和公开直播。保存后生效。' +
          (f.d.data().rear ? '独立后置机位仍按参赛设置监考。' : '')}>
          <Btn id="screen-watch" label="只看屏幕" press={() => screenProfile(false)} disabled={f.d.busy()} />
          <If when={f.d.feature('recording')}>
            <Btn id="screen-record" label="只录屏幕" press={() => screenProfile(true)} disabled={f.d.busy()} />
          </If>
        </Line>
        <Flag f={f} path="enabled" title="启用本场采集" hint="选手确认并授予系统权限后开始采集。" />
        <Flag f={f} path="prompt" title="网页参赛时提示采集" />
        <Flag
          f={f}
          path="monitorOnly"
          title="仅用于监考"
          hint="开启后同时撤销公开直播和两类录像授权。关闭后需分别重新授权。"
          change={restrict}
        />
        <If when={!f.get('monitorOnly') && f.d.feature('live')}>
          <Flag f={f} path="allowBroadcast" title="允许导播使用采集画面" />
          <If when={f.get('allowBroadcast')}>
            <Flag
              f={f}
              path="screenDuringContest"
              title="赛中允许公开选手屏幕"
              hint="屏幕可能包含解题代码。观众含参赛选手时建议关闭。"
            />
          </If>
        </If>
      </Panel>
      <If when={f.d.manager() && !f.d.feature('live')}>
        <EnableService d={f.d} feature="live" />
      </If>
      <If when={f.d.manager() && !f.d.feature('recording')}>
        <EnableService d={f.d} feature="recording" />
      </If>
      <H2>屏幕</H2>
      <Panel>
        <Choice f={f} path="screenHeight" title="分辨率" numeric options={{ 720: '720p', 1080: '1080p' }} />
        <Choice f={f} path="screenFps" title="采集帧率（帧/秒）" numeric options={fps} />
      </Panel>
      <H2>摄像头与声音</H2>
      <Panel>
        <Flag f={f} path="webcam" title="采集摄像头" change={on => f.change(on ? { webcam: true } : { webcam: false, webcamAudio: false })} />
        <If when={!!f.get('webcam')}>
          <Flag f={f} path="webcamAudio" title="同时采集麦克风" hint="麦克风音频随摄像头画面传输。" />
          <Choice
            f={f}
            path="webcamHeight"
            title="分辨率"
            numeric
            options={{ 360: '360p', 480: '480p', 720: '720p', 1080: '1080p' }}
          />
          <Choice f={f} path="webcamFps" title="采集帧率（帧/秒）" numeric options={fps} />
        </If>
      </Panel>
    </View>
  )
}

function Quality(p: { f: Draft; kind: 'archive' | 'clips'; camera?: boolean }) {
  const f = p.f
  const path = 'recording.' + p.kind + '.' + (p.camera ? 'webcam' : 'screen')
  const name = () => (p.kind === 'archive' ? 'archive' : 'clip') + (p.camera ? 'Webcam' : 'Screen')
  const presets = () => f.d.data().presets?.[name()] || {}
  const quality = () => f.get(path)
  const options = computed(() => ({
    ...(p.camera ? { off: '不录制' } : {}),
    ...Object.fromEntries(Object.keys(presets()).map((k) => [k, qualityNames[k] || k])),
    custom: '自定义',
  }))
  function select(key: string) {
    if (key === 'off') {
      f.set(path, null)
      return
    }
    const [height, frames, kbps] = presets()[key === 'custom' ? 'standard' : key]
    f.set(path, { height, fps: frames, kbps, ...(key === 'custom' ? quality() : {}), preset: key })
  }
  return (
    <View style={{ gap: 8 }}>
      <Panel>
        <View style={{ gap: 8, padding: 13 }}>
          <H2>{(p.camera ? '摄像头' : '屏幕') + (quality() ? '   ·   ' + qualityHint(quality()) : '')}</H2>
          <Tabs id={path} options={options()} active={quality()?.preset || 'off'} select={select} />
        </View>
        <If when={quality()?.preset === 'custom'}>
          <Entry
            f={f}
            path={path + '.height'}
            title="高度（像素）"
            hint="120 到 2160，不能超过采集分辨率。"
          />
          <Entry f={f} path={path + '.fps'} title="帧率（帧/秒）" hint="0.1 到 60" />
          <Entry f={f} path={path + '.kbps'} title="码率（kbps）" hint="10 到 20000" />
        </If>
      </Panel>
    </View>
  )
}

function Track(p: { f: Draft; kind: 'archive' | 'clips' }) {
  const f = p.f
  const path = () => 'recording.' + p.kind + '.enabled'
  const archive = () => p.kind === 'archive'
  const blocked = () => !f.d.feature(archive() ? 'recording' : 'reactions')
  return (
    <View style={{ gap: 12 }}>
      <If when={blocked()}>
        <EnableService d={f.d} feature={archive() ? 'recording' : 'reactions'} />
      </If>
      <If when={f.get('monitorOnly')}>
        <Note text="当前仅用于监考。请先在本页的采集设置中关闭此限制，再单独授权录制。" />
      </If>
      <If when={!blocked() && !f.get('monitorOnly')}>
        <Panel>
          <Flag
            f={f}
            path={path()}
            title={archive() ? '全程录制' : '录制提交片段'}
            hint={
              archive() ? '按 60 秒分段保存到本场 Relay。' : '按提交和评测结果保留片段，供 Reaction 渲染。'
            }
          />
          <If when={!archive()}>
            <Choice
              f={f}
              path="recording.clips.scope"
              title="保留范围"
              options={{ all: '全部提交', accepted: '仅通过', first: '仅一血' }}
            />
            <Entry f={f} path="recording.clips.beforeSeconds" title="提交前（秒）" hint="单段最长 120 秒。" />
            <Entry f={f} path="recording.clips.afterAcceptedSeconds" title="通过后（秒）" />
            <If when={f.get('recording.clips.scope') === 'all'}>
              <Entry f={f} path="recording.clips.afterOtherSeconds" title="其他结果公布后（秒）" />
            </If>
          </If>
        </Panel>
        <Quality f={f} kind={p.kind} />
        <If when={f.get('webcam')}>
          <Quality f={f} kind={p.kind} camera />
        </If>
        <If when={!f.get('webcam')}>
          <Note text="摄像头采集已关闭，本场仅录制屏幕。" />
        </If>
      </If>
    </View>
  )
}

function Capacity(p: { f: Draft }) {
  const f = p.f,
    d = f.d
  const result = signal<RecordData | null>(null)
  const current = () => (result()?.source === f.value() ? result() : null)
  const usage = () => current()?.estimate
  const venue = () => current()?.venue
  const watchOnly = () => !!f.get('monitorOnly') || (!d.feature('recording') && !d.feature('reactions'))
  const utilization = () => venue() ? venue().utilization : usage()?.utilization
  function estimate() {
    const source = f.value()
    const { screenHeight, webcamHeight, webcam } = source
    const recording = {
      ...source.recording,
      archive: {
        ...source.recording.archive,
        enabled: d.feature('recording') && source.recording.archive.enabled,
      },
      clips: { ...source.recording.clips, enabled: d.feature('reactions') && source.recording.clips.enabled },
    }
    void d.perform(
      async () => {
        const plan = await d.post(
          watchOnly() ? endpoint : endpoint + '/recordings',
          payload(watchOnly() ? 'capacity' : 'estimate', {
            recording,
            profile: { screenHeight, webcamHeight, webcam, enabled: source.enabled, webcamAudio: source.webcamAudio, monitorOnly: source.monitorOnly },
          }),
        )
        result.set({ ...plan, source })
      },
      '',
      false,
    )
  }
  return (
    <View style={{ gap: 12 }}>
      <Panel>
        <Line title="按当前设置估算" hint="按并发电脑和实际监看路数计算。估算不会启用摄像头、录制或公开画面。">
          <Btn
            id="estimate"
            label={d.busy() ? '正在估算…' : '估算容量'}
            disabled={d.busy()}
            press={estimate}
          />
        </Line>
      </Panel>
      <If when={!!usage()}>
        <H2>
          {(venue()?.planned ? '预计 ' : '') + String(venue()?.teams ?? current()?.stats.teams) +
            ' 队 · ' +
            (current()?.stats.seconds / 3600).toFixed(1) +
            ' 小时' +
            (usage()?.real ? ' · 含实际提交' : ' · 赛前预估')}
        </H2>
        <If when={!!venue()}>
          <Stats items={[
            ['并发机位', String(venue()?.stations) + ' 台'],
            ['同时监看', String(venue()?.sources) + ' 路'],
            ['建议上行', rate(venue()?.requiredMbps)],
            ['Relay 出口', venue()?.relay ? rate(venue()?.relayOutMbps) : '实时直连'],
          ]} />
          <Note text={(venue()?.people ? '预计 ' + venue()?.people + ' 人。' : '') +
            (venue()?.planned ? '当前报名 ' + venue()?.registered + ' 队。' : '') +
            '每路 ' + venue()?.viewers + ' 个观看端，实时上行 ' + rate(venue()?.liveMbps) +
            '。预算已预留 ' + venue()?.reserve + '%。' + (venue()?.diskBytes ? '建议磁盘可用 ' + size(venue()?.diskBytes) + '，含 2 GiB 停写保护。' : '') +
            (venue()?.rear ? '独立后置只计监看流量，不录像。' : '')} />
          <Each of={(venue()?.warnings || []) as string[]} key={v => v}>{v => <Note text={v()} warn />}</Each>
        </If>
        <Stats
          items={[
            ['预计占用', size(usage()?.storageBytes)],
            ['Relay 可用', size(current()?.freeBytes)],
            ['录像平均', rate(usage()?.averageMbps)],
            ['录像峰值', rate(usage()?.peakMbps)],
          ]}
        />
        <If when={usage()?.storageBytes === 0}>
          <Note text="没有启用的录像通道，预计不产生录像文件。" />
        </If>
        <If when={current()?.freeBytes != null && current()?.freeBytes < (venue()?.diskBytes ?? usage()?.storageBytes)}>
          <Note warn text="当前节点可用空间不足，请调整画质或更换节点。" />
        </If>
        <If when={utilization() != null}>
          <Note
            warn={utilization() >= 0.8}
            text={
              '预计占上行带宽的 ' +
              (utilization() * 100).toFixed(1) +
              '%。' +
              (utilization() >= 0.8 ? '建议降低画质或提高可用带宽。' : '')
            }
          />
        </If>
      </If>
      <H2>场地与监看</H2>
      <Panel>
        <If when={!!f.get('recording.planning.venue')}>
          <Entry f={f} path="recording.planning.venue.people" title="预计人数" hint="只作记录，一队共用一台电脑按 1 个机位算。" placeholder="可留空" />
          <Entry f={f} path="recording.planning.venue.teams" title="预计队数" hint="队数取预计与已报名中的较大值。填写后，提交片段预算取预估与实测中的较大值。" placeholder="按报名数" />
          <Entry f={f} path="recording.planning.venue.stations" title="并发机位" hint="同时答题的电脑数，留空按队伍数。" placeholder="按队伍数" />
        </If>
        <Entry f={f} path="recording.planning.uplinkMbps" title="场地上行带宽（Mbps）" placeholder="可留空" />
        <If when={!!f.get('recording.planning.venue')}>
          <Entry f={f} path="recording.planning.venue.relayOutMbps" title="Relay 出口带宽（Mbps）" placeholder="可留空" />
          <Entry f={f} path="recording.planning.venue.viewers" title="每路观看端数" hint="同一路画面同时发给几台监看或导播设备。" />
          <Entry f={f} path="recording.planning.venue.reserve" title="带宽和空间预留（%）" />
        </If>
      </Panel>
      <If when={!!f.get('recording.planning.venue')}>
        <H2>实时画面</H2>
        <Note text="填写同时监看的不同来源数，不看填 0。各路码率用于预算，请按现场试测调整。此处不改变采集授权。" />
        <Panel>
          <Entry f={f} path="recording.planning.venue.screens" title="同时监看屏幕路数" placeholder="待核对" />
          <Entry f={f} path="recording.planning.venue.screenKbps" title="每路屏幕（kbps）" />
          <If when={!!f.get('webcam')}>
            <Entry f={f} path="recording.planning.venue.fronts" title="同时监看正面路数" placeholder="待核对" />
            <Entry f={f} path="recording.planning.venue.frontKbps" title="每路正面（kbps）" />
          </If>
          <If when={!!d.data().rear}>
            <Entry f={f} path="recording.planning.venue.rears" title="同时监看后置路数" hint="仅在 CC 需要独立后置时计入。" placeholder="待核对" />
            <Entry f={f} path="recording.planning.venue.rearKbps" title="每路后置（kbps）" />
          </If>
        </Panel>
      </If>
      <If when={!watchOnly()}>
      <H2>录像估算参数</H2>
      <Panel>
        <Entry f={f} path="recording.planning.submissionsPerTeam" title="预计每队提交次数" />
        <Entry f={f} path="recording.planning.acceptedPerTeam" title="预计每队通过次数" />
        <Entry
          f={f}
          path="recording.planning.peakFactor"
          title="峰值系数"
          hint="有匹配的试录结果时优先使用实测值。"
        />
        <Flag f={f} path="recording.autoDowngrade" title="带宽不足时自动降低录制画质" />
      </Panel>
      </If>
    </View>
  )
}

function Trial(p: { f: Draft }) {
  const f = p.f,
    d = f.d,
    path = endpoint + '/tests'
  const data = signal<RecordData>({}),
    busy = signal(false),
    error = signal(''),
    target = signal('')
  const mode = signal('device'),
    duration = signal('3'),
    interval = signal('180'),
    invalid = signal('')
  const devices = computed(() =>
    rows(data().devices).map((v) => ({
      id: v.id,
      name: [v.seat, v.name].filter(Boolean).join(' · ') || v.id,
    })),
  )
  const selected = () => devices().find((x) => x.id === target())
  let stopped = false,
    timer: ReturnType<typeof setTimeout> | undefined
  async function load() {
    if (stopped || busy()) return
    if (timer) clearTimeout(timer)
    busy.set(true)
    try {
      const next = await d.get(path)
      if (stopped) return
      data.set(next)
      error.set('')
      if (rows(next.tests).some((t) => !t.endedAt)) timer = setTimeout(load, 5000)
    } catch (e) {
      if (!stopped) error.set((e as Error).message)
    } finally {
      if (!stopped) busy.set(false)
    }
  }
  cleanup(() => {
    stopped = true
    if (timer) clearTimeout(timer)
  })
  void load()
  const single = () => mode() === 'device'
  const disk = signal<RecordData | null>(null)
  const speed = (v: number) => (Number.isFinite(v) ? v.toFixed(1) + ' MB/s' : '—')
  const checkDisk = async () => {
    disk.set(null)
    await d.perform(async () => {
      const result = await d.post(path, payload('storage', { relayId: d.data().relay?.selected }))
      if (!stopped) disk.set(result)
    }, '存储读写检查完成', false)
  }
  const reason = () => {
    if (f.base()) return '请先保存采集与录像设置，试录将使用已保存的参数。'
    if (!f.get('enabled') || f.get('monitorOnly')) return '请先开启采集并关闭「仅用于监考」。'
    if (!d.data().relay?.online) return '试录需要在线的 HCB Relay。'
    if (!single() && !(f.get('recording.archive.enabled') || f.get('recording.clips.enabled')))
      return '全场测试需要启用至少一种录制。'
    if (!devices().length) return '暂无可试录的在线设备。'
    return ''
  }
  function start() {
    try {
      const device = selected()
      const ids = single() ? (device ? [device.id] : []) : devices().map((v) => v.id)
      if (reason() || !ids.length) return
      const seconds = single() ? 30 : 60 * numberField(duration(), '测试分钟数', 3, 15, true)
      const body = payload('start', {
        relayId: d.data().relay?.selected,
        kind: single() ? 'device' : 'venue',
        deviceIds: ids,
        durationSeconds: seconds,
        intervalSeconds: single() ? 180 : numberField(interval(), '触发间隔', 5, 3600, true),
        mode: mode() === 'peak' ? 'peak' : 'normal',
      })
      d.question(
        '确认开始试录',
        (single() ? device?.name : '已列出的 ' + ids.length + ' 台在线设备') +
          ' 将按已保存的采集设置试录 ' +
          seconds +
          ' 秒。测试会占用上行带宽，结束后自动清理试录文件。',
        async () => {
          if (await d.perform(() => d.post(path, body), '试录已开始', false)) await load()
        },
      )
    } catch (e) {
      invalid.set((e as Error).message)
    }
  }
  return (
    <View style={{ gap: 12 }}>
      <Panel>
        <Line title="中转存储" hint={d.data().relay?.online
            ? '在当前节点写入并读回 50 MiB 临时数据，随后自动清理。无需连接摄像头。'
            : '请先连接在线的 HCB Relay。'}>
          <Btn id="probe-storage" label="检查读写" disabled={d.busy() || !d.data().relay?.online} press={() => void checkDisk()} />
        </Line>
        <If when={!!disk()?.storage && disk()?.relayId === d.data().relay?.selected}>
          <Small>{'写入 ' + speed(disk()?.storage?.writeMBps) + '　·　读回 ' + speed(disk()?.storage?.readMBps) +
            '　·　' + clock(disk()?.storage?.at)}</Small>
        </If>
      </Panel>
      <Panel>
        <Line title="试录设备" hint={busy() ? '正在读取…' : devices().length + ' 台在线'}>
          <Btn label="刷新设备与结果" disabled={busy()} press={() => void load()} />
        </Line>
        <View style={{ padding: 13, gap: 12 }}>
          <Tabs
            id="test-mode"
            active={mode()}
            options={{ device: '单机 30 秒', normal: '全场常规', peak: '全场峰值' }}
            select={(k) => {
              mode.set(k)
              invalid.set('')
            }}
          />
          <If when={single()}>
            <Pick
              id="test-device"
              title="目标机位"
              items={devices()}
              value={target()}
              set={(id) => target.set(id)}
            />
          </If>
          <If when={!single()}>
            <View style={{ ...row, flexWrap: 'wrap' }}>
              <H2>时长（分钟）</H2>
              <Field
                width={88}
                id="minutes"
                value={duration()}
                set={(v) => {
                  duration.set(v)
                  invalid.set('')
                }}
                hint="3–15"
              />
              <H2>间隔（秒）</H2>
              <Field
                width={96}
                id="seconds"
                value={interval()}
                set={(v) => {
                  interval.set(v)
                  invalid.set('')
                }}
                hint="5–3600"
              />
            </View>
          </If>
          <If when={!!error() || !!invalid() || (!busy() && !!reason())}>
            <Note warn={!!error() || !!invalid()} text={error() || invalid() || reason()} />
          </If>
          <View style={row}>
            <Btn
              id="start-test"
              primary
              label="开始试录"
              disabled={!!error() || !!reason() || busy() || d.busy() || (single() && !selected())}
              press={start}
            />
          </View>
        </View>
      </Panel>
      <If when={!!rows(data().tests).length}>
        <H2>最近试录</H2>
        <Panel>
          <Each of={rows(data().tests)} key={(x) => x.id}>
            {(x) => (
              <Line
                title={(x().kind === 'device' ? '单机' : '全场') + ' · ' + clock(x().startedAt) +
                  (x().currentRoute === false ? ' · 历史线路' : '')}
                hint={x().count + ' 台 · ' + x().durationSeconds + ' 秒 · 峰值 ' + rate(x().peakMbps)}
                warn={!!x().endedAt && !x().passed}
              >
                <H2>
                  {!x().endedAt
                    ? '进行中'
                    : x().passed
                      ? '通过'
                      : '未通过 · 异常 ' + (x().failed || 0) + ' 台'}
                </H2>
              </Line>
            )}
          </Each>
        </Panel>
      </If>
    </View>
  )
}

function Relay(p: { f: Draft }) {
  const d = p.f.d,
    relay = () => d.data().relay
  const plan = () => relay().plan || {}
  const locked = () => d.busy() || relay().ended || !!p.f.base()
  function change(standby: string, automatic: boolean) {
    const data = { primary: plan().primary, standby, automatic }
    const request = payload('relay', {
      previous: relay().selected, id: relay().selected, revision: plan().revision, plan: data,
    })
    const save = () => void d.act(endpoint, request, '已更新本场主备中转')
    if (automatic && (!plan().automatic || standby !== plan().standby))
      d.question('启用自动接管', '仅本场生效。主节点连续三次不可用且备用可用时，采集与监看会重新连接。录像或片段采集还会检查磁盘是否可写。恢复后需手动切回。', save)
    else save()
  }
  function switchTo(node: RecordData) {
    const replace = !!plan().standby && ![plan().primary, plan().standby].includes(node.id)
    const fallback = rows(relay().nodes).some(x => x.id === relay().selected) ? relay().selected : ''
    const request = payload('relay', {
      previous: relay().selected, id: node.id, revision: plan().revision,
      ...(replace ? {plan:{primary:node.id, standby:fallback, automatic:false}} : {}),
    })
    d.question(
      (replace ? '更换主节点为「' : '切换到「') + node.name + '」',
      (replace ? (fallback ? '当前节点改为备用，接管方式恢复为手动。' : '当前节点不可用，切换后需要重新设置备用节点。') : '') +
      '本场现有设备将重新连接，期间画面可能短暂中断。节点不可用时保留原线路。',
      () => void d.act(endpoint, request, '已切换本场中转节点'),
    )
  }
  return (
    <View style={{ gap: 12 }}>
      <If when={!!plan().warning}><Note warn text={plan().warning} /></If>
      <Panel>
        <Line title="本场视频中转" hint="每场使用一台 Relay。使用中转后不会自动回退直连。" />
        <Each of={rows(relay().nodes)} key={(x) => x.id}>
          {(x) => (
            <Line
              title={x().name}
              hint={[
                plan().primary === x().id && (plan().primaryOnline ? '主节点在线' : '主节点离线'),
                plan().standby === x().id && (plan().standbyOnline ? '备用在线' : '备用离线'),
                plan().recordingRequired && plan().primary === x().id && plan().primaryOnline && plan().primaryRecordingReason,
                plan().recordingRequired && plan().standby === x().id && plan().standbyOnline && plan().standbyRecordingReason,
                relay().selected === x().id && '正在使用',
              ].filter(Boolean).join(' · ')}
            >
              <If when={plan().primary && plan().primary !== x().id && !plan().onStandby}>
                <Btn id={'standby-' + x().id} disabled={locked()}
                  label={plan().standby === x().id ? '取消备用' : '设为备用'}
                  press={() => change(plan().standby === x().id ? '' : x().id, false)} />
              </If>
              <Btn
                id={'relay-' + x().id}
                label={relay().selected === x().id ? '使用中' : plan().standby === x().id ? '接管' : plan().primary === x().id ? '切回主节点' : plan().standby ? '更换主节点' : '切换'}
                disabled={locked() || relay().selected === x().id}
                press={() => switchTo(x())}
              />
            </Line>
          )}
        </Each>
      </Panel>
      <If when={!!plan().standby}>
        <Panel>
          <Line title={plan().automatic ? '自动接管已开启' : '由管理员手动接管'}
            hint="赛中每 10 秒检查一次。只会从主节点切换到备用节点。已录录像留在原节点。">
            <Btn id="relay-auto" label={plan().automatic ? '改为手动' : '开启自动接管'}
              disabled={locked()} press={() => change(plan().standby, !plan().automatic)} />
          </Line>
          <If when={!!plan().onStandby}>
            <Line title="正在使用备用节点" hint="升为主节点后保留当前连接，移除原来的主节点并回到手动接管。">
              <Btn id="relay-promote" label="升为主节点" disabled={locked()} press={() =>
                d.question('将当前节点升为主节点', '原主节点将移出本场配置，可稍后重新设置备用节点。', () =>
                  void d.act(endpoint, payload('relay', {
                    previous:relay().selected, id:relay().selected, revision:plan().revision,
                    plan:{primary:relay().selected,standby:'',automatic:false},
                  }), '已将当前节点设为主节点'))} />
            </Line>
          </If>
          <If when={!!plan().switchedAt}>
            <Line title={plan().lastAutomatic ? '最近一次自动接管' : '最近一次人工切换'} hint={clock(plan().switchedAt)} />
          </If>
        </Panel>
      </If>
      <If when={relay().ended}>
        <Note text="比赛已结束，中转节点已锁定。" />
      </If>
      <If when={!!p.f.base()}>
        <Note text="切换中转节点前请先保存或还原本页修改。" />
      </If>
      <If when={!rows(relay().nodes).length}>
        <Note text="请系统管理员在 Hydro 添加视频中转，试录和保存录像均需要中转。" />
      </If>
      <Note text={'已配置 ' + d.data().networkCount + ' 组 STUN/TURN 服务。网络凭据在 Hydro 管理。'} />
    </View>
  )
}

export function Recording(p: Props) {
  const s = p.s,
    d = s.d,
    v = d.data,
    tab = signal(s.startTab() || 'capture')
  const f = draft(
    d,
    () => v().settings || {},
    () => v().versions || {},
  )
  const relay = () => v().relay
  const canRecord = () => d.feature('recording') || d.feature('reactions')
  const enabled = () =>
    (d.feature('recording') && f.get('recording.archive.enabled')) ||
    (d.feature('reactions') && f.get('recording.clips.enabled'))
  const subtitle = computed(() => {
    const name = rows(relay()?.nodes).find((n) => n.id === relay()?.selected)?.name || 'Relay'
    const route = relay()?.enabled ? name + (relay()?.online ? ' 在线' : ' 离线') : '实时画面直连'
    const mode = !f.get('enabled')
      ? '采集未开启'
      : f.get('monitorOnly')
        ? '仅监考'
        : enabled()
          ? '采集与录制'
          : '实时采集'
    const next = !f.get('enabled') ? '先选择采集设备和用途' : relay()?.enabled && !relay()?.online
      ? '先恢复中转连接' : enabled() ? '保存后在「试录」核对画面和回执' : '在监看页核对授权设备'
    return mode + ' · ' + route + ' · ' + next
  })
  function save() {
    try {
      const patch = capturePatch(f.delta(), f.value(), d.feature('recording'), d.feature('reactions'))
      const body = payload('settings', {
        settings: patch,
        versions: f.versions(),
        reason: 'Desktop 采集与录像设置',
      })
      const run = () => void f.save(endpoint, body, '采集与录像设置已更新')
      const changed =
        patch.enabled !== undefined ||
        patch.monitorOnly !== undefined ||
        patch.allowBroadcast !== undefined ||
        patch.screenDuringContest !== undefined ||
        patch.webcam !== undefined ||
        patch.webcamAudio !== undefined ||
        ['archive', 'clips'].some(
          (k) => f.base()?.value.recording[k].enabled !== f.get('recording.' + k + '.enabled'),
        )
      const scope = [
        '屏幕',
        f.get('webcam') && '摄像头',
        f.get('webcam') && f.get('webcamAudio') && '麦克风',
      ].filter(Boolean)
      const archive = d.feature('recording') && f.get('recording.archive.enabled')
      const clips = d.feature('reactions') && f.get('recording.clips.enabled')
      const broadcast = d.feature('live') && f.get('allowBroadcast') && !f.get('monitorOnly')
      if (changed)
        d.question(
          '确认本场采集范围',
          (f.get('enabled') ? '采集' : '暂停采集，保留以下配置。') +
            scope.join('、') +
            '。' +
            (archive || clips
              ? '保存' + [archive && '全程录像', clips && '提交片段'].filter(Boolean).join('和') + '。'
              : '不保存录像。') +
            (broadcast
              ? '允许导播使用画面' + (f.get('screenDuringContest') ? '，包括赛中屏幕。' : '，赛中屏幕除外。')
              : '禁止用于公开直播。'),
          run,
        )
      else run()
    } catch (e) {
      d.error.set((e as Error).message)
    }
  }
  return (
    <View style={{ flex: 1, gap: 12 }}>
      <If when={!v().presets || !v().settings?.recording || !relay()?.nodes}>
        <Head title="采集与录像" />
        <Note warn text="当前插件未提供桌面采集配置接口，请升级 HCB Plugin 后刷新。" />
      </If>
      <If when={!!v().presets && !!v().settings?.recording && !!relay()?.nodes}>
        <Actions form={f} title="采集与录像" hint={subtitle()} save={save} />
        <Tabs
          id="rec"
          options={{
            capture: '采集',
            archive: '全程录制',
            clips: '提交片段',
            capacity: '容量估算',
            trial: '试录',
            relay: '中转节点',
          }}
          active={tab()}
          select={(k) => tab.set(k)}
        />
        <SettingsBody section={tab()}>
          <If when={tab() !== 'relay' && enabled() && !relay()?.online}>
            <Note warn text="录像需要在线的 Relay。请检查中转节点，或关闭录像后仅使用实时画面。" />
          </If>
          <If when={tab() === 'capture'}>
            <Capture f={f} />
          </If>
          <If when={tab() === 'archive'}>
            <Track f={f} kind="archive" />
          </If>
          <If when={tab() === 'clips'}>
            <Track f={f} kind="clips" />
          </If>
          <If when={tab() === 'trial' && !canRecord()}>
            <RecordingChoices d={d} />
          </If>
          <If when={tab() === 'capacity'}>
            <Capacity f={f} />
          </If>
          <If when={tab() === 'trial' && canRecord()}>
            <Trial f={f} />
          </If>
          <If when={tab() === 'relay'}>
            <Relay f={f} />
          </If>
        </SettingsBody>
      </If>
    </View>
  )
}
