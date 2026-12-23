import { createElement as h, useMemo, useState } from 'react'

// Pseudo-elements make spaces visible without replacing the underlying text.
// For very long lines keep the DOM bounded and leave raw output selectable.
function value(text, spaces) {
  if (!text || !spaces || text.length > 4096) return text
  return text.split(/([ \t])/).map((s, i) => i % 2
    ? h('b', { key: i, className: s === ' ' ? 'cc-space' : 'cc-tab' }, s) : s)
}

export function Output({ diff, from, setFrom, spaces, comparing, original }) {
  const move = n => {
    setFrom(n)
    const pane = document.querySelector('.cc-output')
    if (pane) pane.scrollTop = 0
  }
  const button = (label, n) => h('button', { type: 'button', onClick: () => move(n) }, label)
  const [copy, setCopy] = useState('')
  const rows = useMemo(() => diff.rows.map(r =>
    h('div', {
      key: r.line, className: 'cc-diff-row', role: 'group', 'data-line': r.line,
      'data-match': comparing ? !r.column : undefined,
      'aria-label': '第 ' + r.line + ' 行' + (r.note ? '，' + r.note : ''),
    },
      h('pre', { className: 'cc-stdout' }, value(r.actual, spaces)),
    )), [diff, spaces, comparing])
  const target = diff.next || diff.first
  const label = target === diff.first ? '首处差异' : '下一处差异'
  return h('div', { className: 'cc-diff' },
    h('div', { className: 'cc-diff-lines', style: { '--digits': Math.max(2, String(diff.total).length) + 'ch' } }, rows),
    h('div', { className: 'cc-diff-nav' },
      from > 1 && button('上一页', Math.max(1, from - 60)),
      diff.total >= from + 60 && button('下一页', from + 60),
      target > 0 && target !== from && h('button', {
        type: 'button', 'aria-label': label, title: label, onClick: () => move(target),
      }, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('path', { d: target > from ? 'M3 6l5 5 5-5' : 'M3 10l5-5 5 5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }))),
      h('button', { type: 'button', onClick: () => {
        const listener = e => { e.preventDefault(); e.clipboardData.setData('text/plain', original) }
        document.addEventListener('copy', listener)
        try { setCopy(document.execCommand('copy') ? '已复制' : '复制失败') }
        catch { setCopy('复制失败') }
        finally { document.removeEventListener('copy', listener) }
      } }, copy || '复制原文'),
    ))
}
