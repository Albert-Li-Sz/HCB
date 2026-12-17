// Executed only inside the sanitized problem frame. Use the same autoload
// callback as Hydro, including Prism, numbered samples, copy and fill buttons.
window.Hydro = {}
window.Prism = { manual: true }
window.UserContext = { showInvisibleChar: false }
window.store = {
  dispatch({ type, payload }) {
    if (type === 'SCRATCHPAD_PRETEST_DATA_CHANGE' && payload?.type === 'input')
      parent.postMessage({ type: 'sample-input', value: payload.value }, '*')
  },
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('.code-toolbar > .toolbar a')) return
  e.preventDefault()
  if (!e.isTrusted) e.stopImmediatePropagation()
}, true)
require('@hydrooj/ui-default/components/highlighter/highlighter.page').default.afterLoading()
