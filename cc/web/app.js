import { prefs, setDark, settings, splitter, compare, confirmRestore, confirmPrintResolved, forgetRecords } from './preferences'
import { mountBook, stopBook } from './pdf'
import { rearControl } from './rear'
import { createContest, printLabel, time } from '../src/model'
import { sharingScope } from '../src/navigation'
import { updateDialog } from './updates'
import { checks } from './checks'
import { sampleCode } from '../src/practice'
import { request, nonce } from './runtime'
import { escape as x, pages, markup, richText } from './pages'
setDark(prefs.dark)
const s = createContest(request, nonce),
  lab = s.lab
const syncRear = rearControl(s, request)
const $ = (id) => document.getElementById(id)
const button = (action, text, arg = '', cls = '', disabled = false) =>
  '<button type="button" data-do="' +
  action +
  '" data-arg="' +
  x(arg) +
  '" class="' +
  cls +
  '" ' +
  (['focus', 'question', 'pick-demo'].includes(action) ? 'aria-pressed="' + (cls === 'sel') + '" ' : '') +
  (disabled ? 'disabled' : '') +
  '>' +
  x(text) +
  '</button>'
const select = (id, items, current) =>
  '<select aria-label="' +
  ({ lang: '语言', translate: '题面语言', filter: '筛选题号', topic: '问题类型', 'pdf-mode': 'PDF 阅读模式' }[id] || id) +
  '" id="' +
  id +
  '">' +
  items
    .map(
      ([v, label]) =>
        '<option value="' + x(v) + '" ' + (v === current ? 'selected' : '') + '>' + x(label) + '</option>',
    )
    .join('') +
  '</select>'
const center = (html) => '<div class="center"><section class="card">' + html + '</section></div>'
const two = (a, b, className = '') =>
  '<div class="wrap columns ' +
  className +
  '"><section class="card">' +
  a +
  '</section><section class="card">' +
  b +
  '</section></div>'
// The HTML parser consumes the first line break immediately inside pre and textarea.
const pre = (v) => '<pre>\n' + x(v) + '</pre>'
const status = () => s.stage()
const running = () => status() === 'running'
const issue = (text) => {
  s.error.set(text)
  info()
}
const hydro = pages(s, go, issue),
  sidebar = pages(s, go, issue)
let lastToolbar = '',
  route = 'detail',
  painted = '',
  filters = { number: 1 },
  recordId = '',
  force = false,
  printConfirm = false,
  messageMode = 'edit',
  quitting = false,
  uploadState = '',
  waitingExit = false,
  revision = 0
const back = () => button('back', '返回')
const labels = () => s.exam().problems || []
const actions = (...items) => '<div class="actions">' + items.join('') + '</div>'
const line = (...items) => '<div class="line">' + items.join('') + '</div>'
const head = (...items) => '<div class="head">' + items.join('') + '</div>'
const title = (text) => '<h2>' + x(text) + '</h2>'
const item = (html) => '<div class="item">' + html + '</div>'
const para = (text) => '<p>' + x(text) + '</p>'
const primary = (action, text, disabled = false) => button(action, text, '', 'primary', disabled)
const choices = (action, items, current) =>
  items.map(([v, title]) => button(action, title, v, v === current ? 'sel' : '')).join('')
function textIfChanged(node, value) {
  if (node.textContent !== value) node.textContent = value
}
function statuses() {
  if (!$('verdict')) return
  const results = s.verdicts()
  textIfChanged($('verdict'), results[s.label()] || '未提交')
  for (const n of document.querySelectorAll('[data-do=question]')) {
    const result = results[n.dataset.arg] || '未提交'
    if (n.dataset.status === result) continue
    n.title = n.dataset.arg + ' 题 · ' + result
    n.setAttribute('aria-pressed', String(n.dataset.arg === s.label()))
    if (!n.dataset.status && n.dataset.arg === s.label()) n.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    n.dataset.status = result
    n.dataset.state =
      /通过|Accepted|^AC$/.test(result) && !/未通过|不通过/.test(result)
        ? 'ok'
        : /评测|待公布|已收|等待/.test(result)
          ? 'wait'
          : result === '未提交'
            ? 'none'
            : 'error'
  }
}
let receiptKey = ''
// This overlay lives outside the editor root so showing or dismissing it keeps focus and undo state.
const presented = new Set(), outstanding = new Set()
let sendingDelivery = false, retryDelivery = 0, hideReplies, covered = false
function notify() {
  const box = $('broadcast')
  if (s.revoked() || !['waiting', 'running'].includes(status()) || !s.exam().can?.desk) {
    presented.clear()
    outstanding.clear()
    box.replaceChildren()
    box.hidden = true
    return
  }
  if (covered || document.hidden || $('cc-consent') || s.page() === 'exit' || s.busy()) return
  const items = s.exam().notifications || []
  const fresh = items.filter(m => !presented.has(m.id))
  if (fresh.length) {
    clearTimeout(hideReplies)
    const broadcasts = fresh.filter(m => m.announcement)
    const personal = fresh.filter(m => !m.announcement)
    const popup = !!personal.length && prefs.replyPopup
    if (box.hidden || !box.classList.contains('public')) box.replaceChildren()
    box.classList.toggle('public', !!broadcasts.length || popup || !!box.childElementCount)
    box.querySelector('.actions')?.remove()
    const content = broadcasts.map(m => item('<b>' + (m.corrected ? '公告更正' : '全场公告') +
      ' · ' + x(m.topic) + '</b>' + para(m.text))).join('')
    box.insertAdjacentHTML('beforeend', content +
      (popup ? personal.map(m => item('<b>本队回复 · ' + x(m.topic) + '</b>' + para(m.text))).join('') :
        personal.length ? '<b>' + x(personal[0].topic) + ' · 收到 ' + personal.length + ' 条回复</b>' : '') +
      actions(button('inbox', '查看消息'), button('close-broadcast', '收起')))
    box.hidden = false
    if (!box.classList.contains('public')) hideReplies = setTimeout(() => { box.hidden = true }, 7500)
    for (const m of fresh) presented.add(m.id)
    requestAnimationFrame(() => {
      if (box.hidden || covered || document.hidden) {
        for (const m of fresh) presented.delete(m.id)
        return
      }
      for (const m of fresh) outstanding.add(m.id)
      deliver()
    })
  }
  function deliver() {
    if (sendingDelivery || Date.now() < retryDelivery) return
    const ids = items.map(m => m.id).filter(id => outstanding.has(id))
    if (!ids.length) return
    sendingDelivery = true
    s.delivered(ids).then(() => {
      for (const id of ids) outstanding.delete(id)
    }).catch(() => { retryDelivery = Date.now() + 12000 })
      .finally(() => { sendingDelivery = false })
  }
  deliver()
}
const inboxTitle = () => '公告与回复' + (s.unread() ? ' (' + s.unread() + ')' : '')
function info() {
  syncConsent()
  const tab = document.querySelector('.mail [data-do=inbox]')
  if (tab) textIfChanged(tab, inboxTitle())
  syncRear()
  notify()
  const e = s.exam(),
    message = s.error() || s.notice() || (e.review && !e.review.done ? '工作人员提示 · ' + e.review.text : ''),
    alert = [message, s.mediaNotice()].filter(Boolean).join(' · ')
  if ($('notice').hidden === !!alert) $('notice').hidden = !alert
  $('notice').classList.toggle('err', !!(s.error() || s.mediaNotice()))
  textIfChanged($('notice').firstElementChild, alert)
  textIfChanged(
    $('network'),
    s.revoked()
      ? '已离场'
      : s.offline()
        ? '正在重试'
        : s.busy()
          ? '正在处理…'
          : status() === 'home'
            ? '准备就绪'
            : '已连接',
  )
  $('network').classList.toggle('err', !!(s.revoked() || s.offline()))
  textIfChanged(
    $('save'),
    s.last() || (running() && !s.revoked() ? '代码仅本次有效，已交版本可在提交记录中查看' : ''),
  )
  $('needHelp').hidden =
    !e.helpEnabled || !['waiting', 'running'].includes(status()) || s.revoked() || s.page() === 'exit'
  textIfChanged($('scope'), e.title || (status() === 'home' ? '' : 'Contest Center'))
  const ending = running() && /^00:00:/.test(s.left()) && !s.revoked()
  $('save').classList.toggle('final-minute', ending)
  if (ending)
    textIfChanged(
      $('save'),
      (s.pending() ? '尚未确认 · ' : '最后一分钟 · ') + (s.confirmation() || '还没有收件回执'),
    )
  if (s.revoked() || status() === 'home' || s.page() === 'exit') forgetRecords()
  statuses()
  const pending = s.pending()
  const retry = running() && !s.atDeadline()
  const key = !pending || s.revoked() || s.page() === 'exit' ? '' : pending.problem + '/' + retry
  if (receiptKey !== key) {
    receiptKey = key
    $('retry').hidden = !key
    $('retry').innerHTML = key
      ? x(pending.problem) +
        ' 题正在核对收件 ' +
        button('receipt', '核对回执') +
        (retry ? button('retry', '重试原提交') : '')
      : ''
  }
  if ($('countdown')) textIfChanged($('countdown'), s.countdown())
  const current = s.page() === 'work' ? route : s.page()
  const toolbar = JSON.stringify({
    current,
    dark: prefs.dark,
    clock: running() || status() === 'waiting' ? s.left() : status() === 'ended' ? '已结束' : '',
    locked: s.busy() || s.page() === 'exit' || s.consentRequired(),
  })
  if (toolbar !== lastToolbar) {
    lastToolbar = toolbar
    void request('toolbar', toolbar).catch(() => {})
  }
}
const diagnostic = checks(s, { button, line, item, para, x, info })
const updater = updateDialog(s, { x, button, line })
const plainHttp = (address) => /^http:\/\//i.test(address.trim())
function updateAddress(address) {
  s.address.set(address)
  if ($('clear-address')) $('clear-address').hidden = !address
  $('address')?.removeAttribute('aria-invalid')
  if ($('address-error')) $('address-error').hidden = true
  if ($('http-warning')) $('http-warning').hidden = !plainHttp(address)
}
const entryDetail = (label, value) => '<div><dt>' + label + '</dt><dd>' + x(value) + '</dd></div>'
const themeLabel = () => prefs.dark ? '切换到浅色模式' : '切换到深色模式'
const themeIcon = () => prefs.dark
  ? '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4"/>'
  : '<path d="M20.6 14.4a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z"/>'
const icon = (svg) => '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + svg + '</svg>'
function welcome(e) {
  if (status() === 'home')
    return center(
      '<div class="cc-connect"><div class="entry-heading"><h1>连接比赛</h1>' +
        '<button type="button" data-do="theme" title="' + themeLabel() + '" aria-label="' + themeLabel() + '">' +
        icon(themeIcon()) + '</button></div>' +
        para('粘贴 Hydro 比赛链接。连接后先核对队伍和座位，再确认入场。') +
        '<label for="address">比赛链接</label><div class="address-field">' +
        icon('<path d="m9 15 6-6m-4 1 3-3a4 4 0 0 1 6 6l-3 3m-4-2-3 3a4 4 0 0 1-6-6l3-3"/>') +
        '<input id="address" aria-describedby="http-warning address-error" inputmode="url" enterkeyhint="go" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="https://oj.example.com/contest/…" value="' +
        x(s.address()) +
        '"><button type="button" id="clear-address" data-do="clear-address" aria-label="清空链接"' +
        (s.address() ? '' : ' hidden') + '>×</button></div>' +
        '<div id="address-error" role="alert" hidden>请先粘贴完整的 Hydro 比赛链接。</div>' +
        '<div class="http-warning" id="http-warning" role="status"' + (plainHttp(s.address()) ? '' : ' hidden') +
        '>HTTP 明文连接，登录信息和代码可能被读取或篡改。仅在可信内网使用，监考采集请使用 HTTPS。</div>' +
        actions(primary('connect', '连接比赛'), button('manual', '使用账号授权')) +
        '<div class="connect-tools">' + button('practice', '赛前自测') + button('update', '版本与更新') + '</div></div>',
    )
  if (status() === 'pending')
    return center(
      title('确认参赛账号') +
        (plainHttp(s.address()) ? '<div class="http-warning">即将通过 HTTP 明文登录，请确认已连接可信内网。</div>' : '') +
        para('在客户端内登录 Hydro，用下方授权码确认本机。授权成功后自动返回。') +
        '<div class="entry-code"><span class="code">' + x(s.auth()) + '</span>' +
          button('copy', '复制授权码') +
          '<span id="countdown" aria-label="授权剩余时间">' + s.countdown() + '</span></div>' +
        actions(primary('approve', '打开授权页'), button('refresh', '检查授权'), button('quit', '取消')),
    )
  const media = e.mediaUnavailable ? (s.shareReady()
    ? '共享服务暂不可用。可先入场，服务恢复后请重新确认共享。'
    : '共享服务暂不可用。请刷新重试或联系工作人员。')
    : s.sharing() && !s.shareReady() ? '请先检查共享，按本场要求完成设备预览后再入场。'
    : e.sharing && (!e.sharing.ready || e.sharing.blocked)
      ? '共享尚未就绪。可先入场答题和交题，画面缺失时会提醒考点管理员。请尽快恢复共享。' : ''
  return center(
    '<div class="kicker">核对参赛信息</div>' +
      title(e.title) +
      '<dl class="entry-details">' +
        entryDetail('参赛账号', [e.account, e.team].filter(Boolean).join(' · ')) +
        entryDetail('机房座位', e.seat || '未分配') +
        entryDetail('交题方式', 'Hydro 在线编程，可输入或粘贴代码') +
        (e.sharing?.rear ? entryDetail('后置机位', '入场后在底栏扫码，手机单独授权。仅用于实时监考。') : '') +
      '</dl>' +
      (media ? '<p class="entry-callout">' + media + '</p>'
        : para('草稿只保留到离场或关闭。可从提交记录下载 Hydro 允许查看的本人代码。')) +
      (e.takeover ? '<p class="http-warning">接替后原电脑会离场并清除未提交的代码。请先核对原电脑的提交记录。</p>' : '') +
      actions(
        s.sharing() && !s.shareReady() ? primary('share', s.shareTitle()) : '',
        button('enter', e.takeover ? '确认接替原机位' : '确认入场', '', s.shareReady() ? 'primary' : '', !s.shareReady()),
        button('practice', '赛前自测'),
        s.sharing() && s.shareReady() ? button('share', s.shareTitle()) : '',
        button('refresh', '刷新'),
        button('quit', '返回', '', 'push'),
      ),
  )
}
function disclosure(p) {
  return para(
    '经本场授权的监考岗位可查看画面。' +
      (p.broadcast ? '授权的导播可选择画面公开播出。' : '不会用于公开直播。'),
  ) + (p.recording
    ? para(
        '录像由 Relay 保存，仅授权岗位可在 Desktop 回放。' +
          x(s.exam().retention || '删除日期未公布，请向主办方确认。'),
      )
    : '')
}
// Keep the underlying Hydro editor mounted while a new permission is pending.
function syncConsent() {
  const current = $('cc-consent')
  const p = s.sharing()
  if (!p || !s.consentRequired() || s.page() === 'exit' || s.revoked()) {
    current?.close()
    current?.remove()
    return
  }
  const scope = sharingScope(p)
  if (current?.dataset.scope === scope && current.dataset.stage === status()) return
  for (const other of document.querySelectorAll('dialog.cc-modal')) {
    other.close()
    other.remove()
  }
  const dialog = document.createElement('dialog')
  dialog.id = 'cc-consent'
  dialog.className = 'cc-modal'
  dialog.dataset.scope = scope
  dialog.dataset.stage = status()
  dialog.setAttribute('aria-labelledby', 'consent-title')
  dialog.setAttribute('aria-describedby', 'consent-summary')
  const devices = ['整个屏幕', p.webcam && '摄像头', p.audio && '麦克风'].filter(Boolean)
  const recordings = [p.archive && '全程录像', p.clips && '提交片段'].filter(Boolean)
  dialog.innerHTML =
    '<h2 id="consent-title" tabindex="-1" autofocus>比赛共享要求已更新</h2>' +
    '<p id="consent-summary">请确认本场新增或调整的采集要求。确认后，按系统提示选择共享设备。</p>' +
    '<dl><dt>采集设备</dt><dd>' + devices.join('、') +
    '</dd><dt>公开直播</dt><dd>' + (p.broadcast ? '允许公开播出' : '不公开') +
    '</dd><dt>录像</dt><dd>' + (p.recording ? recordings.join('、') || '开启' : '不录像') +
    '</dd><dt>传输方式</dt><dd>' + (p.relay ? '通过 Relay' : '直连') + '</dd></dl>' +
    disclosure(p) +
    '<p role="status">' + (p.blocked ? '中转不可用，请联系工作人员。恢复后可重新确认。' : '') + '</p>' +
    actions(button('leave', '不接受，离场', '', 'danger'),
      button('defer-sharing', running() ? '稍后处理，继续答题' : '稍后处理'),
      p.blocked ? primary('refresh', '重新检查') : primary('accept-sharing', '确认开启'))
  dialog.oncancel = (e) => e.preventDefault()
  document.body.append(dialog)
  dialog.showModal()
}
function sharing(p) {
  const online = status() === 'confirm' ? '预览已就绪' : '已共享'
  const device = (name, ready) => '<div><dt>' + name + '</dt><dd class="device-state' +
    (ready ? ' ready' : '') + '">' + (ready ? online : '等待授权') + '</dd></div>'
  return center(
    title('本机共享') +
      para('在客户端内授权共享比赛屏幕。返回答题时，已开启的共享将继续。') +
      (s.exam().mediaIssue ? '<p class="http-warning">' + x(s.exam().mediaIssue) + '</p>' : '') +
      '<dl class="entry-details">' + device('屏幕', p.screenOn) +
        (p.webcam ? device('电脑摄像头', p.webcamOn) : '') +
        (p.audio ? device('麦克风', p.audioOn) : '') +
        entryDetail('共享范围', [
          p.audio ? '含音频' : '无音频',
          p.broadcast ? '允许直播' : '不公开直播',
          p.recording ? '本场录像' : '本场不录像',
          p.relay ? '经过 Relay' : '直连',
        ].join(' · ')) +
      '</dl>' +
      disclosure(p) +
      (p.blocked ? para('中转服务暂时不可用，请联系工作人员。') : '') +
      actions(
        primary('capture', p.screenOn || p.webcamOn ? '查看共享' : '选择共享设备', p.blocked),
        button('refresh', '刷新'),
        p.screenOn || p.webcamOn ? button('main-stop', '停止共享', '', 'danger') : '',
        button('back', status() === 'confirm' ? '返回入场' : '返回答题'),
      ),
  )
}
function practicePanel() {
  const setup =
    line(
      choices(
        'pick-demo',
        [
          ['cpp', 'C++'],
          ['c', 'C'],
          ['java', 'Java'],
          ['python', 'Python'],
        ],
        lab.picked(),
      ),
    ) +
    '<label for="sample">两数之和</label><textarea id="sample" class="mono" spellcheck="false">' +
    x(lab.sample()) +
    '</textarea>'
  const warmup = ['confirm', 'waiting'].includes(s.stage()) && s.exam().warmup
  return two(
    title('赛前自测') + line(back()) +
      (warmup
        ? para('检查环境后可把下方代码发到 Hydro 的独立自测题，不计入比赛。') + item(setup)
        : para('可检查本机环境。连接比赛且主办方配置了公开自测题后，可在开赛前进行 Hydro 自测。')),
    '<div id="checks">' + diagnostic.html() + '</div>',
  )
}
function messages() {
  return (
    s
      .inbox()
      .map((m) =>
        item(
          line(
            '<b>' + x(m.corrected ? '公告更正' : m.important ? '重要公告' : m.announcement ? '公告' : m.topic || '答疑') + '</b>',
            time(m.time),
            m.claimed ? '已受理' : '',
            m.announcement ? '全场可见' : '本队对话',
          ) +
            markup(m.text) +
            m.replies.map((r) => '<blockquote>' + markup(r) + '</blockquote>').join(''),
        ),
      )
      .join('') || para('暂无消息')
  )
}
function tasks() {
  return (
    s
      .tasks()
      .map((t) =>
        item(
          x(t.title) +
            ' · ' +
            time(t.time) +
            ' · ' +
            x(printLabel(t.status)),
        ),
      )
      .join('') || para('暂无打印任务')
  )
}
function printMeta() {
  const code = s.printCode()
  let lines = 1
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) lines++
  return code ? s.printName() + ' · ' + lines + ' 行 · ' + code.length + ' / 65535 字符' : '最多 65535 个字符'
}
function history() {
  return (
    '<section class="pane" style="height:100%">' +
    head(
      recordId ? button('list', '返回提交记录') : '<b>提交记录</b>',
      recordId
        ? '<small>#' + x(recordId) + '</small>'
        : '<small>仅本场比赛 · ' + x(s.exam().account) + '</small>',
      !recordId && filters.number > 1
        ? button('prev-records', '上一页') + '<small>第 ' + filters.number + ' 页</small>'
        : '',
      button('reload', '刷新', '', 'push'),
      running() ? back() : '',
    ) +
    frame() +
    '</section>'
  )
}
function services() {
  const mail = s.page() === 'messages'
  const inbox = !running() || messageMode === 'inbox'
  const tabs = mail
    ? head(
        '<b>答疑与求助</b>',
        running() ? button('compose', '写问题', '', !inbox ? 'sel' : '') : '',
        button('inbox', inboxTitle(), '', inbox ? 'sel' : ''),
        inbox ? button('inbox', '刷新', '', 'push') : '<span class="push"></span>',
        back(),
      )
    : head('<b>打印</b>', button('print', '刷新', '', 'push'), back())
  if (!mail && !s.exam().can?.print && s.exam().can?.printStatus) {
    const lookup = s.pendingPrint() ? button('lookup-print', '查收上一份打印申请') : ''
    return '<section class="mail">' + tabs + '<section class="card inbox">' +
      para('本考点已暂停接收新申请，仍可查看打印回执。') + lookup +
      '<div id="printReceipts">' + tasks() + '</div></section></section>'
  }
  // Before the start Hydro denies access to the problem list. Only general announcements are allowed.
  const panel =
    mail && !running() ? '<section class="card inbox" id="messages">' + messages() + '</section>' : frame()
  return '<section class="mail">' + tabs + panel + '</section>'
}
const queueKey = () => JSON.stringify(s.tasks().map((t) => [t.id, t.status, t.title]))
const inboxKey = () => JSON.stringify(s.inbox().map((m) => [m.id, m.claimed]))
let checkingInbox = false, retryOpened = 0
function inboxVisible() {
  return !checkingInbox && Date.now() >= retryOpened && !covered && !document.hidden && !s.busy() &&
    !s.revoked() && !document.querySelector('dialog[open]') && s.page() === 'messages' && messageMode === 'inbox'
}
async function opened(ids, mark) {
  if (!inboxVisible() || !Array.isArray(ids) || !ids.length || ids.length > 10) return
  checkingInbox = true
  try {
    const versions = await s.opened(ids)
    if (versions) mark?.(versions)
  } catch { retryOpened = Date.now() + 12000 }
  finally { checkingInbox = false }
}
function mountService(node, page) {
  const mail = page === 'messages'
  const inbox = mail && messageMode === 'inbox'
  if (inbox) node.dataset.inbox = inboxKey()
  if (!mail) node.dataset.queue = queueKey()
  const post = (data) => node.contentWindow.postMessage(data, '*')
  const handle = (action, value) => {
    if (mail) {
      if (inbox) {
        if (action === 'related' && labels().includes(value)) void go('question', value)
        if (action === 'visible-replies' && node === $('hydro'))
          void opened(value, ids => node.isConnected && post({ opened: ids }))
        return
      }
      if (action === 'topic' && ['', 'technical', ...labels()].includes(value)) s.topic.set(value)
      if (action === 'ask' && typeof value === 'string' && value.length <= 4000) s.askText.set(value)
      if (action === 'preview') post({ markdown: richText(s.askText()) || para('还没有内容可预览') })
      if (action === 'send-message' && s.askText().trim()) void go('send-message')
    } else if (s.pendingPrint()) {
      if (action === 'lookup-print' || action === 'resolve-print') void go(action)
    } else if (printConfirm) {
      if (action === 'confirm-print') void go('queue-print')
      if (action === 'cancel-print') void go('cancel-print')
    } else if (action === 'print-code' && typeof value === 'string') {
      try {
        s.previewPrint(value, s.printName(), 'input')
        post({ meta: printMeta() })
        info()
      } catch (e) {
        post({ restore: s.printCode() })
        issue(e.message)
      }
    } else if (['pick-print', 'clear-print', 'undo-print', 'queue-print'].includes(action)) void go(action)
  }
  void hydro.mount(node, page, inbox, mail ? { inbox } : {}, {
    inbox,
    handle,
    confirm: printConfirm,
    meta: mail ? '' : printMeta(),
    tasks: mail ? '' : tasks(),
  })
}
const loading = '<div class="load" role="status">正在加载 Hydro 比赛页…</div>'
const frame = (id = 'hydro') =>
  loading + '<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="' +
  (id === 'submission' ? 'Hydro 在线编程' : 'Hydro 比赛内容') +
  '" class="frame" id="' +
  id +
  '"></iframe>'
function correction(old, current) {
  const before = old.split('\n'),
    after = current.split('\n')
  let start = 0,
    suffix = 0
  while (start < before.length && before[start] === after[start]) start++
  while (
    suffix < Math.min(before.length, after.length) - start &&
    before.at(-suffix - 1) === after.at(-suffix - 1)
  )
    suffix++
  return (
    '<details open><summary>题面更正 · 从第 ' +
    (start + 1) +
    ' 行起</summary>' +
    '<del>' +
    pre(before.slice(start, before.length - suffix).join('\n')) +
    '</del>' +
    '<ins>' +
    pre(after.slice(start, after.length - suffix).join('\n')) +
    '</ins></details>'
  )
}
let searchTimer
async function search(step = 0) {
  const field = $('search'),
    result = $('matches')
  if (!field || !result) return
  const term = field.value.trim()
  const pdf = s.book()
  if (!pdf) {
    $('hydro')?.contentWindow?.postMessage({ term, step }, '*')
    return
  }
  if (!term) {
    result.textContent = ''
    return
  }
  result.textContent = '正在查找…'
  try {
    const reply = JSON.parse(await request('pdfSearch', JSON.stringify({ id: pdf.id, term })))
    if (!field.isConnected || field.value.trim() !== term) return
    if (reply.error) throw Error(reply.error)
    result.innerHTML =
      reply.hits
        .map(
          (h) =>
            '<div>' +
            button('pdf-hit', '第 ' + (h.index + 1) + ' 页 · ' + h.count + ' 处', h.index) +
            x(h.before) +
            '<mark>' +
            x(term) +
            '</mark>' +
            x(h.after) +
            '</div>',
        )
        .join('') || '未找到匹配文字'
  } catch (e) {
    result.textContent = e.message
  }
}
function reader(q) {
  const pdf = s.book()
  const controls = head(
    q.content ? button('native', 'Hydro 题面', '', pdf ? '' : 'sel') : '',
    s
      .bookList()
      .map((n, i) =>
        button(
          'pdf',
          'PDF 题面' + (s.bookList().length > 1 ? ' ' + (i + 1) : ''),
          n,
          n === s.bookName() ? 'sel' : '',
        ),
      )
      .join(''),
    button('mark', s.marked().includes(q.label) ? '★ 已标记' : '☆ 标记'),
    button('tools', '题目工具', '', 'push'),
  )
  const tools =
    '<div id="statementTools" hidden>' +
    line(
      q.translations?.length > 1
        ? select(
            'translate',
            q.translations.map((l) => [l, l]),
            q.language,
          )
        : '',
      button('check-statement', '核对最新题面'),
      button('font', '字号 −', '-1'),
      button('font', '字号 +', '1'),
    ) +
    (s.viewChanged() ? correction(s.viewChanged(), q.content) : '') +
    (q.files || []).map((f) => button('attachment', '下载 ' + f.name, f.name)).join('') +
    line(
      '<input type="search" id="search" maxlength="100" placeholder="搜索题面文本" aria-label="搜索题面文本">',
      pdf ? button('find', '全文搜索') : button('find-prev', '上一处') + button('find-next', '下一处'),
    ) +
    '<div role="status" id="matches"></div>' +
    '</div>'
  return (
    '<section class="pane card" id="readPane">' +
    controls +
    tools +
    (pdf
      ? head(
          button('prev', '上一页', '', '', !pdf.index),
          '<span id="pdf-position">' + (pdf.index + 1) + ' / ' + pdf.total + '</span>',
          button('next', '下一页', '', '', pdf.index + (s.pdfMode() === 'pair' ? 2 : 1) >= pdf.total),
          select(
            'pdf-mode',
            [
              ['page', '单页'],
              ['scroll', '连续'],
              ['pair', '双页'],
              ['thumb', '缩略图'],
            ],
            s.pdfMode(),
          ),
          button('zoom', '缩小', '-25'),
          button('zoom', '放大', '25'),
        ) +
        '<div id="book"><img width="' +
        s.pdfZoom() +
        '%" style="width:' +
        s.pdfZoom() +
        '%" alt="PDF 第 ' +
        (pdf.index + 1) +
        ' 页" src="' +
        x(pdf.image) +
        '"></div>'
      : frame()) +
    '</section>'
  )
}
function problemHeading(q, enabled) {
  return head(
    '<div class="cc-problems" role="group" aria-label="切换题目">' +
    '<button type="button" data-do="move" data-arg="-1" title="上一题 · Ctrl / ⌘ + PageUp" aria-label="上一题" ' +
    (labels().indexOf(s.label()) <= 0 ? 'disabled' : '') + '>‹</button>' +
    '<div class="cc-tabs">' + choices(
      'question',
      labels().map((l) => [l, (s.marked().includes(l) ? '★ ' : '') + l]),
      s.label(),
    ) + '</div><button type="button" data-do="move" data-arg="1" title="下一题 · Ctrl / ⌘ + PageDown" aria-label="下一题" ' +
    (labels().indexOf(s.label()) >= labels().length - 1 ? 'disabled' : '') + '>›</button></div>',
    '<span class="tag" role="status" id="verdict">' + x(s.verdicts()[q.label]) + '</span>',
    enabled
      ? '<span class="push"></span>' +
          button('settings', '设置') +
          choices(
            'focus',
            [
              ['read', '题面'],
              ['split', '分栏'],
              ['write', '代码'],
            ],
            s.focus(),
          )
      : '答题已结束',
  )
}
function work() {
  const q = s.question(),
    enabled = running() && !s.revoked()
  if (route !== 'question' && !s.revoked())
    return (
      '<section class="pane" style="height:100%">' +
      (status() === 'waiting'
        ? head(
            '<b>等待开赛</b>',
            '开赛后自动进入题目列表',
            button('practice', '赛前自测'),
            button('refresh', '刷新'),
          )
        : head(
            '<b>' + x({ detail: '比赛详情', problems: '题目列表' }[route]) + '</b>',
            button('refresh-page', '刷新', '', 'push'),
          )) +
      frame() +
      '</section>'
    )
  if (!q)
    return center(
      title(s.revoked() ? '本机已离场' : '题面暂不可用') +
        (enabled ? button('problems', '返回题目列表') : '') +
        button('leave', '离场'),
    )
  return (
    '<div class="pane" style="height:100%">' +
    problemHeading(q, enabled) +
    '<div class="workspace" style="flex:1;min-height:0">' +
    (s.focus() !== 'write' && enabled ? reader(q) : '') +
    (s.focus() === 'read' && enabled
      ? ''
      : '<section class="pane card" id="writePane">' + frame('submission') + '</section>') +
    '</div></div>'
  )
}
function summary(e) {
  const result = e.summary
  const check = (key, value) =>
    '<div class="review"><span>' + x(key) + '</span><strong>' + x(value) + '</strong></div>'
  return center(
    '<div class="kicker">比赛结束</div>' +
      title(e.title || '本场比赛已结束') +
      para([e.team, e.seat].filter(Boolean).join(' · ')) +
      (!result || result.withheld
        ? para('本场提交明细暂未开放。')
        : check('本账号正式提交', result.count + ' 次') +
          (result.rid
            ? check('最后提交', result.problem + ' 题 · ' + time(result.time)) +
              check('提交编号', '#' + result.rid) +
              check('评测状态', result.verdict)
            : '')) +
      check(
        '回执',
        s.pending()
          ? s.pending().problem + ' 题 · 核对中，请先留场'
          : s.confirmation() || '本机没有待核对的提交',
      ) +
      check('屏幕与摄像头', '已停止共享') +
      (uploadState ? check('录像', uploadState) : '') +
      para('离场后无法重新进入本场。请先核对记录，按需复制已交版本。') +
      actions(
        primary('history', '提交记录'),
        e.can?.board ? button('board', '查看榜单') : '',
        button('refresh', '重新核对'),
        button('leave', '离场', '', 'push'),
      ),
  )
}
function content() {
  const e = s.exam(),
    page = s.page()
  if (s.revoked())
    return center(
      title('本机已离场') +
        para('本次授权已失效，题面和代码已清除。重新入场后可从提交记录查看已交版本。') +
        primary('quit', '返回连接页'),
    )
  if (page === 'exit')
    return center(
      title('确认离场？') +
        para(
          s.unsubmitted().length
            ? '尚未提交的草稿　' + s.unsubmitted().join('、')
            : '离场会断开本机与比赛的连接。',
        ) +
        (s.pending() ? para('有一份提交尚未收到回执，请先返回核对。') : '') +
        para(
          status() === 'ended'
            ? '离场后将清除本次草稿。比赛已结束，无法重新入场。需要的代码请先从提交记录复制。'
            : '离场后将清除本次草稿。未提交的改动无法找回，已提交的代码可在重新入场后从提交记录查看。',
        ) +
        (uploadState ? para('录像 · ' + uploadState) : '') +
        (uploadState === '正在上传尾段'
          ? actions(
              primary('wait-upload', waitingExit ? '等待上传完成…' : '上传完成后离场', waitingExit),
              button('stay', '继续留场'),
            )
          : actions(primary('stay', '继续留场'), button('quit', '确认离场', '', 'danger'))),
    )
  if (page === 'practice') return practicePanel()
  if (page === 'share' && s.sharing()) return sharing(s.sharing())
  if (['home', 'pending', 'confirm'].includes(status())) return welcome(e)
  if (page === 'summary') return summary(e)
  if (page === 'history') return history()
  if (page === 'messages' || page === 'print') return services()
  return work()
}
function resetPages() {
  forgetRecords()
  stopBook()
  diagnostic.clear()
  hydro.clear()
  sidebar.clear()
  recordId = ''
  filters = { number: 1 }
  messageMode = 'edit'
  printConfirm = false
}
// Preserve iframe identity, undo state, selection, and the reader's scroll position.
function focusPane(mode) {
  const workspace = document.querySelector('.workspace')
  if (!workspace || !running() || !s.question() || !['read', 'write', 'split'].includes(mode)) return
  s.focus.set(mode)
  if (mode !== 'write' && !$('readPane')) {
    workspace.insertAdjacentHTML('afterbegin', reader(s.question()))
    if ($('hydro')) void hydro.mount($('hydro'), 'problem', false)
    restoreBook()
  }
  if (mode !== 'read' && !$('writePane')) {
    workspace.insertAdjacentHTML(
      'beforeend',
      '<section class="pane card" id="writePane">' + frame('submission') + '</section>',
    )
    void sidebar.mount($('submission'), 'submit', true)
  }
  if ($('readPane')) $('readPane').hidden = mode === 'write'
  if ($('writePane')) $('writePane').hidden = mode === 'read'
  splitter()
  for (const control of document.querySelectorAll('[data-do=focus]')) {
    const current = control.dataset.arg === mode
    control.classList.toggle('sel', current)
    control.setAttribute('aria-pressed', String(current))
  }
}
function refreshReader(force = false) {
  if (s.error() || !$('readPane') || !s.question() || !running()) return
  const hidden = $('readPane').hidden
  $('readPane').outerHTML = reader(s.question())
  $('readPane').hidden = hidden
  if ($('hydro')) void hydro.mount($('hydro'), 'problem', force)
  restoreBook()
}
// Keep only the sandbox document, never the previous problem's editor or model.
// A new language list, theme or session still loads a fresh document in pages().
function switchWorkspace() {
  const pane = $('writePane')
  const q = s.question()
  if (!running() || s.revoked() || !q || s.page() !== 'work' || route !== 'question' ||
      s.focus() === 'read' || !pane || pane.hidden || $('submission')?.dataset.loaded !== 'submit')
    return false
  const area = pane.closest('.workspace')
  area.previousElementSibling.outerHTML = problemHeading(q, true)
  $('readPane')?.remove()
  if (s.focus() !== 'write') area.insertAdjacentHTML('afterbegin', reader(q))
  pane.insertAdjacentHTML('afterbegin', loading)
  return true
}
function render(switched = false) {
  info()
  const page = s.page()
  const scene = status() + '-' + page
  $('root').toggleAttribute('data-transition', $('root').dataset.scene !== scene)
  $('root').dataset.scene = scene
  $('root').toggleAttribute(
    'data-local',
    ['practice', 'summary', 'exit'].includes(page) || s.revoked(),
  )
  if (!switched || !switchWorkspace()) $('root').innerHTML = content()
  $('root').scrollTop = 0
  if ($('hydro')) {
    if (page === 'messages' || page === 'print') mountService($('hydro'), page)
    else if (page === 'history') {
      void hydro.mount(
        $('hydro'),
        recordId ? 'record' : 'records',
        true,
        recordId ? { rid: recordId } : filters,
      )
    } else {
      const view = route === 'question' ? 'problem' : route
      void hydro.mount($('hydro'), view, force)
    }
    force = false
  }
  if ($('submission')) void sidebar.mount($('submission'), 'submit', true)
  restoreBook()
  if ($('address')) $('address').focus()
  statuses()
  painted = paintKey()
}
function restoreBook() {
  stopBook()
  splitter()
  if ($('book')) {
    const book = $('book'),
      key = 'pdf/' + s.label() + '/' + s.bookName() + '/' + s.book().index
    if (mountBook(book, s, request, go)) return
    const restore = () => {
      book.scrollTop = s.scrolls.get(key) || 0
    }
    if (book.firstElementChild.complete) restore()
    else book.firstElementChild.addEventListener('load', restore, { once: true })
    book.addEventListener('scroll', () => s.scrolls.set(key, book.scrollTop))
  }
}
function paintKey() {
  const p = (s.page() === 'share' || status() === 'confirm') && s.sharing()
  return [
    status(),
    s.page(),
    s.revoked(),
    p && JSON.stringify(p),
    p && s.exam().mediaIssue,
    s.exam().revision,
    s.page() === 'print' && !!s.exam().can?.printStatus,
    status() === 'confirm' &&
      JSON.stringify([
        s.exam().review?.at,
        s.exam().seat,
        s.exam().team,
        s.exam().account,
        s.exam().title,
        s.exam().retention,
        s.exam().takeover,
        s.exam().returning,
        s.exam().allowEntryWithMissingMedia,
        s.exam().mediaUnavailable,
      ]),
    s.label(),
    route,
    s.page() === 'summary' && JSON.stringify([s.exam().summary, !!s.pending(), s.confirmation()]),
  ].join('|')
}
async function admission(task) {
  const note = '正在核验 HCB CC 版本并连接比赛…'
  s.notice.set(note)
  $('root').setAttribute('aria-busy', 'true')
  const enabled = $('root').querySelectorAll('button:enabled')
  for (const button of enabled) button.disabled = true
  if ($('address')) $('address').readOnly = true
  info()
  try {
    await task
  } finally {
    $('root').removeAttribute('aria-busy')
    for (const button of enabled) button.disabled = false
    if ($('address')) $('address').readOnly = false
    if (s.notice() === note) s.notice.set('')
  }
}
async function go(a, b = '') {
  if (!a || s.busy()) return
  const previousProblem = s.label()
  if (a === 'close-broadcast' || a === 'inbox') $('broadcast').hidden = true
  if (a === 'close-broadcast') return
  if (s.revoked() && !['dismiss', 'leave', 'quit', 'stay', 'back'].includes(a)) return
  const can = s.exam().can || {}
  if (s.page() === 'exit' && !['stay', 'quit', 'dismiss', 'wait-upload'].includes(a)) return
  try {
    const consent = $('cc-consent')
    if (consent) {
      if (a === 'defer-sharing') {
        s.consentRequired.set(false)
        info()
        return
      }
      if (a === 'accept-sharing') {
        const p = s.sharing()
        if (!s.consentRequired() || !p || p.blocked || consent.dataset.scope !== sharingScope(p)) return
        const button = consent.querySelector('[data-do=accept-sharing]')
        const note = consent.querySelector('[role=status]')
        if (button.disabled) return
        button.disabled = true
        note.textContent = '正在打开共享设备…'
        try {
          const result = JSON.parse(await request('capture', JSON.stringify({ slot: 'main', scope: sharingScope(p) })))
          if (result.error) throw Error(result.error)
          note.textContent = '等待设备就绪。若系统未授权，请重新选择共享设备。'
          button.textContent = '返回共享设备'
        } catch (error) {
          note.textContent = error.message
        } finally {
          button.disabled = false
        }
        return
      }
      if (!['leave', 'refresh', 'media-change'].includes(a)) return
    } else if (document.querySelector('dialog.cc-modal[open]') && !['leave', 'quit'].includes(a)) return
    if (a === 'settings' && running() && s.page() === 'work')
      return settings(() => {
        sidebar.resize()
        info()
      })
    if (
      (a === 'restore-record' || a === 'compare-record') &&
      s.page() === 'history' &&
      recordId &&
      b?.id === recordId &&
      labels().includes(b.problem)
    ) {
      if (a === 'compare-record') {
        s.notice.set(compare(b))
        info()
        return
      }
      if (!running() || s.atDeadline()) return issue('比赛已结束，无法替换草稿')
      return confirmRestore(b, async () => {
        if (s.revoked() || !running() || s.busy() || s.page() !== 'history' || recordId !== b.id) return
        await s.pick(b.problem)
        if (s.revoked() || !running() || s.atDeadline() || s.label() !== b.problem || s.error()) return info()
        if (!s.question()?.languages.some((l) => l.key === b.lang))
          return issue('该题当前不支持此语言，草稿未更改')
        s.edit({ text: b.text, lang: b.lang })
        s.focus.set('split')
        route = 'question'
        s.page.set('work')
        sidebar.clear()
        s.notice.set('已恢复到 ' + b.problem + ' 题草稿，未提交。')
        render()
      })
    }
    if (a === 'stay' && s.page() !== 'exit') return
    if (s.page() === 'print' && ['back', 'history', 'question', 'detail', 'problems', 'messages'].includes(a))
      printConfirm = false
    if (a === 'urgent' && s.exam().helpEnabled && !s.revoked()) {
      const result = JSON.parse(await request('urgent'))
      if (result.error || !result.at) return issue(result.error || '求助未确认，请直接联系工作人员')
      s.notice.set('已通知机位工作人员，请留意回复。')
      info()
      return
    }
    if (a === 'dismiss') {
      s.mediaNotice.set('')
      s.notice.set('')
      s.error.set('')
      info()
      return
    }
    if (a === 'clear-address' && $('address')) {
      $('address').value = ''
      updateAddress('')
      $('address').focus()
      return
    }
    if (a === 'theme' && $('address')) {
      setDark(!prefs.dark)
      const toggle = document.querySelector('[data-do=theme]')
      toggle.title = themeLabel()
      toggle.setAttribute('aria-label', themeLabel())
      toggle.innerHTML = icon(themeIcon())
      info()
      return
    }
    if (a === 'update' && status() === 'home') return updater.open()
    if (a === 'connect' || a === 'manual') {
      const field = $('address')
      if (!field) return
      if (!field.value.trim()) {
        field.setAttribute('aria-invalid', 'true')
        $('address-error').hidden = false
        field.focus()
        return
      }
      s.address.set(field.value)
      await admission(s.connect(a === 'manual'))
    } else if (a === 'copy') {
      await request('copy', JSON.stringify({ value: s.auth() }))
      s.notice.set('授权码已复制')
      info()
      return
    } else if (a === 'approve') {
      const result = JSON.parse(await request('approval'))
      if (result.error) throw Error(result.error)
      return
    } else if (a === 'media-change' || a === 'refresh') {
      if (a === 'media-change') await s.tick()
      else await s.refresh()
      if (painted === paintKey() && s.page() === 'work' && route === 'question') {
        info()
        return
      }
      if (a === 'media-change' && painted === paintKey()) {
        info()
        return
      }
    } else if (a === 'enter') {
      if (!s.shareReady()) return
      route = 'detail'
      await admission(s.enter())
    } else if (a === 'leave') {
      if (s.revoked()) return go('quit')
      if (status() === 'home') return void request('quit')
      if (['pending', 'confirm'].includes(status())) return go('quit')
      s.askExit()
    } else if (a === 'wait-upload') {
      waitingExit = uploadState === '正在上传尾段'
    } else if (a === 'stay') {
      waitingExit = false
      quitting = false
      s.stay()
    } else if (a === 'quit') {
      revision++
      if (uploadState === '正在上传尾段' && !s.revoked()) return
      if ((await s.leave()) === false) return render()
      uploadState = ''
      waitingExit = false
      route = 'detail'
      resetPages()
      if (quitting) void request('quit')
    } else if (a === 'summary' && status() === 'ended') s.page.set('summary')
    else if (a === 'board' && can.board && (running() || status() === 'ended') && !s.revoked()) {
      const result = JSON.parse(await request('board'))
      if (result.error) throw Error(result.error)
      return
    } else if (((a === 'problems' && running()) || a === 'detail') && !s.revoked()) {
      route = a
      force = true
      s.page.set('work')
    } else if (a === 'question' || a === 'submit-page') {
      if (!running() || (b && !labels().includes(b))) return
      if (!s.label() && !b) b = labels()[0]
      if (b && b !== s.label()) await s.pick(b)
      if (b && s.label() !== b) {
        info()
        return
      }
      if (a === 'submit-page') s.focus.set('write')
      else if (b && route === 'problems' && s.focus() === 'write') s.focus.set('split')
      route = 'question'
      s.page.set('work')
    } else if (a === 'refresh-page') force = true
    else if (a === 'focus') {
      return focusPane(b)
    } else if (a === 'back') {
      if (s.page() === 'practice') {
        lab.clear()
        diagnostic.clear()
      }
      s.page.set(status() === 'ended' ? 'summary' : 'work')
    } else if (a === 'history' && (running() || status() === 'ended')) {
      recordId = ''
      filters = { number: 1, problem: b && labels().includes(b) ? b : '' }
      s.page.set('history')
    } else if (a === 'record' && /^[0-9a-f]{24}$/.test(b) && (running() || status() === 'ended')) {
      if (s.page() !== 'history') filters = { number: 1 }
      recordId = b
      s.page.set('history')
    } else if (a === 'filter' && s.page() === 'history') {
      filters = { number: 1, problem: b.problem || '', lang: b.lang || '', status: b.status }
    } else if (a === 'list' && s.page() === 'history') recordId = ''
    else if (a === 'reload') force = true
    else if (a === 'next-records') filters.number++
    else if (a === 'prev-records') filters.number = Math.max(1, filters.number - 1)
    else if (a === 'submit' || a === 'retry') {
      if (a === 'submit' && (!running() || !$('submission') || s.page() !== 'work' || route !== 'question'))
        return
      const delivery = s.send(a === 'retry')
      info()
      const rid = await delivery
      if (rid && prefs.stay && a === 'submit' && running() && $('submission') && !s.revoked()) {
        info()
        return
      }
      if (rid && /^[a-f0-9]{24}$/.test(rid) && running() && !s.revoked()) {
        filters = { number: 1 }
        recordId = rid
        s.page.set('history')
      }
    } else if (a === 'receipt') await s.verify()
    else if (a === 'mark' && $('readPane')) {
      s.toggleMark()
      const marked = s.marked().includes(s.label())
      const mark = document.querySelector('[data-do=mark]')
      mark.textContent = marked ? '★ 已标记' : '☆ 标记'
      mark.setAttribute('aria-pressed', String(marked))
      const current = document.querySelector('[data-do=question].sel')
      if (current) current.textContent = (marked ? '★ ' : '') + s.label()
      return
    } else if (a === 'download-record' && s.page() === 'history' && recordId && b === recordId) {
      await s.downloadRecord(b)
      info()
      return
    } else if (a === 'copy-record' && s.page() === 'history' && recordId && typeof b === 'string') {
      const result = JSON.parse(await request('copyRecord', JSON.stringify({ value: b })))
      if (result.error) throw Error(result.error)
      s.notice.set('已复制代码')
      info()
      return
    } else if ((a === 'sample-input' || a === 'sample-copied') && running() && route === 'question') {
      if (a === 'sample-input') {
        if (s.question()?.languages.find(l => l.key === s.draft().lang)?.pretest === false)
          return issue('Hydro 不支持当前题目或语言自测。')
        if (new TextEncoder().encode(b).byteLength > 1 << 20) return issue('样例超过 1 MiB，请缩小自测输入。')
        if (s.focus() === 'read') focusPane('split')
        sidebar.fillInput(b)
        s.notice.set('已将样例填入自测输入，按 ' + prefs.run.toUpperCase() + ' 运行。')
      } else s.notice.set('内容已复制到剪贴板！')
      info()
      return
    } else if (a === 'font') {
      s.zoom.set(Math.min(26, Math.max(12, s.zoom() + Number(b))))
      hydro.resize()
      return
    } else if (a === 'pick-print') {
      const active = revision,
        root = $('root').firstChild
      if (!running() || !can.print || s.page() !== 'print' || printConfirm) return
      const reply = JSON.parse(await request('pick'))
      if (
        !root?.isConnected ||
        active !== revision ||
        s.revoked() ||
        !running() ||
        !s.exam().can?.print ||
        s.busy()
      )
        return
      if (reply.error) throw Error(reply.error)
      if (!reply.name) return
      s.previewPrint(reply.text, reply.name)
    } else if (a === 'move' && running() && s.page() === 'work' && route === 'question') {
      if (Math.abs(Number(b)) !== 1 || s.busy()) return
      await s.moveProblem(Number(b))
    } else if (a === 'found') {
      if ($('matches'))
        $('matches').textContent = !$('search')?.value
          ? ''
          : b.count
            ? b.at + ' / ' + b.count + (b.count === 500 ? '+' : '')
            : '未找到匹配文字'
      return
    } else if (['find', 'find-next', 'find-prev'].includes(a))
      return search(a === 'find-prev' ? -1 : a === 'find-next' ? 1 : 0)
    else if (a === 'pdf-hit' && s.book()) await s.openBook(s.bookName(), Number(b))
    else if (a === 'tools' || a === 'search') {
      if (!$('statementTools')) return
      $('statementTools').hidden = a === 'tools' && !$('statementTools').hidden
      if (a === 'search') $('search')?.focus()
      return
    } else if (a === 'check-statement' || a === 'translation') {
      const languages = () =>
        JSON.stringify(s.question()?.languages.map(({ key, display, ext }) => [key, display, ext]))
      const languageKey = languages()
      await s.updateProblem(b || undefined)
      if (!s.error() && $('readPane') && s.question() && running()) {
        refreshReader(true)
        if ($('submission') && languageKey !== languages()) {
          $('writePane').innerHTML = frame('submission')
          void sidebar.mount($('submission'), 'submit', true)
        }
        if ($('statementTools')) $('statementTools').hidden = false
        info()
        return
      }
      force = true
    } else if (a === 'attachment') {
      await s.file(b)
      info()
      return
    } else if (a === 'native') await s.openBook('')
    else if (a === 'pdf' && s.bookList().includes(b)) await s.openBook(b)
    else if (a === 'next' || a === 'prev')
      await s.openBook(
        s.bookName(),
        Math.max(
          0,
          Math.min(
            s.book().total - 1,
            s.bookPosition() + (a === 'next' ? 1 : -1) * (s.pdfMode() === 'pair' ? 2 : 1),
          ),
        ),
      )
    else if (a === 'zoom') {
      s.pdfZoom.set(Math.min(300, Math.max(100, s.pdfZoom() + Number(b))))
      $('book').firstElementChild.style.width = s.pdfZoom() + '%'
      return
    } else if (a === 'messages' || a === 'inbox') {
      if (!can.desk) return
      messageMode = a === 'inbox' || !running() ? 'inbox' : 'edit'
      await s.service('messages')
    } else if (a === 'compose' && s.page() === 'messages') messageMode = 'edit'
    else if (a === 'send-message' && s.page() === 'messages' && running() && can.desk) {
      await s.ask()
      if (!s.askText()) messageMode = 'inbox'
    } else if (a === 'print' && (can.print || can.printStatus)) {
      printConfirm = false
      await s.service('print')
    } else if (a === 'lookup-print' && s.pendingPrint() && (can.print || can.printStatus) && s.page() === 'print') {
      await s.print()
    } else if (a === 'resolve-print' && s.pendingPrint() && can.print && s.page() === 'print') {
      const sent = s.pendingPrint()
      confirmPrintResolved(() => {
        if (s.revoked() || s.page() !== 'print' || s.pendingPrint() !== sent || s.busy()) return
        s.pendingPrint.set('')
        s.error.set('')
        printConfirm = false
        render()
      })
      return
    } else if (a === 'clear-print' && s.page() === 'print' && !s.pendingPrint()) {
      s.previewPrint('', '', 'clear')
    } else if (a === 'undo-print' && s.page() === 'print' && !s.pendingPrint()) {
      s.undoPrintEdit()
    } else if (a === 'cancel-print') {
      printConfirm = false
    } else if (a === 'queue-print' && can.print && s.page() === 'print') {
      if (printConfirm) {
        printConfirm = false
        await s.print()
      } else printConfirm = true
    } else if (a === 'share' && s.sharing()) s.page.set('share')
    else if (a === 'capture') {
      if (!s.sharing() || s.sharing().blocked || s.exam().mediaUnavailable || s.page() !== 'share') return
      const result = JSON.parse(await request('capture', JSON.stringify({ slot: 'main', scope: sharingScope(s.sharing()) })))
      if (result.error) throw Error(result.error)
      return
    } else if (a === 'main-stop') await s.stopShare()
    else if (a === 'pretest') {
      if (!running() || s.atDeadline() || s.page() !== 'work' || route !== 'question' || !$('submission')) return
      if (lab.running()) return issue('请先等待 ' + lab.target() + ' 的自测结束，或切回该题停止等待。')
      const task = s.execute(b, sidebar.updateTest)
      sidebar.updateTest()
      await task
      sidebar.updateTest()
      return
    } else if (a === 'practice') {
      s.page.set(a)
      if (!lab.running()) {
        lab.message.set('')
        lab.output.set([])
      }
    } else if (a === 'pick-demo' && Object.hasOwn(sampleCode, b)) {
      lab.picked.set(b)
      lab.sample.set(sampleCode[b])
    } else if (['trial-submit', 'trial-print', 'trial-result', 'diagnose'].includes(a))
      return diagnostic.run(a)
    else return
    if (['pdf', 'pdf-hit', 'native', 'next', 'prev'].includes(a) && $('readPane')) {
      refreshReader()
      info()
      return
    }
    render((a === 'move' || a === 'question') && previousProblem !== s.label())
  } catch (e) {
    issue(e.message)
  }
}
document.addEventListener('click', (e) => {
  if (e.target.closest('a')) e.preventDefault()
  const v = e.target.closest('button[data-do]')
  if (v && !v.disabled) void go(v.dataset.do, v.dataset.arg)
})
document.addEventListener('input', ({ target: t }) => {
  if (t.id === 'address') updateAddress(t.value)
  if (t.id === 'sample') lab.sample.set(t.value)
  if (t.id === 'search') {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => {
      if (t.isConnected) void search()
    }, 200)
  }
})
document.addEventListener('change', async ({ target: t }) => {
  if (t.id === 'pdf-mode' && s.book()) {
    const at = s.bookPosition()
    s.pdfMode.set(t.value)
    if (s.book().index !== at) await go('pdf-hit', String(at))
    else refreshReader()
  }
  if (t.id === 'translate') await go('translation', t.value)
})
document.addEventListener('keydown', (e) => {
  if (e.isComposing || document.querySelector('dialog.cc-modal[open]')) return
  if (e.target.id === 'search' && e.key === 'Enter') {
    e.preventDefault()
    clearTimeout(searchTimer)
    void search(s.book() || !$('matches').textContent ? 0 : e.shiftKey ? -1 : 1)
    return
  }
  if ((e.metaKey || e.ctrlKey) && e.key === 'f' && $('statementTools')) {
    e.preventDefault()
    void go('search')
    return
  }
  if (e.isComposing) return
  if (e.key === 'Enter' && e.target.id === 'address') {
    e.preventDefault()
    void go('connect')
  }
  if (
    (e.metaKey || e.ctrlKey) &&
    ['PageUp', 'PageDown'].includes(e.key) &&
    route === 'question' &&
    s.page() === 'work'
  ) {
    e.preventDefault()
    if (!e.repeat) void go('move', e.key === 'PageUp' ? -1 : 1)
  }
})
window.addEventListener('cc-nav', (e) => {
  if (['covered', 'uncovered'].includes(e.detail)) {
    covered = e.detail === 'covered'
    if (!covered) notify()
    return
  }
  if (e.detail === 'cc-draining') {
    if (!s.revoked() && status() !== 'home') {
      uploadState = '正在上传尾段'
      if (['exit', 'summary'].includes(s.page())) render()
    }
    return
  }
  if (e.detail === 'cc-uploaded' || e.detail === 'cc-incomplete') {
    if (s.revoked() || status() === 'home') return
    uploadState = e.detail === 'cc-uploaded' ? '已确认上传' : '上传未确认，请联系工作人员'
    const leave = waitingExit && e.detail === 'cc-uploaded' && s.page() === 'exit'
    waitingExit = false
    if (leave && !s.busy()) return void go('quit')
    if (['exit', 'summary'].includes(s.page())) render()
    s.notice.set(
      e.detail === 'cc-uploaded'
        ? '采集已停止，录像队列已处理完毕。'
        : '采集已停止，部分录像未能确认上传。请联系工作人员。',
    )
    info()
    return
  }
  void go(e.detail)
})
window.addEventListener('cc-close', () => {
  if (updater.applying()) return updater.open()
  if (!s.busy()) {
    quitting = true
    void go('leave')
  }
})
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', (e) => e.preventDefault())
// Lab images can start every CC at once. Vary the first poll, then keep the
// same 3/12/30 s cadence and the independent one-second deadline check.
let pollTick = Math.floor(Math.random() * 12),
  stoppedAt = 0
setInterval(async () => {
  s.timeNow.set(Date.now())
  const cutoff = s.atDeadline()
  const reached = cutoff && stoppedAt !== s.exam().end
  if (reached) {
    stoppedAt = s.exam().end
    // Release devices locally even if Hydro is unreachable. Only its reply can settle submissions.
    if (s.sharing()) void request('finishCapture').catch(() => {})
    s.notice.set('倒计时已结束，正在核对比赛时间与提交记录。')
  } else if (!cutoff) stoppedAt = 0
  info()
  if (s.page() === 'messages' && inboxVisible() && s.inbox().some(m => m.unread)) {
    const pane = $('hydro')
    if (pane?.dataset.loaded === 'messages' && pane.dataset.inbox)
      pane.contentWindow.postMessage({ checkInbox: true }, '*')
    else if ($('messages')) {
      const items = [...$('messages').querySelectorAll(':scope > .item')]
      const ids = s.inbox().filter((m, i) => {
        const rect = items[i]?.getBoundingClientRect()
        return m.unread && rect && rect.top < innerHeight && rect.bottom > 0
      }).map(m => m.id)
      if (ids.length) void opened(ids.slice(0, 10))
    }
  }
  if (
    !reached &&
    ++pollTick %
      (status() === 'ended' && !s.pending()
        ? 30
        : running() &&
            !cutoff &&
            !s.pending() &&
            !Object.values(s.verdicts()).some((v) => v === '评测中' || v === '已收')
          ? 12
          : 3)
  )
    return
  const before = status(),
    previous = s.latestResults(),
    recordFrame = $('hydro'),
    awaiting = s.pending()
  await s.tick()
  if (before === 'running' && status() === 'ended') {
    recordId = ''
    filters = { number: 1 }
  }
  if (
    !s.busy() &&
    !s.revoked() &&
    running() &&
    s.page() === 'history' &&
    recordFrame?.isConnected &&
    recordFrame.dataset.verdicts &&
    !recordFrame.dataset.dirty &&
    previous !== s.latestResults()
  ) {
    // Compare the lightweight heartbeat results. Never re-download the source on every poll.
    const old = JSON.parse(recordFrame.dataset.verdicts)
    if (s.latestResults().some((r) => old[r.rid] && old[r.rid] !== r.code)) render()
  }
  if (awaiting && !s.pending() && !s.busy() && $('submission') && !s.revoked()) render()
  if (s.revoked()) resetPages()
  const pane = $('hydro')
  if ($('printReceipts')) $('printReceipts').innerHTML = tasks()
  if (pane?.dataset.loaded === 'print') {
    const queue = queueKey()
    if (pane.dataset.queue !== queue) {
      pane.dataset.queue = queue
      pane.contentWindow.postMessage({ tasks: tasks() }, '*')
    }
  }
  if (
    pane?.dataset.loaded === 'messages' &&
    pane.dataset.inbox &&
    pane.dataset.inbox !== inboxKey() &&
    !s.busy()
  )
    render()
  if ($('messages') && !$('messages').contains(document.activeElement)) {
    const html = messages()
    if ($('messages').innerHTML !== html) $('messages').innerHTML = html
  }
  if (before === 'waiting' && running()) {
    route = 'problems'
    diagnostic.clear()
  }
  if (s.revoked()) route = 'question'
  if (!s.busy() && painted !== paintKey()) render()
  else info()
}, 1000)
render()
void request('ready')
  .then((reply) => {
    const { address, version } = JSON.parse(reply)
    if (address && $('address') && !$('address').value && !s.address()) {
      updateAddress(address)
      $('address').value = address
    }
    if (version) void updater.init(version)
  })
  .catch(() => {})
