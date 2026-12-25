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
  let section = print
    ? doc.querySelector('#printKioskContainer')?.closest('.section')
    : doc.querySelector('.section--clarifications')
  const valid =
    section?.querySelector(':scope > .section__header') &&
    section.querySelector(':scope > .section__body') &&
    (print
      ? section.querySelector('.section__header button[name=add_print_task]')
      : options.inbox ||
        (section.querySelectorAll(':scope > .section__header').length >= 2 &&
          ['select[name=subject]', 'textarea[name=content]', 'button[type=submit]'].every((q) =>
            section.querySelectorAll(':scope > .section__body')[1]?.querySelector(q),
          )))
  if (!valid) {
    section = document.createElement('div')
    section.className = print ? 'section' : 'section section--clarifications'
    section.innerHTML = print
      ? '<div class="section__header"><h1 class="section__title">申请打印</h1><button class="button" name="add_print_task"></button></div><div class="section__body"></div>'
      : '<div class="section__header"><h1 class="section__title">公告与回复</h1></div><div class="section__body"></div>' +
        '<div class="section__header"><h2 class="section__title">答疑与求助</h2><div class="form__item"><select name="subject"></select></div></div>' +
        '<div class="section__body"><textarea class="textbox" name="content"></textarea><button class="primary button" type="submit"></button></div>'
    const select = section.querySelector('select')
    if (select) {
      select.parentNode.remove()
      section.lastElementChild.prepend(select.parentNode)
      select.add(new Option('整场比赛', '0'))
      select.add(new Option('设备求助', '-1'))
      packet.problems.forEach((pid, i) => select.add(new Option(s.exam().problems[i] + ' 题', String(pid))))
    }
  }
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
      '<label for="print-code">打印内容</label><textarea class="textbox" spellcheck="false" autocomplete="off" id="print-code" aria-describedby="print-meta" placeholder="粘贴代码，或选择 UTF-8 文本文件"></textarea><pre hidden></pre><div class="cc-buttons"><span class="supplementary" id="print-meta"></span></div>'
    const area = body.querySelector('textarea')
    area.textContent = '\n' + s.printCode()
    const receipt = s.pendingPrint()
    const confirm = options.confirm || !!receipt
    const pre = body.querySelector('pre')
    if (confirm) {
      pre.hidden = false
      pick.hidden = clear.hidden = area.hidden = true
      body.querySelector('label').textContent = receipt ?
        '打印回执 ' + receipt + '。查收只核对任务号，不会重发。仍无结果请联系打印员。' :
        '请核对打印内容，确认后会加入本场打印队列。'
      pre.textContent = '\n' + s.printCode()
    }
    const queue = button(
      receipt ? 'lookup-print' : confirm ? 'confirm-print' : 'queue-print',
      receipt ? '查收打印申请' : confirm ? '确认发送打印任务' : '预览打印',
      true,
    )
    queue.disabled = !s.printCode().trim()
    body.querySelector('#print-meta').textContent = options.meta
    if (!confirm && s.printUndo()) body.querySelector('.cc-buttons').append(button('undo-print', s.printUndo()))
    pick.parentElement.append(queue)
    if (receipt) pick.parentElement.append(button('resolve-print', '已和打印员核对'))
    else if (confirm) pick.parentElement.append(button('cancel-print', '返回修改'))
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
    let list = [...body.querySelectorAll(':scope > .dczcomments__list > .dczcomments__item')]
    const ids = packet.threads || [...items.keys()]
    if (ids.length && list.length !== ids.length) {
      const holder = document.createElement('ol')
      holder.className = 'dczcomments__list'
      body.replaceChildren(holder)
      list = ids.map(() => {
        const li = document.createElement('li')
        li.className = 'dczcomments__item'
        holder.append(li)
        return li
      })
    }
    list.forEach((li, index) => {
      const m = items.get(ids[index])
      if (!m) return
      const content = [m.text, ...(m.replies || [])]
      let nodes = [...li.querySelectorAll('.typo.richmedia')]
      if (!nodes.length && !li.children.length) {
        const meta = document.createElement('strong')
        meta.textContent =
          (m.announcement ? '公告 · ' : '') + m.topic + ' · ' + new Date(m.time).toLocaleString()
        li.append(meta)
        nodes = content.map(() => {
          const el = document.createElement('div')
          el.className = 'typo richmedia'
          li.append(el)
          return el
        })
      }
      content.forEach((text, i) => {
        if (nodes[i] && (!nodes[i].textContent.trim() || /!\[|\$|\\[([]/.test(text)))
          nodes[i].innerHTML = options.richText(text, packet.pictures)
      })
      if (m.important) {
        const badge = document.createElement('strong')
        badge.textContent = (m.corrected ? '公告更正 · ' + new Date(m.time).toLocaleTimeString() + ' 生效' : '重要公告') +
          ' · 全场可见'
        li.prepend(badge)
      }
      li.classList.add(m.announcement ? 'cc-public' : 'cc-private')
      if (m.unread) {
        const target = nodes.at(-1) || li
        target.dataset.ccNotice = m.id
        const badge = document.createElement('strong')
        badge.className = 'cc-new-reply'
        badge.textContent = m.announcement ? '新公告' : '新回复'
        target.prepend(badge)
      }
      if (!m.announcement) {
        const scope = document.createElement('strong')
        scope.textContent = '本队提问 · ' + m.topic + (m.replies?.length ? ' · 工作人员已回复' : m.claimed ? ' · 已受理' : ' · 等待回复')
        li.prepend(scope)
        nodes.slice(1).forEach(reply => reply.classList.add('cc-answer'))
      } else if (!m.important) li.prepend('全场公告 · ' + m.topic)

      if (m.problem) {
        const related = button('related', '查看 ' + m.problem + ' 题')
        related.dataset.thread = m.problem
        li.append(related)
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
  const visible = new Map()
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, intersectionRect } of entries) {
      if (!target.dataset.ccNotice) continue
      const id = target.dataset.ccNotice
      if (isIntersecting && intersectionRect.height > 0) visible.set(id, target)
      else visible.delete(id)
    }
  })
  for (const item of document.querySelectorAll('[data-cc-notice]')) observer.observe(item)
  const enlarge = (e) => {
    if (!e.isTrusted || (e.type === 'keydown' && !['Enter', ' '].includes(e.key))) return
    const img = e.target.closest('img[role=button]')
    if (!img || !img.src.startsWith('data:image/')) return
    e.preventDefault()
    const dialog = document.createElement('dialog')
    dialog.setAttribute('aria-label', img.alt || '查看图片')
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = '关闭'
    close.className = 'button'
    const view = new Image()
    view.src = img.src
    view.alt = img.alt
    dialog.append(close, view)
    document.body.append(dialog)
    dialog.onclick = () => dialog.close()
    dialog.onclose = () => {
      dialog.remove()
      img.focus()
    }
    dialog.showModal()
  }
  for (const event of ['click', 'keydown']) document.addEventListener(event, enlarge)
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
    const { markdown, meta, restore, tasks, checkInbox, opened } = e.data
    if (checkInbox && visible.size && !document.hidden) post('visible-replies', [...visible.keys()].slice(0, 10))
    if (Array.isArray(opened)) for (const id of opened) {
      const item = visible.get(id)
      if (!item) continue
      observer.unobserve(item)
      item.querySelector('.cc-new-reply')?.remove()
      delete item.dataset.ccNotice
      visible.delete(id)
    }
    if (typeof markdown === 'string' && preview) {
      preview.innerHTML = markdown
      area.hidden = true
      preview.hidden = false
      control('preview').textContent = '继续编辑'
      preview.scrollTop = 0
      preview.focus()
    }
    if (typeof meta === 'string') {
      byId('print-meta').textContent = meta
      control('undo-print')?.remove()
    }
    if (typeof restore === 'string') {
      area.value = restore
      control('queue-print').disabled = !restore.trim()
      control('clear-print').disabled = !restore
    }
    if (typeof tasks === 'string') byId('tasks').innerHTML = tasks
  })
  parent.postMessage({ type: 'ready' }, '*')
}
