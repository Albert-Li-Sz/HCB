import { platform } from 'nsh'
import type { DesktopUpdate, Updates } from './model'

export const linux = platform.os === 'linux'

// Keep the original deb.* pipe for all Linux packages, isolated from printing.
// The installed worker selects the format, never a value from the UI.
export function linuxUpdates(request: (action: string, arg: string) => Promise<string>): Updates {
  let version = ''
  const call = async (action: string, arg: string) => {
    const reply = JSON.parse(await request('deb.' + action, arg))
    if (!reply.ok) throw Error('无法验证 Linux 安装包')
    return reply as { info: DesktopUpdate | null; progress?: { received: number; total: number } }
  }
  return {
    async check(channel) {
      version = ''
      const { info } = await call('check', channel)
      if (!info) return null
      version = info.version
      return { ...info, url: '', canInstall: true, shell: false }
    },
    async download(progress) {
      let reply = await call('download', version)
      while (reply.progress) {
        progress(reply.progress)
        reply = await call('progress', version)
      }
    },
    async install() {
      await call('install', version)
    },
  }
}
