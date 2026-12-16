import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

// NSH 0.8.1's development socket treats a signal during read as a disconnect.
// Reproduced on x86_64 Linux under emulation. Keep the fix local to the GTK
// development host. No registry edits, changes to the CLI or packaged code.
const crate = 'nsh-dev-0.8.1'
const checksum = '59fdf4b17e0ac71496c7eec521dbf0c281874faf64e3a3932a53a46b9ff34131'

export function retryInterruptedRead(source) {
  const before = 'matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)'
  if (source.split(before).length !== 2) throw Error('Review the NSH development socket patch')
  return source.replace(before, 'matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted)')
}

export function linuxHostEnv(base, version) {
  if (version !== '0.8.1') throw Error('Recheck interrupted reads before updating the NSH Linux development host')
  const dest = path.join(base, crate + '-eintr')
  if (!existsSync(dest)) {
    mkdirSync(base, { recursive: true })
    const tmp = mkdtempSync(path.join(base, 'host-'))
    try {
      const cache = path.join(process.env.CARGO_HOME || path.join(homedir(), '.cargo'), 'registry/cache')
      const cached = existsSync(cache) && readdirSync(cache)
        .map(dir => path.join(cache, dir, crate + '.crate')).find(file => existsSync(file))
      const file = cached || path.join(tmp, 'source.crate')
      if (!cached) execFileSync('curl', ['-fL', '--retry', '3', '--proto', '=https', '-o', file,
        'https://static.crates.io/crates/nsh-dev/' + crate + '.crate'])
      const bytes = readFileSync(file)
      if (createHash('sha256').update(bytes).digest('hex') !== checksum) throw Error('Invalid NSH development crate')
      execFileSync('tar', ['-xzf', '-', '-C', tmp], { input: bytes })
      const client = path.join(tmp, crate, 'src/client.rs')
      writeFileSync(client, retryInterruptedRead(readFileSync(client, 'utf8')))
      // Cargo is invoked by NSH. Scope --config to these processes, without
      // replacing any existing project or user .cargo/config.toml.
      writeFileSync(path.join(tmp, 'cargo'), '#!/bin/sh\nPATH="$HCB_HOST_PATH"\nexport PATH\nexec cargo --config "$HCB_HOST_CONFIG" "$@"\n', { mode: 0o755 })
      try { renameSync(tmp, dest) } catch (err) {
        if (err.code !== 'ENOTEMPTY' || !existsSync(dest)) throw err
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  return {
    HCB_HOST_CONFIG: 'patch.crates-io.nsh-dev.path=' + JSON.stringify(path.join(dest, crate)),
    HCB_HOST_PATH: process.env.PATH,
    PATH: dest + path.delimiter + process.env.PATH,
  }
}
