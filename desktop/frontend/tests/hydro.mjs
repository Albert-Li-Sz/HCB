import { expect } from '@playwright/test'

// Test the same pairing path as the operator against a temporary plugin preview.
// The Go worker in TestWorkbench supplies two in-memory printers and a fake vault.
export async function pairAndPrint(base, browser, page, button, nav, capture) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw Error('Expected isolated loopback preview')
  const url = base + '/manage/xcpcio-printers'
  const post = async (operation, data) => {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, payload: JSON.stringify(data) })
    })
    if (!r.ok) throw Error(operation + ': HTTP ' + r.status)
    return r.json()
  }
  const read = async () => (await fetch(url + '/data')).json()
  const { id } = await post('create', { name: 'A 区测试室', seatPrefixes: ['A-'] })
  const admin = await browser.newPage()
  // Hydro defers list redraws for eight seconds while a workstation control has focus.
  admin.setDefaultTimeout(15000)
  await admin.goto(url)
  await admin.getByRole('button', { name: '配对桌面端' }).click()
  await admin.getByRole('button', { name: '生成一次性配对码' }).click()
  const code = await admin.locator('dialog textarea[readonly]').inputValue()
  expect(code.startsWith('hcb-pair:')).toBe(true)
  await admin.getByRole('button', { name: '完成', exact: true }).click()
  await page.getByLabel('一次性配对码').fill(code)
  await button('连接工作站').click()
  await expect(page.getByRole('heading', { name: 'A 区测试室' })).toBeVisible()
  await expect(button('开始接单')).toBeVisible()
  const devices = (await read()).servers.find(s => s.id === id).printers
  expect(devices).toHaveLength(2)
  expect(devices.every(d => !d.preference.enabled)).toBe(true)
  const printer = admin.getByLabel('QA-Laser 参与打印')
  await printer.check()
  await expect.poll(async () => (await read()).servers[0].printers[0].preference.enabled).toBe(true)
  await post('printer', { id, printer: 'QA-Ticket', preference: { kind: 'receipt', enabled: true, receipt: { mode: 'escpos', width: 80 } } })
  await button('刷新').click()
  await nav('打印机').click()
  await button('试打').last().click()
  await button('确认试打').click()
  await expect(page.getByRole('status')).toContainText('系统打印队列')
  await nav('工作台').click()
  await button('开始接单').click()
  await expect(page.locator('button.tr').first()).toContainText('已回报')
  await expect.poll(async () => (await read()).servers[0].stats.printed).toBeGreaterThan(0)
  await capture('paired')
  await button('暂停接单').click()
  await nav('连接设置').click()
  await button('解除本机连接').click()
  await button('解除连接').click()
  await expect(button('连接工作站')).toBeVisible()
  await page.getByLabel('一次性配对码').fill(code)
  await button('连接工作站').click()
  await expect(page.getByRole('alert')).toContainText('失效')
  await admin.close()
}
