// Only the participant section travels into the opaque Hydro frame. Never run site
// scripts, forward form posts, or interpret instructions from clarification text.
const button = (action, label, primary = false) => {
  const node = document.createElement('button')
  node.className = (primary ? 'primary ' : '') + 'rounded button'
  node.type = 'button'
  node.dataset.desk = action
  node.textContent = label
  return node
}

export function deskSection(doc, packet, s, options) {
  const print = packet.view === 'print'
  const section = print
    ? doc.querySelector('#printKioskContainer')?.closest('.section')
    : doc.querySelector('.section--clarifications')
  if (!section) throw Error('当前 Hydro 主题缺少选手服务区')
  for (const node of section.querySelectorAll(
    'img, input, [name=enable_print_kiosk], [data-is-admin] button',
  ))
    node.remove()
  for (const node of section.querySelectorAll('*')) {
    for (const key of ['id', 'href', 'data-desk', 'data-is-admin', 'data-route', 'form', 'tabindex'])
      node.removeAttribute(key)
  }
  const [heading, composeTitle] = section.querySelectorAll(':scope > .section__header')
  const [body, compose] = section.querySelectorAll(':scope > .section__body')
  const main = document.createElement('div')
  main.className = 'main cc-desk'
  main.append(section)
  if (print) {
    // Hydro leaves this slot blank for the browser print kiosk. CC supplies
    // a text-only editor and delegates file selection to its native host.
    const title = heading.querySelector('.section__title')
    if (title) title.textContent = title.textContent.replace(/^Print Request\b/, '申请打印')
    const pick = heading.querySelector('button[name=add_print_task]')
    if (!pick || !body) throw Error('当前 Hydro 主题缺少新建打印任务按钮')
    pick.classList.remove('primary')
    pick.dataset.desk = 'pick-print'
    pick.textContent = '选择文件'
    pick.type = 'button'
    const clear = button('clear-print', '清空')
    clear.disabled = !s.printCode()
    pick.after(clear)
    body.id = 'printKioskContainer'
    body.classList.remove('no-padding')
    body.innerHTML =
      '<label for="print-code">打印内容</label><textarea class="textbox" spellcheck="false" autocomplete="off" id="print-code" placeholder="直接粘贴代码，或选择 UTF-8 文本文件。最多 65535 个字符。"></textarea><pre hidden></pre><div class="cc-buttons"><span class="supplementary" id="print-meta"></span></div>'
    const area = body.querySelector('textarea')
    area.textContent = '\n' + s.printCode()
    const confirm = options.confirm
    const pre = body.querySelector('pre')
    if (confirm) {
      pre.hidden = false
      pick.hidden = clear.hidden = area.hidden = true
      body.querySelector('label').textContent = '请核对打印内容，确认后会加入本场打印队列。'
      pre.textContent = '\n' + s.printCode()
    }
    const queue = button(
      confirm ? 'confirm-print' : 'queue-print',
      confirm ? '确认发送打印任务' : '预览打印',
      true,
    )
    queue.disabled = !s.printCode().trim()
    body.querySelector('#print-meta').textContent = options.meta
    pick.parentElement.append(queue)
    if (confirm) pick.parentElement.append(button('cancel-print', '返回修改'))
    const tasks = document.createElement('div')
    tasks.className = 'section side'
    tasks.innerHTML =
      '<div class="section__header"><h1 class="section__title">打印进度</h1></div><div class="section__body" role="status" id="tasks"></div>'
    tasks.lastElementChild.innerHTML = options.tasks
    main.classList.add('print-page')
    main.append(tasks)
  } else if (options.inbox) {
    section.replaceChildren(heading, body)
    for (const control of body.querySelectorAll('button,select,textarea,form')) control.remove()
    const items = new Map(s.inbox().map((m) => [m.id, m]))
    const list = body.querySelectorAll(':scope > .dczcomments__list > .dczcomments__item')
    list.forEach((li, index) => {
      const m = items.get(packet.threads?.[index])
      if (m?.claimed) li.append('已受理')
      if (m?.unread) {
        const read = button('read', '标记已读')
        read.dataset.thread = m.id
        li.append(read)
      }
    })
  } else {
    const subject = compose?.querySelector('select[name=subject]')
    const area = compose?.querySelector('textarea[name=content]')
    const submit = compose?.querySelector('button[type=submit]')
    if (!subject || !area || !submit) throw Error('当前 Hydro 主题没有选手答疑表单')
    section.replaceChildren(composeTitle, compose)
    // Retain Hydro fields and labels without enabling a browser form submission.
    const form = area.closest('form')
    if (form) form.replaceWith(...form.childNodes)
    section.classList.add('cc-compose')
    const topic = subject.closest('.form__item')
    if (topic) {
      topic.className = 'cc-topic'
      composeTitle.append(topic)
    }
    subject.id = 'topic'
    subject.setAttribute('aria-label', '问题类型')
    const labels = s.exam().problems
    for (const option of [...subject.options]) {
      const id = Number(option.value)
      const label = id === 0 ? '' : id === -1 ? 'technical' : labels[packet.problems.indexOf(id)]
      if (label == null) option.remove()
      else {
        option.value = label
        option.defaultSelected = label === s.topic()
      }
    }
    area.id = 'ask'
    area.setAttribute('aria-label', '问题描述')
    area.maxLength = 4000
    area.placeholder = '请输入问题，支持 Markdown'
    area.textContent = '\n' + s.askText()
    area.insertAdjacentHTML(
      'afterend',
      '<div class="typo" role="region" tabindex="0" aria-label="本地预览" id="preview" hidden></div>',
    )
    submit.type = 'button'
    submit.textContent = '发送'
    submit.dataset.desk = 'send-message'
    submit.disabled = !s.askText().trim()
    const actions = document.createElement('div')
    actions.className = 'cc-buttons'
    actions.innerHTML = '<span class="supplementary" id="chars">' + s.askText().length + ' / 4000</span>'
    submit.replaceWith(actions)
    const tools = document.createElement('div')
    tools.className = 'section__tools'
    tools.append(button('preview', '预览'), submit)
    composeTitle.append(tools)
  }
  return main
}

// This function is serialized alone inside the sandbox. No access to the CC bridge.
export function attachDesk() {
  const post = (action, value) => parent.postMessage({ type: 'desk', value: { action, value } }, '*')
  const byId = (id) => document.getElementById(id)
  const control = (id) => document.querySelector('[data-desk="' + id + '"]')
  const area = byId('ask') || byId('print-code')
  const preview = byId('preview')
  for (const event of ['submit', 'drop', 'dragover'])
    document.addEventListener(event, (e) => e.preventDefault())
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-desk]')
    if (!btn || !e.isTrusted || btn.disabled) return
    e.preventDefault()
    if (btn.dataset.desk === 'preview' && area.hidden) {
      preview.hidden = true
      preview.replaceChildren()
      area.hidden = false
      btn.textContent = '预览'
      area.focus()
      return
    }
    if (btn.dataset.desk === 'send-message') {
      area.readOnly = true
      btn.disabled = true
    }
    post(btn.dataset.desk, btn.dataset.thread)
  })
  byId('topic')?.addEventListener('change', (e) => post('topic', e.target.value))
  area?.addEventListener('input', () => {
    if (preview) {
      control('send-message').disabled = !area.value.trim()
      byId('chars').textContent = area.value.length + ' / 4000'
    } else {
      control('queue-print').disabled = !area.value.trim()
      control('clear-print').disabled = !area.value
    }
    post(area.id, area.value)
  })
  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data) return
    const { markdown, meta, restore, tasks } = e.data
    if (typeof markdown === 'string' && preview) {
      preview.innerHTML = markdown
      area.hidden = true
      preview.hidden = false
      control('preview').textContent = '继续编辑'
      preview.scrollTop = 0
      preview.focus()
    }
    if (typeof meta === 'string') byId('print-meta').textContent = meta
    if (typeof restore === 'string') {
      area.value = restore
      control('queue-print').disabled = !restore.trim()
      control('clear-print').disabled = !restore
    }
    if (typeof tasks === 'string') byId('tasks').innerHTML = tasks
  })
  parent.postMessage({ type: 'ready' }, '*')
}
