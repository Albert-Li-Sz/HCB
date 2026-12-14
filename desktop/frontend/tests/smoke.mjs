import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import { preview } from 'vite'

// The bridge mirrors Wails. Credentials stay in Node, only the isolated Go
// worker created by TestWorkbench is reachable. Exercise the production build.
const { Port, Secret } = JSON.parse(await readFile(path.join(process.argv[2], 'worker.json'), 'utf8'))
const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } })
const errors = []
let browser
try {
  browser = await chromium.launch({ channel: process.env.HCB_CHROME || 'chrome' })
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.exposeFunction('workerCall', async (Action, Argument = '') => {
    const res = await fetch('http://127.0.0.1:' + Port + '/station', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + Secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ Action, Argument })
    })
    const { View, Error: reason } = await res.json()
    if (reason) throw new Error(reason)
    return View
  })
  await page.addInitScript(() => {
    window.go = { main: { App: { Snapshot: () => window.workerCall('snapshot'), Command: window.workerCall } } }
  })
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
  const button = name => page.getByRole('button', { name, exact: true })
  const nav = name => page.getByRole('navigation').getByRole('button', { name })
  async function capture(name) {
    await page.evaluate(() => document.fonts.ready)
    const overflow = await page.evaluate(() => [...document.querySelectorAll('main,section,.hero,.cards,.tr,aside,.device')].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.nodeName))
    expect(overflow).toEqual([])
    if (process.env.HCB_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.HCB_SCREENSHOTS, name + '.png') })
  }
  for (const [width, height] of [[1180,786],[820,620]]) {
    await page.setViewportSize({width,height})
    await expect(button('进入演练')).toBeEnabled()
    await capture('home-' + width)
    await page.getByLabel('一次性配对码').fill('invalid')
    await button('连接工作站').click()
    await expect(page.getByRole('alert')).toContainText('hcb-pair:')
    await expect(page.getByLabel('一次性配对码')).toHaveValue('')
    await button('进入演练').click()
    await expect(page.getByText('演练完成',{exact:true})).toHaveCount(3)
    await capture('dashboard-' + width)
    await button('暂停接单').click()
    await button('开始接单').click()
    await nav('打印机').click()
    await capture('printers-' + width)
    await button('模拟试打').last().click()
    await expect(page.getByRole('status')).toContainText('已模拟打印')
    await nav('任务记录').click()
    await button('气球小票').click()
    await expect(page.locator('button.tr')).toHaveCount(2)
    await page.getByLabel('搜索任务').fill('demo-1027')
    await page.locator('button.tr').click()
    await expect(page.getByRole('dialog')).toContainText('演练完成，未实际打印')
    await button('关闭').click()
    await nav('连接设置').click()
    await button('停止后台并退出').click()
    await button('取消').click()
    await button('退出演练').click()
    await expect(button('进入演练')).toBeVisible()
    await nav('任务记录').click()
    await expect(page.locator('button.tr')).toHaveCount(0)
    await nav('工作台').click()
  }
  if (process.env.HCB_TEST_PREVIEW) {
    const { pairAndPrint } = await import('./hydro.mjs')
    await pairAndPrint(process.env.HCB_TEST_PREVIEW, browser, page, button, nav, capture)
  }
  expect(errors).toEqual([])
} finally {
  await browser?.close()
  await server.close()
}
