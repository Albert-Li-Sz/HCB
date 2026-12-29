// Reuse Hydro's panel and input. Output is untrusted text from Hydro’s judge.
import { createElement as h, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useSelector, useDispatch } from 'react-redux'
import Panel from '@hydrooj/ui-default/components/scratchpad/PanelComponent'
import DataInput from '@hydrooj/ui-default/components/scratchpad/DataInputComponent'
import { outputPages } from '../src/compare'
import { Output, OutputLines } from './output'
import { post } from './scratchpad-adapter'

const maxBytes = 1 << 20

export function Pretest() {
  const dispatch = useDispatch()
  const visible = useSelector((state) => state.ui.pretest.visible)
  const supported = useSelector((state) => window.LANGS[state.editor.lang]?.pretest !== false)
  const { input, expected, message, rows, isRunning, outdated } = useSelector((state) => state.pretest)
  const [size, setSize] = useState(38)
  const pane = useRef(null)
  const resize = (v) => setSize(Math.max(24, Math.min(68, Math.round(v))))
  const change = (field, value) => {
    // Only large inputs can exceed the pretest UTF-8 byte limit.
    if (value.length > maxBytes || (value.length * 3 > maxBytes && new TextEncoder().encode(value).length > maxBytes)) {
      dispatch({ type: 'CC_RESULT', payload: { message: '每栏不超过 1 MiB，本次修改未应用。', rows: [] } })
      return
    }
    dispatch({ type: 'CC_INPUT', payload: { [field]: value } })
  }
  useLayoutEffect(() => {
    // Background WebKit views may defer Monaco's ResizeObserver until focus returns.
    window.editor?.layout()
    if (!visible) return
    pane.current.querySelectorAll('label textarea').forEach((el, i) => {
      el.setAttribute('aria-label', i ? '标准输出' : '自测输入')
    })
  }, [visible])
  const row = rows?.[0]
  const [trim, setTrim] = useState(false)
  const [spaces, setSpaces] = useState(true)
  const [from, setFrom] = useState(1)
  const comparing = !!row && !outdated && !isRunning && row.input === input && !row.reason && !!expected
  const reference = comparing ? expected : undefined
  const page = useMemo(() => outputPages(row?.out || '', reference, trim), [row, reference, trim])
  const diff = useMemo(() => page(from), [page, from])
  useLayoutEffect(() => { setFrom(1) }, [row, expected, trim, comparing])
  const [start, setStart] = useState(0)
  const scroll = useRef(null), standard = useRef(null)
  // The standard column remains a native Hydro input. When not editing,
  // show the same output page and scroll it with the judge's raw output.
  const mirror = () => {
    const out = scroll.current, other = standard.current
    if (!out) return
    if (other) {
      other.scrollTop = out.scrollTop
      other.scrollLeft = out.scrollLeft
    }
    // Round to blocks so scrolling within the window does not rebuild the rows.
    const ch = out.querySelector('.cc-diff-row')?.firstElementChild
    const width = ch ? parseFloat(getComputedStyle(ch).fontSize) * 0.6 : 7.8
    setStart(Math.max(0, Math.floor(out.scrollLeft / width / 96) - 1) * 96)
  }
  useLayoutEffect(() => {
    const out = scroll.current, other = standard.current
    if (!out) return
    const left = other?.firstElementChild
    const right = out.querySelector('.cc-diff-lines')
    if (!right) return
    right.style.minWidth = ''
    if (left) {
      left.style.minWidth = ''
      const common = Math.max(left.scrollWidth, right.scrollWidth) + 'px'
      left.style.minWidth = right.style.minWidth = common
    }
    mirror()
  }, [comparing, diff, visible])
  const verdict = useMemo(() => {
    if (isRunning) return message || '正在等待 Hydro…'
    if (outdated) return '代码或语言已修改，请重新运行'
    if (!row) return message ? '自测未完成' : ''
    if (row.input !== input) return '输入已修改，请重新运行'
    return (row.reason ? row.reason + ' · ' : '') + row.ms + ' ms' + (row.memory ? ' · ' + row.memory + ' KiB' : '')
  }, [isRunning, row, input, message, outdated])
  const diagnostic = useMemo(() => [message, row?.err].filter(Boolean).join('\n'), [message, row])
  if (!visible || (!supported && !isRunning)) return null
  const control = (key) => document.querySelector('[data-global-hotkey="' + key + '"]')?.click()
  const btn = (text, onClick, props) => h('button', { type: 'button', onClick, ...props }, text)
  const mismatch = diagnostic?.match(/:(\d+)(?::\d+)?:\s*(?:fatal |error|warning)|\bline (\d+)\b/i)
  const line = Number(mismatch?.[1] || mismatch?.[2])
  const jump = () => {
    const editor = window.editor
    const lineNumber = Math.min(line, editor.getModel().getLineCount())
    editor.setPosition({ lineNumber, column: 1 })
    editor.revealLineInCenter(lineNumber)
    editor.focus()
  }
  const field = (key, name, placeholder) => h('label', null,
    h('span', null, name),
    h('div', { className: key === 'expected' && comparing ? 'cc-standard' : undefined,
      onWheel: e => {
        if (key !== 'expected' || !comparing || e.currentTarget.matches(':focus-within')) return
        const out = scroll.current
        if (out) out.scrollBy(e.deltaX, e.deltaY)
      },
      onFocus: e => {
        if (key !== 'expected' || !comparing) return
        const input = e.target
        input.scrollTop = (from - 1) * parseFloat(getComputedStyle(input).lineHeight) + (scroll.current?.scrollTop || 0)
        input.scrollLeft = scroll.current?.scrollLeft || 0
      } },
      h(DataInput, { title: placeholder, value: key === 'input' ? input : expected, onChange: v => change(key, v) }),
      key === 'expected' && comparing && h('div', { ref: standard, 'aria-hidden': true, className: 'cc-standard-lines' },
        h(OutputLines, { diff, spaces, start, comparing, standard: true })),
    ),
  )
  return h('section', { className: 'cc-pretest', ref: pane, 'aria-label': 'Hydro 自测', style: { flexBasis: size + '%' } },
    h('div', {
      className: 'cc-grip', role: 'separator', tabIndex: 0, 'aria-label': '调整自测高度',
      'aria-orientation': 'horizontal', 'aria-valuenow': size, 'aria-valuemin': 24, 'aria-valuemax': 68,
      onPointerDown: (e) => e.currentTarget.setPointerCapture(e.pointerId),
      onPointerMove: (e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const { bottom, height } = pane.current.parentNode.getBoundingClientRect()
        resize(100 * (bottom - e.clientY) / height)
      },
      onKeyDown: (e) => {
        if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        resize(size + (e.key === 'ArrowUp' ? 4 : -4))
      },
    }),
    h(Panel, {
      title: h('div', { className: 'cc-testbar' },
        h('strong', null, 'Hydro 自测'),
        h('span', { className: 'cc-verdict', role: 'status', title: verdict,
          'aria-label': comparing ? diff.summary + ' · ' + verdict : undefined }, verdict),
        isRunning
          ? btn('停止等待', () => post('stop-test'))
          : btn('运行', () => control('f9'), { className: 'cc-run' }),
        supported && btn('收起', () => control('alt+p'), { 'aria-label': '收起自测' }),
      ),
    }, h('div', { className: 'cc-io' },
      field('input', '输入', '输入测试数据'),
      field('expected', '标准输出', '可选，填入后自动对比'),
      h('div', { className: 'cc-outputs' },
        h('span', { className: 'cc-output-title' }, '程序输出'),
        h('div', { className: 'cc-output', ref: scroll, onScroll: mirror, role: 'group', 'aria-label': '程序输出', tabIndex: 0 },
          row && h(Output, { diff, from, setFrom, spaces, comparing, original: row.out || '', start, mirror }),
          line > 0 && btn('跳到第 ' + line + ' 行', jump),
          !isRunning && diagnostic && h('pre', { className: 'cc-stderr' }, diagnostic),
          row && h('div', { className: 'cc-diff-nav' },
            btn('显示空白', () => setSpaces(!spaces), { 'aria-pressed': spaces }),
            btn('忽略行尾空白', () => setTrim(!trim), { 'aria-pressed': trim }),
          ),
          !row && !message && h('small', null, '代码和输入发往 Hydro 自测，不计入比赛成绩。标准输出仅在本机对比。'),
        ),
      ),
    )),
  )
}
