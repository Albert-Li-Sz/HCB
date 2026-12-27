import { signal, View } from 'nsh'
import { Btn, H2, row } from './kit'
import { labAssetSummary, type LabAsset, validateLabAsset } from './lab-remote-state'
import { Field, Note } from './parts'

const blank: LabAsset = { id: '', host: '', port: 22, user: '', os: 'linux', room: '', zone: '', seat: '' }

export function LabRemoteAsset(p: {
  original: LabAsset | null
  inventory: LabAsset[]
  save: (asset: LabAsset) => void
  cancel: () => void
  busy: boolean
}) {
  const form = signal<LabAsset>(p.original || blank)
  const port = signal(String(form().port))
  const fields = [
    ['host', '主机名或 IP 地址'], ['user', '远端账号'], ['room', '机房（可选）'],
    ['zone', '座区（可选）'], ['seat', '完整座位号（可选）'],
  ] as const
  function normalized(): LabAsset {
    const { id, host, user, os, room, zone, seat } = form()
    return { id: id.trim(), host: host.trim(), port: /^\d{1,5}$/.test(port().trim()) ? Number(port()) : Number.NaN,
      user: user.trim(), os, room: room.trim(), zone: zone.trim(), seat: seat.trim() }
  }
  const error = () => validateLabAsset(normalized(), p.inventory, p.original?.id)
  const change = (key: keyof LabAsset, value: string) => form.set({ ...form(), [key]: value })

  return (
    <View class="bg-card border border-border" style={{ padding: 12, borderRadius: 8, gap: 9 }}>
      <H2>{p.original ? '编辑已批准资产' : '登记已批准资产'}</H2>
      <If when={!!p.original}><Note text={labAssetSummary(p.original!)} /></If>
      <If when={!p.original}>
        <View style={{ minHeight: 36 }}><Field id="lab-asset-id" hint="资产编号" value={form().id} set={(v) => change('id', v)} /></View>
      </If>
      <Each of={fields} key={(f) => f[0]}>
        {(f) => (
          <View style={{ minHeight: 36 }}>
            <Field id={'lab-asset-' + f()[0]} hint={f()[1]} value={form()[f()[0]]} set={(v) => change(f()[0], v)} />
          </View>
        )}
      </Each>
      <View style={{ minHeight: 36 }}><Field id="lab-asset-port" hint="SSH 端口" value={port()} set={port.set} /></View>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Btn id="lab-asset-linux" label="Linux" primary={form().os === 'linux'} press={() => change('os', 'linux')} />
        <Btn id="lab-asset-windows" label="Windows" primary={form().os === 'windows'} press={() => change('os', 'windows')} />
      </View>
      <If when={!!form().host && !!error()}><Note text={error()} warn /></If>
      <View style={{ ...row, flexWrap: 'wrap' }}>
        <Btn id="lab-asset-save" label="核对并保存" primary disabled={p.busy || !!error()} press={() => p.save(normalized())} />
        <Btn id="lab-asset-cancel" label="取消编辑" press={p.cancel} />
      </View>
    </View>
  )
}
