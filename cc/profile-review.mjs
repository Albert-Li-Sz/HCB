// node cc/profile-review.mjs [trusted baseline commit]
// Replay the same self-test navigation and record comparisons with local,
// generated inputs. Timings describe these paths, not end-to-end contest latency.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { transformSync } from 'esbuild'
import { chromium } from 'playwright-core'

const dir = import.meta.dirname
const baseline = process.argv[2]
const rounds = 21
const read = (ref, name) => ref ? execFileSync('git', ['show', ref + ':cc/' + name], { cwd: dir, encoding: 'utf8' })
  : readFileSync(resolve(dir, name), 'utf8')
const engines = []
for (const ref of baseline ? [baseline, null] : [null]) {
  const code = transformSync(read(ref, 'src/compare.ts'), { loader: 'ts', format: 'esm' }).code
  const compare = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  engines.push({
    name: ref || 'working',
    open: compare.outputPages || ((...args) => (from, size) => compare.outputDiff(...args, from, size)),
    record: read(ref, 'web/preferences.js'),
    styles: read(ref, 'web/app.css').replace(/^@import .*$/m, ''),
  })
}
const order = step => step % 2 ? [...engines].reverse() : engines
const times = new Map()
function report(name, engine, ms) {
  const key = name + '/' + engine.name
  if (!times.has(key)) times.set(key, [])
  times.get(key).push(ms)
}

// The 1 MiB self-test limit applies to each field. This example is well
// below it. Some differences are near one another, some are far apart.
const expected = Array.from({ length: 50000 }, (_, i) => String(100000 + i) + '\n')
const actual = expected.map((line, i) => i % 3197 === 2 || i % 12347 === 0 ? String(-i) + '\n' : line)
const output = actual.join(''), reference = expected.join('')
console.log(JSON.stringify({ node: process.version, rounds, fixtureRows: actual.length,
  outputBytes: Buffer.byteLength(output), standardBytes: Buffer.byteLength(reference) }))
function replay(engine) {
  const open = engine.open(output, reference, false)
  let from = 1
  const results = []
  for (const action of ['first', 'page', 'page', 'next', 'next', 'page', 'next', 'prev', 'next', 'next', 'prev', 'first']) {
    const prev = results.at(-1)
    from = action === 'first' ? 1 : action === 'page' ? from + 60 : action === 'next' ? prev.next : prev.previous
    assert.ok(from > 0)
    results.push(open(from, 60))
  }
  return results
}
const answer = replay(engines[0])
assert.equal(answer[0].total, actual.length)
for (let i = -6; i < rounds; i++) {
  for (const engine of order(i)) {
    let start = performance.now()
    const initial = engine.open(output, reference, false)(1, 60)
    const first = performance.now() - start
    assert.deepEqual(initial, answer[0])
    start = performance.now()
    const result = replay(engine)
    const full = performance.now() - start
    assert.deepEqual(result, answer)
    if (i >= 0) {
      report('first self-test comparison', engine, first)
      report('self-test review, first page + 11 moves', engine, full)
    }
  }
}

// Force layout on a real modal, including its scroll panes. Both versions
// must show the same numbered lines and highlight exactly the edited ones.
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
try {
  console.log(JSON.stringify({ chromium: browser.version(), sourceLines: 1500 }))
  for (const engine of engines) {
    const page = await browser.newPage({ viewport: { width: 1230, height: 740 }, reducedMotion: 'reduce' })
    engine.page = page
    await page.addStyleTag({ content: engine.styles })
    await page.evaluate(async (source) => {
      const src = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
      const { compare } = await import(src)
      URL.revokeObjectURL(src)
      window.showRecords = compare
      const left = Array.from({ length: 1500 }, (_, i) => '  ans += (cost[' + i + '] < limit);')
      const right = left.map((s, i) => i % 51 === 3 ? s.replace('<', '<=') : s)
      const records = [left, right].map((lines, i) => ({
        id: String(18528021 + i), lang: 'C++', problem: 'A', text: lines.join('\n'),
      }))
      const numbered = lines => lines.map((s, i) => String(i + 1).padStart(4) + '  ' + s + '\n')
      const truth = [left, right].map(numbered)
      const highlights = truth.map(lines => lines.filter((_, i) => i % 51 === 3).join(''))
      window.review = () => {
        const start = performance.now()
        compare(records[0])
        compare(records[1])
        const dialog = document.querySelector('.cc-compare')
        const panes = Array.from(dialog.querySelectorAll('pre'))
        const heights = panes.map(p => p.scrollHeight)
        const ms = performance.now() - start
        if (panes.length !== 2 || heights[0] !== heights[1] || heights[0] < 1500 * 22) throw Error('Incomplete record panes')
        for (const [i, pane] of panes.entries()) {
          const marked = Array.from(pane.querySelectorAll('.changed'), span => span.textContent).join('')
          if (pane.textContent !== truth[i].join('') || marked !== highlights[i]) throw Error('Record rendering changed')
        }
        dialog.close()
        dialog.remove()
        return ms
      }
    }, engine.record)
  }
  for (let i = -4; i < rounds; i++) {
    for (const engine of order(i)) {
      const ms = await engine.page.evaluate(() => window.review())
      if (i >= 0) report('open two 1500-line submissions + layout', engine, ms)
    }
  }
  // Outside the timings, verify scrolling, keyboard use, mixed-width source,
  // unequal lengths and the unhighlighted path used above the display limit.
  const page = engines.at(-1).page
  for (const width of [1230, 420]) {
    await page.setViewportSize({ width, height: 740 })
    await page.evaluate(() => {
      const left = Array.from({ length: 1250 }, (_, i) => 'int a' + i + ' = 1;')
      left[700] = '\t// 中文 🐾 <b>literal</b>'
      const right = [...left, 'return 0;']
      for (const i of [1, 126, 127, 845]) right[i] += ' // edit'
      for (const [i, lines] of [left, right].entries()) {
        window.showRecords({ id: String(i), lang: 'C++', problem: 'B', text: lines.join('\n') })
      }
    })
    const dialog = page.locator('.cc-compare'), panes = dialog.locator('pre')
    const next = dialog.getByRole('button', { name: '下一组差异' })
    const prev = dialog.getByRole('button', { name: '上一组差异' })
    assert.equal(await panes.locator('b').count(), 0)
    assert.equal(await prev.isDisabled(), true)
    for (const line of [2, 127, 846, 1251, 846]) {
      await (line === 846 && await next.isDisabled() ? prev : next).press('Enter')
      const current = await panes.locator('.current').evaluateAll(nodes => nodes.map(node => {
        const parent = node.parentElement
        return {
          line: parseInt(node.textContent, 10),
          visible: node.offsetTop >= parent.scrollTop && node.offsetTop < parent.scrollTop + parent.clientHeight,
          y: node.offsetTop - parent.scrollTop,
        }
      }))
      assert.equal(current.length, 2)
      assert.equal(current[0].line, line)
      assert.equal(current[0].visible, true)
      assert.deepEqual(current[1], current[0])
    }
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  await page.evaluate(() => {
    for (const id of ['1', '2']) window.showRecords({ id, lang: 'C++', problem: 'B', text: '\n'.repeat(5000) + id })
  })
  assert.equal(await page.locator('.cc-pair pre span').count(), 0)
  assert.equal(await page.locator('.cc-pair pre').last().textContent(), '\n'.repeat(5000) + '2')
  console.log(JSON.stringify({ recordVerification: 'passed', widths: [1230, 420] }))
} finally {
  await browser.close()
}
for (const [name, samples] of times) {
  const values = [...samples].sort((a, b) => a - b)
  const p = n => Number(values[Math.ceil(n * rounds) - 1].toFixed(3))
  console.log(JSON.stringify({ name, n: values.length, p50Ms: p(.5), p95Ms: p(.95),
    samplesMs: samples.map(t => Number(t.toFixed(3))) }))
}
