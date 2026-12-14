import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const read = file => readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim()
const directory = 'docs/releases'
const notes = new Map()
for (const file of readdirSync(directory).filter(name => name.endsWith('.md'))) {
  assert.match(file, /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?\.md$/)
  const body = read(directory + '/' + file)
  const sections = body.split(/^## /m)
  assert.equal(sections.shift(), '', 'Do not add a title or preamble to release notes')
  assert.ok([2, 3].includes(sections.length), file + ' must contain two or three sections')
  sections.forEach((section, index) => {
    const [name, ...items] = section.trim().split('\n')
    assert.equal(name, ['改进', '问题修复', '破坏性变更'][index], file)
    assert.match(items.join('\n').trim(), /^- \S.+/u, file + ' has an empty section')
    assert.ok(items.every(item => !item || /^- \S/.test(item)), 'Use short bullet points in ' + file)
  })
  notes.set(file.slice(0, -3), body)
}
assert.ok(notes.size)
function check(release) {
  assert.equal(release.name, release.tag_name.replace(/^v/, 'V'))
  assert.equal(release.body.replace(/\r\n/g, '\n').trim(), notes.get(release.tag_name), release.tag_name)
}
if (process.env.GITHUB_EVENT_NAME === 'release') check(JSON.parse(read(process.env.GITHUB_EVENT_PATH)).release)
if (process.argv[2]) read(process.argv[2]).split('\n').forEach(line => check(JSON.parse(line)))
console.log('Release format checked:', [...notes.keys()].join(', '))
