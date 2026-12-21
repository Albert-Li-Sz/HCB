import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, cpSync, openSync, readSync, closeSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { appImage, checkedRuntime, rpm } from './linux-packages.mjs'
import { arch as hostArch, config, dirs, read, root, run, sha } from './tools.mjs'

export function debVersion(version) {
  assert.match(version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  return version.replace('-', '~')
}

// The NSH archive is generated before either of our private helpers is present.
// Build every format from the finished tree and check each extracted payload.
export function linuxBundle({ app, worker, renderer, icon, arch, stage, stem }) {
  const { name, id, version } = config
  const cpu = { x86_64: ['amd64', 62], arm64: ['arm64', 183] }[arch]
  assert.ok(cpu, 'Unsupported architecture')
  const machine = arch === 'arm64' ? 'aarch64' : 'x86_64'
  const runtime = checkedRuntime(machine, stage)
  const runner = name.replace(/[^a-zA-Z0-9]/g, '')
  const target = dirs(path.join(stage, 'package'))
  const install = (file) => path.join(target, file)
  const location = 'usr/lib/' + id
  const bin = install(location)
  const write = (file, body) => {
    dirs(path.dirname(install(file)))
    writeFileSync(install(file), body, { mode: 0o644 })
  }
  cpSync(app, bin, { recursive: true })
  copyFileSync(worker, path.join(bin, 'hcb-worker'))
  copyFileSync(renderer, path.join(bin, 'hcb-renderer'))
  const programs = [runner, 'hcb-worker', 'hcb-renderer']
  for (const program of programs) {
    const file = path.join(bin, program)
    const fd = openSync(file, 'r')
    const header = Buffer.alloc(20)
    try { readSync(fd, header) } finally { closeSync(fd) }
    assert.equal(header.subarray(0, 6).toString('hex'), '7f454c460201', 'Expected 64-bit Linux ELF ' + program)
    assert.equal(header.readUInt16LE(18), cpu[1], 'Wrong CPU for ' + program)
    chmodSync(file, 0o755)
  }
  assert.equal(JSON.parse(readFileSync(path.join(bin, 'nsh/app.json'), 'utf8')).version, version)
  dirs(install('usr/bin'))
  symlinkSync('../lib/' + id + '/' + runner, install('usr/bin/hcb-desktop'))
  const icons = dirs(install('usr/share/icons/hicolor/1024x1024/apps'))
  copyFileSync(icon, path.join(icons, id + '.png'))
  const entry = 'usr/share/applications/' + id + '.desktop'
  const desktopEntry = (portable) => `[Desktop Entry]
Type=Application
Name=${name}
Comment=Manage competitions, screens, printing and video
Comment[zh_CN]=管理比赛、大屏、打印和视频
Exec=${portable ? 'hcb-desktop' : '/usr/bin/hcb-desktop\nTryExec=/usr/bin/hcb-desktop'}
Icon=${id}
StartupWMClass=${id}
Terminal=false
Categories=Utility;
Keywords=HCB;Hydro;ICPC;XCPC;
`
  write(entry, desktopEntry(false))
  run('desktop-file-validate', [install(entry)])
  write('usr/share/doc/hcb-desktop/copyright', ['LICENSE', 'NOTICE'].map(file =>
    readFileSync(path.join(root, file), 'utf8')).join('\n'))
  cpSync(path.join(root, 'licenses'), install('usr/share/doc/hcb-desktop/licenses'), { recursive: true })
  const marker = location + '/hcb-package'
  const check = (folder, format) => {
    const extract = (file) => path.join(folder, file)
    assert.equal(readFileSync(extract(marker), 'utf8'), format + '\n')
    assert.equal(readlinkSync(extract('usr/bin/hcb-desktop')), readlinkSync(install('usr/bin/hcb-desktop')))
    assert.equal(readFileSync(extract(entry), 'utf8'), desktopEntry(format === 'tar.gz' || format === 'AppImage'))
    for (const file of [...programs, 'nsh/app.json', 'nsh/bundle.nshc']) {
      assert.equal(sha(path.join(folder, location, file)), sha(path.join(bin, file)), file)
    }
    for (const program of programs) assert.ok(statSync(extract(location + '/' + program)).mode & 0o111)
    if (arch === hostArch) assert.equal(read(extract(location + '/hcb-worker'), ['--version']), 'HCB Desktop/' + version)
    console.log('Verified ' + machine + ' ' + format)
  }

  write(marker, 'rpm\n')
  const rpmDir = dirs(path.join(stage, 'rpm'))
  rpm({ target, cpu: machine, version: debVersion(version), output: stem + '.rpm', verify: rpmDir })
  check(rpmDir, 'rpm')

  write(marker, 'deb\n')
  const output = stem + '.deb'
  write('DEBIAN/control', `Package: hcb-desktop
Version: ${debVersion(version)}
Architecture: ${cpu[0]}
Maintainer: HCB <Albert-Li-Sz@users.noreply.github.com>
Section: utils
Priority: optional
Homepage: https://github.com/${config.updater.github}
Recommends: pkexec
Depends: libc6 (>= 2.39), libgtk-4-1 (>= 4.14), libwebkitgtk-6.0-4, cups-client, xdg-utils, dbus-user-session | dbus-x11, gnome-keyring | ksecretd, gstreamer1.0-plugins-good, gstreamer1.0-plugins-bad, gstreamer1.0-libav, fonts-noto-cjk, ca-certificates, ffmpeg
Description: HCB Desktop competition workstation
 Native competition operations, multi-display output and video, with
 a local CUPS print service and Reaction renderer.
`)
  run('dpkg-deb', ['--root-owner-group', '-Zxz', '-z3', '--build', target, output])
  assert.equal(read('dpkg-deb', ['-f', output, 'Architecture']), cpu[0])
  const verify = dirs(path.join(stage, 'extracted'))
  run('dpkg-deb', ['-x', output, verify])
  check(verify, 'deb')

  // Keep package-manager metadata and absolute executable paths out of portable builds.
  const folder = path.basename(stem)
  const portable = dirs(path.join(stage, 'portable', folder))
  cpSync(install('usr'), path.join(portable, 'usr'), { recursive: true, verbatimSymlinks: true })
  writeFileSync(path.join(portable, entry), desktopEntry(true))
  run('desktop-file-validate', [path.join(portable, entry)])
  symlinkSync('usr/bin/hcb-desktop', path.join(portable, 'hcb-desktop'))
  writeFileSync(path.join(portable, marker), 'tar.gz\n')
  run('tar', ['--owner=0', '--group=0', '--numeric-owner', '-czf', stem + '.tar.gz', '-C', path.dirname(portable), folder])
  const unpacked = dirs(path.join(stage, 'tar'))
  run('tar', ['-xzf', stem + '.tar.gz', '-C', unpacked])
  assert.equal(sha(path.join(unpacked, folder, 'hcb-desktop')), sha(path.join(bin, runner)))
  check(path.join(unpacked, folder), 'tar.gz')

  writeFileSync(path.join(portable, marker), 'AppImage\n')
  const appDir = path.join(stage, 'AppDir')
  appImage({ target: portable, stage, runtime, output: stem + '.AppImage', verify: appDir })
  check(appDir, 'AppImage')
}
