// Run the packaged renderer via its real private pipe against an isolated, disposable queue.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { desktop, exe } from './tools.mjs'

const renderer = process.argv[2] || path.join(desktop, 'build', 'worker', 'hcb-renderer' + exe)
const dir = mkdtempSync(path.join(tmpdir(), 'hcb-reaction-'))
const proof = randomBytes(32).toString('hex')
const lease = randomBytes(24).toString('base64url')
const runId = randomBytes(12).toString('hex')
const root = '/d/test/contest/' + 'b'.repeat(24) + '/reactions/desktop'
const files = new Map()
const result = path.join(dir, 'result.mp4')
let complete = false
const reactionVideos = []
const task = { runId, layoutId: 'sample', generation: 3, priority: 1 }
const started = performance.now()
const elapsed = () => Math.round(performance.now() - started) + 'ms'
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.headers['x-hcb-desktop'] === proof, true, 'missing scoped Desktop grant')
    assert.ok(!req.headers.authorization && !req.headers.cookie)
    const url = new URL(req.url, 'http://localhost')
    assert.ok(url.pathname.startsWith(root + '/'))
    const p = url.pathname.slice(root.length)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = Buffer.concat(chunks)
    const json = (value) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (files.has(p)) {
      console.log(elapsed(), 'serving', p)
      return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(files.get(p))
    }
    if (p === '/reactions/layouts.json') {
      assert.equal(url.searchParams.get('partition'), '0/1')
      assert.equal(url.searchParams.get('limit'), '8')
      return json({ layouts: [{ id: 'sample', template: 'icpc-landscape' }], tasks: complete ? [] : [task], next: null })
    }
    if (p === '/reactions/worker') return json(JSON.parse(data.toString()).claim ? { lease } : { ok: true })
    if (p === '/reactions/fullRuns/' + runId)
      return json({
        team: { displayName: '云帆队', rankBefore: 6, rankAfter: 4 },
        problem: { letter: 'B' },
        result: { verdict: { shortName: 'AC', isAccepted: true } },
        time: 60000,
        judgedAtMs: 1500,
        reactionVideos,
      })
    if (p.endsWith('/error')) throw Error('Render failed ' + data.toString().replaceAll(proof, '[redacted]'))
    assert.equal(req.method, 'PUT')
    assert.equal(p, '/reactions/results/' + runId + '/sample')
    assert.equal(req.headers['x-hydro-reaction-lease'] === lease, true)
    assert.equal(url.searchParams.get('durationMs'), '1000')
    assert.equal(url.searchParams.get('generation'), '3')
    assert.equal(complete, false)
    writeFileSync(result, data)
    console.log(elapsed(), 'received leased result', data.length, 'bytes')
    complete = true
    json({ ok: true })
  } catch (e) {
    console.error(e.message)
    res.writeHead(400).end()
    proc?.kill()
  }
})
let proc
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + root
  for (const [stream, color] of [
    ['screen', 'blue'],
    ['webcam', 'red'],
  ]) {
    const name = path.join(dir, stream + '.mp4')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=' + color + ':s=96x54:r=24',
      '-t',
      '1',
      '-c:v',
      'libx264',
      name,
    ])
    const p = '/files/segments/' + stream
    files.set(p, readFileSync(name))
    reactionVideos.push({
      hydro: {
        stream,
        windowStartMs: 1000,
        windowEndMs: 2000,
        segments: [{ url: base + p, startMs: 1000, endMs: 2000 }],
      },
    })
  }
  proc = spawn(renderer, [], { stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000 })
  const closed = once(proc, 'close')
  const events = []
  const stages = []
  const log = createInterface({ input: proc.stdout })
  proc.stderr.on('data', (b) => process.stderr.write(b.toString().replaceAll(proof, '[redacted]')))
  log.on('line', (line) => {
    const { status, encoder, stage, queue, queueMore, backoff, failed } = JSON.parse(line)
    if (status === 'rendering') {
      assert.equal(queue, 0)
      assert.equal(queueMore, false)
      assert.equal(backoff, 0)
      assert.equal(failed, 0)
      if (stages.at(-1) !== stage) stages.push(stage)
    } else if (status === 'complete') assert.equal(queue, 0)
    console.log(elapsed(), status, stage || '', encoder || '')
    events.push(status)
    if (status === 'complete' || status === 'retry') proc.stdin.end()
  })
  proc.stdin.write(JSON.stringify({ proof, base, out: dir }) + '\n')
  const [code, signal] = await closed
  assert.equal(code, 0, 'Renderer exit ' + (signal ?? code) + ' after ' + elapsed() + ', events: ' + events.join(', '))
  assert.ok(complete && events.includes('complete'))
  assert.deepEqual(stages, ['downloading', 'composing', 'uploading'])
  const meta = JSON.parse(
    execFileSync('ffprobe', [
      '-loglevel',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,nb_frames,duration',
      '-of',
      'json',
      result,
    ]),
  )
  const video = meta.streams[0]
  assert.equal(video.codec_name, 'h264')
  assert.equal(video.width, 1920)
  assert.equal(video.height, 1080)
  assert.equal(Number(video.nb_frames), 30)
  console.log(
    'Packaged renderer consumed protected clips and uploaded a single leased result',
    JSON.stringify(video),
  )
  if (process.env.HCB_SAMPLE_OUTPUT) copyFileSync(result, process.env.HCB_SAMPLE_OUTPUT)
} finally {
  if (proc?.exitCode == null) proc?.kill()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
