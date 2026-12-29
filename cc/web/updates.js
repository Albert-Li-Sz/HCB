import { request } from './runtime'
export function updateDialog(s, { x, button, line }) {
  const dialog = document.createElement('dialog')
  dialog.className = 'cc-updates card'
  dialog.setAttribute('aria-label', '版本与更新')
  document.body.append(dialog)
  let current = '',
    status = '正在核验 HCB CC 版本…',
    value = {},
    pending = '',
    checkedAddress = ''
  const home = () => s.stage() === 'home' && !s.busy() && !!document.getElementById('address')
  const addressInput = () => document.getElementById('address').value.trim()
  const labels = {
    startup: '正在核验当前安装版本…',
    check: '正在检查更新…',
    download: '正在下载并校验安装包…',
    install: '正在打开安装程序…',
    preview: '正在切换…',
    stable: '正在切换…',
  }
  function paint(message = '') {
    if (!home()) return
    const restoreFocus = dialog.open && dialog.contains(document.activeElement)
    dialog.setAttribute('aria-busy', String(!!pending))
    const { version, notes, channel, ready, format } = value
    const preview = channel === 'preview'
    const act = (id, title, primary = false) =>
      button('update-' + id, title, '', primary ? 'primary' : '', !!pending)
    dialog.innerHTML =
      '<div class="kicker">HCB CC · ' +
      x(current) + (window.__ccBuild ? ' · 构建 ' + x(window.__ccBuild) : '') +
      '</div><h2>版本与更新</h2>' +
      line(
        '<strong>下载通道 · ' + (preview ? '预览版' : '稳定版') + '</strong>',
        act(preview ? 'stable' : 'preview', preview ? '切换到稳定版' : '切换到预览版'),
      ) +
      '<p>此机安装了' +
      (current.includes('-') ? '预览版' : '稳定版') +
      '。本场有赛前冻结或开赛记录时须使用该通道的固定版本，否则须使用最新版。切换下载通道不会改变入场要求。</p>' +
      (version
        ? '<h3>发现新版本 ' +
          x(version) +
          (format ? ' · ' + x(format) : '') +
          '</h3><p class="update-notes">' +
          x(notes || '') +
          '</p>'
        : '') +
      '<p role="status">' +
      x(message) +
      '</p>' +
      (value.opening && Number.isSafeInteger(value.checkedAt) && Number.isSafeInteger(value.skewMs)
        ? '<p>官方清单核验于 ' + x(new Date(value.checkedAt).toLocaleString('zh-CN', { hour12: false })) +
          '<br>与比赛服务器时差约 ' + x((value.skewMs / 1000).toFixed(1)) + ' 秒</p>'
        : '') +
      line(
        version
          ? act(
              ready ? 'install' : 'download',
              ready
                ? format
                  ? ['AppImage', 'tar.gz'].includes(format)
                    ? '打开所在目录'
                    : '打开安装包'
                  : '安装并重新启动'
                : '下载更新',
              true,
            )
          : act('check', '检查更新', true),
        '<button type="button" data-close>返回连接页</button>',
      )
    // Avoid activating a different update action on a repeated Enter.
    if (restoreFocus) dialog.querySelector('[data-close]').focus()
  }
  async function exec(op, quiet = false) {
    if (!home() || pending) return
    pending = op
    if (dialog.open) paint(labels[op])
    let message = ''
    try {
      checkedAddress = addressInput()
      const reply = JSON.parse(
        await request('update', JSON.stringify({ op, version: value.version, address: checkedAddress })),
      )
      if (reply.error) {
        if (reply.opening) value = reply
        else if (reply.verificationFailed || (reply.channel && ['startup', 'check', 'stable', 'preview'].includes(op)))
          value = { channel: reply.channel }
        throw Error(reply.error)
      }
      value = reply
      if (value.opening)
        message = (value.frozenAt ? '本机符合赛前冻结版本 ' : '本机符合本场开赛版本 ') + value.opening + '，无需更新。'
      else if (value.current)
        message = (value.source === 'contest' ? '比赛服务器' : '官方更新源') + '已核验 · 当前为最新版'
      else if (['stable', 'preview', 'check'].includes(op) && !value.version)
        message = '此通道暂无可安装的更新。'
      if (op === 'download' && value.ready) message = '安装包已通过校验。'
      if (op === 'install' && value.format) message = '已交给系统处理，请按系统提示完成安装或替换。'
    } catch (err) {
      message = err.message
    } finally {
      pending = ''
    }
    if (
      value.opening ||
      op === 'startup' ||
      (['stable', 'preview', 'check'].includes(op) && (value.channel === 'preview') === current.includes('-'))
    ) {
      status = message || '连接比赛时将重新核验版本'
      if (value.version && !message)
        status = checkedAddress
          ? '需要更新至 ' + value.version + ' 后入场'
          : '请先填写比赛链接核对入场版本'
    }
    if (!home()) return
    if (checkedAddress !== addressInput()) {
      if (dialog.open) void exec('check')
      return
    }
    if (dialog.open || (quiet && checkedAddress && value.version && !message)) {
      paint(message || (op === 'startup' || op === 'check' ? status : ''))
      if (!dialog.open) dialog.showModal()
    }
  }
  dialog.addEventListener('click', (e) => {
    e.stopPropagation()
    if (e.target.matches('[data-close]')) return dialog.close()
    const op = e.target.dataset.do?.slice(7)
    if (op) void exec(op)
  })
  return {
    init(version) {
      current = version
      return exec('startup', true)
    },
    applying: () => pending === 'download' || pending === 'install',
    open() {
      if (home()) {
        if (!pending && (checkedAddress !== addressInput() || (checkedAddress && !value.ready))) {
          value = {}
          void exec('check')
        }
        paint(labels[pending] || status)
        if (!dialog.open) dialog.showModal()
        if (!pending && !value.channel) void exec('status')
      }
    },
  }
}
