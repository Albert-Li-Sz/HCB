import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { detachOverlayChild, linuxHostEnv, retryInterruptedRead, verifyLinuxPackage } from './linux-host.mjs'

test('check the Linux package lock independently of the development lock', t => {
  const project = mkdtempSync(join(tmpdir(), 'hcb-linux-package-'))
  t.after(() => rmSync(project, { recursive: true, force: true }))
  const write = (workspace, body) => {
    const dir = join(project, '.nsh', workspace)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'Cargo.lock'), body)
  }
  const patched = '[[package]]\nname = "nsh-platform-linux"\nversion = "0.10.1"\n'
  const registry = patched + 'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
  write('rust', registry)
  write('rust-describe', patched)
  verifyLinuxPackage(project, '0.10.1')
  write('rust', patched)
  for (const body of ['', registry, patched + registry, patched.replace('0.10.1', '0.8.1')]) {
    write('rust-describe', body)
    assert.throws(() => verifyLinuxPackage(project, '0.10.1'), /Linux overlay fix/)
  }
})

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
