// Only bundled language definitions and words in this problem's current Monaco model.
// No worker, cross-model completion, file access or external language service.
import 'monaco-editor/editor/contrib/suggest/browser/suggestController'
import 'monaco-editor/editor/contrib/snippet/browser/snippetController2'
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
  const provider = languages.registerCompletionItemProvider(['cpp', 'java', 'python'], {
    triggerCharacters: ['.', ':'],
    async provideCompletionItems(model, position, context, cancel) {
      if (editor.getModel() !== model || !window.ccKeys?.completion) return
      const id = model.getLanguageId()
      if (!Object.hasOwn(library, id)) return
      const word = model.getWordUntilPosition(position)
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1).slice(-4096)
      if ((id === 'python' ? /#/ : /\/\//).test(before) || /(?:^|[^\\])(?:\"[^\"\\]*|'[^'\\]*)$/.test(before)) return
      const member = before.endsWith('.') || before.endsWith('->')
      const namespace = id === 'cpp' && before.endsWith('std::')
      if (!dictionaries.has(id)) dictionaries.set(id, dictionary(id))
      const items = await dictionaries.get(id)
      if (cancel.isCancellationRequested || model.isDisposed() || editor.getModel() !== model) return
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn }
      // Keep the scan bounded for large pasted sources, even on very long lines.
      const offset = model.getOffsetAt(position)
      const begin = model.getPositionAt(Math.max(0, offset - 32768))
      const end = model.getPositionAt(offset + 8192)
      const text = model.getValueInRange({ startLineNumber: begin.lineNumber, startColumn: begin.column,
        endLineNumber: end.lineNumber, endColumn: end.column })
      const prefix = word.word.toLowerCase()
      const matches = (label) => label.toLowerCase().startsWith(prefix)
      const names = new Set()
      const signatures = new Map()
      for (const match of text.matchAll(/\b(?:def|void|int|long|float|double|auto|bool|boolean|String|string|char)\s+(\w{1,80})\s*\(([^()\n]{0,120})\)/g)) {
        signatures.set(match[1], match[1] + '(' + match[2] + ')')
      }
      for (const match of text.matchAll(/\b[a-zA-Z_]\w{1,79}\b/g)) {
        const label = match[0]
        if (label !== word.word && !items.has(label) && matches(label)) names.add(label)
        if (names.size >= 128) break
      }
      const suggestions = Array.from(namespace ? [] : names, label => ({
        label, insertText: label, range, kind: signatures.has(label) ? kind.Function : kind.Variable,
        detail: signatures.get(label) || '当前代码', sortText: '1' + label,
      }))
      const members = {
        cpp: 'size empty clear begin end first second push_back pop_back emplace_back find insert erase front back reserve resize',
        java: 'add get set put size clear contains containsKey length charAt substring append nextInt nextLine println print',
        python: 'append extend pop items keys values add remove split join strip sort reverse count index',
      }
      const favorites = new Set(member ? members[id].split(' ') : [])
      if (member) for (const label of favorites) if (matches(label) && !names.has(label))
        suggestions.push({ label, insertText: label, range, kind: kind.Method, detail: '常用成员', sortText: '0' + label })
      for (const item of items.values()) {
        if (!matches(item.label) || (namespace && item.kind !== kind.Function) || member) continue
        suggestions.push({ ...item, range, sortText: '2' + item.label })
      }
      return { suggestions }
    },
  })
  editor.onDidDispose(() => provider.dispose())
}
