import qrcode from 'qrcode-generator'

// The pairing address is built only by the native session. Keep the QR in
// this window, outside the untrusted Hydro documents, and discard it on close.
export function rearControl(s, request) {
  const trigger = document.getElementById('rear')
  let popup
  function close() {
    popup?.close()
    popup?.remove()
    popup = null
  }
  const eligible = () => {
    const p = s.sharing()
    return !s.revoked() && !s.consentRequired() && p?.rear && p.policyId && !p.blocked &&
      ['running', 'waiting'].includes(s.stage()) && s.page() !== 'exit'
  }
  trigger.onclick = () => {
    if (!eligible() || popup) return
    const p = s.sharing()
    const policyId = p.policyId
    const dialog = document.createElement('dialog')
    dialog.className = 'cc-modal cc-updates'
    dialog.id = 'rear-dialog'
    dialog.dataset.policy = policyId
    dialog.setAttribute('aria-labelledby', 'rear-title')
    dialog.innerHTML = '<h2 id="rear-title">独立后置机位</h2><strong></strong>' +
      '<p>使用手机浏览器扫码，把手机放在侧后方。核对比赛后，由你在手机上开启摄像头。后置画面仅供实时监考，不录音、不录像、不公开。</p>' +
      '<div class="rear-code"></div><p role="status"></p>' +
      '<div class="actions"><button class="primary">生成配对码</button><button>断开后置</button><button>返回</button></div>'
    popup = dialog
    const [pair, stop, back] = dialog.querySelectorAll('button')
    const status = dialog.querySelector('[role=status]')
    const area = dialog.querySelector('.rear-code')
    const paired = p.rearState && p.rearState !== 'idle'
    stop.hidden = !paired
    if (paired) pair.textContent = '更换手机并断开旧连接'
    dialog.querySelector('strong').textContent = [s.exam().title, s.exam().team].join(' · ')
    back.onclick = close
    dialog.onclose = () => {
      dialog.remove()
      if (popup === dialog) popup = null
    }
    const send = async cancel => {
      if (!eligible() || s.sharing().policyId !== policyId) return close()
      area.replaceChildren()
      pair.disabled = stop.disabled = true
      status.textContent = cancel ? '正在断开…' : '正在获取配对码…'
      try {
        const reply = JSON.parse(await request(cancel ? 'closeCapture' : 'rear', JSON.stringify({ policyId, slot: 'rear' })))
        if (popup !== dialog) return
        if (reply.error) throw Error(reply.error)
        stop.hidden = cancel
        if (cancel) {
          pair.textContent = '生成配对码'
          dialog.dataset.until = ''
          status.textContent = '后置已断开。答题电脑的共享不受影响。'
          return
        }
        const prefix = s.base() + '/cc-camera#'
        if (!reply.url?.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(reply.url.slice(prefix.length))) throw Error()
        const qr = qrcode(0, 'M')
        qr.addData(reply.url)
        qr.make()
        const image = new Image()
        image.alt = '本队后置机位一次性配对码'
        image.src = qr.createDataURL(5, 20)
        area.append(image)
        dialog.dataset.until = String(Date.now() + 120000)
        status.textContent = '配对码最多有效两分钟，仅可使用一次。手机需能访问比赛站点并使用 HTTPS。请勿转发。'
        pair.textContent = '重新生成并作废旧码'
      } catch (e) {
        status.textContent = e.message || '配对未完成，请重试。'
      } finally {
        pair.disabled = stop.disabled = false
      }
    }
    pair.onclick = () => void send(false)
    stop.onclick = () => void send(true)
    document.body.append(dialog)
    dialog.showModal()
  }
  let previous
  return function sync() {
    const p = s.sharing()
    trigger.hidden = !eligible()
    if (trigger.hidden || (popup && popup.dataset.policy !== p.policyId)) return close()
    const label = { online: '已连接', pairing: '等待扫码', preview: '等待开启', offline: '重新连接' }[p.rearState] || '配对'
    trigger.textContent = '后置 · ' + label
    if (popup?.dataset.until && (Date.now() > Number(popup.dataset.until) ||
      (previous !== p && ['preview', 'online'].includes(p.rearState)))) {
      popup.querySelector('.rear-code').replaceChildren()
      popup.querySelector('[role=status]').textContent = Date.now() > Number(popup.dataset.until)
        ? '配对码已失效，请按需重新生成。' : '手机已扫码。请在手机上核对授权后开启摄像头。'
      popup.dataset.until = ''
    }
    previous = p
  }
}
