import {
  copyFileSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { arch, buildWorker, config, desktop, dirs, dist, nsh, platform, read, run, sha, worker } from './tools.mjs'

if (!['windows', 'macos'].includes(platform) || !arch || (platform === 'windows' && arch !== 'x86_64')) {
  throw Error('Build on macOS (Apple silicon or Intel) or Windows x64.')
}
const { id, version, name } = config
const stem = 'HCB-Desktop-' + version + '-' + platform + '-' + (arch === 'arm64' ? 'aarch64' : arch)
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
  for (const file of [bin, app]) run('codesign', ['--force', '--sign', '-', '--timestamp=none', file])
  run('codesign', ['--verify', '--strict', '--deep', app])
  const archive = path.join(dist, stem + '.tar.gz')
  run('tar', ['-czf', archive, '-C', out, bundle], desktop, { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  if (!read('tar', ['-tzf', archive]).includes('/MacOS/' + worker)) throw Error('Missing print worker')
  // The disk image is drag-and-drop. The Installer wizard uses the current
  // user's Applications directory so the app can replace itself on update.
  const payload = dirs(path.join(stage, 'payload'))
  run('ditto', [app, path.join(payload, bundle)])
  const plist = path.join(stage, 'components.plist')
  run('pkgbuild', ['--analyze', '--root', payload, plist])
  run('plutil', ['-replace', '0.BundleIsRelocatable', '-bool', 'NO', plist])
  const component = path.join(stage, 'HCB.pkg')
  run('pkgbuild', [
    '--root',
    payload,
    '--component-plist',
    plist,
    '--scripts',
    path.join(packaging, 'scripts'),
    '--identifier',
    id,
    '--version',
    version,
    '--install-location',
    '/Applications',
    component,
  ])
  const layout = path.join(stage, 'installer.xml')
  const resources = dirs(path.join(stage, 'resources'))
  for (const file of ['Welcome.html', 'Complete.html'])
    copyFileSync(path.join(packaging, file), path.join(resources, file))
  writeFileSync(
    layout,
    readFileSync(path.join(packaging, 'installer.xml'), 'utf8').replace('@VERSION@', version).replace('@ARCH@', arch),
  )
  const installer = path.join(dist, stem + '.pkg')
  run('productbuild', ['--distribution', layout, '--resources', resources, '--package-path', stage, installer])
  const verify = path.join(stage, 'verify')
  run('pkgutil', ['--expand-full', installer, verify])
  const choices = read('installer', ['-showChoicesXML', '-pkg', installer, '-target', 'CurrentUserHomeDirectory'])
  if (!choices.includes('<string>hcb</string>')) throw Error('Installer missing HCB destination')
  const installed = path.join(verify, 'HCB.pkg', 'Payload', bundle)
  run('codesign', ['--verify', '--deep', '--strict', installed])
  if (sha(path.join(installed, 'Contents', 'MacOS', worker)) !== sha(bin)) throw Error('Unexpected worker in package')
  symlinkSync('/Applications', path.join(payload, 'Applications'))
  const image = path.join(dist, stem + '.dmg')
  run('hdiutil', ['create', '-ov', '-volname', name, '-format', 'UDZO', '-srcfolder', payload, image])
  run('hdiutil', ['verify', image])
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
  const archive = path.join(dist, stem + '.zip')
  run('tar.exe', ['-a', '-cf', archive, '-C', out, directory.name])
  if (!read('tar.exe', ['-tf', archive]).includes(worker)) throw Error('Missing print worker')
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
else windows()
const checksums = readdirSync(dist)
  .filter((f) => f.startsWith(stem))
  .sort()
  .map((f) => sha(path.join(dist, f)) + '  ' + f)
writeFileSync(path.join(dist, 'SHA256SUMS-' + platform + '-' + arch + '.txt'), checksums.join('\n') + '\n')
console.log('HCB Desktop ' + version, dist)
