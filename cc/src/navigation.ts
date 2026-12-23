export type SessionSummary = {
  stage?: string
  can?: { board?: boolean; desk?: boolean; print?: boolean }
  mediaIssue?: string
  sharing?: {
    policyId?: string
    rear?: boolean
    rearState?: string
    broadcast?: boolean
    archive?: boolean
    clips?: boolean
    relay?: boolean
    ready?: boolean
    screenOn?: boolean
    webcamOn?: boolean
    webcam?: boolean
    blocked?: boolean
    audioOn?: boolean
    audio?: boolean
    recording?: boolean
    health?: {
      ack?: { ms: number; kbps: number }
      recording?: boolean
      recordIssue?: boolean
      backlog?: number
    }
  }
  title?: string
  team?: string
  account?: string
  seat?: string
  unread?: number
}

// Only a completely idle connection window may bypass the page's exit flow.
export function canQuitFromHome(state: {
  base: string
  stage?: string
  connecting: boolean
  applying: boolean
  locked: boolean
  finishing: boolean
}) {
  return !state.base && !state.stage && !state.connecting && !state.applying && !state.locked && !state.finishing
}

// Ignore transient stream state, bitrate and heartbeat changes. Older servers
// expose the same flags without a policy id.
export function sharingScope(p?: SessionSummary['sharing']) {
  if (!p) return ''
  return JSON.stringify([p.policyId, !!p.rear, !!p.webcam, !!p.audio, !!p.recording, !!p.archive,
    !!p.clips, !!p.broadcast, !!p.relay, !!p.blocked])
}
export function menu(e: SessionSummary) {
  const live = e.stage === 'running',
    active = live || e.stage === 'waiting'
  const items: [string, string][] = []
  if (active) items.push(['detail', '比赛详情'])
  if (live) items.push(['problems', '题目列表'], ['question', '答题'])
  if (e.stage === 'ended') items.push(['summary', '比赛结束'])
  if ((live || e.stage === 'ended') && e.can?.board) items.push(['board', '榜单'])
  if (live || e.stage === 'ended') items.push(['history', '提交记录'])
  if (active && e.can?.desk) items.push(['messages', '答疑与求助' + (e.unread ? ' (' + e.unread + ')' : '')])
  if (live && e.can?.print) items.push(['print', '打印'])
  if (active && e.sharing)
    items.push([
      'share',
      e.sharing.blocked ? '中转不可用' : e.sharing.ready && !e.mediaIssue ? '共享正常' : '检查共享',
    ])
  return items
}

// Use display coordinates, including negative origins on a secondary monitor.
export function boardBounds(area: { origin: { x: number; y: number }; size: { width: number; height: number } }, right: boolean) {
  const { width, height } = area.size
  const w = Math.min(width, Math.max(360, Math.floor(width / 2)))
  return {
    origin: { x: area.origin.x + (right ? width - w : 0), y: area.origin.y },
    size: { width: w, height },
  }
}
