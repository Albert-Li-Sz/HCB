import type { RecordData } from './workspace'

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
