import { platform, Storage } from 'nsh'
import { checkForUpdate, downloadUpdate, installAndRestart } from 'nsh/updater'
import type { Request } from './model'

type Channel = 'stable' | 'preview'
type Update = { version: string; notes?: string | null; canInstall?: boolean; format?: string }
export function updates(request: Request) {
  const linux = platform.os === 'linux'
  const key = 'cc.update.channel'
  let defaultChannel: Channel = 'stable'
  let preference: Channel | undefined
  let selected: Update | null = null
  let busy = false,
    applying = false,
    ready = false
  const init = Storage.getItem(key)
    .then((v) => {
      if (v === 'preview' || v === 'stable') preference = v
    })
    .catch(() => {})
  async function worker(op: string, value: string) {
    const reply = JSON.parse(await request('linuxUpdate', JSON.stringify({ op, value })))
    if (!reply.ok) throw Error()
    return reply
  }
  async function run(op: string, version?: string) {
    if (busy) return { error: '请等待当前更新操作结束' }
    busy = true
    applying = op === 'download' || op === 'install'
    await init
    let channel = preference ?? defaultChannel
    try {
      if (op === 'stable' || op === 'preview') {
        await Storage.setItem(key, op)
        preference = channel = op
        selected = null
        ready = false
      }
      if (op === 'check' || op === 'stable' || op === 'preview') {
        ready = false
        selected = null
        const found: Update | null = linux
          ? (await worker('check', channel)).info
          : await checkForUpdate({ locale: 'zh-CN', channel })
        if (
          found &&
          (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(found.version) ||
            (channel === 'preview') !== found.version.includes('-') ||
            (!linux && !found.canInstall))
        )
          throw Error()
        selected = found
      } else if (op !== 'status') {
        if (!selected || version !== selected.version) throw Error()
        if (op === 'download' && !ready) {
          if (linux) {
            let r = await worker('download', version)
            while (r.progress) r = await worker('progress', version)
          } else await downloadUpdate()
          ready = true
        } else if (op === 'install' && ready) {
          if (linux) await worker('install', version)
          else await installAndRestart()
        } else throw Error()
      }
      return { channel, version: selected?.version, notes: selected?.notes, format: selected?.format, ready }
    } catch {
      return {
        channel,
        error: ['check', 'stable', 'preview'].includes(op)
          ? '暂时无法获取已签名的版本信息。可以继续连接比赛。'
          : '更新操作未完成。请检查网络、磁盘空间和安装权限。',
      }
    } finally {
      busy = false
      applying = false
    }
  }
  return {
    run,
    applying: () => applying,
    setInstalledVersion(version: string) {
      defaultChannel = version.includes('-') ? 'preview' : 'stable'
    },
  }
}
