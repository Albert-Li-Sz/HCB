import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { config, desktop, dist, nsh, sha } from './tools.mjs'

const release = 'https://github.com/' + config.updater.github + '/releases/download/desktop-v' + config.version
const archives = readdirSync(dist).filter(
  (f) =>
    f.startsWith('HCB-Desktop-' + config.version + '-') &&
    /-(macos-(aarch64|x86_64)\.tar\.gz|windows-x86_64\.zip)$/.test(f),
)
assert.ok(archives.length, 'Build an application archive before generating an update manifest')
if (!process.argv.includes('--verify')) {
  const key = process.env.HCB_UPDATE_KEY
  if (!key || !path.isAbsolute(key))
    throw Error('Set HCB_UPDATE_KEY to the absolute path of the private .secret file outside the repository')
  nsh(
    'update-manifest',
    '--key',
    key,
    '--entry',
    '.',
    '--notes',
    path.join(desktop, 'packaging', 'notes.md'),
    '--base-url',
    release,
    '-o',
    dist,
    ...archives.map((f) => path.join(dist, f)),
  )
}

// Independently check the detached NSH signature with the public key embedded
// in the application. Verify every platform, including the service sidecar.
const raw = readFileSync(path.join(dist, 'latest.json'))
const signature = Buffer.from(readFileSync(path.join(dist, 'latest.json.sig'), 'utf8').trim(), 'base64')
const key = createPublicKey({
  format: 'der',
  type: 'spki',
  key: Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.from(config.updater.publicKey, 'base64'),
  ]),
})
const valid = (data) => verify(null, Buffer.concat([Buffer.from('nsh-updater-manifest\0'), data]), key, signature)
assert.ok(valid(raw), 'Wrong signing key or corrupted manifest')
assert.ok(!valid(Buffer.concat([raw, Buffer.from(' ')])), 'Altered manifest accepted')
const manifest = JSON.parse(raw)
assert.equal(manifest.id, config.id)
assert.equal(manifest.version, config.version)
assert.equal(Object.keys(manifest.platforms).length, archives.length)
for (const name of archives) {
  const file = path.join(dist, name)
  const entry = Object.values(manifest.platforms).find((e) => e.url === release + '/' + name)
  assert.ok(entry, 'Missing entry for ' + name)
  assert.equal(entry.sha256, sha(file))
  if (entry.size != null) assert.equal(entry.size, statSync(file).size)
}
console.log('Verified signature, rejected altered manifest, verified archives', archives)
