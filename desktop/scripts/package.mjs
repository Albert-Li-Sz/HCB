import {
  copyFileSync,
  cpSync,
  existsSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { linuxBundle } from './linux.mjs'
import { arch, buildWorker, config, desktop, dirs, dist, nsh, platform, read, run, sha, worker } from './tools.mjs'

if (!['windows', 'macos', 'linux'].includes(platform) || !arch || (platform === 'windows' && arch !== 'x86_64')) {
  throw Error('Build on macOS (Apple silicon or Intel) Windows x64 or Linux x86_64/ARM64.')
}
const { version, name } = config
const stem = 'HCB-Desktop-' + version + '-' + platform + '-' + (arch === 'arm64' ? 'aarch64' : arch)
const renderer = 'hcb-renderer' + (platform === 'windows' ? '.exe' : '')
const rendererPath = path.join(desktop, 'build', 'worker', renderer)
const localPython = path.join(
  desktop,
  '.tooling',
  'renderer',
  platform === 'windows' ? 'Scripts/python.exe' : 'bin/python',
)
const upstream = path.join(desktop, '.tooling', 'reactions-upstream')
run(process.env.HCB_PYTHON || (existsSync(localPython) ? localPython : 'python3'), [
  '../media-worker/package.py',
  '--output',
  dirs(path.dirname(rendererPath)),
  ...(existsSync(upstream) ? ['--checkout', upstream] : []),
])
// Exercise the actual one-file executable with a live control pipe before
// spending time on the native release build or creating any installer.
run(process.execPath, ['scripts/check-renderer.mjs', rendererPath])
const bundled = buildWorker()
const packaging = path.join(desktop, 'packaging')
const stage = path.join(desktop, 'build', 'staging', platform + '-' + arch)
rmSync(stage, { recursive: true, force: true })
dirs(dist)
const out = dirs(path.join(stage, 'app'))
nsh(
  'package',
  '--target',
  platform,
  ...(platform === 'macos' ? ['--arch', arch] : []),
  '--icon',
  '../build/appicon.png',
  '-o',
  out,
)

function mac() {
  const bundle = name + '.app'
  const app = path.join(out, bundle)
  const bin = path.join(app, 'Contents', 'MacOS', worker)
  copyFileSync(bundled, bin)
  const renderBin = path.join(path.dirname(bin), renderer)
  copyFileSync(rendererPath, renderBin)
  for (const file of [bin, renderBin, app]) run('codesign', ['--force', '--sign', '-', '--timestamp=none', file])
  run('codesign', ['--verify', '--strict', '--deep', app])
  const archive = path.join(dist, stem + '.tar.gz')
  run('tar', ['-czf', archive, '-C', out, bundle], desktop, { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const files = read('tar', ['-tzf', archive])
  for (const file of [worker, renderer]) if (!files.includes('/MacOS/' + file)) throw Error('Missing ' + file)
  const payload = dirs(path.join(stage, 'payload'))
  run('ditto', [app, path.join(payload, bundle)])
  symlinkSync('/Applications', path.join(payload, 'Applications'))
  const image = path.join(dist, stem + '.dmg')
  run('hdiutil', ['create', '-ov', '-volname', name, '-format', 'UDZO', '-srcfolder', payload, image])
  run('hdiutil', ['verify', image])
  const mount = dirs(path.join(stage, 'verify'))
  run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image])
  try {
    const installed = path.join(mount, bundle)
    run('codesign', ['--verify', '--deep', '--strict', installed])
    if (readlinkSync(path.join(mount, 'Applications')) !== '/Applications') throw Error('Invalid drop target')
    for (const file of [bin, renderBin]) {
      if (sha(path.join(installed, 'Contents', 'MacOS', path.basename(file))) !== sha(file))
        throw Error('Unexpected worker in DMG')
    }
  } finally {
    run('hdiutil', ['detach', mount])
  }
  const direct = path.join(dist, bundle)
  rmSync(direct, { recursive: true, force: true })
  cpSync(app, direct, { recursive: true, verbatimSymlinks: true })
  run('codesign', ['--verify', '--strict', '--deep', direct])
}
function windows() {
  const directory = readdirSync(out, { withFileTypes: true }).find((file) => file.isDirectory())
  if (!directory) throw Error('No NSH app directory')
  const app = path.join(out, directory.name)
  const runner = readdirSync(app).find((f) => f.toLowerCase().endsWith('.exe'))
  if (!runner) throw Error('Missing native runner')
  copyFileSync(bundled, path.join(app, worker))
  copyFileSync(rendererPath, path.join(app, renderer))
  const archive = path.join(dist, stem + '.zip')
  run('tar.exe', ['-a', '-cf', archive, '-C', out, directory.name])
  const files = read('tar.exe', ['-tf', archive])
  for (const file of [worker, renderer]) if (!files.includes(file)) throw Error('Missing ' + file)
  const defaultIscc = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Inno Setup 6',
    'ISCC.exe',
  )
  const iscc = process.env.ISCC || (existsSync(defaultIscc) ? defaultIscc : 'iscc.exe')
  run(iscc, [
    '/DVersion=' + version,
    '/DStage=' + app,
    '/DRunner=' + runner,
    '/DOutDir=' + dist,
    path.join(packaging, 'windows.iss'),
  ])
}
if (platform === 'macos') mac()
else if (platform === 'linux') linuxBundle({
  app: path.join(out, name), worker: bundled, renderer: rendererPath,
  icon: path.join(desktop, 'build/appicon.png'), arch, stage, stem: path.join(dist, stem),
})
else windows()
const checksums = readdirSync(dist)
  .filter((f) => f.startsWith(stem) && /\.(?:tar\.gz|dmg|exe|zip|deb|rpm|AppImage)$/.test(f))
  .sort()
  .map((f) => sha(path.join(dist, f)) + '  ' + f)
writeFileSync(path.join(dist, 'SHA256SUMS-' + platform + '-' + arch + '.txt'), checksums.join('\n') + '\n')
console.log('HCB Desktop ' + version, dist)
