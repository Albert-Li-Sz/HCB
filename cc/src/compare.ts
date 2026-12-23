// Diff raw judge output in memory. Keep only the requested page, even for a
// megabyte of empty lines. A single final line ending terminates the last line.
export type OutputLine = {
  line: number; actual?: string; expected?: string; column: number; note: string
}
export function outputDiff(actual: string, expected?: string, trim = false, from = 1, size = 60) {
  const rows: OutputLine[] = []
  const normalize = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  const a = normalize(actual), b = normalize(expected ?? '')
  const show = (s: string) => s === ' ' ? '空格' : s === '\t' ? '制表符' : s ? '「' + s + '」' : '行尾'
  let first = 0, column = 0, next = 0, count = 0, left = 0, right = 0, line = 0
  while (left <= a.length || right <= b.length) {
    const endA = a.indexOf('\n', left), endB = b.indexOf('\n', right)
    const x = left > a.length ? undefined : a.slice(left, endA < 0 ? a.length : endA)
    const y = right > b.length ? undefined : b.slice(right, endB < 0 ? b.length : endB)
    left = endA < 0 ? a.length + 1 : endA + 1
    right = endB < 0 ? b.length + 1 : endB + 1
    line++
    const visible = line >= from && line < from + size
    const u = trim ? x?.trimEnd() : x, v = trim ? y?.trimEnd() : y
    let col = 0, note = ''
    if (expected !== undefined && u !== v) {
      count++
      if (!first || visible) {
        let i = 0
        col = 1
        if (u === undefined) note = '缺少这一行'
        else if (v === undefined) note = '多出这一行'
        else {
          while (i < u.length && u.codePointAt(i) === v.codePointAt(i)) {
            i += u.codePointAt(i)! > 0xffff ? 2 : 1
            col++
          }
          const at = (s: string) => i < s.length ? String.fromCodePoint(s.codePointAt(i)!) : ''
          note = (u === v + ' ' ? '末尾多了一个空格' : v === u + ' ' ? '末尾少了一个空格'
            : '第 ' + col + ' 列应为' + show(at(v)) + '，实际为' + show(at(u)))
        }
      }
      if (!first) { first = line; column = col }
      if (!next && line > from) next = line
    } else if (expected !== undefined) note = x === y ? '相同' : '忽略行尾空白后相同'
    if (visible) rows.push({ line, actual: x, expected: y, column: col, note })
  }
  const summary = expected === undefined ? '运行完成' : !first ? '输出一致' :
    '首处不同在第 ' + first + ' 行，第 ' + column + ' 列'
  return { rows, summary, first, next, count, total: line }
}

export function compare(actual: string, expected?: string) {
  return outputDiff(actual, expected, true, 1, 0).summary
}
