import { request } from './runtime'
export function updateDialog(s, { x, button, line }) {
  const dialog = document.createElement('dialog')
  dialog.className = 'cc-updates card'
  dialog.setAttribute('aria-label', '版本与更新')
  document.body.append(dialog)
  let current = '',
    value = {},
    pending = ''
  const home = () => s.stage() === 'home' && !s.busy() && !!document.getElementById('address')
  const labels = {
    check: '正在检查更新…',
    download: '正在下载并校验安装包…',
    install: '正在打开安装程序…',
    preview: '正在切换…',
    stable: '正在切换…',
  }
  function paint(message = '') {
    if (!home()) return
    const { version, notes, channel, ready, format } = value
    const preview = channel === 'preview'
    const act = (id, title, primary = false) =>
      button('update-' + id, title, '', primary ? 'primary' : '', !!pending)
    dialog.innerHTML =
      '<div class="kicker">HCB CC · ' +
      x(current) +
      '</div><h2>版本与更新</h2>' +
      line(
        '<strong>当前通道 · ' + (preview ? '预览版' : '稳定版') + '</strong>',
        act(preview ? 'stable' : 'preview', preview ? '切换到稳定版' : '切换到预览版'),
      ) +
      '<p>只在连接比赛前自动检查。下载和安装均由你决定。</p>' +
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
        '<button type="button" data-close>稍后再说</button>',
      )
  }
  async function exec(op, quiet = false) {
    if (!home() || pending) return
    pending = op
    if (dialog.open) paint(labels[op])
    let message = ''
    try {
      const reply = JSON.parse(await request('update', JSON.stringify({ op, version: value.version })))
      if (reply.error) {
        if (reply.channel && reply.channel !== value.channel) value = { channel: reply.channel }
        throw Error(reply.error)
      }
      value = reply
      if (['stable', 'preview', 'check'].includes(op) && !value.version) message = '已是当前通道的最新版本。'
      if (op === 'download') message = '安装包已通过校验。'
      if (op === 'install' && value.format) message = '已交给系统处理，请按系统提示完成安装或替换。'
    } catch (err) {
      message = err.message
    } finally {
      pending = ''
    }
    if (home() && (dialog.open || (quiet && value.version && !message))) {
      paint(message)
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
      return exec('check', true)
    },
    open() {
      if (home()) {
        paint(labels[pending])
        dialog.showModal()
        if (!pending && !value.channel) void exec('status')
      }
    },
  }
}
