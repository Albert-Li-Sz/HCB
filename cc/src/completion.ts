// A bounded, local hint list, not a language server. The caller passes only
// the active problem and language, with the cursor just before the prefix.
type Language = 'cpp' | 'java' | 'python'

const sequence = 'size empty clear begin end rbegin rend front back insert erase emplace swap'
const javaList = 'add addAll get set remove size clear contains indexOf isEmpty sort iterator toArray'
const members: Record<Language, Record<string, string>> = {
  cpp: {
    vector: sequence + ' push_back emplace_back pop_back at data capacity reserve resize assign',
    deque: sequence + ' push_back push_front emplace_back emplace_front pop_back pop_front at resize',
    list: sequence + ' push_back push_front pop_back pop_front remove sort unique splice',
    string: sequence + ' length substr find rfind append replace compare c_str data at push_back pop_back resize reserve',
    array: 'size empty begin end rbegin rend front back data at fill swap',
    pair: 'first second',
    stack: 'top push pop emplace size empty swap',
    queue: 'front back push pop emplace size empty swap',
    priority_queue: 'top push pop emplace size empty swap',
    map: 'begin end size empty clear find count contains insert emplace erase at lower_bound upper_bound',
    set: 'begin end size empty clear find count contains insert emplace erase lower_bound upper_bound',
    unordered_map: 'begin end size empty clear find count contains insert emplace erase at reserve',
    unordered_set: 'begin end size empty clear find count contains insert emplace erase reserve',
    bitset: 'count size test set reset flip all any none to_string to_ulong',
    cin: 'tie get getline ignore read peek good eof fail clear',
    cout: 'tie put write flush precision setf',
    default: sequence + ' push_back pop_back emplace_back insert find count first second',
  },
  java: {
    'System.out': 'println print printf flush',
    'System.err': 'println print printf flush',
    System: 'out in err arraycopy currentTimeMillis nanoTime',
    Arrays: 'sort fill binarySearch copyOf copyOfRange asList stream equals toString deepToString',
    Collections: 'sort reverse binarySearch min max swap fill frequency',
    Math: 'max min abs sqrt pow floor ceil round log sin cos PI',
    String: 'length charAt substring indexOf split trim equals compareTo contains startsWith endsWith toCharArray',
    StringBuilder: 'append insert delete reverse length setLength charAt setCharAt toString',
    Scanner: 'nextInt nextLine next nextLong nextDouble hasNext hasNextInt close',
    BufferedReader: 'readLine read ready close',
    PrintWriter: 'println print printf flush close',
    List: javaList, ArrayList: javaList, LinkedList: javaList + ' poll offer peek',
    HashMap: 'get put getOrDefault putIfAbsent containsKey containsValue remove keySet entrySet values size clear isEmpty',
    HashSet: 'add contains remove size clear isEmpty iterator',
    PriorityQueue: 'add poll offer peek remove size clear isEmpty',
    default: 'add get set put size clear contains containsKey length charAt substring append nextInt nextLine println print',
  },
  python: {
    list: 'append extend insert remove pop clear sort reverse count index copy',
    dict: 'get items keys values update pop setdefault clear copy',
    set: 'add discard remove pop update union intersection difference clear copy',
    str: 'split splitlines join strip replace lower upper find index startswith endswith count isdigit',
    deque: 'append appendleft extend extendleft pop popleft rotate clear count index',
    heapq: 'heappush heappop heapify heappushpop heapreplace nlargest nsmallest',
    bisect: 'bisect_left bisect_right insort_left insort_right',
    collections: 'deque Counter defaultdict namedtuple',
    math: 'gcd lcm sqrt isqrt ceil floor log log2 inf factorial comb',
    sys: 'stdin stdout stderr setrecursionlimit',
    'sys.stdin': 'readline read readlines buffer',
    'sys.stdout': 'write flush buffer',
    default: 'append extend pop items keys values add remove split join strip sort reverse count index',
  },
}

// Keep offsets, including line breaks, while discarding strings and comments.
// This also keeps text pasted in a sample or a commented solution out of suggestions.
function codeOnly(text: string, cursor: number, python: boolean) {
  let hidden = false
  const tokens = python
    ? /#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*(?:"|\\?(?=\n|$))|'(?:\\.|[^'\\\n])*(?:'|\\?(?=\n|$))/g
    : /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*(?:"|\\?(?=\n|$))|'(?:\\.|[^'\\\n])*(?:'|\\?(?=\n|$))/g
  const source = text.replace(tokens, (match: string, start: number) => {
    const quote = match.startsWith('"""') || match.startsWith("'''") ? match.slice(0, 3) : match[0]
    const closed = match.startsWith('/*') ? match.endsWith('*/') :
      /['"]/.test(quote) && match.length >= 2 * quote.length && match.endsWith(quote)
    if (cursor > start && (cursor < start + match.length || (!closed && cursor === start + match.length))) hidden = true
    const blank = /[\r\n]/.test(match) ? match.replace(/[^\r\n]+/g, run => ' '.repeat(run.length)) : ' '.repeat(match.length)
    return /['"]/.test(quote) ? quote[0] + blank.slice(1) : blank
  })
  return { source, hidden }
}

function receiverType(id: Language, code: string, receiver: string) {
  const table = members[id]
  if (Object.hasOwn(table, receiver)) return receiver
  code = code.replace(/[ \t]+/g, ' ')
  const name = receiver.split('.').pop()
  let type = ''
  if (id === 'python') {
    for (const [, key, expr] of code.matchAll(/\b([A-Za-z_]\w{0,79})\s*(?::\s*\w+)?\s*=\s*([a-zA-Z_]\w{0,79}|[[{"'])/g)) {
      if (key !== name) continue
      type = expr === '[' ? 'list' : expr === '{' ? 'dict' : /["']/.test(expr) || expr === 'input' ? 'str' : expr
    }
  } else {
    const declarations = /\b([A-Za-z_]\w{0,79})(?: *<[^;\n{}]{1,240}>)?(?: [*&]?|[*&] ?)([A-Za-z_]\w{0,79})\b/g
    for (const [, typename, key] of code.matchAll(declarations)) {
      if (key === name && Object.hasOwn(table, typename)) type = typename
    }
  }
  return Object.hasOwn(table, type) ? type : 'default'
}

function word(code: number) {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || code === 95 || (code >= 97 && code <= 122)
}

export function localHints(id: Language, text: string, cursor: number, prefix: string) {
  const { source, hidden } = codeOnly(text, cursor, id === 'python')
  if (hidden) return null
  const before = source.slice(0, cursor)
  const tail = before.slice(-512)
  const member = /(?:\.|->)\s*$/.test(tail)
  const namespace = id === 'cpp' && /\bstd::\s*$/.test(tail)
  const receiver = tail.match(/([\w.]{1,180})\s*(?:\.|->)\s*$/)?.[1] || ''
  const folded = prefix.toLowerCase()
  const matches = (label: string) => !folded || label.toLowerCase().startsWith(folded)
  const hints = new Map<string, string>()
  let type = ''
  if (member) {
    if (/^\d+$/.test(receiver)) return null
    type = receiverType(id, before, receiver)
    // Prefer names already used on this receiver, including user-defined types.
    if (receiver) for (const [, owner, name] of source.matchAll(/\b([A-Za-z_]\w{0,79})(?:\.|->)([A-Za-z_]\w{0,79})/g)) {
      if (owner === receiver && name !== prefix && matches(name)) hints.set(name, '当前代码')
      if (hints.size >= 64) break
    }
    for (const label of members[id][type].split(' ')) if (matches(label))
      hints.set(label, type === 'default' ? '常用成员' : type)
  } else if (!namespace) {
    // Walk towards older names directly. A long solution can contain thousands
    // of identifiers. Only the 128 closest distinct matches need to survive.
    const add = (label: string) => {
      if (label !== prefix && matches(label)) hints.set(label, '当前代码')
    }
    let pos = cursor
    while (pos > 0 && hints.size < 128) {
      while (pos > 0 && !word(source.charCodeAt(pos - 1))) pos--
      const end = pos
      while (pos > 0 && word(source.charCodeAt(pos - 1))) pos--
      if (end - pos >= 2 && end - pos <= 80 && source.charCodeAt(pos) >= 65) add(source.slice(pos, end))
    }
    if (hints.size < 128) {
      for (const [label] of source.slice(cursor + prefix.length).matchAll(/\b[A-Za-z_]\w{1,79}\b/g)) {
        add(label)
        if (hints.size >= 128) break
      }
    }
    if (hints.size) {
      for (const [, name, args] of source.matchAll(declaration))
        if (hints.has(name)) hints.set(name, name + '(' + args + ')')
    }
  }
  return { hints, namespace, member, type }
}

// Keep hints deliberately small. We only know the current buffer, so an
// unfamiliar member must not borrow an unrelated standard-library signature.
const signatures: Record<Language, Record<string, string[]>> = {
  cpp: {
    sort: ['first, last', 'first, last, compare'], stable_sort: ['first, last', 'first, last, compare'],
    lower_bound: ['first, last, value', 'first, last, value, compare'],
    upper_bound: ['first, last, value', 'first, last, value, compare'],
    reverse: ['first, last'], unique: ['first, last'], accumulate: ['first, last, initial', 'first, last, initial, op'],
    min: ['a, b'], max: ['a, b'], swap: ['a, b'], gcd: ['a, b'], lcm: ['a, b'], make_pair: ['first, second'],
    'vector.push_back': ['value'], 'vector.resize': ['count', 'count, value'], 'vector.reserve': ['capacity'],
    'string.substr': ['pos', 'pos, count'], 'string.find': ['str', 'str, pos'],
  },
  java: {
    'Math.min': ['a, b'], 'Math.max': ['a, b'], 'Math.pow': ['base, exponent'],
    'Arrays.fill': ['array, value', 'array, fromIndex, toIndex, value'],
    'Arrays.sort': ['array', 'array, fromIndex, toIndex'], 'Arrays.binarySearch': ['array, key'],
    'Collections.swap': ['list, i, j'], 'Collections.binarySearch': ['list, key'],
    'HashMap.put': ['key, value'], 'HashMap.getOrDefault': ['key, defaultValue'],
    'String.substring': ['beginIndex', 'beginIndex, endIndex'], 'String.charAt': ['index'],
    'ArrayList.add': ['value', 'index, value'], 'ArrayList.set': ['index, value'],
    'System.out.println': ['value'], 'StringBuilder.append': ['value'],
  },
  python: {
    range: ['stop', 'start, stop', 'start, stop, step'], enumerate: ['iterable', 'iterable, start'],
    map: ['function, iterable'], sum: ['iterable', 'iterable, start'], len: ['obj'],
    sorted: ['iterable', 'iterable, key=None, reverse=False'], pow: ['base, exp', 'base, exp, mod'],
    'dict.get': ['key', 'key, default'], 'list.append': ['value'], 'list.insert': ['index, value'],
    'heapq.heappush': ['heap, item'], 'heapq.heappop': ['heap'],
    'bisect.bisect_left': ['a, x', 'a, x, lo, hi'], 'bisect.bisect_right': ['a, x', 'a, x, lo, hi'],
  },
}

const declaration = /\b(?:def|void|int|long|float|double|auto|bool|boolean|String|string|char)\s+([a-zA-Z_]\w{0,79})\s*\(([^()\n]{0,180})\)/g

// Scan backwards only to the current call, skipping completed nested calls,
// array subscripts, and list / object literals. Quoted commas do not count.
export function callHint(id: Language, text: string, cursor: number) {
  const { source, hidden } = codeOnly(text, cursor, id === 'python')
  if (hidden) return null
  let depth = 0, activeParameter = 0, index = cursor - 1
  for (; index >= 0; index--) {
    const c = source[index]
    if (')]}'.includes(c)) depth++
    else if ('([{'.includes(c)) {
      if (depth > 0) depth--
      else if (c === '(') break
      else return null
    } else if (!depth && c === ',') activeParameter++
    else if (!depth && c === ';') return null
  }
  if (index < 0) return null
  const before = source.slice(0, index)
  const tail = before.slice(-300)
  const call = /(?:([\w.]{1,180})\s*(\.|->|::)\s*)?\b([a-zA-Z_]\w{0,79})\s*$/.exec(tail)
  if (!call || /\b(?:def|void|int|long|float|double|auto|bool|boolean|String|string|char)\s+$/.test(tail.slice(0, call.index))) return null
  const [, owner, sep, name] = call
  if (sep === '::' && (owner !== 'std' || id !== 'cpp')) return null
  const key = owner && sep !== '::' ? receiverType(id, before, owner) + '.' + name : name
  let args: string[] = []
  if (!owner) {
    for (const [, fn, params] of source.matchAll(declaration))
      if (fn === name) args.push(params.trim())
  }
  if (!args.length && Object.hasOwn(signatures[id], key)) args = signatures[id][key]
  const matches = []
  for (const params of new Set(args)) {
    if (!params || params === 'void') continue
    const label = name + '(' + params + ')'
    let from = name.length + 1, nesting = 0
    const parameters = []
    for (let pos = from; pos < label.length; pos++) {
      const c = label[pos]
      if ('[<{'.includes(c)) nesting++
      if (']>}'.includes(c) && nesting) nesting--
      if (nesting || (c !== ',' && c !== ')')) continue
      while (from < pos && /\s/.test(label[from])) from++
      parameters.push({ label: [from, pos] })
      from = pos + 1
    }
    if (parameters.length > activeParameter) matches.push({ label, parameters })
    if (matches.length >= 6) break
  }
  return matches.length ? { signatures: matches, activeSignature: 0, activeParameter } : null
}
