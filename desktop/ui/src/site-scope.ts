import type { RecordData } from './workspace'

export type SiteAccess = { id: string; name: string }

const siteRoutes = new Set([
  'station', 'balloons', 'balloons/data', 'balloons/dispatch',
  'workstations/lab', 'workstations/seats', 'workstations/map', 'presence/data',
])

// Site selection belongs to the local operation, not to contest-wide settings,
// account permissions, or the public ranking. Older contests omit the field.
export function scopedPath(path: string, siteId: string) {
  if (!siteId) return path
  const [route, query] = path.split('?')
  if (siteRoutes.has(route) ||
      (route === 'live/capture/data' && query?.split('&').includes('view=watch')) ||
      (route === 'live/capture/recordings/data' && query?.split('&').includes('view=replay'))) {
    return path + (query ? '&' : '?') + 'siteId=' + encodeURIComponent(siteId)
  }
  return path
}

export function scopedBody(path: string, body: RecordData, siteId: string) {
  return siteId && siteRoutes.has(path) ? { ...body, siteId } : body
}
