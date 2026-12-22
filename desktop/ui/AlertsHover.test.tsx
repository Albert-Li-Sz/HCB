import { test, open, expect } from 'nsh/test'

// In the simulator select a desktop pointer. Native runs use the host OS at all three widths.
for (const [platform, width] of [['macos', 820], ['windows', 1200], ['linux', 1024]] as const) {
  test('service dot shows only one in-window notice at ' + width + 'px', async () => {
    const app = await open('./AlertsHarness.tsx', { platform })
    await app.setViewport(width, 620)
    const message = '打印授权已失效，请在 Desktop 的打印机管理中重新接入'
    await app.waitFor('id:service-alerts')
    await app.press('id:service-alerts')
    await app.press('id:restart')
    await app.waitFor('id:service-alerts')
    expect(app.shows(message)).toBe(false)
    await app.hover('id:service-alerts')
    await app.waitFor(message, { timeout: 1200 })
    const preview = app.layout('id:alert-preview')
    expect(!!preview && preview.x >= 0 && preview.x + preview.width <= width).toBe(true)
    expect(app.shows('id:alert-panel')).toBe(false)
    await app.hover('id:pick')
    expect(app.shows(message)).toBe(false)
    await app.hover('id:service-alerts')
    await app.press('id:service-alerts')
    await app.waitFor('id:alert-panel')
    expect(app.shows('id:alert-preview')).toBe(false)
    await app.keyboard.press('escape')
    expect(app.shows('id:alert-panel')).toBe(false)
    expect(app.shows(message)).toBe(false)
  })
}
