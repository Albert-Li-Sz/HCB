import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { config, desktop, dirs, read, run, sha } from './tools.mjs'

const resources = path.join(desktop, 'packaging/linux')

// Pinned upstream Type 2 runtimes. Offline builds must supply the same bytes.
const runtimeRelease = '20251108'
const runtimeHashes = {
  x86_64: '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d',
  aarch64: '00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444',
}
export function checkedRuntime(cpu, stage) {
  assert.ok(Object.hasOwn(runtimeHashes, cpu), 'Unknown AppImage CPU')
  const file = process.env.HCB_APPIMAGE_RUNTIME
    ? path.resolve(process.env.HCB_APPIMAGE_RUNTIME)
    : path.join(stage, 'runtime-' + cpu)
  if (!process.env.HCB_APPIMAGE_RUNTIME) {
    const url = 'https://github.com/AppImage/type2-runtime/releases/download/' + runtimeRelease + '/runtime-' + cpu
    run('curl', ['--proto', '=https', '--fail', '--location', '--retry', '3', '--output', file, url])
  }
  assert.equal(sha(file), runtimeHashes[cpu], 'Unexpected AppImage runtime for ' + cpu)
  return file
}

export function rpm({ target, cpu, version, output, verify, product = 'hcb-desktop', assets = resources }) {
  const top = mkdtempSync(path.join(tmpdir(), 'hcb-rpm-'))
  try {
    for (const dir of ['BUILD', 'BUILDROOT', 'SOURCES', 'SPECS', 'RPMS', 'SRPMS']) dirs(path.join(top, dir))
    run('rpmbuild', ['-bb', '--target', cpu, '--define', '_topdir ' + top,
      '--define', 'hcb_version ' + version, '--define', 'hcb_repo ' + config.updater.github,
      path.join(assets, product + '.spec')], desktop, { env: { ...process.env, HCB_PACKAGE_DIR: target } })
    const folder = path.join(top, 'RPMS', cpu)
    const files = readdirSync(folder).filter(name => name.endsWith('.rpm'))
    assert.equal(files.length, 1)
    copyFileSync(path.join(folder, files[0]), output)
  } finally {
    rmSync(top, { recursive: true, force: true })
  }
  run('rpm', ['-K', output])
  assert.equal(read('rpm', ['-qp', '--qf', '%{NAME} %{VERSION} %{ARCH}', output]), product + ' ' + version + ' ' + cpu)
  run('bash', ['-o', 'pipefail', '-c', 'rpm2cpio "$1" | cpio -idm --quiet', 'verify', output], verify)
}

export function appImage({ target, stage, runtime, output, verify, id = config.id, product = 'hcb-desktop', assets = resources }) {
  const entry = id + '.desktop'
  copyFileSync(path.join(assets, 'AppRun'), path.join(target, 'AppRun'))
  chmodSync(path.join(target, 'AppRun'), 0o755)
  copyFileSync(path.join(resources, 'AppImage-Type2-runtime.txt'),
    path.join(target, 'usr/share/doc', product, 'licenses/AppImage-Type2-runtime.txt'))
  symlinkSync('usr/share/applications/' + entry, path.join(target, entry))
  symlinkSync('usr/share/icons/hicolor/1024x1024/apps/' + id + '.png', path.join(target, id + '.png'))
  symlinkSync(id + '.png', path.join(target, '.DirIcon'))
  const squash = path.join(stage, 'app.squashfs')
  run('mksquashfs', [target, squash, '-noappend', '-all-root', '-no-xattrs', '-no-progress', '-comp', 'gzip'])
  run('sh', ['-ec', 'cat "$1" "$2" > "$3"', 'assemble', runtime, squash, output])
  chmodSync(output, 0o755)
  run('unsquashfs', ['-no-progress', '-o', String(statSync(runtime).size), '-d', verify, output])
  run('desktop-file-validate', [path.join(verify, entry)])
  assert.ok(statSync(path.join(verify, 'AppRun')).mode & 0o111)
  assert.equal(sha(path.join(verify, '.DirIcon')), sha(path.join(target, id + '.png')))
}
