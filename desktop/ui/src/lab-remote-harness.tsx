import { mount, Scroll, signal, Text, View } from 'nsh'
import { Btn } from './kit'
import { LabRemote } from './lab-remote'
import type { LabAsset } from './lab-remote-state'
import type { Store } from './model'
import type { RecordData } from './workspace'

const approved: LabAsset[] = [
  { id: 'linux-01', host: '192.0.2.11', port: 22, user: 'staff', os: 'linux', room: '北楼', zone: 'A', seat: 'A-01' },
  { id: 'win-01', host: '192.0.2.12', port: 22, user: 'staff', os: 'windows', room: '北楼', zone: 'A', seat: 'A-02' },
]

function Harness() {
  const open = signal(true)
  const assets = signal(approved)
  const terminal = signal(true)
  const manage = signal(false)
  const revision = signal(5)
  const log = signal<string[]>([])
  const prompt = signal<{ title: string; detail: string; run: () => void } | null>(null)
  const add = (text: string) => log.set([...log(), text])
  const d = {
    base: () => 'https://example.test', user: () => 'staff', owner: () => 'contest-a', busy: () => false,
    contest: () => ({ id: 'contest-a', title: '校内练习赛', beginAt: '2000-01-01T00:00:00Z', endAt: '2099-01-01T00:00:00Z' }),
    data: () => ({ assets: assets(), revision: revision(), permissions: { terminal: terminal(), command: true, manage: manage() },
      published: { teams: [{ seat: 'A-02', name: '星河队' }] } }),
    question: (title: string, detail: string, run: () => void) => prompt.set({ title, detail, run }),
    async act(path: string, input: RecordData) {
      add([path, input.action, input.revision, input.assets.map((asset: LabAsset) => asset.id).join(',')].join(' '))
      assets.set(input.assets)
      revision.set(revision() + 1)
      return true
    },
    async rpc(name: string, input: RecordData) {
      const body = input.body
      if (name === 'labRemoteTerminalOpen') {
        add('terminal ' + body.assetId + ' ' + body.expectedTargets[0].host)
        return { id: 'terminal-1', state: 'starting' }
      }
      if (name === 'labRemoteTerminalRead') return { id: 'terminal-1', state: 'running', output: '', truncated: false }
      if (name === 'labRemoteTerminalClose') {
        add('closed ' + input.path + ' ' + body.id)
        return { ok: true }
      }
      if (name === 'labRemoteCommand') {
        add('command ' + body.targets.join(',') + ' ' + body.expectedTargets[0].host + ' ' + body.os + ' ' + body.command)
        return { id: 'job-1', state: 'running' }
      }
      if (name === 'labRemotePoll') return { id: 'job-1', state: 'done', results: [{ assetId: 'win-01', status: 'ok', exitCode: 0 }] }
      return { ok: true }
    },
  }
  const store = { d } as unknown as Store

  return (
    <Scroll style={{ flex: 1 }} contentStyle={{ gap: 12, padding: 12 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Btn id="harness-update" label="更新主机" press={() => assets.set(assets().map((asset) => asset.id === 'win-01' ? { ...asset, host: '192.0.2.20' } : asset))} />
        <Btn id="harness-revoke" label={terminal() ? '撤销终端权限' : '恢复终端权限'} press={() => terminal.set(!terminal())} />
        <Btn id="harness-leave" label="离开远程工具" press={() => open.set(false)} />
        <Btn id="harness-manage" label="打开资产管理权限" press={() => manage.set(true)} />
        <Btn id="harness-revision" label="更新资产清单版本" press={() => revision.set(revision() + 1)} />
      </View>
      <If when={!!prompt()}>
        <View style={{ gap: 8 }}>
          <Text>{prompt()!.title}</Text>
          <Text testID="harness-confirmation">{prompt()!.detail}</Text>
          <Btn id="harness-confirm" label="确认" press={() => { const decision = prompt(); prompt.set(null); decision?.run() }} />
        </View>
      </If>
      <Each of={log()}>{(item) => <Text>{item()}</Text>}</Each>
      <If when={open()}><LabRemote s={store} /></If>
    </Scroll>
  )
}

mount(Harness)
