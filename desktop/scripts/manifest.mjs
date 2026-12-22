import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { config, desktop, dist, dirs, sha } from './tools.mjs'

const frame = (bytes) => Buffer.concat([Buffer.from('nsh-updater-manifest\0'), bytes])
const text = (file) => readFileSync(file, 'utf8').trim()
const put = (file, data) => writeFileSync(file, data, { mode: 0o644 })
export const releaseNotes = () => text(process.env.HCB_RELEASE_NOTES ||
  path.join(desktop, '..', 'docs', 'releases', 'v' + config.version + '.md')).replace(/\r\n/g, '\n')

// NSH 0.10.1 signs the framed, exact bytes with a raw Ed25519 seed. The older
// GitHub feed and the new DMG clients require different, separately signed data.
export function manifests(app, folder, notes, secret) {
  const { version, updater, id } = app
  const channel = /^\d+\.\d+\.\d+$/.test(version) ? 'stable' : 'preview'
  assert.match(version, /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
  const release = 'https://github.com/' + updater.github + '/releases/download/v' + version
  const pub = createPublicKey({
    format: 'der', type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(updater.publicKey, 'base64')]),
  })
  let key
  if (secret) {
    const seed = Buffer.from(secret, 'base64')
    assert.equal(seed.length, 32, 'Invalid NSH secret')
    key = createPrivateKey({
      format: 'der', type: 'pkcs8',
      key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    })
    if (!pub.equals(createPublicKey(key))) throw Error('Signing key does not match embedded public key')
  }
  const cc = id === 'org.hcb.contest-center'
  const prefix = (cc ? 'HCB-CC-' : 'HCB-Desktop-') + version + '-'
  // DEB retains its original key for clients released before format selection.
  const linuxSuffix = { deb: '', rpm: '-rpm', AppImage: '-appimage', 'tar.gz': '-tar' }
  const platforms = {}
  for (const name of readdirSync(folder).sort()) {
    if (!name.startsWith(prefix)) continue
    const match = name.slice(prefix.length).match(/^(?:(macos-(?:aarch64|x86_64))\.tar\.gz|(windows-(?:x86_64|aarch64))\.zip|(linux-(?:x86_64|aarch64))\.(deb|rpm|AppImage|tar\.gz))$/)
    if (!match) continue
    const file = path.join(folder, name)
    const platform = match[1] || match[2] || match[3] + linuxSuffix[match[4]]
    platforms[platform] = { url: release + '/' + name, sha256: sha(file), size: statSync(file).size }
  }
  assert.ok(Object.keys(platforms).length, 'Build an application archive first')
  function output(location, entries) {
    const expected = { id, version, notes, platforms: entries }
    const file = path.join(location, 'latest.json')
    if (key) {
      dirs(location)
      const data = Buffer.from(JSON.stringify(expected, null, 2) + '\n')
      const signature = sign(null, frame(data), key).toString('base64')
      put(file, data)
      put(file + '.sig', signature + '\n')
    }
    const data = readFileSync(file)
    const signature = Buffer.from(text(file + '.sig'), 'base64')
    assert.ok(verify(null, frame(data), pub, signature), 'Invalid update signature')
    assert.ok(!verify(null, frame(Buffer.concat([data, Buffer.from(' ')])), pub, signature))
    assert.deepEqual(JSON.parse(data), expected, 'Unexpected release, notes or platform checksum')
  }
  output(path.join(folder, channel), platforms)
  if (!cc && channel === 'stable') {
    const legacy = { ...platforms }
    // No sha256 means a page link, never an installable archive, on pre-DMG clients.
    for (const os of ['macos-aarch64', 'macos-x86_64']) {
      if (legacy[os]) legacy[os] = { url: 'https://github.com/' + updater.github + '/releases/tag/v' + version }
    }
    output(folder, legacy)
  }
  return channel
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const key = process.env.HCB_UPDATE_KEY
  const verifyOnly = process.argv.includes('--verify')
  if (!verifyOnly && (!key || !path.isAbsolute(key) || !path.relative(path.dirname(desktop), key).startsWith('..')))
    throw Error('Set HCB_UPDATE_KEY to a private .secret file outside the repository')
  const channel = manifests(config, dist, releaseNotes(), verifyOnly ? undefined : text(key))
  console.log('Verified ' + channel + ' manifest and platform archives in ' + dist)
}
