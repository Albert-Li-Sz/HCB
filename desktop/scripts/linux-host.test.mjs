import assert from 'node:assert/strict'
import test from 'node:test'
import { detachOverlayChild, linuxHostEnv, retryInterruptedRead } from './linux-host.mjs'

test('only detach the overlay main child through its owner and skip a second unparent', () => {
  const source = `            if view != root && view.parent().is_some() {
                view.unparent();
            }`
  const result = detachOverlayChild(source)
  assert.match(result, /owner\.child\(\).*view\.upcast_ref/)
  assert.match(result, /owner\.set_child\(None::<&gtk4::Widget>\);\s+continue;/)
  assert.equal(result.split('view.unparent();').length, 2)
  for (const changed of ['', source + source, result]) assert.throws(() => detachOverlayChild(changed))
})

test('reject unexpected NSH versions and preserve the development-only read fix', () => {
  assert.throws(() => linuxHostEnv('.', 'unknown'), /updating NSH/)
  assert.match(retryInterruptedRead('matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)'), /Interrupted/)
})
