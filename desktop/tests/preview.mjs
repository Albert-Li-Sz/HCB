// The Go test runs its real JSON bridge with isolated credentials & memory printers.
// Use stdout solely for requests. No secrets or browser bindings for worker access.
import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const replies = createInterface({ input: process.stdin })
const stream = replies[Symbol.asyncIterator]()
async function call(Action, Argument = '') {
  process.stdout.write(JSON.stringify({ Action, Argument }) + '\n')
  const { View, Error: reason } = JSON.parse((await stream.next()).value)
  if (reason) throw Error(reason)
  return View
}
async function eventually(check) {
  for (let i = 0; i < 75; i++) {
    if (await check()) return
    await delay(180)
  }
  assert.fail('Timed out awaiting the isolated print / pairing result')
}

const base = process.env.HCB_TEST_PREVIEW
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
const url = base + '/manage/xcpcio-printers'
async function post(operation, data) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation, payload: JSON.stringify(data) }),
  })
  assert.ok(r.ok, operation + ' HTTP ' + r.status)
  return r.json()
}
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
)
try {
  assert.equal((await call('boot')).connected, false)
  await assert.rejects(call('pair', 'invalid'), /hcb-pair:/)
  const { id } = await post('create', { name: 'A 区测试室', seatPrefixes: ['A-'] })
  const read = async () => (await (await fetch(url + '/data')).json()).servers.find((s) => s.id === id)
  const admin = await browser.newPage()
  admin.setDefaultTimeout(15000)
  await admin.goto(url)
  await admin.getByText(/请在 HCB Desktop/).waitFor()
  assert.equal(await admin.getByRole('button', { name: '配对桌面端' }).count(), 0)
  // The preview fixture provisions a short-lived code in lieu of the real Desktop grant.
  // The Hydro integration test covers the authenticated station endpoint.
  const { code } = await post('pair', { id })
  assert.ok(code.startsWith('hcb-pair:'))
  const paired = await call('pair', code)
  assert.ok(paired.paused && paired.connected)
  assert.equal(paired.name, 'A 区测试室')
  const devices = (await read()).printers
  assert.equal(devices.length, 2)
  assert.ok(devices.every((d) => !d.preference.enabled))
  await admin.reload()
  await admin.getByText(/QA-Laser/).waitFor()
  assert.equal(await admin.getByRole('checkbox').count(), 0)
  await post('printer', { id, printer: 'QA-Laser', preference: { kind: 'document', enabled: true } })
  await eventually(async () => (await read()).printers[0].preference.enabled)
  await post('printer', {
    id,
    printer: 'QA-Ticket',
    preference: { kind: 'receipt', enabled: true, receipt: { mode: 'escpos', width: 80 } },
  })
  const before = await call('refresh')
  assert.ok(before.checkedSample)
  const sheet = { host: before.host, stationId: before.stationId, name: 'QA-Ticket', receipt: true, mode: 'escpos', width: 80 }
  // The print room has already confirmed 80 mm when another desk changes its assignment.
  await post('printer', {
    id, printer: sheet.name,
    preference: { kind: 'receipt', enabled: true, receipt: { mode: 'escpos', width: 58 } },
  })
  await assert.rejects(call('sampleChecked', JSON.stringify(sheet)), /试打已取消/)
  const after = await call('refresh')
  assert.equal(after.devices.find(device => device.name === sheet.name).width, 58)
  await call('sampleChecked', JSON.stringify({ ...sheet, width: 58 }))
  await call('resume')
  await eventually(async () => (await call('snapshot')).jobs.some((j) => j.state === 'done'))
  await eventually(async () => (await read()).stats.printed > 0)
  await assert.rejects(call('stopForUpgrade'), /暂停/)
  assert.ok((await call('pause')).paused)
  assert.equal((await call('disconnect')).connected, false)
  await assert.rejects(call('pair', code), /失效/)
} finally {
  await browser.close()
  replies.close()
  process.stdin.pause()
}
