import { expect, open, test } from 'nsh/test'

const fixture = './seats-publication-harness.tsx'
const viewport = { width: 820, height: 620 }

test('published seats close a legacy assignment draft and keep the desk labels readable', async () => {
  const app = await open(fixture, viewport)
  await app.waitFor('id:seat-edit-42')
  expect(app.shows('id:seat-import')).toBe(true)
  expect(app.shows('id:seat-code-42')).toBe(true)
  await app.press('id:seat-edit-42')
  await app.clear('id:seat-ip')
  await app.type('id:seat-ip', '192.0.2.43')
  await app.press('id:fixture-publish-seats')
  await app.waitFor('id:seat-lab')
  expect(app.shows('A-01 · 东楼 201 · 甲区')).toBe(true)
  for (const action of ['seat-save', 'seat-new', 'seat-edit-42', 'seat-remove-42', 'seat-code-42', 'seat-import', 'policy-ip'])
    expect(app.shows('id:' + action)).toBe(false)
  await app.press('id:seat-map')
  await app.waitFor('id:floor-lab')
})

test('published seats can move and rearrange the map without exposing a rename or assignment', async () => {
  const app = await open(fixture, { ...viewport, storage: { 'test-managed-seats': 'true' } })
  await app.waitFor('id:floor-lab')
  expect(app.shows('id:floor-generate')).toBe(false)
  expect(app.shows('id:floor-clear')).toBe(false)
  await app.press('id:place-1-2')
  expect(app.shows('id:floor-bind')).toBe(false)
  expect(app.shows('id:floor-remove')).toBe(false)
  await app.press('id:floor-move')
  expect(app.shows('id:set-name')).toBe(false)
  await app.clear('id:set-row')
  await app.type('id:set-row', '2')
  await app.press('id:floor-save')
  await app.waitFor(JSON.stringify({
    action: 'layout', mode: 'move', revision: 5, room: '东楼 201', zone: '甲区', seat: 'A-02', row: 2, column: 2,
  }))
  await app.waitFor('id:place-2-2')
  await app.press('id:floor-arrange')
  await app.clear('id:set-columns')
  await app.type('id:set-columns', '1')
  await app.press('id:floor-save')
  await app.press('id:do-action')
  await app.waitFor(JSON.stringify({
    action: 'layout', mode: 'arrange', revision: 6, room: '东楼 201', zone: '甲区', columns: 1,
  }))
  await app.waitFor('id:place-2-1')
})
