// Serialized into the opaque-origin document. Never give this frame a CC credential,
// the native seal, a URL opener, or a general-purpose RPC interface.
export function attach() {
  const post = (type, value) => parent.postMessage({ type, value }, '*')
  const forward = (e) => {
    const link = e.target.closest('[data-route]')
    if (!link) return
    e.preventDefault()
    if (!e.isTrusted) return
    const query = link.closest('form[method=get]')
    if (query && link.matches('button,input') && query.elements.namedItem('uidOrName')) {
      const arg = (name) => query.elements.namedItem(name)?.value || ''
      post('filter', {
        problem: arg('pid'),
        lang: arg('lang'),
        status: arg('status') === '' ? null : Number(arg('status')),
      })
    } else post('link', link.dataset.route)
  }
  document.addEventListener('click', forward, true)
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && ['PageUp', 'PageDown'].includes(e.key)) {
      e.preventDefault()
      post('move', e.key === 'PageUp' ? -1 : 1)
    }
    if (e.key === 'Enter' && e.target.matches('a[data-route]')) forward(e)
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
      e.preventDefault()
      post('search')
    }
  })
  document.addEventListener('change', (e) => {
    if (e.target.closest('form[method=get]')) post('filter-dirty')
  })
  document.addEventListener('submit', (e) => e.preventDefault())
  document.addEventListener('dragover', (e) => e.preventDefault())
  document.addEventListener('drop', (e) => e.preventDefault())
  let terms = [],
    at = -1
  function find(term, step) {
    if (!step) {
      for (const mark of terms) {
        const parent = mark.parentNode
        mark.replaceWith(document.createTextNode(mark.textContent))
        parent?.normalize()
      }
      terms = []
      at = -1
      if (term) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        const nodes = []
        while (walker.nextNode()) {
          const node = walker.currentNode
          if (!node.parentElement.closest('style,script,textarea,select,button,[hidden],.katex-mathml'))
            nodes.push(node)
        }
        const regex = new RegExp(term.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'giu')
        for (const node of nodes) {
          let rest = node
          for (const result of node.textContent.matchAll(regex)) {
            const index = result.index - (result.input.length - rest.length)
            const piece = rest.splitText(index)
            rest = piece.splitText(result[0].length)
            const mark = document.createElement('mark')
            mark.textContent = piece.textContent
            piece.replaceWith(mark)
            terms.push(mark)
            if (terms.length === 500) break
          }
          if (terms.length === 500) break
        }
      }
    }
    if (terms.length) {
      if (at >= 0) terms[at].style.backgroundColor = ''
      at = (at + (step || 1) + terms.length) % terms.length
      terms[at].style.backgroundColor = '#ffac42'
      terms[at].scrollIntoView({ block: 'center' })
    }
    post('found', { count: terms.length, at: at + 1 })
  }
  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data) return
    if (typeof e.data.term === 'string') return find(e.data.term.slice(0, 100), e.data.step)
    if (typeof e.data.size !== 'number') return
    // Preserve Hydro's responsive base size. One click must always change it by a pixel.
    const offset = e.data.size - 15
    if (!offset) document.documentElement.style.removeProperty('--reading-size')
    else document.documentElement.style.setProperty('--reading-size', 'calc(1em + ' + offset + 'px)')
    if (typeof e.data.y === 'number') window.scrollTo(0, e.data.y)
  })
  let scheduled = false
  window.addEventListener('scroll', () => {
    if (!scheduled)
      requestAnimationFrame(() => {
        scheduled = false
        post('scroll', window.scrollY)
      })
    scheduled = true
  })
  post('ready')
}
