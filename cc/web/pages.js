import { editorPrefs } from './preferences'
import DOMPurify from 'dompurify'
import markdown from 'markdown-it'
import { request, nonce } from './runtime'
import { attach } from './frame'
import { attachDesk, deskSection } from './desk'
import deskStyles from './desk.css'
import { recordCode } from './record'
import { syntax } from '../src/model'
import katex from 'katex'
import renderMath from 'katex/contrib/auto-render'
// Only the formula source crosses the sanitizer. Never allow the site's style
// attributes or SVG through just to preserve KaTeX's positioning.
const purifier = DOMPurify(window)
const formulas = new WeakMap()
purifier.addHook('uponSanitizeElement', (node, { tagName }) => {
  if (tagName !== 'span' || !node.classList.contains('katex-mathml')) return
  const formula = node.parentElement
  if (!formula?.classList.contains('katex')) return
  const source = node.querySelector('math > semantics > annotation[encoding="application/x-tex"]')
  if (source) formulas.set(formula, source.textContent)
})
const mathOptions = { throwOnError: false, trust: false, strict: 'ignore', maxExpand: 500, maxSize: 20 }
const autoMath = {
  ...mathOptions,
  ignoredClasses: ['katex', 'katex-display', 'katex-error'],
  delimiters: [
    { left: '$$', right: '$$', display: true },
    { left: '$', right: '$', display: false },
    { left: '\\(', right: '\\)', display: false },
    { left: '\\[', right: '\\]', display: true },
    ...['equation', 'align', 'alignat', 'gather', 'CD'].map((env) => ({
      left: '\\begin{' + env + '}', right: '\\end{' + env + '}', display: true,
    })),
  ],
}
function typeset(root) {
  for (const formula of root.querySelectorAll('span.katex')) {
    const tex = formulas.get(formula)
    if (tex === undefined) continue
    const display = formula.parentElement?.matches('span.katex-display')
    const target = display ? formula.parentElement : formula
    const content = document.createElement('span')
    try {
      katex.render(tex, content, { ...mathOptions, displayMode: !!display })
      target.replaceWith(...content.childNodes)
    } catch {
      target.textContent = tex
    }
  }
  // Hydro leaves long expressions as TeX for its browser renderer.
  const selector = '[data-fragment-id="problem-description"],.richmedia'
  for (const region of root.querySelectorAll(selector)) {
    if (!region.parentElement?.closest(selector)) renderMath(region, autoMath)
  }
}
const md = markdown({ html: false, linkify: false, breaks: true })
md.disable('image')
// Markdown in messages is read-only. Do not expose link targets to the WebView
// through a context menu or a middle click.
md.renderer.rules.link_open = () => '<span>'
md.renderer.rules.link_close = () => '</span>'
export const markup = (text) => md.render(text || '')
export const escape = (text) => md.utils.escapeHtml(String(text ?? ''))
export function richText(text, pictures = []) {
  const local = markdown({ html: false, linkify: false, breaks: true, typographer: false })
  local.renderer.rules.link_open = md.renderer.rules.link_open
  local.renderer.rules.link_close = md.renderer.rules.link_close
  local.renderer.rules.image = (tokens, i) => {
    const alt = escape(tokens[i].content || '公告图片')
    const raw = tokens[i].attrGet('src') || ''
    let name = ''
    try {
      name = decodeURIComponent(raw.split(/[?#]/)[0].split('/').pop())
    } catch {}
    const image = pictures.find((v) => v.name === name)
    return image && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(image.src)
      ? '<img role="button" tabindex="0" title="点击放大" alt="' + alt + '" src="' + image.src + '">'
      : '<span class="supplementary">〔' + alt + ' · 未提供本场图片〕</span>'
  }
  const box = document.createElement('div')
  box.innerHTML = local.render(text || '')
  renderMath(box, autoMath)
  return box.innerHTML
}
const mathCSS = Array.from(document.styleSheets[0].cssRules)
  .map((r) => r.cssText)
  .filter((t) => /^@font-face.*KaTeX|^\.katex/.test(t))
  .join('\n')
// Leave the original .typo, sample grid, heading sizes, code and image styles to Hydro.
const problemStyles = `
html,body{margin:0;padding:0;overflow:auto}
.main{padding:1rem 0;min-height:0}
.section{opacity:1;transform:none}
.scratchpad-container,.nojs--hide,.non-scratchpad--hide,[hidden]{display:none!important}
[data-fragment-id="problem-description"]{font-size:var(--reading-size,inherit)}
.katex-display{overflow-x:auto;overflow-y:hidden;padding-block:.2em}
a[data-route]{cursor:pointer}
@media(max-width:825px){
  .main>.row>.medium-3{display:none}
  .main>.row>.medium-9{width:100%}
}
`
const styles = `
.page--record_main select{appearance:auto!important;cursor:pointer}
.page--record_main input[readonly]{text-overflow:ellipsis}
tbody tr[data-route]{cursor:pointer}
tbody tr[data-route]:hover,tbody tr[data-route]:focus-within{background:#eef7ff}
.record_main__table{min-width:min(720px,100%)}
.record_main__table td{overflow-wrap:normal}
.page--record_main .section__body.no-padding{overflow-x:auto}
.page--record_main input[readonly]{background:#f5f6f7;color:#505864}
.page--record_detail .syntax-hl{background:white;border:1px solid #ddd;tab-size:4;user-select:text;overflow:auto}
.page--record_detail .syntax-hl code{white-space:pre!important}
.page--record_detail .line-numbers-rows>span:before{color:#2b91af}
.page--record_detail div.code-toolbar>.toolbar{opacity:1;position:static;display:flex;flex-wrap:wrap;gap:6px;padding:6px 8px}
.page--record_detail div.code-toolbar>.toolbar>.toolbar-item>button{cursor:pointer;font-size:13px;color:#546477;background:#f8fafb;border-radius:2px;padding:3px 8px}
.page--record_detail .section__body.no-padding{overflow:auto}
.page--record_detail .record_detail__table{min-width:440px}
.page--record_detail .compiler-text,.page--record_detail .judge-text{max-height:45vh;overflow:auto;white-space:pre-wrap}
.page--record_detail .compiler-text-mask{display:none!important}
@media(max-width:690px){.page--record_main form .columns{width:50%!important;float:left!important}.page--record_main form .medium-2:nth-child(3){display:none}}
a[data-route]{cursor:pointer;color:#397eb7}
a[data-route]:hover{text-decoration:underline}
a[data-route]:focus-visible{outline:2px solid #1576bd}
.col--problem-name .typo-a{float:right}
.col--problem-name .problem__tag-item{font-size:.75rem;margin:0;padding:0 5px!important}

html,body{background:#f4f5f7!important;color:#263441;margin:0;padding:0;overflow:auto!important;font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
.main{padding:16px 12px!important;min-height:0!important}
.main>.row{max-width:1180px!important;margin:auto!important}
.section{visibility:visible!important;opacity:1!important;transform:none!important}
.section,.section__body,.section__header,.section__title{overflow-wrap:anywhere}
.section__title{margin-top:0!important}
.section__body img{max-width:100%;max-height:350px;object-fit:contain}
.menu__link{cursor:pointer}
a{cursor:pointer}
.section__body pre{overflow:auto}
.section__body code{white-space:pre-wrap}
.loader-container,.outer-loader-container,iframe,object,embed,.nojs--hide,[hidden],.footer,.non-scratchpad--hide,.slideout-overlay{display:none!important}
.katex-display{overflow-x:auto;overflow-y:hidden;padding-block:.2em}
.statement-tools{background:white;border-top:1px solid #dfe5ea;padding:8px}
@media(max-width:825px){
  .main{padding:8px!important}.main>.row>.columns{width:100%!important;float:none!important;padding:0!important}
  html:not(.page--record_detail) .main>.row>.medium-3{display:none!important}.section{margin-bottom:10px!important}
  .contest-problems{display:flex;flex-wrap:wrap}
}
`
const scratchpadCSS = `
  html,body,#scratchpad{width:100%;height:100%;margin:0;overflow:hidden;background:white}
  #scratchpad{position:static;display:flex;flex-direction:column}
  #scratchpad .scratchpad__toolbar{flex:none;flex-wrap:wrap;gap:4px;display:flex;align-items:center;background:#f2f6f7;border-bottom:1px solid #e4e9ee;padding:6px 8px}
  :where(.scratchpad__toolbar__button){background:transparent;border:1px solid transparent;border-radius:3px;font:inherit;padding:5px}
  :where(.scratchpad__toolbar__button.enabled:hover){background:#dfeef8;color:#1266a0}
  :where(.scratchpad__toolbar__button.disabled){pointer-events:none;opacity:.5}
  :where(.scratchpad__toolbar select){background:white;padding:3px;border:1px solid #c9d7e1;border-radius:3px}
  #scratchpad .scratchpad__toolbar__button{font-size:13px;white-space:nowrap;cursor:pointer}
  #scratchpad select{max-width:135px;appearance:auto;cursor:pointer}
  #scratchpad .scratchpad__toolbar__button.enabled:not(:hover){color:#415e70}
  #scratchpad .scratchpad__toolbar__button:focus-visible{outline:2px solid #1784c6}
  html.cc-dark{color-scheme:dark}
  .cc-dark body,.cc-dark #scratchpad{background:#1e1e1e}
  .cc-dark #scratchpad .scratchpad__toolbar{background:#202b37;border-color:#39495c;color:#edf5ff}
  .cc-dark #scratchpad .scratchpad__toolbar select{background:#18232e;color:#eaf2ff;border-color:#566779}
  .cc-dark #scratchpad .scratchpad__toolbar__button.enabled:not(:hover){color:#c6dff3}
  .cc-dark #scratchpad .scratchpad__toolbar__button.enabled:hover{background:#33485c;color:#fff}
  #scratchpad .ScratchpadMonacoEditor{min-height:0;flex:1;overflow:hidden}
  #scratchpad .monaco-editor textarea{min-height:0}
  @media(max-width:600px){
    #scratchpad .scratchpad__toolbar{gap:2px;padding:6px}
    #scratchpad .scratchpad__toolbar__item{margin-right:0}
    #scratchpad .scratchpad__toolbar__button{padding-inline:4px}
    #scratchpad .scratchpad__toolbar__split{display:none}
    #scratchpad select{max-width:98px}
  }
  @media(max-width:450px){
    #scratchpad .scratchpad__toolbar__split{display:block;order:-1;flex:0 0 100%;height:0}
    #scratchpad .scratchpad__toolbar__item:is([data-global-hotkey="f9"],[data-global-hotkey="f10"],[data-global-hotkey="alt+q"]){order:-2}
  }
`
export function pages(s, go, issue) {
  const cache = new Map(),
    positions = new Map()
  let activeFrame = null,
    frameHandler = null,
    editorIdentity = ''
  const testInputs = new Map()
  const fillInput = (input) => {
    const test = testInputs.get(s.label()) || { expected: '' }
    Object.assign(test, { input, visible: true })
    testInputs.set(s.label(), test)
    if (activeFrame?.isConnected && activeFrame.dataset.loaded === 'submit')
      activeFrame.contentWindow.postMessage({ generation: serial, sampleInput: input }, '*')
  }
  const resultFor = (problem) => {
    const own = s.lab.target() === problem + ' 题'
    return {
      isRunning: own && s.lab.running(),
      outdated: own && s.lab.outdated(),
      message: own ? s.lab.message() : '',
      rows: own ? s.lab.output() : [],
    }
  }
  const updateTest = () => {
    if (activeFrame?.isConnected && activeFrame.dataset.loaded === 'submit')
      activeFrame.contentWindow.postMessage({ generation: serial, testResult: resultFor(s.label()) }, '*')
  }
  const resize = (y) =>
    activeFrame?.contentWindow?.postMessage({ size: s.zoom(), y, preferences: editorPrefs() }, '*')
  window.addEventListener('message', (e) => {
    if (
      activeFrame?.isConnected &&
      e.source === activeFrame.contentWindow &&
      e.data &&
      typeof e.data === 'object'
    )
      frameHandler?.(e.data)
  })
  let theme = '',
    css = '',
    domain = '',
    serial = 0
  const key = () => s.label() + '/' + (s.question()?.language || '')
  function clear() {
    serial++
    testInputs.clear()
    activeFrame = null
    frameHandler = null
    editorIdentity = ''
    domain = ''
    theme = ''
    css = ''
    cache.clear()
    positions.clear()
  }
  async function load(view, force, params) {
    const problem = ['problem', 'submit'].includes(view)
    const name = problem ? view + '/' + key() : view
    // Cache only empty participant templates. Never cache a team's inbox or queue.
    const cacheable =
      ['problem', 'detail', 'problems', 'print'].includes(view) || (view === 'messages' && !params.inbox)
    if (cacheable && !force && cache.has(name)) return cache.get(name)
    const session = serial
    const packet = JSON.parse(
      await request(
        'page',
        JSON.stringify({
          view,
          ...(problem ? { problem: s.label(), language: s.question()?.language } : params),
        }),
      ),
    )
    if (!domain || session !== serial || domain !== s.base() || s.revoked()) throw Error('本机未连接本场比赛')
    if (packet.error) throw Error(packet.error)
    if (packet.view !== view || !packet.html) throw Error('插件没有提供 Hydro 比赛页，请确认版本')
    if (packet.theme && packet.theme !== theme) {
      const data = await request('theme', JSON.stringify({ name: packet.theme }))
        .then(JSON.parse)
        .catch(() => ({}))
      if (serial !== session) throw Error('页面已切换')
      if (data.css) {
        theme = packet.theme
        css = data.css
      } else {
        theme = ''
        css = ''
        issue('站点主题未能加载，正在使用内置排版，仍可继续答题。')
      }
    }
    if (session !== serial || domain !== s.base() || s.revoked()) throw Error('本机已离场')
    if (cacheable) {
      if (cache.size >= 20) cache.delete(cache.keys().next().value)
      cache.set(name, packet)
    }
    return packet
  }
  async function mount(frame, view, force = false, params = {}, tools) {
    if (domain !== s.base()) {
      clear()
      domain = s.base()
    }
    const id = ++serial
    const previous = frame === activeFrame && frame.dataset.loaded === 'submit' ? editorIdentity : ''
    if (previous) {
      // Until Hydro confirms the new language list, the old editor cannot
      // receive keystrokes or submit a previous draft from this same window.
      frame.blur()
      frame.inert = true
      frame.style.visibility = 'hidden'
      delete frame.dataset.loaded
    }
    activeFrame = null
    frameHandler = null
    editorIdentity = ''
    try {
      const packet = await load(view, force, params)
      if (!frame.isConnected || s.revoked() || id !== serial) return
      const safe = purifier.sanitize(packet.html, {
        FORBID_TAGS: [
          'script',
          'area',
          'map',
          'basefont',
          'template',
          'noscript',
          'xmp',
          'plaintext',
          'noembed',
          'noframes',
          'style',
          'link',
          'meta',
          'iframe',
          'object',
          'embed',
          'base',
          'video',
          'audio',
          'source',
          'picture',
          'svg',
          'foreignObject',
        ],
        FORBID_ATTR: [
          'srcset',
          'data-route',
          'data-editor',
          'data-languages',
          'contenteditable',
          'accesskey',
          'background',
          'target',
          'download',
          'style',
          'srcdoc',
          'formaction',
          'action',
          'autofocus',
          'ping',
          'poster',
        ],
        ALLOW_DATA_ATTR: true,
        RETURN_DOM_FRAGMENT: true,
      })
      const region = safe.querySelector('main,[role=main],#main')
      if (region) region.classList.add('main')
      for (const n of safe.querySelectorAll('nav,[role=navigation],.navbar,.site-header,.site-footer'))
        n.remove()
      const service = tools && deskSection(safe, packet, s, { ...tools, richText })
      if (service) safe.replaceChildren()
      let editor
      if (view === 'submit') {
        const lang = safe.querySelector(
          '[name=submit_section] select,select[name=lang],select[name=language],form select:not([name])',
        )
        if (!lang) throw Error('Hydro 未提供本题语言选项')
        const metadata = new Map(s.question().languages.map((l) => [l.key, l]))
        const options = new Set(Array.from(lang.options, (o) => o.value))
        const available = (packet.languages || s.question().languages)
          .filter((l) => options.has(l.key))
          .map((l) => {
            const merged = { ...metadata.get(l.key), ...l }
            return { ...merged, monaco: merged.monaco || syntax(merged.ext || l.key) }
          })
        if (!available.length) throw Error('本题没有可用的文本提交语言，请联系裁判')
        s.question.set({ ...s.question(), languages: available })
        if (!available.some((l) => l.key === s.draft().lang)) s.edit({ lang: available[0].key })
        const test = testInputs.get(s.label()) || { input: '', expected: '', visible: false }
        testInputs.set(s.label(), test)
        editor = {
          test, result: resultFor(s.label()),
          problem: s.label(),
          position: positions.get(s.label()),
          languages: available,
          lang: s.draft().lang,
          code: s.draft().text,
          pending: !!s.pending(),
        }
        // Use only the trusted upstream components, never site scripts or file controls.
        safe.replaceChildren()
      }
      if (view === 'record') {
        for (const a of safe.querySelectorAll('a[href*="download="]')) a.remove()
        if (packet.withheld) {
          const note = document.createElement('p')
          note.textContent = '已提交，评测结果暂未公布。'
          safe.querySelector('.main')?.prepend(note)
        }
      }
      for (const item of safe.querySelectorAll('.section--clarifications')) item.remove()
      const pictures = new Map((s.question()?.pictures || []).map((v) => [v.name, v.src]))
      const pid = packet.problems?.[s.exam().problems?.indexOf(s.label())]
      const filePrefix = './' + pid + '/file/'
      const attachmentName = (url) => {
        if (view !== 'problem') return ''
        const raw = url.startsWith('file://') ? url.slice(7) : pid && url.startsWith(filePrefix) ? url.slice(filePrefix.length) : ''
        if (!raw) return ''
        try {
          const [name, query] = raw.split('?')
          const tids = new URLSearchParams(query).getAll('tid')
          if (tids.length && (tids.length > 1 || tids[0] !== packet.tid)) return ''
          return decodeURIComponent(name)
        } catch {
          return ''
        }
      }
      const picture = (url) => pictures.get(attachmentName(url))
      for (const hidden of safe.querySelectorAll(
        '.outer-loader-container,.loader-container,.contest-problems,.slideout-overlay,.nav,.footer',
      ))
        hidden.remove()
      for (const img of safe.querySelectorAll('img')) {
        const src = picture(img.getAttribute('src') || '')
        if (src) img.src = src
        else img.remove()
      }
      const description = safe.querySelector('[data-fragment-id="problem-description"]')
      if (description) {
        for (const p of description.querySelectorAll('p')) {
          for (const text of [...p.childNodes]) {
            if (text.nodeType !== 3) continue
            const raw = text.textContent
            let at = 0
            const pieces = []
            for (const m of raw.matchAll(/!\[([^\]]*)\]\((file:\/\/[^)\n]+)\)/g)) {
              pieces.push(raw.slice(at, m.index))
              const img = document.createElement('img'),
                src = picture(m[2])
              if (src) {
                img.src = src
                img.alt = m[1]
                pieces.push(img)
              } else pieces.push(m[1] + '（请查看附件）')
              at = m.index + m[0].length
            }
            if (pieces.length) text.replaceWith(...pieces, raw.slice(at))
          }
        }
      }

      // Do not expose raw site navigation or trust actions encoded in server markup.
      const routes = []
      for (const node of safe.querySelectorAll('[data-route],[data-languages],[data-editor]')) {
        for (const attr of ['data-route', 'data-languages', 'data-editor']) node.removeAttribute(attr)
      }
      const linkTo = (node, action, arg = '') => {
        node.dataset.route = String(routes.length)
        routes.push([action, arg])
        if (node.tagName === 'A') {
          node.setAttribute('role', 'link')
          node.tabIndex = 0
        }
      }
      const current = new URL(s.base())
      const prefix = current.pathname.slice(0, current.pathname.lastIndexOf('/contest/'))
      const contest = '/contest/' + packet.tid
      if (current.pathname !== prefix + contest) throw Error('比赛编号不一致，请重新连接本场比赛')
      const live = s.stage() === 'running'
      const can = s.exam().can || {}
      // Hydro can omit /d/<domain> on a domain's own host, including /d/system.
      // Resolve only known objects into local actions. Never navigate to the href.
      const domain = (prefix ? decodeURIComponent(prefix.slice(3)) : packet.domainId || 'system').toLowerCase()
      if (packet.domainId && packet.domainId.toLowerCase() !== domain) throw Error('比赛所属域已变更，请重新连接')
      const problems = new Map()
      if (live) {
        const labels = s.exam().problems || []
        packet.problems.forEach((_, i) => {
          const label = labels[i]
          if (label && packet.aliases?.[i]) problems.set(packet.aliases[i], label)
        })
        packet.problems.forEach((pid, i) => {
          if (labels[i]) problems.set(String(pid), labels[i])
        })
      }
      for (const a of safe.querySelectorAll('a')) {
        const raw = a.getAttribute('href') || ''
        a.removeAttribute('href')
        let path = '',
          active = false
        try {
          const url = new URL(raw, current)
          const scoped = url.pathname.match(/^\/d\/([^/]+)(\/.*)$/)
          const tids = url.searchParams.getAll('tid')
          if (
            raw && !url.username && !url.password &&
            url.origin === current.origin &&
            (!scoped || decodeURIComponent(scoped[1]).toLowerCase() === domain) &&
            (!tids.length || (tids.length === 1 && tids[0].toLowerCase() === packet.tid))
          ) {
            path = (scoped ? scoped[2] : url.pathname).replace(/\/$/, '')
            active = true
          }
        } catch {
          /* leave malformed links as plain text */
        }
        const token = path.match(/^\/p\/([^/]+)(\/submit)?$/)
        if (view === 'records' && a.matches('.pager__item.next')) {
          if (packet.more !== false) linkTo(a, 'next-records')
          else {
            a.remove()
            continue
          }
        } else if (
          a.dataset.lang &&
          view === 'problem' &&
          s.question()?.translations?.includes(a.dataset.lang)
        )
          linkTo(a, 'translation', a.dataset.lang)
        else if (live && token) {
          let label
          try {
            label = problems.get(decodeURIComponent(token[1]))
          } catch { /* Ignore invalid escaped problem ids. */ }
          if (label) {
            linkTo(a, token[2] ? 'submit-page' : 'question', label)
            const row = a.closest('td.col--problem-name')?.closest('tr')
            if (view === 'problems' && !token[2] && row) linkTo(row, 'question', label)
          }
        } else if (s.stage() !== 'ended' && path === contest) linkTo(a, 'detail')
        else if (live && can.board && path === contest + '/scoreboard') linkTo(a, 'board')
        else if (live && path === contest + '/problems') linkTo(a, 'problems')
        else if (live && can.print && path === contest + '/print') linkTo(a, 'print')
        else if ((live || view === 'records') && /^\/record\/[a-f0-9]{24}$/.test(path))
          linkTo(a, 'record', path.slice(8))
        else if ((live || view === 'records' || view === 'record') && path === '/record') linkTo(a, 'history')
        else if (active && can.desk && path === contest + '/clarification') linkTo(a, 'messages')
        else if (view === 'problem') {
          const name = attachmentName(raw)
          if (s.bookList().includes(name)) linkTo(a, 'pdf', name)
          else if (s.question()?.files?.some((f) => f.name === name)) linkTo(a, 'attachment', name)
        }
        if (!a.hasAttribute('data-route')) {
          if (a.closest('.menu__item')) a.closest('.menu__item').remove()
          else a.replaceWith(...a.childNodes)
        }
      }
      for (const menu of safe.querySelectorAll('ol.menu,.contest-problems')) {
        if (!menu.querySelector('[data-route]')) menu.remove()
      }
      if (view === 'problems' && packet.concealed?.length) {
        for (const link of safe.querySelectorAll('a.record-status--text[data-route]')) {
          if (packet.concealed.includes(routes[Number(link.dataset.route)]?.[1])) link.textContent = '待公布'
        }
      }
      if (view === 'records' || view === 'problems') {
        for (const row of safe.querySelectorAll('table.record_main__table tr[data-rid]')) {
          const rid = row.dataset.rid
          if (!/^[a-f0-9]{24}$/.test(rid)) continue
          linkTo(row, 'record', rid)
          if (packet.concealed?.includes(rid)) {
            const state = row.querySelector('.record-status--text')
            if (state) state.textContent = '待公布'
          }
        }
      }
      for (const form of safe.querySelectorAll('form')) {
        if (
          view === 'records' &&
          form.matches('form[method=get]') &&
          form.querySelector('[name=uidOrName]')
        ) {
          for (const fixed of form.querySelectorAll('input[name=uidOrName],input[name=tid]')) {
            fixed.readOnly = true
            const contestField = fixed.name === 'tid'
            fixed.title = (contestField ? '仅查询本场比赛 · ' : '仅查询当前账号 · ') + fixed.value
            fixed.defaultValue = (contestField ? s.exam().title : s.exam().account) || fixed.value
          }
          const pid = form.querySelector('input[name=pid]')
          if (pid) {
            const choices = document.createElement('select')
            choices.className = 'compact select'
            choices.name = 'pid'
            choices.append(new Option('全部题目', '', !params.problem))
            for (const label of s.exam().problems || [])
              choices.append(new Option(label + ' 题', label, label === params.problem))
            pid.replaceWith(choices)
          }
          // DOMPurify strips name=lang because it shadows HTMLElement.lang.
          const lang = form.querySelector('select[name=lang],select:not([name])')
          if (lang) lang.name = 'lang'
          for (const l of packet.languages || [])
            lang?.append(new Option(l.display, l.key, l.key === params.lang))
          const status = form.querySelector('select[name=status]')
          if (status) {
            status.disabled = packet.canFilterStatus === false
            for (const o of status.options)
              o.defaultSelected = !status.disabled && o.value === String(params.status ?? '')
          }
          const filter = form.querySelector('[type=submit]')
          if (filter) {
            filter.type = 'button'
            linkTo(filter, 'apply-filter')
          }
          continue
        }
        const section = form.closest('.section')
        if (section?.querySelector('textarea')) section.remove()
        else form.remove()
      }
      if (view === 'record')
        recordCode(safe, linkTo, {
          id: params.rid,
          problem: packet.problem,
          lang: packet.lang,
          canEdit: s.stage() === 'running',
        })
      const payload = document.createElement('div')
      payload.append(service || safe)
      if (!editor && view !== 'print') typeset(payload)
      const problem = view === 'problem'
      const highlight = problem && payload.querySelector('pre code')
      if (highlight) description?.classList.add('mode--scratchpad')
      const keyForScript = nonce()
      const csp =
        "default-src 'none'; script-src 'nonce-" +
        keyForScript +
        "'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"
      // The upstream toolbar captures its language choices at module load.
      // Only share the installed code when the whole list and theme agree.
      if (editor) editorIdentity = JSON.stringify([theme, packet.name, editor.languages])
      const reuse = previous && previous === editorIdentity
      const html = reuse ? '' :
        '<!doctype html><html lang="zh-CN" data-page="' +
        escape(packet.name) +
        '" class="layout--basic page--' +
        escape(packet.name) +
        ' theme--light nojs"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
        csp +
        '"><style>' +
        (css || (problem ? __HYDRO_THEME__ : '')).replace(/<\/style/gi, '') +
        '\n' +
        (editor || view === 'print' ? '' : mathCSS) +
        '\n' +
        (editor ? __HYDRO_STYLE__ + scratchpadCSS : problem ? problemStyles : service ? styles + deskStyles : styles) +
        '</style><body>' +
        (editor ? '<div id="scratchpad" class="scratchpad-container"></div>' : payload.innerHTML) +
        '<script nonce="' +
        keyForScript +
        '">' +
        (highlight ? __HYDRO_STATEMENT__ + '\n;' : '') +
        (editor ? __HYDRO_EDITOR__ : '(' + (service ? attachDesk : attach).toString() + ')()') +
        '</script></body></html>'
      const where = key(),
        editorProblem = s.label()
      let initialized = false
      const initialize = () => {
        initialized = true
        editor.result = resultFor(editorProblem)
        frame.contentWindow.postMessage({ editor, generation: id }, '*')
      }
      activeFrame = frame
      frameHandler = ({ type, value, generation }) => {
        if (
          !frame.isConnected ||
          s.revoked() ||
          id !== serial ||
          (service
            ? s.page() !== view ||
              s.stage() !== 'running' ||
              !s.exam().can?.[view === 'print' ? 'print' : 'desk']
            : view === 'record' || view === 'records'
              ? s.page() !== 'history' || !['running', 'ended'].includes(s.stage())
              : s.page() !== 'work' || !['running', 'waiting'].includes(s.stage()))
        )
          return
        if (editor) {
          if (editorProblem !== s.label()) return
          if (!initialized && type === 'init' && generation === 0) return initialize()
          if (!initialized || generation !== id) return
        }
        if (type === 'ready') {
          if (editor) {
            frame.inert = false
            frame.style.visibility = ''
          }
          frame.dataset.loaded = view
          if (packet.verdicts) frame.dataset.verdicts = JSON.stringify(packet.verdicts)
          frame.parentElement.querySelector('.load')?.remove()
          resize(view === 'problem' ? s.scrolls.get(where) || 0 : 0)
          if (editor && editor.result.isRunning) updateTest()
        }
        if (service) {
          if (type === 'desk' && value && typeof value.action === 'string')
            tools.handle(value.action, value.value)
          return
        }
        if (
          type === 'filter' &&
          view === 'records' &&
          value &&
          typeof value.problem === 'string' &&
          typeof value.lang === 'string' &&
          (value.status == null || Number.isInteger(value.status))
        )
          go('filter', value)
        if (type === 'link' && typeof value === 'string' && /^\d+$/.test(value) && routes[Number(value)])
          go(...routes[Number(value)])
        if (view === 'records' && type === 'filter-dirty') frame.dataset.dirty = 'true'
        if (['problem', 'submit'].includes(view) && type === 'move' && Math.abs(value) === 1)
          go('move', Number(value))
        if (view === 'problem') {
          if (type === 'copied') go('sample-copied')
          if (type === 'statement-error' && typeof value === 'string') issue(value)
          if (type === 'sample-input' && live && editorProblem === s.label() && typeof value === 'string' &&
              !frame.closest('[hidden]')) go('sample-input', value)
          if (type === 'found' && Number.isInteger(value?.count) && Number.isInteger(value?.at))
            go('found', value)
          if (type === 'scroll' && Number.isFinite(value)) s.scrolls.set(where, value)
          if (type === 'search') go('search')
        }
        if (editor && live && s.stage() === 'running' && editorProblem === s.label()) {
          if (type === 'position' && [value?.lineNumber, value?.column, value?.top].every(Number.isFinite))
            positions.set(s.label(), value)
          if ((type === 'code' && typeof value === 'string') ||
              (type === 'language' && editor.languages.some((l) => l.key === value))) {
            const outdated = s.lab.outdated()
            s.edit(type === 'code' ? { text: value } : { lang: value })
            if (!outdated && s.lab.outdated())
              frame.contentWindow.postMessage({ generation: id, testResult: { outdated: true } }, '*')
          }
          if (type === 'test-panel' && typeof value === 'boolean') editor.test.visible = value
          if (type === 'test-input') {
            for (const field of ['input', 'expected'])
              if (typeof value?.[field] === 'string' && value[field].length <= 1 << 20) editor.test[field] = value[field]
          }
          if (s.busy() || frame.closest('[hidden]')) return
          if (type === 'history') go('history', s.label())
          if (type === 'read') go('focus', 'read')
          if (type === 'stop-test' && s.lab.target() === editorProblem + ' 题') {
            s.lab.stop()
            updateTest()
          }
          if (type === 'run' && value?.code === s.draft().text && value?.lang === s.draft().lang)
            go('pretest', editor.test.input)
          if (
            type === 'submit' &&
            !s.pending() &&
            value?.lang === s.draft().lang &&
            value?.code === s.draft().text
          )
            go('submit')
        }
      }
      if (reuse) initialize()
      else frame.srcdoc = html
    } catch (e) {
      if (!frame.isConnected || id !== serial) return
      if (previous) frame.removeAttribute('srcdoc')
      issue(e.message)
      const message = frame.parentElement.querySelector('.load')
      if (message) {
        message.textContent = '页面暂不可用。'
        const retry = document.createElement('button')
        retry.textContent = '重新加载'
        retry.addEventListener('click', () => void mount(frame, view, true, params, tools), { once: true })
        message.append(retry)
      }
    }
  }
  return {
    mount,
    clear,
    resize,
    updateTest,
    fillInput,
  }
}
