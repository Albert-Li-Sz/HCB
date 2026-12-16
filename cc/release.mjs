import { readFileSync } from 'node:fs'
import path from 'node:path'
import { manifests } from '../desktop/scripts/manifest.mjs'
import { root } from '../desktop/scripts/tools.mjs'

const text = (file) => readFileSync(file, 'utf8').trim()
const app = JSON.parse(text(new URL('./nsh.json', import.meta.url)))
const out = path.resolve(root, process.env.HCB_CC_OUTPUT_DIR || 'dist/cc')
const key = process.env.HCB_UPDATE_KEY
const verify = process.argv.includes('--verify')
if (!verify && (!key || !path.isAbsolute(key) || !path.relative(root, key).startsWith('..' + path.sep)))
  throw Error('Provide HCB_UPDATE_KEY as an absolute path outside this repository')
if (!process.env.HCB_RELEASE_NOTES) throw Error('Provide HCB_RELEASE_NOTES')
const channel = manifests(
  app,
  out,
  text(process.env.HCB_RELEASE_NOTES).replace(/\r\n/g, '\n'),
  verify ? undefined : text(key),
)
console.log('Verified HCB CC ' + channel + ' update in ' + out)
