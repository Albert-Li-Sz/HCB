import { createElement as h, useLayoutEffect, useMemo, useRef, useState } from 'react'

// A page can contain 1 MiB of alternating letters and spaces. Decorate only
// the visible window. Leave the rest of each line as plain selectable text.
function value(text = '', spaces, offset, start) {
  const mark = (part, key) => {
    if (!spaces || !part || !/[ \t]/.test(part)) return part
    return part.split(/([ \t])/).map((s, i) => i % 2
      ? h('b', { key: key + i, className: s === ' ' ? 'cc-space' : 'cc-tab' }, s) : s)
  }
  const span = (begin, end) => {
    if (!spaces || end <= start || begin >= start + 384) return text.slice(begin, end)
    const a = Math.max(begin, start), b = Math.min(end, start + 384)
    return [text.slice(begin, a), mark(text.slice(a, b), begin + '-'), text.slice(b, end)]
  }
  if (offset == null) return span(0, text.length)
  const end = offset + (text.codePointAt(offset) > 0xffff ? 2 : 1)
  return [span(0, offset), h('span', { key: 'diff', className: 'cc-diff-point' }, mark(text.slice(offset, end), 'p')),
    span(end, text.length)]
}

export function OutputLines({ diff, spaces, comparing, standard, start }) {
  return useMemo(() => h('div', { className: 'cc-diff-lines', style: { '--digits': Math.max(2, String(diff.total).length) + 'ch' } },
    diff.rows.map(r => h('div', {
      key: r.line, className: 'cc-diff-row', role: 'group', 'data-line': r.line,
      'data-match': comparing && !standard ? !r.column : undefined,
      'aria-label': '第 ' + r.line + ' 行' + (r.note ? '，' + r.note : ''),
    }, h('pre', { className: 'cc-stdout' },
      value(standard ? r.expected : r.actual, spaces, comparing && r.column ? r.offset : null, start))))),
  [diff, spaces, comparing, standard, start])
}

export function Output({ diff, from, setFrom, spaces, comparing, original, start, mirror }) {
  const ref = useRef(null)
  const [copy, setCopy] = useState('')
  const [jump, setJump] = useState(0)
  const seek = useRef(false)
  const move = (n, difference = false) => {
    seek.current = difference
    setFrom(n)
    setJump(x => x + 1)
  }
  useLayoutEffect(() => {
    const pane = ref.current.parentElement
    const marker = seek.current && pane.querySelector('.cc-diff-point')
    pane.scrollTop = 0
    // Use actual glyph metrics for tabs, wide characters and surrogate pairs.
    pane.scrollLeft = marker ? marker.getBoundingClientRect().left - pane.getBoundingClientRect().left +
      pane.scrollLeft - pane.clientWidth * 0.42 : 0
    seek.current = false
    mirror()
  }, [diff, jump])
  useLayoutEffect(() => { setCopy('') }, [original])
  const button = (label, n) => h('button', { type: 'button', onClick: () => move(n) }, label)
  const arrow = (label, n, up) => h('button', {
    type: 'button', 'aria-label': label, title: label, onClick: () => move(n, true),
  }, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
    h('path', { d: up ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 })))
  return h('div', { className: 'cc-diff', ref },
    h(OutputLines, { diff, spaces, comparing, start }),
    h('div', { className: 'cc-diff-nav cc-diff-jump' },
      from > 1 && button('上一页', Math.max(1, from - 60)),
      diff.total >= from + 60 && button('下一页', from + 60),
      !!diff.previous && arrow('上一处差异', diff.previous, true),
      !!diff.first && (diff.first === from && diff.next
        ? arrow('下一处差异', diff.next, false) : arrow('首处差异', diff.first, diff.first < from)),
      diff.first !== from && diff.next > 0 && diff.next !== diff.first && arrow('下一处差异', diff.next, false),
      h('button', { type: 'button', onClick: () => {
        const listener = e => { e.preventDefault(); e.clipboardData.setData('text/plain', original) }
        document.addEventListener('copy', listener)
        try { setCopy(document.execCommand('copy') ? '已复制' : '复制失败') }
        catch { setCopy('复制失败') }
        finally { document.removeEventListener('copy', listener) }
      } }, copy || '复制原文'),
    ))
}
