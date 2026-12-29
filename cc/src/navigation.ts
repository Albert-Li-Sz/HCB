export type SessionSummary = {
  stage?: string
  can?: { board?: boolean; desk?: boolean; print?: boolean; printStatus?: boolean }
  mediaIssue?: string
  mediaUnavailable?: boolean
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
export type MenuItem = [action: string, label: string, unread?: number]
export function menu(e: SessionSummary) {
  const live = e.stage === 'running',
    active = live || e.stage === 'waiting'
  const items: MenuItem[] = []
  if (active) items.push(['detail', '比赛详情'])
  if (live) items.push(['problems', '题目列表'], ['question', '答题'])
  if (e.stage === 'ended') items.push(['summary', '比赛结束'])
  if ((live || e.stage === 'ended') && e.can?.board) items.push(['board', '榜单'])
  if (live || e.stage === 'ended') items.push(['history', '提交记录'])
  if (active && e.can?.desk) items.push(['messages', '答疑与求助', e.unread])
  if (live && e.can?.print) items.push(['print', '打印'])
  else if (live && e.can?.printStatus) items.push(['print', '打印回执'])
  if (active && e.sharing)
    items.push([
      'share',
      e.sharing.blocked ? '中转不可用' : e.sharing.ready && !e.mediaIssue && (!e.sharing.rear || e.sharing.rearState === 'online') ? '共享正常' : '检查共享',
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

type Frame = Parameters<typeof boardBounds>[0]
type BoardScreen = { id: string; visibleBounds: Frame; primary?: boolean }

// Preserve a manual placement as long as the title bar can still be dragged.
// A newly attached monitor must not rearrange the contestant's existing work.
export function recoverBoard(frame: Frame, screens: BoardScreen[], preferred?: string) {
  if (!screens.length) return null
  const { x, y } = frame.origin
  const draggable = screens.some(({ visibleBounds: area }) => {
    const a = area.origin
    const width = Math.min(x + frame.size.width, a.x + area.size.width) - Math.max(x, a.x)
    const height = Math.min(y + 36, a.y + area.size.height) - Math.max(y, a.y)
    return width >= Math.min(144, frame.size.width) && height >= 20
  })
  if (draggable) return null
  const home = screens.find(s => s.id === preferred) || screens.find(s => s.primary) || screens[0]
  return boardBounds(home.visibleBounds, true)
}
