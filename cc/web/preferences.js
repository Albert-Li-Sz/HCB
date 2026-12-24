// All contest data, including the comparison pin, is scoped to this window.
export const prefs = {
  size: 14,
  tab: 4,
  spaces: true,
  completion: true,
  replyPopup: false,
  dark: false,
  run: 'f9',
  submit: 'f10',
  stay: false,
  split: 54,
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
  hint.setAttribute('role', 'alert')
  hint.textContent = '只在本次打开期间生效。交题前请核对快捷键。'
  const btn = document.createElement('button')
  btn.className = 'primary'
  btn.textContent = '应用设置'
  form.append(hint, btn)
  form.onsubmit = (e) => {
    e.preventDefault()
    const fields = form.elements
    if (fields.run.value === fields.submit.value) {
      hint.textContent = '运行和提交不能使用相同的快捷键。'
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
    document.documentElement.classList.toggle('night', prefs.dark)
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
  // Avoid quadratic diff work and large DOM trees for generated code.
  for (let k = 0; k < max; k++) if (left[k] !== right[k]) changes++
  for (const [record, lines] of [
    [first, left],
    [version, right],
  ]) {
    const pane = document.createElement('section')
    const h = document.createElement('strong')
    h.textContent = '#' + record.id.slice(-8) + ' · ' + record.lang
    const code = document.createElement('pre')
    code.tabIndex = 0
    if (max > 5000) code.textContent = record.text
    else
      for (let i = 0; i < max; i++) {
        const row = document.createElement('span')
        row.textContent = String(i + 1).padStart(4) + '  ' + (lines[i] ?? '') + '\n'
        if (left[i] !== right[i]) row.className = 'changed'
        code.append(row)
      }
    code.onscroll = () => {
      for (const other of box.querySelectorAll('pre'))
        if (other !== code && other.scrollTop !== code.scrollTop) other.scrollTop = code.scrollTop
    }
    pane.append(h, code)
    box.append(pane)
  }
  const summary = document.createElement('p')
  summary.textContent = changes + ' 行内容不同' + (max > 5000 ? ' · 长代码省略高亮' : '')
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
