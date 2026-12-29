import { expect, open, test } from 'nsh/test'
import { roomPackages, roomPackageURL } from './lab-devices-model'

const fixture = './lab-devices-harness.tsx'

test('downloads only the current site and contest package and limits setup controls to pairing staff', async () => {
  const base = 'https://oj.example.edu/d/arena', id = 'a'.repeat(24)
  for (const [platform] of roomPackages) {
    expect(roomPackageURL(base, id, platform)).toBe(base + '/contest/' + id + '/submit-client/' + platform)
    expect(roomPackageURL(base, id, platform, 'east')).toBe(base + '/contest/' + id + '/submit-client/' + platform + '?siteId=east')
    expect(roomPackageURL(base, id, platform, 'east&siteId=west')).toBe('')
  }
  expect(roomPackageURL(base, id, '../other')).toBe('')
  expect(roomPackageURL(base + '?other=1', id, 'linux-amd64')).toBe('')
  expect(roomPackageURL(base, 'not-a-contest', 'linux-amd64')).toBe('')
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-agent-setup')
  expect(app.shows('id:lab-agent-package-linux-amd64')).toBe(true)
  await app.press('id:fixture-readonly')
  expect(app.shows('id:lab-agent-setup')).toBe(false)
  expect(app.shows('id:lab-agent-package-linux-amd64')).toBe(false)
})

test('distinguishes process start from desktop handoff and actual Hydro login', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:fixture-launch')
  for (const [stage, name, id] of [['browser', '浏览器已启动', 'a'], ['desktop', '桌面已打开', 'aa'], ['failed', '启动失败', 'b']]) {
    expect(app.texts()).toContain(name + ' 1')
    await app.press('id:lab-device-filter-' + stage)
    for (const other of ['a', 'aa', 'b']) expect(app.shows('id:lab-device-pick-' + other)).toBe(other === id)
    expect(app.texts()).toContain('已登录 Hydro 0')
  }
  await app.press('id:lab-device-filter-offline')
  expect(app.shows('id:lab-device-pick-spare1')).toBe(true)
  expect(app.shows('id:lab-device-pick-b')).toBe(false)
})

test('approves only selected pending devices and keeps offline separate from logged-in counts', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  expect(app.texts()).toContain('离线 1')
  expect(app.texts()).toContain('已登录 Hydro 0')
  await app.press('id:lab-device-filter-pending')
  await app.press('id:lab-device-select-page')
  await app.press('id:lab-device-approve')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'devices', deviceAction: 'approve', ids: ['new1', 'new2'] }))
  await app.press('id:fixture-readonly')
  expect(app.shows('id:lab-device-approve')).toBe(false)
  expect(app.shows('id:lab-pairing-start')).toBe(false)
})

test('restricts selected pending computers to their approved area independently of list filtering', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-filter-pending')
  await app.press('id:lab-device-select-page')
  await app.press('id:lab-approve-area')
  await app.press('text:A · A 机房')
  await app.press('id:lab-device-approve')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'devices', deviceAction: 'approve', ids: ['new1', 'new2'], pairArea: 'A' }))
})

test('does not release a different area or send a stale confirmation', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-area')
  await app.press('text:A · A 机房')
  await app.press('id:lab-release-area')
  await app.press('id:lab-device-release')
  await app.press('id:fixture-revise')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain('未发送')
  await app.press('id:lab-device-release')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 6, action: 'devices', deviceAction: 'release', ids: ['a'] }))
})

test('requests the selected school emblem and previews bilingual published identity', async () => {
  const app = await open(fixture, { width: 425, height: 980 })
  await app.press('id:lab-devices-preview')
  await app.waitFor('id:lab-waiting-preview-screen')
  expect(app.viewStyle('id:lab-waiting-preview-screen')?.backgroundColor).toBe('#000000ff')
  expect(app.texts()).toContain('样例比赛')
  expect(app.texts()).toContain('Testing Contest')
  expect(app.texts()).toContain('A1   甲队')
  expect(app.shows('id:lab-preview-select-web')).toBe(false)
  expect(app.shows('id:lab-preview-select-cc')).toBe(false)
  await app.waitFor('id:lab-preview-logo')
  expect(app.count('id:lab-preview-logo')).toBe(1)
  await app.press('id:lab-preview-select-two')
  expect(app.texts()).toContain('AA1   Beta')
  expect(app.texts()).toContain('乙校')
  expect(app.shows('id:lab-preview-logo')).toBe(false)
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'logo', school: '测试学校' }))
  await app.press('id:lab-preview-close')
  expect(app.shows('id:lab-waiting-preview-screen')).toBe(false)
})

test('revokes a faulty computer without preselecting a spare', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-replace-a')
  await app.press('id:lab-repair')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'repair', fromId: 'a' }))
})

test('uses both device IDs in the replacement request', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-replace-a')
  await app.press('id:lab-replacement-target')
  await app.press('text:spare1 · spare1')
  await app.press('id:lab-replacement-confirm')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'replace', fromId: 'a', toId: 'spare1' }))
})

test('limits mixed login to one selected device and expands whole-contest release', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-pick-a')
  await app.press('id:lab-device-manual')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'devices', deviceAction: 'manual', ids: ['a'] }))
  await app.press('id:lab-device-pick-aa')
  expect(app.shows('id:lab-device-manual')).toBe(false)
  await app.press('id:lab-device-clear-selection')
  await app.press('id:lab-release-all')
  await app.press('id:lab-device-release')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'devices', deviceAction: 'release', ids: ['a', 'aa'] }))
})

test('requires explicit confirmation for kiosk mode and keeps manual release unchanged', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-settings-edit')
  await app.press('id:lab-kiosk-required')
  await app.press('id:lab-device-settings-save')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({
    revision: 5, action: 'settings',
    settings: { title: '样例比赛', english: 'Testing Contest', gate: 'manual', policy: 'mixed', minutes: 0, kiosk: true },
  }))
})

test('saves automatic release with zero minutes and applies the typed pairing duration', async () => {
  const app = await open(fixture, { width: 820, height: 960 })
  await app.press('id:lab-device-settings-edit')
  await app.press('id:lab-gate-auto')
  await app.press('id:lab-device-settings-save')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({
    revision: 5, action: 'settings',
    settings: { title: '样例比赛', english: 'Testing Contest', gate: 'auto', policy: 'mixed', minutes: 0 },
  }))
  await app.clear('id:lab-pairing-minutes')
  await app.type('id:lab-pairing-minutes', '181')
  expect(app.enabled('id:lab-pairing-start')).toBe(false)
  await app.clear('id:lab-pairing-minutes')
  await app.type('id:lab-pairing-minutes', '15')
  await app.press('id:lab-pairing-start')
  await app.press('id:fixture-confirm')
  expect(app.texts()).toContain(JSON.stringify({ revision: 5, action: 'pairing', minutes: 15 }))
})
