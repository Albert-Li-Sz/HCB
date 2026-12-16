// Render only nearby pages. Keep a single native raster request in flight per
// viewer, and release its image as soon as it leaves the observation margin.
let observer
export function stopBook() {
  observer?.disconnect()
  observer = null
}
export function mountBook(book, s, request, go) {
  const mode = s.pdfMode()
  if (mode === 'page') return false
  const pdf = s.book()
  const host = document.createElement('div')
  // The book is the only scrolling container. A generic .scroll class here
  // would give the grid a second scrollbar and break page tracking.
  host.className = 'cc-pages cc-' + mode + '-pages'
  host.style.width = s.pdfZoom() + '%'
  book.replaceChildren(host)
  const live = () => book.isConnected && observer === watch && !s.revoked() && s.book() === pdf
  const waiting = new Set()
  let loading = false
  async function renderNext() {
    if (loading) return
    loading = true
    try {
      while (waiting.size && live()) {
        const node = waiting.values().next().value
        waiting.delete(node)
        if (!node.isConnected || !node.matches('[data-visible]') || node.querySelector('img')) continue
        const index = Number(node.dataset.index)
        try {
          const page =
            index === pdf.index
              ? pdf
              : JSON.parse(
                  await request(
                    'pdfPage',
                    JSON.stringify({
                      id: pdf.id,
                      index,
                      thumbnail: mode === 'thumb',
                    }),
                  ),
                )
          if (!live() || !node.hasAttribute('data-visible')) continue
          if (!page.image || page.index !== index || page.id !== pdf.id) throw Error()
          const image = new Image()
          image.alt = 'PDF 第 ' + (index + 1) + ' 页'
          image.decoding = 'async'
          image.src = page.image
          if (page.ratio > 0) node.style.aspectRatio = '1 / ' + page.ratio
          node.replaceChildren(image)
        } catch {
          if (!live()) return
          node.textContent = '第 ' + (index + 1) + ' 页未加载，点击重试'
          node.onclick = () => {
            node.onclick = null
            waiting.add(node)
            void renderNext()
          }
        }
      }
    } finally {
      loading = false
    }
  }
  const watch = new IntersectionObserver(
    (entries) => {
      if (!live()) return
      for (const entry of entries) {
        const node = entry.target
        node.toggleAttribute('data-visible', entry.isIntersecting)
        if (entry.isIntersecting) waiting.add(node)
        else {
          waiting.delete(node)
          node.textContent = '第 ' + (Number(node.dataset.index) + 1) + ' 页'
        }
      }
      void renderNext()
    },
    { root: book, rootMargin: mode === 'thumb' ? '60px' : '320px' },
  )
  observer = watch
  const start = mode === 'pair' ? pdf.index : 0
  const end = mode === 'pair' ? Math.min(start + 2, pdf.total) : pdf.total
  for (let i = start; i < end; i++) {
    const cell = document.createElement(mode === 'thumb' ? 'button' : 'div')
    cell.dataset.index = String(i)
    cell.textContent = '第 ' + (i + 1) + ' 页'
    cell.setAttribute('aria-label', cell.textContent)
    cell.style.aspectRatio = '1 / ' + (pdf.ratio || 1.414)
    if (mode === 'thumb') {
      cell.classList.toggle('sel', pdf.index === i)
      cell.addEventListener('click', () => {
        if (!live() || s.busy()) return
        s.pdfMode.set('page')
        void go('pdf-hit', String(i))
      })
    }
    host.append(cell)
    watch.observe(cell)
  }
  const target = host.querySelector('[data-index="' + s.bookPosition() + '"]')
  if (mode === 'scroll') {
    const pane = book.closest('#readPane')
    let frame = 0
    const track = () => {
      frame = 0
      if (!live()) return
      // The cell under the reading line identifies the page without scanning the document.
      const rect = book.getBoundingClientRect()
      const cell = document
        .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 3)
        ?.closest('[data-index]')
      if (!cell || !host.contains(cell)) return
      const index = Number(cell.dataset.index)
      s.rememberPage(index)
      const counter = pane.querySelector('#pdf-position')
      const text = index + 1 + ' / ' + pdf.total
      if (counter.textContent === text) return
      counter.textContent = text
      pane.querySelector('[data-do="prev"]').disabled = index === 0
      pane.querySelector('[data-do="next"]').disabled = index + 1 >= pdf.total
    }
    book.onscroll = () => {
      if (!frame) frame = requestAnimationFrame(track)
    }
  }
  // Set the initial position before accepting input. A delayed reset here can
  // swallow the first scroll after switching out of single-page mode.
  if (target && target !== host.firstElementChild) book.scrollTop = target.offsetTop - host.offsetTop
  return true
}
