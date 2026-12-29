// All contest data, including the comparison pin, is scoped to this window.
export const prefs = {
  size: 14,
  tab: 4,
  spaces: true,
  completion: true,
  replyPopup: false,
  dark: matchMedia('(prefers-color-scheme: dark)').matches,
  run: 'f9',
  submit: 'f10',
  stay: false,
  split: 54,
}
export function setDark(enabled) {
  prefs.dark = enabled
  document.documentElement.classList.toggle('night', enabled)
}
export function editorPrefs() {
  const { size, tab, spaces, dark, run, submit, completion } = prefs
  return { size, tab, spaces, dark, run, submit, completion }
}
function dialog(title) {
  document.querySelector('dialog.cc-modal')?.remove()
  const d = document.createElement('dialog')
  d.setAttribute('aria-label', title)
  d.className = 'cc-modal'
  d.innerHTML =
    '<div class="head"><h2></h2><button class="push" type="button" aria-label="关闭">关闭</button></div>'
  d.querySelector('h2').textContent = title
  d.querySelector('button').onclick = () => d.close()
  d.onclose = () => d.remove()
  document.body.append(d)
  return d
}
export function settings(done) {
  const d = dialog('答题设置')
  const keys = ['f6', 'f7', 'f8', 'f9', 'f10', 'alt+s', 'alt+t']
  const form = document.createElement('form')
  form.className = 'cc-options'
  for (const [key, label, choices] of [
    ['size', '代码字号', [12, 14, 16, 18, 20, 22, 24, 28, 32]],
    ['tab', '缩进宽度', [2, 4, 8]],
    ['spaces', '插入空格'],
    ['completion', '代码补全（Tab 接受）'],
    ['dark', '深色阅读'],
    ['run', '运行快捷键', keys],
    ['submit', '提交快捷键', keys],
    ['stay', '提交后留在当前题目'],
    ['replyPopup', '弹出个人回复内容，保留到收起'],
  ]) {
    const row = document.createElement('label')
    row.textContent = label
    const input = document.createElement(choices ? 'select' : 'input')
    input.name = key
    if (choices)
      for (const v of choices)
        input.add(new Option(String(v).toUpperCase(), String(v), false, prefs[key] === v))
    else {
      input.type = 'checkbox'
      input.checked = prefs[key]
    }
    row.append(input)
    form.append(row)
  }
  const hint = document.createElement('small')
  const note = '只在本次打开期间生效。交题前请核对快捷键。'
  hint.setAttribute('role', 'alert')
  hint.textContent = note
  hint.id = 'cc-settings-note'
  const fields = form.elements
  for (const input of [fields.run, fields.submit]) {
    input.setAttribute('aria-describedby', hint.id)
    input.onchange = () => {
      if (fields.run.value === fields.submit.value) return
      fields.run.removeAttribute('aria-invalid')
      fields.submit.removeAttribute('aria-invalid')
      hint.removeAttribute('data-error')
      hint.textContent = note
    }
  }
  const btn = document.createElement('button')
  btn.className = 'primary'
  btn.textContent = '应用设置'
  form.append(hint, btn)
  form.onsubmit = (e) => {
    e.preventDefault()
    if (fields.run.value === fields.submit.value) {
      fields.run.setAttribute('aria-invalid', 'true')
      fields.submit.setAttribute('aria-invalid', 'true')
      hint.dataset.error = ''
      hint.textContent = '运行和提交不能使用相同的快捷键。'
      fields.submit.focus()
      return
    }
    for (const input of fields)
      if (input.name)
        prefs[input.name] =
          input.type === 'checkbox'
            ? input.checked
            : input.name === 'size' || input.name === 'tab'
              ? Number(input.value)
              : input.value
    setDark(prefs.dark)
    d.close()
    done()
  }
  d.append(form)
  d.showModal()
}
export function splitter() {
  const area = document.querySelector('.workspace')
  if (!area) return
  area.querySelector('.cc-split')?.remove()
  const read = area.querySelector('#readPane:not([hidden])')
  if (!read || !area.querySelector('#writePane:not([hidden])')) return
  const bar = document.createElement('div')
  bar.className = 'cc-split'
  bar.tabIndex = 0
  bar.setAttribute('role', 'separator')
  bar.setAttribute('aria-label', '拖动或用左右键调整分栏，双击复位')
  bar.setAttribute('aria-orientation', 'vertical')
  bar.setAttribute('aria-valuemin', '25')
  bar.setAttribute('aria-valuemax', '75')
  const resize = (percent) => {
    prefs.split = Math.max(25, Math.min(75, Math.round(percent)))
    bar.setAttribute('aria-valuenow', String(prefs.split))
    area.style.setProperty('--split', prefs.split + '%')
  }
  bar.onkeydown = (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      resize(e.key === 'Home' ? 25 : e.key === 'End' ? 75 : prefs.split + (e.key === 'ArrowLeft' ? -3 : 3))
    }
  }
  let bounds
  bar.onpointerdown = (e) => {
    if (e.button !== 0) return
    bar.setPointerCapture(e.pointerId)
    bounds = area.getBoundingClientRect()
    area.classList.add('resizing')
  }
  bar.onpointermove = (e) => {
    if (bounds && bar.hasPointerCapture(e.pointerId)) resize((100 * (e.clientX - bounds.left)) / bounds.width)
  }
  bar.onlostpointercapture = () => {
    bounds = null
    area.classList.remove('resizing')
  }
  bar.ondblclick = () => resize(54)
  read.after(bar)
  resize(prefs.split)
}
let first = null
export function forgetRecords() {
  first = null
  document.querySelector('dialog.cc-modal')?.remove()
}
export function compare(version) {
  if (!first || first.problem !== version.problem || first.id === version.id) {
    first = version
    return '已选中 ' + version.problem + ' 题 #' + version.id.slice(-6) + '，请在同题另一条记录点「对比」。'
  }
  const d = dialog(version.problem + ' 题 · 按行对比')
  d.classList.add('cc-compare')
  const box = document.createElement('div')
  box.className = 'cc-pair'
  const left = first.text.split('\n'),
    right = version.text.split('\n')
  let changes = 0
  const max = Math.max(left.length, right.length)
  // Group consecutive equal or changed lines. A one-line edit to a large
  // program now needs at most three spans per pane instead of one per line.
  // textContent keeps source untrusted and preserves selection across groups.
  const groups = []
  for (let k = 0; k < max; k++) {
    const changed = left[k] !== right[k]
    if (changed) changes++
    if (max <= 5000 && groups.at(-1)?.changed !== changed) groups.push({ start: k, changed, nodes: [] })
  }
  const panes = []
  for (const [record, lines] of [
    [first, left],
    [version, right],
  ]) {
    const pane = document.createElement('section')
    const h = document.createElement('strong')
    h.textContent = '#' + record.id.slice(-8) + ' · ' + record.lang
    const code = document.createElement('pre')
    code.setAttribute('aria-label', '提交记录 ' + h.textContent)
    code.tabIndex = 0
    if (!groups.length) code.textContent = record.text
    else groups.forEach((group, index) => {
      const end = groups[index + 1]?.start ?? max
      let text = '', width = 0
      for (let i = group.start; i < end; i++) {
        const line = String(i + 1).padStart(4) + '  ' + (lines[i] ?? '')
        width = Math.max(width, line.length)
        text += line + '\n'
      }
      const span = document.createElement('span')
      span.textContent = text
      if (group.changed) span.className = 'changed'
      // Skip layout of offscreen runs only when monospaced character counts
      // give exact geometry. Tabs, wide glyphs and emoji use normal layout.
      if (group.start >= 60 && end - group.start > 16 && !/[^ -~\n]/.test(text)) {
        span.style.contentVisibility = 'auto'
        span.style.containIntrinsicSize = 'auto ' + width + 'ch auto ' + (end - group.start) * 22 + 'px'
      }
      code.append(span)
      group.nodes.push(span)
    })
    code.onscroll = () => {
      for (const other of panes)
        if (other !== code && other.scrollTop !== code.scrollTop) other.scrollTop = code.scrollTop
    }
    panes.push(code)
    pane.append(h, code)
    box.append(pane)
  }
  const summary = document.createElement('div')
  summary.className = 'cc-review-tools'
  const counter = document.createElement('span')
  counter.textContent = changes + ' 行内容不同' + (max > 5000 ? ' · 长代码省略高亮' : '')
  summary.append(counter)
  const edits = groups.filter(group => group.changed)
  if (edits.length) {
    let index = -1
    const position = document.createElement('span')
    position.setAttribute('role', 'status')
    const jump = step => {
      const group = edits[index + step]
      if (!group) return
      for (const node of edits[index]?.nodes || []) node.classList.remove('current')
      index += step
      for (const [i, node] of group.nodes.entries()) {
        node.classList.add('current')
        const parent = panes[i]
        parent.scrollTop = node.offsetTop - parent.clientHeight * .22
      }
      position.textContent = (index + 1) + ' / ' + edits.length + ' · 第 ' + (group.start + 1) + ' 行'
      previous.disabled = !index
      next.disabled = index === edits.length - 1
    }
    const control = (label, step) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.onclick = () => {
        const focused = document.activeElement === button
        jump(step)
        if (focused && button.disabled) panes[0].focus({ preventScroll: true })
      }
      return button
    }
    const previous = control('上一组差异', -1), next = control('下一组差异', 1)
    previous.disabled = true
    summary.append(position, previous, next)
  }
  d.append(summary, box)
  d.showModal()
  first = null
  return ''
}
export function confirmPrintResolved(done) {
  const d = dialog('结束本次打印核对')
  const p = document.createElement('p')
  p.textContent = '请先确认打印员已核对队列和出纸情况。结束核对会保留文本，不撤销已收到的任务，也不会自动重发。'
  const btn = document.createElement('button')
  btn.className = 'primary'
  btn.textContent = '已核对，返回编辑'
  btn.onclick = () => { d.close(); done() }
  d.append(p, btn)
  d.showModal()
}

export function confirmRestore(version, apply) {
  const d = dialog('恢复到在线编程')
  const p = document.createElement('p')
  p.textContent =
    '使用 ' +
    version.problem +
    ' 题 #' +
    version.id.slice(-8) +
    ' 的 ' +
    version.lang +
    ' 代码替换该题当前草稿？恢复后不会自动提交。'
  const btn = document.createElement('button')
  btn.className = 'primary'
  btn.textContent = '确认替换草稿'
  btn.onclick = () => {
    d.close()
    apply()
  }
  d.append(p, btn)
  d.showModal()
}
