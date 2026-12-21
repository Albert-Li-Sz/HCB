import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const read = file => readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()
const directory = 'docs/releases'
const notes = new Map()
for (const file of readdirSync(directory).filter(name => name.endsWith('.md'))) {
  assert.match(file, /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?\.md$/)
  const body = read(directory + '/' + file)
  validate(body, file)
  notes.set(file.slice(0, -3), body)
}
function validate(body, file) {
  const sections = body.split(/^## /m)
  assert.equal(sections.shift(), '', 'Do not add a title or preamble to release notes')
  assert.ok([2, 3].includes(sections.length), file + ' must contain two or three sections')
  sections.forEach((section, index) => {
    const [name, ...items] = section.trim().split('\n')
    assert.equal(name, ['改进', '问题修复', '破坏性变更'][index], file)
    assert.match(items.join('\n').trim(), /^- \S.+/u, file + ' has an empty section')
    assert.ok(items.every(item => !item || /^- \S/.test(item)), 'Use short bullet points in ' + file)
  })
}
assert.ok(notes.size)
for (const dir of ['desktop/ui', 'cc']) {
  const { name, version } = JSON.parse(read(dir + '/nsh.json'))
  assert.ok(notes.has('v' + version), 'Missing release notes for ' + name + ' ' + version)
  const crate = read(dir + '/Cargo.toml').split(/^\[package\]$/m)[1]?.split(/^\[/m)[0]
  assert.equal(crate?.match(/^version\s*=\s*"([^"]+)"/m)?.[1], version, name + ' has inconsistent NSH and Cargo versions')
  if (dir === 'desktop/ui') {
    const worker = read('desktop/internal/station/hydro.go').match(/^const Version = "HCB Desktop\/([^"]+)"/m)
    assert.equal(worker?.[1], version, 'The print worker and Desktop have different versions')
  }
}
function check(release) {
  assert.equal(release.name, release.tag_name.replace(/^v/, 'V'))
  assert.match(release.tag_name, /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
  const body = release.body.replace(/\r\n/g, '\n').trim()
  validate(body, release.tag_name)
  if (notes.has(release.tag_name)) assert.equal(body, notes.get(release.tag_name), release.tag_name)
}
if (process.env.GITHUB_EVENT_NAME === 'release') check(JSON.parse(read(process.env.GITHUB_EVENT_PATH)).release)
if (process.argv[2]) read(process.argv[2]).split('\n').forEach(line => check(JSON.parse(line)))
console.log('Release format checked:', [...notes.keys()].join(', '))
