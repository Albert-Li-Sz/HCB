import type { CenterSnapshot } from '../../../lib/ops-center-types'

export function exampleCenter(now: number): CenterSnapshot {
  const beginAt = now + 3600000, endAt = beginAt + 18000000
  const GiB = 1024 ** 3
  return {
    checkedAt: now, contest: { title: '校园邀请赛', rule: 'acm', beginAt, endAt },
    summary: { total: 3, blocked: 1, unknown: 0, attention: 1, ok: 1 },
    warnings: [], labs: [],
    teams: [
      { uid: -17, name: '星河队', school: '南城大学', siteId: 'west', siteName: '西校区', section: 'A', seat: 'A-17',
        mode: 'agent', state: 'blocked', lastSeen: now, received: null, pending: null,
        checks: [
          { topic: 'device', state: 'blocked', detail: '换机后待确认' },
          { topic: 'print', state: 'attention', detail: '另有设备离线' },
          { topic: 'seat', state: 'ok', detail: 'A-17' },
        ] },
      { uid: -18, name: '远航队', school: '南城大学', siteId: 'west', siteName: '西校区', section: 'B', seat: 'B-12',
        mode: 'cc', state: 'attention', lastSeen: now, received: 2, pending: 1,
        checks: [{ topic: 'submission', state: 'attention', detail: '1 份待核对' }] },
      { uid: 59, name: '天空队', school: '东林大学', siteId: 'east', siteName: '东校区', section: 'C', seat: 'C-08',
        mode: 'web', state: 'ok', lastSeen: null, received: null, pending: null,
        checks: [{ topic: 'admission', state: 'ok', detail: '已分区' }, { topic: 'device', state: 'off', detail: '无需绑定客户端' }] },
    ],
    cc: { enabled: true, serverAt: now, beginAt, endAt, opensAt: beginAt - 86400000, channels: [
      { channel: 'stable', state: 'pending', canFreeze: true, canRelease: false, message: '尚未核验' },
      { channel: 'preview', state: 'frozen', canFreeze: false, canRelease: true, message: '预览版已冻结',
        frozenAt: now - 1000, version: '0.10.0-rc.1', by: 55 },
    ] },
    services: {
      printEnabled: true, captureState: 'active',
      judges: { online: 3, total: 4 }, printers: 0, recording: { gaps: 3, missing: 1 }, capture: null,
      relayRequired: true, recordingRequired: true, freeBytes: 10 * GiB, relayWarning: '',
      relays: [{ role: 'primary', active: true, online: true, recordable: true, reason: '' }],
    },
    systemAdmin: true, hostReason: '',
    host: {
      sampledAt: now, uptimeSeconds: 4500, scope: 'container', scopeNote: '容器仅能读取可见的指标。', platform: 'linux',
      cpu: { cores: 12, usagePercent: 50, load: [1, 2.2, 3], reason: null },
      memory: { usagePercent: 25, totalBytes: 16 * GiB, usedBytes: 4 * GiB, availableBytes: 12 * GiB, reason: null },
      disk: { usagePercent: 60, totalBytes: 100 * GiB, usedBytes: 60 * GiB, availableBytes: 39 * GiB, reason: null },
      network: { rxBytes: 9 * GiB, txBytes: GiB, rxBytesPerSecond: 1024, txBytesPerSecond: 0, reason: null },
      gpus: [], gpuReason: '驱动未提供显卡数据',
    },
  }
}
