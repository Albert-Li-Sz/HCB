import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

// The dev host can receive signals during a socket read on Linux under emulation.
export function retryInterruptedRead(source) {
  const before = 'matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)'
  if (source.split(before).length !== 2) throw Error('Review the NSH development socket patch')
  return source.replace(before, 'matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted)')
}

// Surface::stop drains the view map before window::clear. Unparenting the main
// child behind GtkOverlay's back leaves a stale pointer when the window closes.
// Only change the main child in Mounter::clear. Other parents use NSH's path.
export function detachOverlayChild(source) {
  const before = `            if view != root && view.parent().is_some() {
                view.unparent();
            }`
  if (source.split(before).length !== 2) throw Error('Review the NSH Linux overlay patch')
  return source.replace(before, `            if view != root && view.parent().is_some() {
                if let Some(owner) = view.parent().and_downcast::<gtk4::Overlay>() {
                    if owner.child().as_ref() == Some(view.upcast_ref::<gtk4::Widget>()) {
                        owner.set_child(None::<&gtk4::Widget>);
                        continue;
                    }
                }
                view.unparent();
            }`)
}

const platform = {
  name: 'nsh-platform-linux',
  checksum: 'f5eee2b4d013b1859e8ba19232bda05c1e4c22b3f7b91b622d1830ffd5a3aa8a',
  file: 'src/mount.rs',
  apply: detachOverlayChild,
}

// NSH 0.10.1 packages the Linux app from rust-describe. The development
// workspace in .nsh/rust can still point at the unpatched registry crate.
export function verifyLinuxPackage(project, version) {
  const lock = path.join(project, '.nsh', 'rust-describe', 'Cargo.lock')
  const packages = readFileSync(lock, 'utf8').split('[[package]]')
  const hosts = packages.filter(entry => entry.includes('name = "' + platform.name + '"'))
  if (hosts.length !== 1 || !hosts[0].includes('version = "' + version + '"') || hosts[0].includes('source =')) {
    throw Error('Packaged without the project Linux overlay fix in ' + lock)
  }
}

const dev = {
  name: 'nsh-dev',
  checksum: 'd69aaac39d428d7614b945d139a30369d86052173f3f945487a7b4d8766a0b06',
  file: 'src/client.rs',
  apply: retryInterruptedRead,
}

function patchCrate(tmp, version, { name, checksum, file, apply }) {
  const crate = name + '-' + version
  const cache = path.join(process.env.CARGO_HOME || path.join(homedir(), '.cargo'), 'registry/cache')
  const cached = existsSync(cache) && readdirSync(cache)
    .map(dir => path.join(cache, dir, crate + '.crate')).find(item => existsSync(item))
  const archive = cached || path.join(tmp, crate + '.crate')
  if (!cached) execFileSync('curl', ['-fL', '--retry', '3', '--proto', '=https', '-o', archive,
    'https://static.crates.io/crates/' + name + '/' + crate + '.crate'])
  const bytes = readFileSync(archive)
  if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw Error('Invalid NSH source: ' + crate)
  execFileSync('tar', ['-xzf', '-', '-C', tmp], { input: bytes })
  const target = path.join(tmp, crate, file)
  writeFileSync(target, apply(readFileSync(target, 'utf8')))
}

export function linuxHostEnv(base, version, development = true) {
  if (version !== '0.10.1') throw Error('Review the Linux platform fixes before updating NSH')
  const patches = development ? [platform, dev] : [platform]
  const stamp = createHash('sha256').update(readFileSync(import.meta.filename)).digest('hex').slice(0, 12)
  const dest = path.resolve(base, 'linux-' + (development ? 'dev-' : 'package-') + version + '-' + stamp)
  if (!existsSync(dest)) {
    mkdirSync(base, { recursive: true })
    const tmp = mkdtempSync(path.join(base, 'host-'))
    try {
      for (const patch of patches) patchCrate(tmp, version, patch)
      // Scope Cargo overrides to this NSH invocation, without editing the
      // user's registry, PATH or the project's own Cargo configuration.
      const lines = patches.map(p => p.name + ' = { path = ' + JSON.stringify(path.join(dest, p.name + '-' + version)) + ' }')
      writeFileSync(path.join(tmp, 'host.toml'), '[patch.crates-io]\n' + lines.join('\n') + '\n')
      writeFileSync(path.join(tmp, 'cargo'), '#!/bin/sh\nPATH="$HCB_HOST_PATH"\nexport PATH\nexec cargo --config "$HCB_HOST_CONFIG" "$@"\n', { mode: 0o755 })
      try { renameSync(tmp, dest) } catch (err) {
        if (err.code !== 'ENOTEMPTY' || !existsSync(dest)) throw err
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  return {
    HCB_HOST_CONFIG: path.join(dest, 'host.toml'),
    HCB_HOST_PATH: process.env.PATH,
    PATH: dest + path.delimiter + process.env.PATH,
  }
}
