import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { config, dist, sha } from './tools.mjs'
import { manifests, releaseNotes } from './manifest.mjs'

const read = file => readFileSync(file, 'utf8')
const version = config.version
const channel = manifests(config, dist, releaseNotes())
const files = ['latest.json', 'latest.json.sig']
// Desktop V0.3.0 reads the same signed channel files from the original branch.
const compat = process.argv.includes('--compat')
const branch = compat ? 'desktop-updates' : 'main'
const prefix = compat ? '' : '.github/desktop-updates/'
const repo = 'repos/' + config.updater.github + '/'
const api = (route, data) => JSON.parse(execFileSync('gh', ['api', repo + route,
  ...(data ? ['--method', route.startsWith('git/refs/') ? 'PATCH' : 'POST', '--input', '-'] : [])],
{ input: data && JSON.stringify(data), encoding: 'utf8' }))
const release = api('releases/tags/v' + version)
assert.equal(release.draft, false)
assert.equal(release.prerelease, channel === 'preview')
assert.equal(release.name, 'V' + version)
assert.equal(release.body.replace(/\r\n/g, '\n').trim(), JSON.parse(read(path.join(dist, channel, files[0]))).notes, 'Release notes differ')
const assets = new Map(release.assets.map(asset => [asset.name, asset.digest]))
const verify = name => assert.equal(assets.get(name), 'sha256:' + sha(path.join(dist, name)), name)
const { platforms } = JSON.parse(read(path.join(dist, channel, files[0])))
const packages = new Set(Object.values(platforms).map(info => path.basename(info.url)))
for (const name of readdirSync(dist)) {
  if (/(?:\.deb|\.rpm|\.AppImage|-linux-[^.]+\.tar\.gz|\.dmg|-Setup\.exe)$/.test(name)) packages.add(name)
}
for (const name of packages) verify(name)
for (const name of ['windows-x86_64', 'macos-aarch64']) {
  assert.ok(platforms[name], 'Missing platform ' + name)
  verify('HCB-Desktop-' + version + '-' + name + (name.startsWith('macos') ? '.dmg' : '-Setup.exe'))
}
if (channel === 'stable') files.forEach(verify)
const tree = files.map(name => ({
  path: prefix + channel + '/' + name, mode: '100644', type: 'blob', content: read(path.join(dist, channel, name)),
}))
// Publish the manifest and signature together, preserving the other channel.
// A concurrent release cannot be overwritten by a non-fast-forward update.
const refs = api('git/matching-refs/heads/' + branch)
const head = refs.find(ref => ref.ref === 'refs/heads/' + branch)?.object.sha
assert.ok(head, 'Missing branch ' + branch)
const previous = api('git/commits/' + head).tree.sha
// Walk just the signed channel at the captured commit. A recursive repository
// listing can overflow execFileSync's buffer or be truncated by GitHub.
function findManifest(root, filename) {
  let entry = { type: 'tree', sha: root }
  for (const part of filename.split('/')) {
    assert.equal(entry.type, 'tree', 'Invalid update directory')
    const listing = api('git/trees/' + entry.sha)
    assert.equal(listing.truncated, false, 'Incomplete update directory')
    entry = listing.tree.find(item => item.path === part)
    if (!entry) return undefined
  }
  assert.equal(entry.type, 'blob', 'Invalid update manifest')
  return entry
}
const current = findManifest(previous, tree[0].path)
if (current) {
  const manifest = JSON.parse(Buffer.from(api('git/blobs/' + current.sha).content, 'base64').toString())
  assert.ok(new Intl.Collator('en', { numeric: true }).compare(version, manifest.version) >= 0,
    'Refusing to move feed backwards')
}
console.log('Verified release assets for ' + channel + ' V' + version + ' on ' + branch)
if (process.argv.includes('--publish')) {
  const snapshot = api('git/trees', { base_tree: previous, tree })
  const commit = api('git/commits', {
    message: 'Update ' + channel + ' to V' + version, tree: snapshot.sha, parents: [head],
  })
  api('git/refs/heads/' + branch, { sha: commit.sha, force: false })
  console.log('Published signed feed', commit.sha)
} else console.log('Dry run. Pass --publish to update the feed.')
