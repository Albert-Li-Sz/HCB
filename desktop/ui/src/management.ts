import { rows, type RecordData } from './workspace'

export const roomKey = (s: RecordData) => JSON.stringify([s.room, s.zone]).toLowerCase()
const pageRows = 6,
  pageColumns = 8
const tile = (v: RecordData) => Math.floor((v.row - 1) / pageRows) * 100 + Math.floor((v.column - 1) / pageColumns)
const cell = (r: number, c: number) => r * 100 + c

// Status and seat assignment have separate lifetimes. Keep the coordinates and
// identify the team via the account actually assigned to the computer.
export function mapRooms(data: RecordData) {
  const presence = data.presence
  const teams = new Map(
    rows(presence?.zones)
      .flatMap((z) => rows(z.teams))
      .map((t) => [t.seatUid ?? t.uid, t]),
  )
  const reports = new Map(rows(presence?.reports).map((r) => [r.uid, r]))
  const alerts = new Map<number, string[]>()
  for (const a of rows(presence?.alerts)) {
    let texts = alerts.get(a.uid)
    if (!texts) alerts.set(a.uid, (texts = []))
    texts.push(a.text)
  }
  const rooms = new Map<
    string,
    { id: string; name: string; room: string; zone: string; positions: RecordData[] }
  >()
  const positions: RecordData[] = []
  for (const v of rows(data.positions)) {
    const id = roomKey(v)
    let room = rooms.get(id)
    if (!room)
      rooms.set(
        id,
        (room = {
          id,
          room: v.room,
          zone: v.zone,
          name: [v.room, v.zone].filter(Boolean).join(' · '),
          positions: [],
        }),
      )
    const team = teams.get(v.uid),
      report = team && reports.get(team.uid)
    const state = !v.uid ? 'empty' : team?.pendingConfirmation ? 'pending' : team?.state || 'unknown'
    const flags = team ? alerts.get(team.uid) || [] : []
    const attention = !!report?.attention || flags.length > 0 || ['pending', 'weak', 'offline'].includes(state)
    const position = {
      ...v,
      id: JSON.stringify([id, v.seat]),
      group: id,
      title: room.name,
      team,
      state,
      flags,
      report,
      attention,
      tile: tile(v),
      search: [
        v.room,
        v.zone,
        v.seat,
        v.uid,
        team?.name,
        team?.host,
        team?.ip,
        v.assignment?.ip,
        v.assignment?.host,
      ]
        .join(' ')
        .toLowerCase(),
    }
    positions.push(position)
    room.positions.push(position)
  }
  return { rooms: [...rooms.values()], positions }
}

// Render only the occupied blocks of a sparse floor. A 5000 × 64 hall or a
// single isolated computer at the far end still draws at most 48 cells.
export function roomWindow(positions: RecordData[], selected: number) {
  const pages = [...new Set<number>(positions.map((p) => p.tile))].sort((a, b) => a - b)
  const index = Math.max(0, pages.indexOf(selected))
  const key = pages[index] || 0
  const cells = new Map(positions.filter((p) => p.tile === key).map((v) => [cell(v.row, v.column), v]))
  const top = Math.floor(key / 100) * pageRows,
    left = (key % 100) * pageColumns
  let height = 1,
    width = 1
  for (const v of cells.values()) {
    height = Math.max(height, v.row - top)
    width = Math.max(width, v.column - left)
  }
  return {
    pages,
    index,
    key,
    top,
    left,
    grid: Array.from({ length: height }, (_, i) => ({
      n: top + i + 1,
      seats: Array.from({ length: width }, (_, j) => ({
        column: left + j + 1,
        seat: cells.get(cell(top + i + 1, left + j + 1)),
      })),
    })),
  }
}

export function localTime(date: Date) {
  const part = (n: number) => String(n).padStart(2, '0')
  return (
    date.getFullYear() +
    '-' +
    part(date.getMonth() + 1) +
    '-' +
    part(date.getDate()) +
    ' ' +
    part(date.getHours()) +
    ':' +
    part(date.getMinutes())
  )
}
export function parseSchedule(input: string) {
  const value = input.trim()
  if (!/^\d{4}-\d{2}-\d{2} \d\d:\d\d$/.test(value)) throw Error('请按本机时间填写，例如 2027-04-18 09:30')
  const time = new Date(value.replace(' ', 'T') + ':00')
  if (!Number.isFinite(+time) || localTime(time) !== value) throw Error('日期或时间无效，请重新核对')
  return time.toISOString()
}

export function changeMembers(before: string[], list: string[], on: boolean) {
  const next = new Set(before)
  for (const id of list) {
    if (on) next.add(id)
    else next.delete(id)
  }
  return [...next]
}
