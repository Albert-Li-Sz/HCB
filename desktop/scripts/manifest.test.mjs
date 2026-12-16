import { strict as assert } from 'node:assert'
import { randomBytes, createPublicKey, createPrivateKey } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { manifests } from './manifest.mjs'
import { config } from './tools.mjs'

test('Windows setup offers a folder on install and upgrade without changing the per-user identity', () => {
  const setup = readFileSync(new URL('../packaging/windows.iss', import.meta.url), 'utf8')
  for (const directive of ['DisableDirPage=no', 'UsePreviousAppDir=yes', 'AlwaysShowDirOnReadyPage=yes',
    'PrivilegesRequired=lowest', 'AppId=org.hcb.desktop']) {
    assert.ok(setup.split(/\r?\n/).includes(directive), directive)
  }
  assert.match(setup, /DestDir: "\{app\}"/)
})

test('NSH update channels, legacy macOS and tamper rejection', () => {
  const top = mkdtempSync(join(tmpdir(), 'hcb-feeds-'))
  const seed = randomBytes(32)
  const privateKey = createPrivateKey({ format: 'der', type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]) })
  const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')
  const app = { ...config, version: '0.3.0', updater: { ...config.updater, publicKey } }
  const file = (sub = '') => join(top, sub, 'latest.json')
  const formats = { deb: '', rpm: '-rpm', AppImage: '-appimage', 'tar.gz': '-tar' }
  const linux = ['x86_64', 'aarch64'].flatMap(cpu => Object.keys(formats).map(ext => 'linux-' + cpu + '.' + ext))
  const make = () => {
    for (const arch of ['macos-aarch64.tar.gz', 'macos-x86_64.tar.gz', 'windows-x86_64.zip', ...linux])
      writeFileSync(join(top, 'HCB-Desktop-' + app.version + '-' + arch), arch)
    manifests(app, top, 'notes', seed.toString('base64'))
    manifests(app, top, 'notes')
  }
  try {
    make()
    assert.ok(!existsSync(file('preview')))
    const signed = readFileSync(file('stable'))
    const normal = JSON.parse(signed).platforms
    const old = JSON.parse(readFileSync(file())).platforms
    assert.ok(normal['macos-aarch64'].sha256)
    assert.match(normal['linux-x86_64'].url, /linux-x86_64\.deb$/)
    assert.notEqual(normal['linux-aarch64'].sha256, normal['linux-x86_64'].sha256)
    for (const cpu of ['x86_64', 'aarch64']) {
      for (const [ext, suffix] of Object.entries(formats)) {
        const entry = normal['linux-' + cpu + suffix]
        assert.ok(entry.url.endsWith('/HCB-Desktop-' + app.version + '-linux-' + cpu + '.' + ext))
        assert.ok(entry.size > 0 && entry.sha256)
      }
    }
    assert.equal(old['macos-aarch64'].sha256, undefined)
    assert.deepEqual(old['windows-x86_64'], normal['windows-x86_64'])
    app.version = '0.4.0-beta.1'
    make()
    assert.deepEqual(readFileSync(file('stable')), signed)
    assert.equal(JSON.parse(readFileSync(file('preview'))).version, app.version)
    writeFileSync(file('preview'), signed)
    assert.throws(() => manifests(app, top, 'notes'), /signature/)
    make()
    writeFileSync(join(top, 'HCB-Desktop-' + app.version + '-linux-aarch64.AppImage'), 'different')
    assert.throws(() => manifests(app, top, 'notes'), /checksum/)
    make()
    writeFileSync(join(top, 'HCB-Desktop-' + app.version + '-windows-x86_64.zip'), 'different')
    assert.throws(() => manifests(app, top, 'notes'), /checksum/)
  } finally {
    rmSync(top, { recursive: true, force: true })
  }
})

test('CC uses signed, separate stable and preview manifests for 12 platform archives', () => {
  const cc = JSON.parse(readFileSync(new URL('../../cc/nsh.json', import.meta.url)))
  const dir = mkdtempSync(join(tmpdir(), 'hcb-cc-manifest-'))
  const seed = randomBytes(32)
  const key = createPrivateKey({ format: 'der', type:'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),seed]) })
  cc.updater.publicKey = createPublicKey(key).export({ type:'spki',format:'der' }).subarray(-32).toString('base64')
  const systems = ['windows-x86_64.zip', 'windows-aarch64.zip', ...['aarch64','x86_64'].flatMap(arch =>
    ['macos-'+arch+'.tar.gz', ...['deb','rpm','AppImage','tar.gz'].map(format=>'linux-'+arch+'.'+format)])]
  try {
    for (const version of ['0.2.0','0.3.0-rc.1']) {
      const app = {...cc, version}
      for (const system of systems) writeFileSync(join(dir,'HCB-CC-'+version+'-'+system), system)
      writeFileSync(join(dir,'HCB-Desktop-'+version+'-windows-x86_64.zip'), 'other')
      const channel = manifests(app, dir, 'CC', seed.toString('base64'))
      assert.equal(channel, version.includes('-')?'preview':'stable')
      assert.ok(cc.updater.channels[channel].endsWith('/cc-updates/'+channel+'/latest.json'))
      const manifest = join(dir,channel,'latest.json')
      const data=JSON.parse(readFileSync(manifest))
      assert.equal(data.id,'org.hcb.contest-center')
      assert.equal(Object.keys(data.platforms).length,12)
      assert.match(data.platforms['windows-x86_64'].url,/\/HCB-CC-/)
      manifests(app,dir,'CC')
      writeFileSync(manifest,JSON.stringify(data))
      assert.throws(()=>manifests(app,dir,'CC'),/signature/)
    }
    assert.equal(existsSync(join(dir,'latest.json')),false)
  } finally {
    rmSync(dir,{recursive:true,force:true})
  }
})
