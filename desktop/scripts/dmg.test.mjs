import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDmg } from './dmg.mjs'

const busy = Object.assign(new Error('busy'), { stderr: 'hdiutil: create failed - Resource busy\n' })
test('retries temporary macOS volume contention without changing the package path', () => {
  const pauses = []
  let calls = 0
  createDmg('HCB CC', '/tmp/from here', '/tmp/package.dmg', (tool, args) => {
    if (tool === '/bin/sleep') return pauses.push(...args)
    assert.equal(tool, 'hdiutil')
    assert.deepEqual(args.slice(-4), ['HCB CC', '-srcfolder', '/tmp/from here', '/tmp/package.dmg'])
    if (++calls < 3) throw busy
  })
  assert.equal(calls, 3)
  assert.deepEqual(pauses, ['1', '2'])
})
test('fails on permanent DMG errors and bounds the number of attempts', () => {
  for (const [error, attempts] of [[new Error('no space'), 1], [busy, 4]]) {
    let calls = 0
    assert.throws(() => createDmg('HCB Desktop', '/from', '/to', tool => {
      if (tool === 'hdiutil') {
        calls++
        throw error
      }
    }), err => err === error)
    assert.equal(calls, attempts)
  }
})
