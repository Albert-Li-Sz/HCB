import type { RecordData } from './workspace'

// Only reuse the current page's snapshot on an exact acknowledgement.
// Plugins predating conditional refresh simply return the full device list.
export async function refreshFeeds(get: (path: string) => Promise<RecordData>, previous?: RecordData) {
  const token = Array.isArray(previous?.devices) && typeof previous?.revision === 'string' &&
    /^[0-9a-f]{64}$/.test(previous.revision) ? previous.revision : ''
  const result = await get('live/capture/data?view=watch&since=' + (token || '0'))
  if (result.unchanged === true) {
    if (!previous || !token || result.revision !== token) throw Error('监看名单已变化，请刷新')
    return previous
  }
  return result
}

// Build the seat filter once per device snapshot. Changing patrol groups
// only formats the rows in the requested window.
export function matchingFeeds(devices: RecordData[], stream: string, prefix: string) {
  const prefixes = prefix.toLowerCase().split(/[,，、;；\s]+/).filter(Boolean)
  const all = !prefixes.length || prefixes.includes('*')
  const live: RecordData[] = []
  for (const device of devices) {
    if (!device.online || !device.streams?.includes(stream)) continue
    if (!all) {
      const seat = String(device.seat || '').trim().toLowerCase()
      if (!prefixes.some(part => seat.startsWith(part))) continue
    }
    live.push(device)
  }
  return live
}

export function feedPage(live: RecordData[], stream: string, group: number, limit: number) {
  const count = Math.max(1, Math.ceil(live.length / limit))
  const start = ((group % count) + count) % count * limit
  return {
    count,
    total: live.length,
    feeds: live.slice(start, start + limit).map(x => ({
      id: x.id, name: [x.seat, x.team?.name || x.name].filter(Boolean).join(' '), stream,
    })),
  }
}
