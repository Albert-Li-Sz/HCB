import { checkedRuntime, appImage, rpm } from '../desktop/scripts/linux-packages.mjs'
import { createDmg } from '../desktop/scripts/dmg.mjs'
import { arch, dirs, platform, root, run, sha, read, invokeNsh, desktop } from '../desktop/scripts/tools.mjs'
import {
  readFileSync,
  writeFileSync,
  cpSync,
  copyFileSync,
  symlinkSync,
  readdirSync,
  existsSync,
  rmSync,
  chmodSync,
  mkdtempSync,
} from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { buildShell } from './bundle.mjs'
const cwd = import.meta.dirname
const { version, name, id } = JSON.parse(readFileSync(path.join(cwd, 'nsh.json')))
const out = dirs(path.resolve(root, process.env.HCB_CC_OUTPUT_DIR || 'dist/cc'))
const stage = mkdtempSync(path.join(out, '.stage-'))
const raw = dirs(path.join(stage, 'raw'))
const cpu = arch === 'arm64' ? 'aarch64' : arch
const icon = path.join(desktop, 'build/appicon.png')
const stem = ['HCB-CC', version, platform, cpu].join('-')
const install = (suffix) => path.join(out, stem + suffix)
const artifacts = []
// Collect the exact packages bundled into the two offline browser documents.
const inputs = new Set()
function includeNotices(folder) {
  const packages = new Set()
  for (const file of inputs) {
    const parts = file.split(path.sep)
    const i = parts.lastIndexOf('node_modules')
    if (i >= 0) packages.add(parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join(path.sep))
  }
  const hydro = '@hydrooj/ui-default'
  const files = [
    'HCB CC — embedded web components',
    'https://github.com/Albert-Li-Sz/HCB',
    'Hydro statement theme, highlighter, Scratchpad editor and toolbar: https://github.com/hydro-dev/Hydro/tree/master/packages/ui-default',
    'CC integrates them with a session-only store, a local editor loader and contest-scoped actions.',
  ]
  for (const folder of [...packages].sort()) {
    const { name, version, license } = JSON.parse(readFileSync(path.join(folder, 'package.json')))
    const notices =
      name === hydro
        ? [path.join(root, 'licenses/Hydro-AGPL-3.0.txt')]
        : name === 'qrcode-generator'
          ? [path.join(root, 'licenses/qrcode-generator-MIT.txt')]
          : readdirSync(folder)
            .filter((f) => /^(?:license(?:-mit)?(?:\.md|\.txt)?|thirdpartynotices\.txt)$/i.test(f))
            .map((f) => path.join(folder, f))
    assert.ok(notices.length, 'Missing web component notice for ' + name)
    files.push(
      '\n' + name + ' ' + version + ' (' + license + ')',
      ...notices.map((f) => readFileSync(f, 'utf8')),
    )
  }
  const text = files.join('\n')
  assert.ok(text.includes(hydro + ' ') && text.includes('monaco-editor ') && text.includes('prismjs '))
  writeFileSync(path.join(dirs(folder), 'CC-Web-Licenses.txt'), text)
}
function commands(folder) {
  const extension = platform === 'windows' ? '.exe' : ''
  const bin = path.join(dirs(path.join(folder, 'bin')), 'submit' + extension)
  run('go', ['build', '-trimpath', '-o', bin, 'main.go'], path.join(cwd, 'cli'), {
    env: { ...process.env, CGO_ENABLED: '0', GOARCH: arch === 'arm64' ? 'arm64' : 'amd64' },
  })
  copyFileSync(bin, path.join(folder, 'bin', 'hcb-print' + extension))
}
function macos() {
  const bundle = name + '.app',
    app = path.join(raw, bundle)
  const payload = dirs(path.join(stage, 'image'))
  includeNotices(path.join(app, 'Contents', 'Resources'))
  commands(path.join(app, 'Contents', 'MacOS'))
  const plist = path.join(app, 'Contents', 'Info.plist')
  run('plutil', [
    '-replace',
    'NSCameraUsageDescription',
    '-string',
    '按本场比赛的监考要求，经你确认后共享本机摄像头画面。',
    plist,
  ])
  run('plutil', [
    '-replace',
    'NSMicrophoneUsageDescription',
    '-string',
    '仅当本场比赛要求录音且你同意后，随摄像头共享麦克风声音。',
    plist,
  ])
  const executable = read('plutil', ['-extract', 'CFBundleExecutable', 'raw', plist])
  // Apple's lipo treats every argument after -verify_arch as an architecture.
  run('lipo', [path.join(app, 'Contents/MacOS', executable), '-verify_arch', process.arch === 'arm64' ? 'arm64' : 'x86_64'])
  const identity = process.env.HCB_CC_SIGN_IDENTITY
  const profile = process.env.HCB_CC_NOTARY_PROFILE
  if (profile && !identity) throw Error('Notarization requires a Developer ID Application identity')
  const notarize = (file, target) => {
    run('xcrun', ['notarytool', 'submit', file, '--keychain-profile', profile, '--wait'])
    run('xcrun', ['stapler', 'staple', target])
    run('xcrun', ['stapler', 'validate', target])
  }
  for (const cli of ['submit', 'hcb-print']) {
    const exe = path.join(app, 'Contents', 'MacOS', 'bin', cli)
    run('codesign', ['--force', '--sign', identity || '-', ...(identity ? ['--options', 'runtime', '--timestamp'] : ['--timestamp=none']), exe])
    run('codesign', ['--verify', '--strict', exe])
  }
  run('codesign', [
    '--force',
    '--sign',
    identity || '-',
    '--preserve-metadata=entitlements',
    ...(identity ? ['--options', 'runtime', '--timestamp'] : ['--timestamp=none']),
    app,
  ])
  if (profile) {
    const archive = path.join(stage, 'notarize.zip')
    run('ditto', ['-c', '-k', '--keepParent', app, archive])
    notarize(archive, app)
  }
  run('codesign', ['--verify', '--strict', '--deep', app])
  run('ditto', [app, path.join(payload, bundle)])
  symlinkSync('/Applications', path.join(payload, 'Applications'))
  const dmg = install('.dmg')
  createDmg(name, payload, dmg)
  if (identity) run('codesign', ['--sign', identity, '--timestamp', dmg])
  if (profile) notarize(dmg, dmg)
  run('hdiutil', ['verify', dmg])
  const update = install('.tar.gz')
  run('tar', ['-czf', update, '-C', raw, bundle], cwd, { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  assert.ok(read('tar', ['-tzf', update]).includes(bundle + '/Contents/Info.plist'))
  artifacts.push(update)
  rmSync(path.join(out, bundle), { recursive: true, force: true })
  run('ditto', [app, path.join(out, bundle)])
  run('codesign', ['--verify', '--strict', '--deep', path.join(out, bundle)])
  artifacts.push(dmg)
}
function windows() {
  const dir = readdirSync(raw, { withFileTypes: true }).find((x) => x.isDirectory())
  assert.ok(dir)
  const app = path.join(raw, dir.name)
  includeNotices(app)
  commands(app)
  const runner = readdirSync(app).find((f) => f.toLowerCase().endsWith('.exe'))
  assert.ok(runner)
  const binary = readFileSync(path.join(app, runner))
  assert.equal(binary.readUInt16LE(binary.readUInt32LE(0x3c) + 4), arch === 'arm64' ? 0xaa64 : 0x8664, 'CC binary has wrong architecture')
  const iscc = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Inno Setup 6',
    'ISCC.exe',
  )
  run(
    process.env.ISCC || (existsSync(iscc) ? iscc : 'iscc.exe'),
    [
      '/DStage=' + app,
      '/DHostArchitecture=' + (arch === 'arm64' ? 'arm64' : 'x64compatible'),
      '/DVersion=' + version,
      '/DStem=' + stem,
      '/DRunner=' + runner,
      '/DOutDir=' + out,
      path.join(cwd, 'windows.iss'),
    ],
    cwd,
  )
  const zip = install('.zip')
  rmSync(zip, { force: true })
  run('tar.exe', ['-a', '-cf', zip, '-C', raw, dir.name])
  artifacts.push(install('-Setup.exe'), zip)
}
function linux() {
  const app = path.join(raw, name),
    runner = name.replace(/[^a-zA-Z0-9]/g, '')
  const bin = path.join(app, runner)
  includeNotices(app)
  commands(app)
  assert.ok(existsSync(bin), 'Missing CC runner')
  assert.equal(JSON.parse(readFileSync(path.join(app, 'nsh/app.json'))).version, version)
  const assets = path.join(cwd, 'linux')
  const build = dirs(path.join(stage, 'worker'))
  copyFileSync(path.join(cwd, 'nsh.json'), path.join(dirs(path.join(build, 'ui')), 'nsh.json'))
  const worker = path.join(app, 'hcb-cc-updates')
  const files = [path.join(desktop, 'linux_update.go'), path.join(assets, 'main.go')].map((src) => {
    const file = path.join(build, path.basename(src))
    copyFileSync(src, file)
    return file
  })
  run('go', ['build', '-mod=readonly', '-trimpath', '-o', worker, ...files], desktop)
  const portablePolicy = 'hcb-cc-portable.apparmor'
  copyFileSync(path.join(assets, portablePolicy), path.join(app, portablePolicy))
  writeFileSync(path.join(app, 'hcb-package'), 'tar.gz\n')
  const tgz = install('.tar.gz')
  run('tar', ['-czf', tgz, '-C', raw, name])
  rmSync(path.join(app, portablePolicy))
  const dir = dirs(path.join(stage, 'deb'))
  const target = (name) => path.join(dir, name)
  const write = (file, text) => {
    dirs(path.dirname(target(file)))
    writeFileSync(target(file), text + '\n')
  }
  cpSync(app, target('usr/lib/' + id), { recursive: true })
  dirs(target('usr/bin'))
  symlinkSync('../lib/' + id + '/' + runner, target('usr/bin/hcb-cc'))
  chmodSync(target('usr/lib/' + id + '/' + runner), 0o755)
  const icons = dirs(target('usr/share/icons/hicolor/1024x1024/apps'))
  copyFileSync(icon, path.join(icons, id + '.png'))
  // Minimal Debian images retain copyright but can exclude all other documentation.
  write(
    'usr/share/doc/hcb-cc/copyright',
    readFileSync(path.join(root, 'LICENSE'), 'utf8') +
      '\n' +
      readFileSync(path.join(app, 'CC-Web-Licenses.txt'), 'utf8'),
  )
  const marker = (format) => write('usr/lib/' + id + '/hcb-package', format)
  marker('deb')
  const entry = 'usr/share/applications/' + id + '.desktop'
  write(
    entry,
    [
      '[Desktop Entry]',
      'Type=Application',
      'Name=HCB CC',
      'Name[zh_CN]=HCB CC 选手端',
      'Exec=hcb-cc',
      'Icon=' + id,
      'Terminal=false',
      'Categories=Education;',
    ].join('\n'),
  )
  run('desktop-file-validate', [target(entry)])
  write(
    'DEBIAN/control',
    [
      'Package: hcb-cc',
      'Version: ' + version.replace('-', '~'),
      'Architecture: ' + { x86_64: 'amd64', arm64: 'arm64' }[arch],
      'Maintainer: HCB <noreply@github.com>',
      'Section: education',
      'Priority: optional',
      'Depends: libc6 (>= 2.39), libgtk-4-1 (>= 4.14), libwebkitgtk-6.0-4, xdg-utils, fonts-noto-cjk, ca-certificates',
      'Recommends: g++, python3, apparmor, pkexec',
      'Description: HCB Contest Center for Hydro participants',
    ].join('\n'),
  )
  write('etc/apparmor.d/hcb-cc', readFileSync(path.join(assets, 'hcb-cc.apparmor'), 'utf8'))
  for (const hook of ['postinst', 'prerm']) {
    const script = target('DEBIAN/' + hook)
    copyFileSync(path.join(assets, 'apparmor.sh'), script)
    chmodSync(script, 0o755)
  }
  const deb = install('.deb')
  run('dpkg-deb', ['--root-owner-group', '--build', dir, deb])
  assert.equal(read('dpkg-deb', ['--field', deb, 'Package']), 'hcb-cc')
  run('dpkg-deb', ['--extract', deb, path.join(stage, 'check')])
  assert.equal(sha(path.join(stage, 'check/usr/bin/hcb-cc')), sha(bin))
  const verify = (folder, format) => {
    assert.equal(sha(path.join(folder, 'usr/bin/hcb-cc')), sha(bin))
    assert.equal(sha(path.join(folder, 'usr/lib', id, 'hcb-cc-updates')), sha(worker))
    assert.equal(readFileSync(path.join(folder, 'usr/lib', id, 'hcb-package'), 'utf8').trim(), format)
  }
  verify(path.join(stage, 'check'), 'deb')
  rmSync(target('DEBIAN'), { recursive: true })
  rmSync(target('etc'), { recursive: true })
  const common = { product: 'hcb-cc', target: dir, assets, cpu, id, stage }
  const redhat = install('.rpm')
  marker('rpm')
  const unpack = dirs(path.join(stage, 'rpm'))
  rpm({ ...common, version: version.replace('-', '~'), output: redhat, verify: unpack })
  verify(unpack, 'rpm')
  const portable = install('.AppImage')
  const unpacked = path.join(stage, 'portable')
  dirs(target('usr/share/doc/hcb-cc/licenses'))
  marker('AppImage')
  appImage({ ...common, runtime: checkedRuntime(cpu, stage), output: portable, verify: unpacked })
  verify(unpacked, 'AppImage')
  artifacts.push(deb, tgz, redhat, portable)
}
try {
  assert.ok(arch && ['macos', 'windows', 'linux'].includes(platform))
  await buildShell(inputs)
  invokeNsh(
    [
      'package',
      '--target',
      platform,
      ...(platform === 'macos' ? ['--arch', arch] : []),
      '--icon',
      '../desktop/build/appicon.png',
      '--out',
      raw,
    ],
    { cwd },
  )
  ;({ macos, windows, linux })[platform]()
  const lab = install(platform === 'windows' ? '-install-lab.ps1' : '-install-lab.sh')
  copyFileSync(path.join(cwd, 'install-lab.' + (platform === 'windows' ? 'ps1' : 'sh')), lab)
  artifacts.push(lab)
  writeFileSync(
    install('-SHA256SUMS.txt'),
    artifacts.map((f) => sha(f) + '  ' + path.basename(f) + '\n').join(''),
  )
} finally {
  rmSync(stage, { recursive: true, force: true })
}
