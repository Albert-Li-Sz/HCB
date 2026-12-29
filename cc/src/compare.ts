// A self-test keeps only its current page of strings and one checkpoint per
// 128 lines. Even 1 MiB of empty lines needs at most 8192 checkpoints.
export type OutputLine = {
  line: number; actual?: string; expected?: string; column: number; offset: number; note: string
}

const stride = 128
const normalize = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n$/, '')
const show = (s: string) => s === ' ' ? '空格' : s === '\t' ? '制表符' : s ? '「' + s + '」' : '行尾'

function blockEnd(text: string, start: number) {
  for (let i = 0; i < stride; i++) {
    start = text.indexOf('\n', start) + 1
    if (!start) break
  }
  return start
}

function describe(u?: string, v?: string) {
  let offset = 0, column = 1
  if (u === undefined) return { column, offset, note: '缺少这一行' }
  if (v === undefined) return { column, offset, note: '多出这一行' }
  while (offset < u.length && u.codePointAt(offset) === v.codePointAt(offset)) {
    offset += u.codePointAt(offset)! > 0xffff ? 2 : 1
    column++
  }
  const at = (s: string) => offset < s.length ? String.fromCodePoint(s.codePointAt(offset)!) : ''
  const note = u === v + ' ' ? '末尾多了一个空格' : v === u + ' ' ? '末尾少了一个空格'
    : '第 ' + column + ' 列应为' + show(at(v)) + '，实际为' + show(at(u))
  return { column, offset, note }
}

// Scope the index to one pair of output fields. Editing either field, toggling
// trimming, switching problems or leaving the contest drops this index.
export function outputPages(actual: string, expected?: string, trim = false) {
  const a = normalize(actual), b = normalize(expected ?? '')
  const checkpoints: { left: number; right: number; previous: number; next: number }[] = []
  let first = 0, column = 0, count = 0, total = 0

  return (from = 1, size = 60) => {
    const rows: OutputLine[] = []
    const build = checkpoints.length === 0
    const block = build ? 0 : Math.max(0, Math.min(checkpoints.length - 1, Math.floor((from - 1) / stride)))
    const start = checkpoints[block]
    // Empty output has no rows. A lone newline is one blank row.
    let left = start?.left ?? (actual ? 0 : 1), right = start?.right ?? (expected ? 0 : 1)
    let line = block * stride, previous = start?.previous ?? 0, next = 0
    let last = 0, waiting = 0
    // On later visits, scan at most one partial block and the requested rows.
    // The checkpoint gives the first differing line beyond the current block.
    const stop = build ? Infinity : Math.max(line + stride, from + size - 1)
    while (line < stop && (left <= a.length || right <= b.length)) {
      if (build && line % stride === 0) {
        checkpoints.push({ left, right, previous: last, next: 0 })
        // Compare a whole off-page block at once. Fall back to individual
        // lines for edits, trailing blanks and the block after any mismatch.
        if ((!last || line - last >= stride) && (line + stride < from || line >= from + size - 1)) {
          const end = blockEnd(a, left)
          const other = right + end - left
          if (end && (expected === undefined || a.slice(left, end) === b.slice(right, other))) {
            line += stride
            left = end
            if (expected !== undefined) right = other
            continue
          }
        }
      }
      const endA = a.indexOf('\n', left), endB = b.indexOf('\n', right)
      const x = left > a.length ? undefined : a.slice(left, endA < 0 ? a.length : endA)
      const y = right > b.length ? undefined : b.slice(right, endB < 0 ? b.length : endB)
      left = endA < 0 ? a.length + 1 : endA + 1
      right = endB < 0 ? b.length + 1 : endB + 1
      line++
      const visible = line >= from && line < from + size
      const u = trim ? x?.trimEnd() : x, v = trim ? y?.trimEnd() : y
      if (expected !== undefined && u !== v) {
        if (build) {
          count++
          last = line
          while (waiting < checkpoints.length - 1) checkpoints[waiting++].next = line
        }
        if (line < from) previous = line
        if (!next && line > from) next = line
        if (!first || visible) {
          const diff = describe(u, v)
          if (!first) { first = line; column = diff.column }
          if (visible) rows.push({ line, actual: x, expected: y, ...diff })
        }
      } else if (visible) {
        const note = expected === undefined ? '' : x === y ? '相同' : '忽略行尾空白后相同'
        rows.push({ line, actual: x, expected: y, column: 0, offset: 0, note })
      }
    }
    if (build) total = line
    else if (!next) next = start.next
    const summary = expected === undefined ? '运行完成' : !first ? '输出一致' :
      '首处不同在第 ' + first + ' 行，第 ' + column + ' 列'
    return { rows, summary, first, next, previous, count, total }
  }
}

export function outputDiff(actual: string, expected?: string, trim = false, from = 1, size = 60) {
  return outputPages(actual, expected, trim)(from, size)
}

export function compare(actual: string, expected?: string) {
  return outputDiff(actual, expected, true, 1, 0).summary
}
