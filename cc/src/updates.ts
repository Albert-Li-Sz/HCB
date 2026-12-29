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
  async function run(op: string, version?: string, address?: string) {
    if (busy) return { error: '请等待当前更新操作结束' }
    busy = true
    applying = op === 'download' || op === 'install'
    await init
    const saved = preference
    // Always check the installed channel first. Keep a newer required build
    // selected during retries or downloads, even with a different saved choice.
    if (op === 'startup') preference = defaultChannel
    let channel = preference ?? defaultChannel
    let latest: string | undefined
    try {
      if (op === 'stable' || op === 'preview') {
        await Storage.setItem(key, op)
        preference = channel = op
      }
      const checking = ['startup', 'check', 'stable', 'preview'].includes(op)
      if (checking) {
        ready = false
        selected = null
      }
      // A release selected before the contest (or before pasting its URL)
      // must be discarded even when already downloaded, on either channel.
      const verify = (checking && channel === defaultChannel) || (address && op !== 'status')
      const proof = verify ? JSON.parse(await request('version', JSON.stringify({ address }))) : null
      if (verify && typeof proof?.error === 'string' && proof.error) {
        selected = null
        ready = false
        if (op === 'startup') preference = saved
        return { channel: preference ?? channel, error: proof.error, ready, verificationFailed: true }
      }
      if (verify && (!proof || proof.error || proof.channel !== defaultChannel || !proof.latest)) throw Error()
      if (proof?.source === 'opening') {
        ready = false
        selected = null
        if (op === 'startup') preference = saved
        const result = {
          channel: preference ?? channel, source: proof.source, opening: proof.latest, ready,
          frozenAt: proof.frozenAt, checkedAt: proof.checkedAt, servedAt: proof.servedAt, skewMs: proof.skewMs,
        }
        if (proof.current === true) return { ...result, current: true }
        const label = proof.frozenAt ? '本场赛前冻结版本为 ' : '本场开赛版本为 '
        return { ...result, error: label + proof.latest + '。请联系工作人员使用对应的已核验安装包。' }
      }
      if (checking) {
        if (channel === defaultChannel) {
          if (proof.current === true) {
            if (op === 'startup') preference = saved
            return { channel: preference ?? channel, source: proof.source, current: true, ready }
          }
          latest = proof.latest
        }
        const found: Update | null = linux
          ? (await worker('check', channel)).info
          : await checkForUpdate({ locale: 'zh-CN', channel })
        if (latest && found?.version !== latest) throw Error()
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
        error: latest
          ? '需要更新至 ' + latest + '。下载源不可用，请联系工作人员安装已验证的新版。'
          : ['startup', 'check', 'stable', 'preview'].includes(op)
            ? '无法核验版本。请填写比赛链接后重试，核验通过才能入场。'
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
