import { signal, View } from 'nsh'
import { Btn, fill, H2, Panel, row, Small } from './kit'
import { releaseAt, settingsValid, type LabDeviceData, type LabDeviceSettings } from './lab-devices-model'
import { confirmLab, labPath } from './lab-model'
import { Field, Note, type Props } from './parts'
import { draft } from './settings-form'
import { clock } from './workspace'

export function LabDeviceSettingsPanel(p: Props & { data: Partial<LabDeviceData>; settings: LabDeviceSettings }) {
  const d = p.s.d
  const editing = signal(false)
  const canEdit = () => !!p.data.permissions?.manage
  const form = draft(d, () => ({ ...p.settings, minutes: String(p.settings.minutes) }), () => ({ revision: p.data.revision }))
  const value = () => form.value() as Omit<LabDeviceSettings, 'minutes'> & { minutes: string }
  const minutes = () => value().gate === 'auto' ? value().minutes : String(p.settings.minutes)
  const earliest = () => releaseAt(p.data.beginAt, Number(minutes()))
  const valid = () => settingsValid(value().title, value().english, minutes())
    && (value().gate === 'manual' || !p.data.beginAt || !!earliest())
  const disabled = () => !canEdit() || d.busy() || !valid() || form.stale() || !form.base()
  const releaseLabel = () => {
    if (p.settings.gate === 'manual') return '由工作人员决定开放时间'
    const time = releaseAt(p.data.beginAt, p.settings.minutes)
    return time ? '桌面定时开放 ' + clock(time) : '等待设置开赛时间'
  }

  function save() {
    const revision = p.data.revision
    if (disabled() || revision === undefined) return
    const { title, english, gate, policy } = value()
    const settings: LabDeviceSettings = { title: title.trim(), english: english.trim(), gate, policy, minutes: Number(minutes()) }
    if (value().kiosk || p.settings.kiosk) settings.kiosk = !!value().kiosk
    const beginAt = p.data.beginAt
    const apply = async () => {
      if (!canEdit() || d.busy() || form.stale()) return
      if (gate === 'auto' && beginAt !== p.data.beginAt) {
        d.error.set('开赛时间已更新，请核对新的开放时间后保存。')
        return
      }
      if (await d.act(labPath, { revision, action: 'settings', settings }, '已保存配机和放行设置')) {
        form.reset()
        editing.set(false)
      }
    }
    const switchMode = !!settings.kiosk !== !!p.settings.kiosk
    if (switchMode || settings.gate !== p.settings.gate || (gate === 'auto' && settings.minutes !== p.settings.minutes)) {
      const at = earliest()
      const plan = gate === 'manual' ? '尚未打开桌面的机位将按手动放行处理。'
        : at ? '定时开放时间将更新为 ' + clock(at) + '。' : '将按新的提前分钟数计算开放时间。'
      const now = p.data.now ?? 0
      const note = !switchMode ? '' : settings.kiosk
        ? '仅允许强制候赛或校方交接的机器新配座和入场。请在本机启用，已经打开的比赛桌面不变。'
        : '允许普通全屏设备配座和入场。已在强制候赛的设备仍需放行。'
      confirmLab(d, revision, '应用桌面放行计划', note + plan
        + (gate === 'auto' && at && now && at <= now ? '开放时间已经到达；保存后符合条件的机位可以开放。' : '')
        + '逐机暂缓或提前放行继续生效。', () => void apply())
    } else void apply()
  }

  return (
    <Panel>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={row}>
          <View style={fill}><H2>候赛和入场设置</H2></View>
          <If when={canEdit() && !editing()}>
            <Btn id="lab-device-settings-edit" label="编辑设置" disabled={d.busy()} press={() => editing.set(true)} />
          </If>
        </View>
        <View style={{ ...row, flexWrap: 'wrap', gap: 12 }}>
          <Small>{p.settings.policy === 'auto' ? '按座位自动登录' : '混合登录'}</Small>
          <Small>{p.settings.kiosk ? '要求强制全屏候赛' : '允许普通全屏'}</Small>
          <Small>{releaseLabel()}</Small>
          <Small>{p.data.beginAt ? '开赛 ' + clock(p.data.beginAt) : '尚无开赛时间'}</Small>
        </View>
        <If when={editing() && canEdit()}>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <View style={{ ...fill, flexBasis: 180, gap: 4 }}>
              <Small>中文比赛名</Small>
              <Field id="lab-waiting-name" hint="中文比赛名" value={value().title} set={v => form.set('title', v)} />
            </View>
            <View style={{ ...fill, flexBasis: 180, gap: 4 }}>
              <Small>英文比赛名</Small>
              <Field id="lab-waiting-english" hint="英文比赛名" value={value().english} set={v => form.set('english', v)} />
            </View>
          </View>
          <Small>登录方式</Small>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Btn id="lab-policy-auto" label="自动登录" primary={value().policy === 'auto'} press={() => form.set('policy', 'auto')} />
            <Btn id="lab-policy-mixed" label="混合登录" primary={value().policy === 'mixed'} press={() => form.set('policy', 'mixed')} />
          </View>
          <Small>候赛方式</Small>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Btn id="lab-kiosk-normal" label="允许普通全屏" primary={!value().kiosk} press={() => form.set('kiosk', false)} />
            <Btn id="lab-kiosk-required" label="要求强制全屏" primary={!!value().kiosk} press={() => form.set('kiosk', true)} />
          </View>
          <If when={!!value().kiosk}>
            <Note text="请先使用 HTTPS，在机房电脑上运行 hcb-agent doctor --kiosk。Windows 使用 Edge 独立桌面，Ubuntu 需预装 HCB 机房候赛登录会话。设置只核对设备回报，不会远程锁定电脑。" />
          </If>
          <Small>桌面放行</Small>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Btn id="lab-gate-auto" label="定时开放" primary={value().gate === 'auto'} press={() => form.set('gate', 'auto')} />
            <Btn id="lab-gate-manual" label="手动开放" primary={value().gate === 'manual'} press={() => form.set('gate', 'manual')} />
            <If when={value().gate === 'auto'}>
              <Field id="lab-release-minutes" hint="提前分钟数" value={value().minutes} width={130}
                set={v => form.set('minutes', v)} />
              <Small>{valid() && earliest() ? '开放 ' + clock(earliest()) : '按开赛时间计算，0 分钟表示同时开放'}</Small>
            </If>
          </View>
          <If when={!valid()}><Note warn text="请核对双语名称和放行分钟数。分钟数须为非负整数。" /></If>
          <If when={form.stale()}><Note warn text="机房设置版本已更新，请重新读取后修改。" /></If>
          <View style={{ ...row, flexWrap: 'wrap' }}>
            <Btn id="lab-device-settings-save" label="保存设置" primary disabled={disabled()} press={save} />
            <Btn label={form.stale() ? '重新读取' : '取消'} disabled={d.busy()} press={() => form.leave(() => editing.set(false))} />
          </View>
        </If>
      </View>
    </Panel>
  )
}
