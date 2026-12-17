// Narrow adapters for ui-default's vj/ imports. No site login, storage or
// arbitrary HTTP methods are available to this frame.
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api'
import { registerCompletion } from './completion'
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching'
import 'monaco-editor/esm/vs/editor/contrib/clipboard/browser/clipboard'
import 'monaco-editor/esm/vs/editor/contrib/comment/browser/comment'
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController'
import 'monaco-editor/esm/vs/editor/contrib/linesOperations/browser/linesOperations'
import 'monaco-editor/esm/vs/editor/contrib/placeholderText/browser/placeholderText.contribution'
import 'monaco-editor/esm/vs/editor/contrib/multicursor/browser/multicursor'
import 'monaco-editor/esm/vs/editor/contrib/indentation/browser/indentation'
import 'monaco-editor/esm/vs/basic-languages/cpp/cpp.contribution'
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution'
import 'monaco-editor/esm/vs/basic-languages/java/java.contribution'
import 'monaco-editor/esm/vs/basic-languages/go/go.contribution'
import 'monaco-editor/esm/vs/basic-languages/rust/rust.contribution'
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution'
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution'
import 'monaco-editor/esm/vs/basic-languages/kotlin/kotlin.contribution'
import 'monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution'
import 'monaco-editor/esm/vs/basic-languages/pascal/pascal.contribution'
import 'monaco-editor/esm/vs/basic-languages/ruby/ruby.contribution'
import 'monaco-editor/esm/vs/basic-languages/swift/swift.contribution'
import 'monaco-editor/esm/vs/basic-languages/lua/lua.contribution'

export const post = (type, value) => parent.postMessage({ type, value }, '*')
export const getAvailableLangs = () => window.LANGS
const words = {
  'Run Pretest': '运行',
  'Pretest Your Code': '使用 Hydro 自测当前输入',
  'Submit Solution': '递交',
  'Submit Your Code': '直接递交',
  Exit: '退出',
  'Quit Scratchpad': '返回题面',
  Pretest: '自测',
  Records: '记录',
  'Toggle Pretest Panel': '展开或收起自测',
  'Toggle Records Panel': '本题提交记录',
}
export const i18n = (key) => words[key] || key
export const request = {
  post(_url, payload) {
    post(payload.pretest ? 'run' : 'submit', { lang: payload.lang, code: payload.code })
  },
}
export const ctx = {
  scratchpad: {
    init(editor) {
      registerCompletion(editor)
      const language = document.querySelector('select')
      language.name = 'lang'
      language.setAttribute('aria-label', '编程语言')
      for (const button of document.querySelectorAll('button[data-global-hotkey]')) {
        button.tabIndex = 0
        button.title = button.dataset.tooltip
      }
      const configure = (event) => {
        const p = event.data?.preferences
        if (event.source !== parent || !p) return
        window.ccKeys = p
        document.documentElement.classList.toggle('cc-dark', !!p.dark)
        for (const [id, key] of [
          ['f9', p.run],
          ['f10', p.submit],
        ]) {
          const btn = document.querySelector('[data-global-hotkey="' + id + '"]')
          if (!btn) continue
          const change = (t) => t.replace(/\((?:F\d+|ALT\+\w)\)/gi, '(' + key.toUpperCase() + ')')
          btn.dataset.tooltip = btn.title = change(btn.title)
          const walker = document.createTreeWalker(btn, NodeFilter.SHOW_TEXT)
          while (walker.nextNode()) {
            const node = walker.currentNode
            node.nodeValue = change(node.nodeValue)
          }
        }
        editor.updateOptions({
          fontSize: p.size, lineHeight: Math.round(p.size * 1.55),
          quickSuggestions: { other: p.completion, comments: false, strings: false },
        })
        editor.getModel()?.updateOptions({ tabSize: p.tab, indentSize: p.tab, insertSpaces: p.spaces })
        monaco.editor.setTheme(p.dark ? 'vs-dark' : 'vs')
      }
      window.addEventListener('message', configure)
      editor.onDidDispose(() => window.removeEventListener('message', configure))
      editor.layout()
      const previous = window.initialPosition
      if (previous) {
        editor.setPosition({ lineNumber: previous.lineNumber, column: previous.column })
        editor.setScrollTop(previous.top)
      }
      let pending = 0
      const remember = () => {
        if (pending) return
        pending = requestAnimationFrame(() => {
          pending = 0
          post('position', { ...editor.getPosition(), top: editor.getScrollTop() })
        })
      }
      editor.onDidDispose(() => cancelAnimationFrame(pending))
      editor.onDidChangeCursorPosition(remember)
      editor.onDidScrollChange(remember)
      post('ready')
    },
  },
}
export async function load() {
  return {
    monaco,
    registerAction() {},
    customOptions: {
      ariaLabel: UiContext.pdoc.pid + ' 题在线编程',
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 14,
      lineHeight: 22,
      lineNumbersMinChars: 3,
      scrollBeyondLastLine: false,
      padding: { top: 10 },
      placeholder: '在这里编写或粘贴代码',
      insertSpaces: true,
      tabSize: 4,
      links: false,
      contextmenu: false,
      dragAndDrop: false,
      wordBasedSuggestions: 'off',
      quickSuggestionsDelay: 95,
      acceptSuggestionOnEnter: 'off',
      suggest: { showWords: false, showStatusBar: false, preview: false },
      dropIntoEditor: { enabled: false },
      pasteAs: { enabled: false },
      copyWithSyntaxHighlighting: false,
      accessibilitySupport: 'auto',
      find: { seedSearchStringFromSelection: 'never', globalFindClipboard: false, addExtraSpaceOnTop: false },
    },
  }
}
