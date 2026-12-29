import { expect, test } from 'nsh/test'
import { compareSeating, type LabTeam } from './lab-model'
import { seatOrder } from './seat-order'

test('seat label order is numeric across digit-bearing sections and long identifiers', () => {
  const seats = ['B2-12', 'A-100', 'A-13', 'B2-04', 'A-02', 'B10-01', 'B2-100', 'A-9007199254740991', 'A-9007199254740990']
  expect(seats.sort(seatOrder)).toEqual([
    'A-02', 'A-13', 'A-100', 'A-9007199254740990', 'A-9007199254740991', 'B2-04', 'B2-12', 'B2-100', 'B10-01',
  ])
})

test('seat preview reports changed teams once and preserves the published roster', () => {
  const base: LabTeam = {
    id: 'one', name: '云帆', school: '示例大学', english: 'Cloud', team: 2, uid: 2, username: 'cloud',
    seat: 'A-01', area: 'A', fixed: false, members: ['甲', '乙'], coach: '丙', emblem: 'logo',
  }
  const before = { areas: [], teams: [base, { ...base, id: 'two', seat: 'A-02' }] }
  const after = { areas: [], teams: [
    { ...base, siteVersion: 12, members: ['甲', '乙'] },
    { ...base, id: 'three', seat: '' },
  ] }
  const summary = compareSeating(after, before)
  expect([summary.added, summary.removed, summary.changed, summary.assigned]).toEqual([1, 1, 0, 1])
  for (const change of [
    { members: ['乙', '甲'] }, { members: [] }, { coach: '' }, { fixed: true }, { emblem: '' },
    { name: '新队' }, { area: 'B' }, { english: '' }, { school: '' }, { seat: 'A-03' }, { uid: 6 }, { team: 8 }, { username: '' },
  ]) {
    const revised = compareSeating({ areas: [], teams: [{ ...base, ...change }] }, before)
    expect(revised.changes.has('one')).toBe(true)
    expect(revised.oldTeams.get('one')?.members).toEqual(['甲', '乙'])
  }
})
