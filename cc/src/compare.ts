// Shared by the offline editor and the pre-contest compiler check. Scan each
// line once, even for large runs of spaces in pasted data or program output.
export function compare(actual: string, expected?: string) {
  if (expected === undefined) return '运行完成'
  const a = actual.trimEnd()
  const b = expected.trimEnd()
  if (a === b) return '输出一致'
  let left = 0, right = 0, line = 1
  while (left <= a.length || right <= b.length) {
    const endA = a.indexOf('\n', left)
    const endB = b.indexOf('\n', right)
    const x = a.slice(left, endA < 0 ? a.length : endA).trimEnd()
    const y = b.slice(right, endB < 0 ? b.length : endB).trimEnd()
    if (x !== y) {
      let i = 0
      while (x[i] === y[i]) i++
      return '首处不同在第 ' + line + ' 行，第 ' + (i + 1) + ' 列'
    }
    left = endA < 0 ? a.length + 1 : endA + 1
    right = endB < 0 ? b.length + 1 : endB + 1
    line++
  }
  return '输出一致'
}
