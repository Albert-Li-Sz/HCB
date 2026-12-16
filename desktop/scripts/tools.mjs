import { execFileSync } from 'node:child_process'
import { linuxHostEnv } from './linux-host.mjs'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  renameSync,
  rmSync,
} from 'node:fs'
import path from 'node:path'

export const desktop = path.resolve(import.meta.dirname, '..')
export const ui = path.join(desktop, 'ui')
export const root = path.dirname(desktop)
export const config = JSON.parse(readFileSync(path.join(ui, 'nsh.json'), 'utf8'))
export const platform = { darwin: 'macos', win32: 'windows', linux: 'linux' }[process.platform]
export const arch = { arm64: 'arm64', x64: 'x86_64' }[process.arch]
export const win = platform === 'windows'
export const exe = win ? '.exe' : ''
export const worker = 'hcb-worker' + exe
export const dist = path.resolve(process.env.HCB_DESKTOP_OUTPUT || path.join(root, 'dist', 'desktop', config.version))
export const nsVersion = '0.8.1'
const hashes = {
  'linux-arm64': 'abce29ca4316c14785978327860d378a9e44701bb3c91d1468073841166ba63e',
  'linux-x86_64': '3c75ac3c33a3e1b589a920e7c13899b412e403387e4882f9ebca5d73a144b076',
  'macos-arm64': '9ecbf28fb7ecca8793c07adda622df5aaed51bf16bdd148c98738750f2f12c55',
  'macos-x86_64': 'a33ea6be3e9bfbdc15506d17cd7502d9b95a8c6df77be1808e84311c09f59b6d',
  'windows-arm64': '0ba46ef7462fd21d5492fd21f31f64c37d0a15e9b0cb5eeab748feac981f36ea',
  'windows-x86_64': '8f9f818b5fa36c576adc910689842fe241c919b59fe4fff51d45caacda79d274',
}
export const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
export function run(bin, args, cwd = desktop, opts = {}) {
  return execFileSync(bin, args, { cwd, stdio: 'inherit', ...opts })
}
export const read = (bin, args, cwd) =>
  run(bin, args, cwd, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim()
export function dirs(dir) {
  mkdirSync(dir, { recursive: true })
  return dir
}
function locate(dir) {
  if (!existsSync(dir)) return
  return readdirSync(dir, { recursive: true })
    .filter((f) => path.basename(f) === 'nsh' + exe && statSync(path.join(dir, f)).isFile())
    .map((f) => path.join(dir, f))[0]
}
function setup() {
  // Prefer an existing pinned CLI. The fallback is project-local, never global.
  const provided = process.env.HCB_NSH || 'nsh' + exe
  try {
    if (read(provided, ['--version']).split(' ')[1] === nsVersion) return provided
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const key = platform + '-' + arch
  if (!hashes[key]) throw Error('Unsupported NSH platform ' + key)
  const base = dirs(path.join(desktop, '.tooling'))
  const dest = path.join(base, nsVersion + '-' + key)
  const cached = locate(dest)
  if (cached && read(cached, ['--version']).split(' ')[1] === nsVersion) return cached
  const tmp = mkdtempSync(path.join(base, 'install-'))
  try {
    const name = 'nsh-' + key + (win ? '.zip' : '.tar.gz')
    const archive = path.join(tmp, name)
    const unpacked = dirs(path.join(tmp, 'unpacked'))
    const url = 'https://github.com/longbridge/nsh/releases/download/v' + nsVersion + '/' + name
    console.log('Installing NSH ' + nsVersion + ' locally')
    run('curl' + exe, ['--fail', '--location', '--retry', '3', '--proto', '=https', '-o', archive, url])
    if (sha(archive) !== hashes[key]) throw Error('NSH download checksum mismatch')
    run('tar' + exe, ['-xf', archive, '-C', unpacked])
    const tool = locate(unpacked)
    if (!tool || read(tool, ['--version']).split(' ')[1] !== nsVersion) throw Error('Invalid NSH toolchain')
    renameSync(unpacked, dest)
    return locate(dest)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

let cli
export function nsh(...args) {
  invokeNsh(args)
}
export function invokeNsh(args, opts) {
  cli ??= setup()
  const project = opts?.cwd || ui
  const rust = dirs(path.join(project, '.nsh', 'rust'))
  if (!existsSync(path.join(rust, 'Cargo.lock')))
    copyFileSync(path.join(project, 'Cargo.lock'), path.join(rust, 'Cargo.lock'))
  process.env.CARGO_BUILD_JOBS ??= '4'
  process.env.CARGO_PROFILE_DEV_DEBUG ??= '0'
  process.env.CARGO_PROFILE_RUNNER_LTO ??= 'off'
  process.env.CARGO_PROFILE_RUNNER_CODEGEN_UNITS ??= '16'
  process.env.CARGO_PROFILE_RUNNER_OPT_LEVEL ??= '2'
  const packaged = args[0] === 'package' && args.includes('linux')
  if (platform === 'linux' && (packaged || args[0] === 'dev' || (args[0] === 'test' && args.includes('linux')))) {
    const env = { ...process.env, ...opts?.env, ...linuxHostEnv(path.join(desktop, '.tooling'), nsVersion, !packaged) }
    run(cli, args, ui, { ...opts, env })
    if (packaged) {
      const lock = readFileSync(path.join(rust, 'Cargo.lock'), 'utf8')
      const host = lock.split('[[package]]').find(entry => entry.includes('name = "nsh-platform-linux"'))
      if (!host || host.includes('source =')) throw Error('Packaged without the project Linux overlay fix')
    }
  } else run(cli, args, ui, opts)
}
export function buildWorker() {
  const file = path.join(dirs(path.join(desktop, 'build', 'worker')), worker)
  run('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', file, '.'])
  if (read(file, ['--version']) !== 'HCB Desktop/' + config.version)
    throw Error('Worker / application version mismatch')
  return file
}
