// Only bundled language definitions and words in this problem's current Monaco model.
// No worker, cross-model completion, file access or external language service.
import 'monaco-editor/editor/contrib/suggest/browser/suggestController'
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2'
import 'monaco-editor/editor/contrib/parameterHints/browser/parameterHints'
import { callHint, localHints } from '../src/completion'
import { languages } from 'monaco-editor/editor/editor.api'

const kind = languages.CompletionItemKind
const library = {
  cpp: 'std cin cout cerr endl string vector array pair tuple deque list queue stack priority_queue set multiset map unordered_map unordered_set bitset sort stable_sort reverse unique lower_bound upper_bound min max swap gcd lcm accumulate make_pair push_back emplace_back begin end size empty clear reserve resize insert erase find front back first second ios_base sync_with_stdio tie',
  python: 'print input len map range int float str list set dict tuple zip enumerate sorted reversed sum min max abs all any append split join strip collections deque Counter heapq bisect',
  java: 'System String StringBuilder Scanner BufferedReader PrintWriter Integer ArrayList HashMap HashSet Arrays Collections PriorityQueue Math println nextInt',
}
const blocks = {
  java: { for: 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ++${1:i}) {\n\t$0\n}', sout: 'System.out.println($0);' },
  cpp: { for: 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ++${1:i}) {\n\t$0\n}', if: 'if (${1:condition}) {\n\t$0\n}' },
  python: { for: 'for ${1:i} in range(${2:n}):\n\t$0', if: 'if ${1:condition}:\n\t$0' },
}
const dictionaries = new Map()
async function dictionary(id) {
  const definition = languages.getLanguages().find((item) => item.id === id)
  const syntax = (await definition?.loader?.())?.language
  const items = new Map()
  const add = (label, type, detail) => {
    if (typeof label === 'string') items.set(label, { label, kind: type, detail, insertText: label })
  }
  for (const key of ['keywords', 'typeKeywords', 'builtins']) {
    if (Array.isArray(syntax?.[key])) for (const label of syntax[key]) add(label, kind.Keyword, '语言关键字')
  }
  const lib = library[id]
  if (lib) for (const label of lib.split(' ')) add(label, kind.Function, '常用名称')
  const snippets = blocks[id]
  for (const [label, insertText] of Object.entries(snippets || {})) {
    items.set(label, { label, kind: kind.Snippet, detail: '代码片段', insertText,
      insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet })
  }
  return items
}

export function registerCompletion(editor) {
  const enabled = (model) => {
    if (editor.getModel() !== model || !window.ccKeys?.completion) return false
    const id = model.getLanguageId()
    if (!Object.hasOwn(library, id)) return false
    const selection = document.querySelector('select[name=lang]')?.value
    const current = window.LANGS?.[selection]
    // Hydro may also use the C++ grammar for C syntax highlighting.
    return !!current && !(id === 'cpp' && (current.ext === 'c' || /^c(?:\.|$)/.test(selection)))
  }
  const around = (model, position) => {
    const offset = model.getOffsetAt(position)
    const begin = model.getPositionAt(Math.max(0, offset - 32768))
    const end = model.getPositionAt(offset + 8192)
    const text = model.getValueInRange({ startLineNumber: begin.lineNumber, startColumn: begin.column,
      endLineNumber: end.lineNumber, endColumn: end.column })
    return { text, offset: offset - model.getOffsetAt(begin) }
  }
  const parameters = languages.registerSignatureHelpProvider(Object.keys(library), {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [')', ']', '}'],
    provideSignatureHelp(model, position, cancel) {
      if (cancel.isCancellationRequested || !enabled(model)) return
      const { text, offset } = around(model, position)
      const value = callHint(model.getLanguageId(), text, offset)
      if (value) return { value, dispose() {} }
    },
  })
  const provider = languages.registerCompletionItemProvider(Object.keys(library), {
    triggerCharacters: ['.', ':'],
    async provideCompletionItems(model, position, context, cancel) {
      if (!enabled(model)) return
      const id = model.getLanguageId()
      const version = model.getVersionId()
      const word = model.getWordUntilPosition(position)
      const { text, offset } = around(model, position)
      const cursor = offset - word.word.length
      if (cursor < 0 || word.word.length > 80) return
      if (context.triggerCharacter === ':' && (id !== 'cpp' || text.slice(cursor - 2, cursor) !== '::')) return
      const local = localHints(id, text, cursor, word.word)
      if (!local) return
      if (!dictionaries.has(id)) dictionaries.set(id, dictionary(id))
      const items = await dictionaries.get(id)
      if (cancel.isCancellationRequested || model.isDisposed() || editor.getModel() !== model ||
        model.getVersionId() !== version || !window.ccKeys?.completion) return
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: model.getWordAtPosition(position)?.endColumn ?? word.endColumn }
      const { namespace, member, hints } = local
      const suggestions = []
      for (const [label, detail] of hints) {
        if (!member && items.has(label)) continue
        suggestions.push({ label, insertText: label, range, kind: member ? kind.Method :
          detail === '当前代码' ? kind.Variable : kind.Function, detail, sortText: '0' + label })
      }
      const prefix = word.word.toLowerCase()
      if (!member) for (const item of items.values()) {
        if (!item.label.toLowerCase().startsWith(prefix) || (namespace && item.kind !== kind.Function)) continue
        suggestions.push({ ...item, range, sortText: '2' + item.label })
      }
      return { suggestions }
    },
  })
  editor.onDidDispose(() => { provider.dispose(); parameters.dispose() })
}
