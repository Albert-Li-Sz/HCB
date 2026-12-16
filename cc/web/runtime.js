// The state model is shared by the web session and headless tests.
export function signal(value) {
  const get = () => value
  get.set = (next) => {
    value = next
  }
  return get
}
export const computed = (get) => get
export const batch = (work) => work()
let serial = 0
const calls = new Map()
export function request(action, arg = '{}') {
  if (action === 'connect') arg = JSON.stringify({ ...JSON.parse(arg), build: window.__ccBuild })
  return new Promise((resolve, reject) => {
    const id = ++serial
    // The native file dialog stays open until the contestant chooses a file or cancels.
    // Its result is checked against the current page and session before use.
    const timer =
      action === 'pick'
        ? undefined
        : setTimeout(
            () => {
              calls.delete(id)
              reject(Error('操作超时，请重新核对'))
            },
            action === 'update' ? 930000 : action === 'run' ? 120000 : 45000,
          )
    calls.set(id, (result) => {
      clearTimeout(timer)
      resolve(result)
    })
    window.nsh.postMessage(JSON.stringify({ id, action, arg, seal: window.__ccSeal }))
  })
}
window.addEventListener('message', (e) => {
  if (typeof e.data !== 'string') return
  let v
  try {
    v = JSON.parse(e.data)
  } catch {
    return
  }
  if (v.seal !== window.__ccSeal) return
  if (v.action) {
    window.dispatchEvent(new CustomEvent('cc-nav', { detail: v.action }))
    return
  }
  if (v.close) {
    window.dispatchEvent(new Event('cc-close'))
    return
  }
  const resolve = calls.get(v.id)
  if (resolve) {
    calls.delete(v.id)
    resolve(v.result)
  }
})
// WebKit does not expose randomUUID in an about:blank WebView.
export const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')
