// Hydro loads Prism from its site scripts. The restricted CC frame can only
// receive inert markup, so highlight the returned code before mounting it.
import Prism from 'prismjs'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-kotlin'
import 'prismjs/components/prism-csharp'
import 'prismjs/components/prism-pascal'
import 'prismjs/components/prism-ruby'
import 'prismjs/components/prism-swift'
import 'prismjs/components/prism-lua'
import 'prismjs/components/prism-typescript'
import { syntax } from '../src/model'

export function recordCode(doc, linkTo, version) {
  const code = doc.querySelector('pre.line-numbers > code')
  if (!code) return
  const text = code.textContent
  const pre = code.parentNode
  const lang = syntax(Prism.util.getLanguage(code))
  const grammar = Object.hasOwn(Prism.languages, lang) && Prism.languages[lang]
  pre.classList.add('syntax-hl', 'language-' + lang)
  if (grammar && typeof grammar === 'object' && text.length <= 131072) {
    try {
      code.innerHTML = Prism.highlight(text, grammar, lang)
    } catch {
      code.textContent = text
    }
  }
  const lines = document.createElement('span')
  lines.className = 'line-numbers-rows'
  lines.setAttribute('aria-hidden', 'true')
  // Keep very large records readable without allocating a DOM node per newline.
  const count = 1 + (text.match(/\n(?!$)/g)?.length || 0)
  if (count <= 10000) {
    lines.innerHTML = '<span></span>'.repeat(count)
    code.append(lines)
  } else pre.classList.remove('line-numbers')
  const wrapper = document.createElement('div')
  wrapper.className = 'code-toolbar'
  pre.replaceWith(wrapper)
  wrapper.append(pre)
  const tools = document.createElement('div')
  tools.className = 'toolbar'
  tools.innerHTML =
    '<div class="toolbar-item"><button type="button" aria-label="复制代码">复制</button></div>'
  linkTo(tools.querySelector('button'), 'copy-record', text)
  if (version?.problem && version.lang && text) {
    const addAction = (action, label) => {
      const item = document.createElement('div')
      item.className = 'toolbar-item'
      const control = document.createElement('button')
      control.type = 'button'
      control.textContent = label
      linkTo(control, action, action === 'download-record' ? version.id : { ...version, text })
      item.append(control)
      tools.append(item)
    }
    addAction('download-record', '下载代码')
    addAction('compare-record', '对比')
    if (version.canEdit) addAction('restore-record', '恢复到答题区')
  }
  wrapper.prepend(tools)
}
