import { test, expect, open } from 'nsh/test'
import { permittedPaths } from './src/internal'
import { boardBounds, canQuitFromHome, menu, recoverBoard } from './src/navigation'
import { callHint, localHints } from './src/completion'
import { compare, outputDiff, outputPages } from './src/compare'
import { createContest, duration, type Request } from './src/model'
import { practice } from './src/practice'
import { updates } from './src/updates'

test('native menu keeps the contest clock, sharing state and exit available at the minimum window size', async () => {
  const app = await open('./Chrome.fixture.tsx', { width: 840, height: 590, colorScheme: 'dark', reducedMotion: true })
  await app.setViewport(840, 590)
  for (const id of ['cc-clock', 'leave', 'messages', 'share']) {
    const frame = app.layout('id:' + id)!
    expect(frame.hidden || frame.clipped || frame.x + frame.width > 840 || frame.y + frame.height > 590).toBe(false)
  }
  expect(app.texts()).toContain('00:00:59')
  expect(app.texts()).toContain('唤回榜单')
  expect(app.texts()).toContain('答疑与求助')
  expect(app.texts()).toContain('12')
  expect(app.accessibility('id:messages')?.label).toBe('答疑与求助，未读 12 条')
  await app.press('id:messages')
  expect(app.texts()).toContain('messages')
  await app.press('id:question')
  expect(app.texts()).toContain('question')
  await app.press('id:leave')
  expect(app.texts()).toContain('exit')
  expect(app.enabled('id:question')).toBe(false)
})

test('only an idle home window can quit without waiting for the embedded page', () => {
  const idle = { base: '', connecting: false, applying: false, locked: false, finishing: false }
  expect(canQuitFromHome(idle)).toBe(true)
  for (const flag of ['connecting', 'applying', 'locked', 'finishing']) {
    expect(canQuitFromHome({ ...idle, [flag]: true })).toBe(false)
  }
  expect(canQuitFromHome({ ...idle, base: 'https://oj.example.org/contest/demo' })).toBe(false)
  for (const stage of ['pending', 'confirm', 'waiting', 'running', 'ended']) {
    expect(canQuitFromHome({ ...idle, stage })).toBe(false)
  }
})

test('every CC launch asks the native verifier and never treats a failed check as current', async () => {
  const address = 'https://oj.example.org/d/qa/contest/' + 'a'.repeat(24)
  let attempts = 0
  const u = updates(async (op, arg) => {
    expect(op).toBe('version')
    expect(JSON.parse(arg).address).toBe(address)
    attempts++
    if (attempts === 1) return JSON.stringify({ error: 'offline' })
    return JSON.stringify({ current: true, channel: 'preview', latest: '0.9.0-rc.6', source: 'contest' })
  })
  u.setInstalledVersion('0.9.0-rc.6')
  const blocked = await u.run('startup', undefined, address)
  expect(!!blocked.error).toBe(true)
  const retry = await u.run('check', undefined, address)
  expect(retry.current).toBe(true)
  expect(retry.source).toBe('contest')
  await u.run('startup', undefined, address)
  expect(attempts).toBe(3)
})

test('a contest pin takes precedence over checks and pending installations', async () => {
  const address = 'https://oj.example.org/d/qa/contest/' + 'a'.repeat(24)
  let current = true
  const u = updates(async (op, arg) => {
    expect(op).toBe('version')
    expect(JSON.parse(arg).address).toBe(address)
    return JSON.stringify({ current, channel: 'preview', latest: '0.9.0-rc.6', source: 'opening' })
  })
  u.setInstalledVersion('0.9.0-rc.6')
  for (const op of ['startup', 'check', 'download', 'install']) {
    const result = await u.run(op, '0.9.0-rc.7', address)
    expect(result.current).toBe(true)
    expect(result.source).toBe('opening')
    expect(result.ready).toBe(false)
  }
  current = false
  for (const version of ['0.9.0-rc.5', '0.9.0-rc.7']) {
    u.setInstalledVersion(version)
    const result = await u.run('startup', undefined, address)
    expect(result.error?.includes('0.9.0-rc.6')).toBe(true)
    expect(result.ready).toBe(false)
  }
})

test('an offline contest freeze reports the original check and clock offset, and blocks installations', async () => {
  const address = 'https://oj.example.org/d/qa/contest/' + 'a'.repeat(24)
  const frozenAt = 1_800_000_000_000
  let current = true
  let clockError = false
  const u = updates(async (op) => {
    expect(op).toBe('version')
    if (clockError) return JSON.stringify({ error: '本机与比赛服务器时差超过 90 秒' })
    return JSON.stringify({
      current, source: 'opening', channel: 'preview', latest: '0.9.0-rc.6',
      checkedAt: frozenAt - 500, frozenAt, servedAt: frozenAt + 36_000_000, skewMs: 200,
    })
  })
  u.setInstalledVersion('0.9.0-rc.6')
  const proof = await u.run('check', undefined, address)
  expect(proof.current).toBe(true)
  if (!('opening' in proof)) throw Error('Missing opening proof')
  expect(proof.checkedAt).toBe(frozenAt - 500)
  expect(proof.skewMs).toBe(200)
  expect(proof.frozenAt).toBe(frozenAt)
  current = false
  const wrong = await u.run('install', '0.9.0-rc.7', address)
  expect(wrong.ready).toBe(false)
  expect(wrong.error?.includes('赛前冻结版本')).toBe(true)
  clockError = true
  const failed = await u.run('check', undefined, address)
  expect(failed.error?.includes('时差超过 90 秒')).toBe(true)
  expect('opening' in failed).toBe(false)
})

test('failed admission stays on confirmation and can be retried without reconnecting', async () => {
  let rejected = true
  const s = createContest(async (op) => {
    if (op === 'connect') return '{"base":"https://oj.example.org","expires":0}'
    if (op === 'status') return '{"stage":"confirm","revision":1}'
    if (op === 'enter' && rejected) return '{"error":"版本无法确认"}'
    return '{"stage":"running","problems":[]}'
  })
  await s.connect()
  await s.enter()
  expect(s.error()).toBe('版本无法确认')
  expect(s.stage()).toBe('confirm')
  rejected = false
  await s.enter()
  expect(s.stage()).toBe('running')
})

test('only a server-authorized fallback or a returning team can skip a required preview', async () => {
  const sharing = { webcam: true, ready: false, blocked: false }
  for (const state of [{ sharing }, { sharing: { ...sharing, blocked: true } }, { mediaUnavailable: true }]) {
    let admitted = false
    let returning = false
    const calls: string[] = []
    const s = createContest(async op => {
      calls.push(op)
      return JSON.stringify({ stage: op === 'enter' ? 'running' : 'confirm', ...state,
        allowEntryWithMissingMedia: returning ? undefined : admitted, returning })
    })
    s.exam.set({ stage: 'pending' })
    await s.refresh()
    expect(s.shareReady()).toBe(false)
    await s.enter()
    expect(calls.join(',')).toBe('status')
    returning = true
    await s.refresh()
    expect(s.shareReady()).toBe(true)
    returning = false
    admitted = true
    await s.refresh()
    expect(s.shareReady()).toBe(true)
    await s.enter()
    expect(s.stage()).toBe('running')
    expect(s.consentRequired()).toBe(false)
    expect(s.mediaNotice().includes('可继续答题')).toBe(true)
    expect(s.mediaNotice().includes('考点管理员')).toBe(true)
    expect(calls.includes('capture')).toBe(false)
  }
})

test('capture outages keep drafts and submissions available without automatic device activation', async () => {
  const calls: string[] = []
  const sharing = { webcam: true, ready: false, screenOn: false, policyId: 'current' }
  let state: Record<string, unknown> = { sharing }
  const s = createContest(async op => {
    calls.push(op)
    if (op === 'problem') return JSON.stringify({ label: 'A', content: 'A', languages: [{ key: 'cc' }] })
    if (op === 'submit') return '{"state":"received","rid":"23"}'
    return JSON.stringify({ stage: 'running', problems: ['A'], ...state })
  })
  s.exam.set({ stage: 'confirm', allowEntryWithMissingMedia: true })
  await s.enter()
  s.edit({ text: 'int draft;' })
  state = { mediaUnavailable: true, sharing: { ...sharing, ready: true, recording: true } }
  await s.refresh()
  expect(s.sharing()).toBe(undefined)
  expect(s.page()).toBe('work')
  expect(s.draft().text).toBe('int draft;')
  await s.send()
  expect(s.draft().sent).toBe('int draft;')
  state = { sharing }
  await s.refresh()
  expect(s.consentRequired()).toBe(false)
  expect(s.shareTitle()).toBe('检查共享')
  s.mediaNotice.set('')
  await s.refresh()
  expect(s.mediaNotice()).toBe('')
  state = { sharing: { ...sharing, ready: true, screenOn: true, webcamOn: true } }
  await s.refresh()
  expect(s.mediaNotice()).toBe('')
  state = { sharing }
  await s.refresh()
  expect(s.mediaNotice().includes('共享中断')).toBe(true)
  expect(s.draft().text).toBe('int draft;')
  expect(calls.includes('capture')).toBe(false)
})

test('mid-contest sharing requires consent for a new purpose, not for heartbeat or connection changes', async () => {
  let state: Record<string, unknown> = { stage: 'waiting' }
  const s = createContest(async (op) => {
    expect(op).toBe('status')
    return JSON.stringify(state)
  })
  s.exam.set({ stage: 'waiting' })
  const screen = { webcam: false, audio: false, broadcast: false, recording: false, ready: false }
  state = { stage: 'waiting', sharing: screen }
  await s.refresh()
  expect(s.consentRequired()).toBe(true)
  state = { stage: 'running', sharing: { ...screen, health: { backlog: 10 } } }
  await s.refresh()
  expect(s.consentRequired()).toBe(true)
  state.sharing = { ...screen, screenOn: true, ready: true }
  await s.refresh()
  expect(s.consentRequired()).toBe(false)
  state.sharing = screen
  await s.refresh()
  expect(s.consentRequired()).toBe(false)
  expect(s.mediaNotice().includes('共享中断')).toBe(true)
  for (const extra of [{ broadcast: true }, { webcam: true }, { recording: true, archive: true, relay: true }]) {
    state.sharing = { ...screen, ...extra }
    await s.refresh()
    expect(s.consentRequired()).toBe(true)
    state.sharing = { ...screen, screenOn: true, ready: true }
    await s.refresh()
    expect(s.consentRequired()).toBe(false)
  }
  state.sharing = { ...screen, policyId: 'new' }
  await s.refresh()
  expect(s.consentRequired()).toBe(true)
  state = { stage: 'ended' }
  await s.refresh()
  expect(s.consentRequired()).toBe(false)
})

test('uncertain delivery keeps the exact pasted text and nonce, and can be verified', async () => {
  const sent: string[] = []
  const s = createContest(async (action, arg) => {
    if (action === 'enter') return '{"stage":"running","problems":["A","B"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({
        label: JSON.parse(arg).problem,
        title: 'sum',
        content: 'a+b',
        languages: [{ key: 'cc', ext: 'cpp', display: 'C++' }],
      })
    if (action === 'submit') {
      sent.push(arg)
      return '{"error":"断线"}'
    }
    if (action === 'receipt') return '{"state":"received","rid":"382"}'
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'version 1' })
  await s.send()
  s.edit({ text: 'version 2' })
  await s.pick('B')
  await s.send(true)
  expect(sent.length).toBe(2)
  expect(sent[0]).toBe(sent[1])
  expect(JSON.parse(sent[0]).origin).toBe('internal')
  expect('filename' in JSON.parse(sent[0])).toBe(false)
  await s.verify()
  expect(s.pending()).toBe(null)
  await s.pick('A')
  expect(s.draft().text).toBe('version 2')
  expect(s.draft().sent).toBe('version 1')
  expect(s.dirty()).toBe(true)
  await s.leave()
  expect(s.unsubmitted().length).toBe(0)
  expect(s.last()).toBe('')
  expect(duration(-100)).toBe('00:00:00')
})

test('handover forgets both code and remote material on the replaced workstation', async () => {
  const s = createContest(async (action, arg) => {
    if (action === 'enter') return '{"stage":"running","problems":["A","B"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({
        label: JSON.parse(arg).problem,
        title: 'sum',
        content: 'sensitive',
        languages: [{ key: 'cc', ext: 'cpp', display: 'C++' }],
      })
    if (action === 'history') return '{"records":[{"rid":"2","problem":"A"}],"more":false}'
    if (action === 'status') return '{"status":403,"error":"换机"}'
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'local draft' })
  await s.pick('B')
  s.page.set('history')
  s.askExit()
  await s.tick()
  expect(s.revoked()).toBe(true)
  await s.pick('A')
  expect(s.draft().text).toBe('')
  expect(s.question()).toBe(null)
  await s.send()
  expect(s.pending()).toBe(null)
})

test('a late response cannot re-open the previous team after logout', async () => {
  let release!: (value: string) => void
  const response = new Promise<string>((resolve) => {
    release = resolve
  })
  const s = createContest(async (action) => (action === 'status' ? response : '{}'))
  s.exam.set({ stage: 'pending' })
  const poll = s.tick()
  await s.leave()
  release('{"stage":"confirm","team":"previous team"}')
  await poll
  expect(s.stage()).toBe('home')
  expect(s.exam().team).toBe(undefined)
  expect(s.error()).toBe('')
})

test('the print preview is separate from the online editor and never sends automatically', async () => {
  const jobs: string[] = []
  const s = createContest(async (action, arg) => {
    if (action === 'enter') return '{"stage":"running","problems":["A"],"can":{"desk":true,"print":true}}'
    if (action === 'problem') return '{"label":"A","content":"sum","languages":[{"key":"cc"}]}'
    if (action === 'printStatus') return '{"tasks":[]}'
    if (action === 'messages') return '{"items":[],"unread":0}'
    if (action === 'print' || action === 'submit' || action === 'ask') jobs.push(action + ':' + arg)
    return action === 'print' ? '{"queued":true}' : '{}'
  }, () => 'test-job')
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'answer' })
  await s.service('print')
  s.previewPrint('a separate file', 'check.cpp')
  expect(s.draft().text).toBe('answer')
  s.previewPrint('wrong file', 'old.cpp')
  expect(s.printUndo()).toBe('撤销替换')
  s.undoPrintEdit()
  expect(s.printName()).toBe('check.cpp')
  expect(s.printCode()).toBe('a separate file')
  expect(s.printUndo()).toBe('')
  s.previewPrint('', '', 'clear')
  expect(s.printUndo()).toBe('撤销清空')
  s.undoPrintEdit()
  expect(s.printName()).toBe('check.cpp')
  s.previewPrint('wrong file', 'old.cpp')
  s.previewPrint('a separate file', 'check.cpp', 'input')
  s.undoPrintEdit()
  expect(s.printUndo()).toBe('')
  expect(jobs.length).toBe(0)
  await s.print()
  expect(jobs[0]).toBe('print:{"code":"a separate file","filename":"check.cpp","nonce":"test-job"}')
  expect(s.printCode()).toBe('')
  s.previewPrint('unsent')
  s.previewPrint('', '', 'clear')
  expect(s.printUndo()).toBe('撤销清空')
  await s.service('messages')
  s.askText.set('keyboard')
  s.topic.set('technical')
  await s.ask()
  expect(jobs[1]).toBe('ask:{"content":"keyboard","problem":"technical"}')
  expect(jobs.length).toBe(2)
  await s.leave()
  expect(s.printCode()).toBe('')
  expect(s.printUndo()).toBe('')
  expect(s.draft().text).toBe('')
})

test('a paused site keeps pending print receipts readable without resending the document', async () => {
  const calls: string[] = []
  const s = createContest(async (action, body) => {
    if (action === 'enter') return '{"stage":"running","can":{"print":true}}'
    if (action === 'status') return '{"stage":"running","can":{"print":false,"printStatus":true}}'
    if (action === 'print') {
      calls.push(action)
      throw Error('timeout')
    }
    if (action === 'printStatus' && JSON.parse(body).nonce) {
      calls.push(body)
      return '{"queued":true,"taskId":"print-2"}'
    }
    return '{"tasks":[]}'
  }, () => 'job-2')
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  await s.service('print')
  s.previewPrint('print this once')
  await s.print()
  await s.tick()
  expect(s.pendingPrint()).toBe('job-2')
  expect(menu(s.exam()).find(item => item[0] === 'print')?.[1]).toBe('打印回执')
  await s.print()
  expect(s.pendingPrint()).toBe('')
  s.previewPrint('blocked')
  expect(s.printCode()).toBe('')
  await s.print()
  expect(calls.join('|')).toBe('print|{"nonce":"job-2"}')
})

test('lost print reply keeps the preview, retries only by receipt number and forgets it on exit', async () => {
  const requests: string[] = []
  const s = createContest(async (action, body) => {
    if (action === 'enter') return '{"stage":"running","problems":["A"],"can":{"print":true}}'
    if (action === 'print' || (action === 'printStatus' && JSON.parse(body).nonce)) {
      requests.push(action + ':' + body)
      if (action === 'print') throw Error('timeout')
      return '{"queued":true,"taskId":"print-1","taskStatus":"failed"}'
    }
    return '{"tasks":[]}'
  }, () => 'job-1')
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  await s.service('print')
  s.previewPrint('earlier', 'old.java')
  s.previewPrint('a1', 'A.java')
  await s.print()
  expect(s.printUndo()).toBe('')
  s.undoPrintEdit()
  expect(s.printCode()).toBe('a1')
  expect(s.pendingPrint()).toBe('job-1')
  await s.print()
  expect(requests.length).toBe(2)
  expect(requests[1]).toBe('printStatus:{"nonce":"job-1"}')
  expect(s.pendingPrint()).toBe('')
  expect(s.printCode()).toBe('')
  expect(s.notice().includes('print-1 · 打印失败，请联系打印员核对')).toBe(true)
  s.previewPrint('a2', 'A.java')
  await s.print()
  await s.leave()
  expect(s.pendingPrint()).toBe('')
})

test('local completion limits member lists to this receiver and ignores strings and comments', () => {
  const suggest = (id: 'cpp' | 'python' | 'java', before: string, prefix = '') =>
    localHints(id, before + prefix, before.length, prefix)
  const vec = suggest('cpp', 'int pushWrong; std::vector<std::pair<int, int>> values;\nvalues.', 'pu')
  expect(vec?.hints.has('push_back')).toBe(true)
  expect(vec?.hints.has('pushWrong')).toBe(false)
  expect(suggest('cpp', 'std::stack<int> s;\ns.', 'pu')?.hints.has('push_back')).toBe(false)
  expect(suggest('cpp', 'std::', 'vec')?.namespace).toBe(true)
  expect(suggest('cpp', 'std::string url="https://hydro"; url.', 'sub')?.hints.has('substr')).toBe(true)
  expect(suggest('cpp', '/*\nint ignored;\n', 'ign')).toBe(null)
  expect(suggest('cpp', '// hello\nint answer;\n', 'he')?.hints.has('hello')).toBe(false)
  expect(suggest('python', 'scores = []\nscores.', 'app')?.hints.get('append')).toBe('list')
  expect(suggest('python', 'counts = {}\ncounts.', 'get')?.hints.get('get')).toBe('dict')
  expect(suggest('python', 'def count_paths(n):\n    return 0\n', 'cou')?.hints.get('count_paths')).toBe('count_paths(n)')
  expect(suggest('python', 'message = """first\nsecond', 'sec')).toBe(null)
  expect(suggest('python', 'value = 3 # ', 'va')).toBe(null)
  expect(suggest('java', 'HashMap<String, Integer> links = new HashMap<>();\nlinks.', 'get')?.hints.has('getOrDefault')).toBe(true)
  expect(suggest('java', 'System.out.', 'pri')?.hints.has('println')).toBe(true)
  expect(suggest('java', 'int guess(){ return 2; }\nString s = "', 'gu')).toBe(null)
  expect(suggest('java', 'obj.getName(); obj.', 'get')?.hints.has('getName')).toBe(true)
  expect(suggest('java', 'int globalIndex; System.out.', 'glob')?.hints.size).toBe(0)
})

test('completion bounds work to nearby names, keeps signatures and never shares names between buffers', () => {
  const before = Array.from({ length: 400 }, (_, i) => 'int result' + i + ';').join('\n') +
    '\nint resultFoo(int n); int result399; // # resultSecret\n' + 'result'.repeat(16) + ' 7result7\n'
  for (const id of ['cpp', 'java', 'python'] as const) {
    const names = localHints(id, before + 're resultAfter', before.length, 're')?.hints
    expect(names?.size).toBe(128)
    expect(Array.from(names?.keys() || []).slice(0, 3).join()).toBe('result399,resultFoo,result398')
    expect(names?.get('resultFoo')).toBe('resultFoo(int n)')
    expect(names?.has('result0')).toBe(false)
    expect(localHints(id, 're resultAfter', 0, 're')?.hints.size).toBe(1)
    expect(localHints(id, 're', 0, 're')?.hints.size).toBe(0)
  }
})

test('parameter hints follow the active call and ignore commas in comments, literals and nested arguments', () => {
  const active = (id: 'cpp' | 'python' | 'java', text: string) => {
    const value = callHint(id, text, text.length)
    if (!value) return ''
    const fn = value.signatures[value.activeSignature]
    const [from, to] = fn.parameters[value.activeParameter].label
    return fn.label.slice(from, to)
  }
  expect(active('cpp', 'std::lower_bound(v.begin(), v.end(), ')).toBe('value')
  expect(active('cpp', 'int join(int a, int b) { return a+b; }\njoin(max(1,2), ')).toBe('int b')
  expect(active('cpp', 'void scan(pair<int, int> bounds, int end);\nscan({0, 4}, ')).toBe('int end')
  expect(active('cpp', 'std::vector<int> v; v.push_back(')).toBe('value')
  expect(active('cpp', 'int join(')).toBe('')
  expect(active('cpp', 'other::lower_bound(')).toBe('')
  expect(active('cpp', 'sum(1, /* max(')).toBe('')
  expect(active('java', 'Arrays.fill(a, 0, ')).toBe('toIndex')
  expect(active('java', 'HashMap<String, Integer> c = new HashMap<>(); c.getOrDefault(",", ')).toBe('defaultValue')
  expect(active('java', 'Math.max(1, 2)')).toBe('')
  expect(active('java', 'System.out.println("Math.max(')).toBe('')
  expect(active('python', 'range(1, len(["1,2", 2]), ')).toBe('step')
  expect(active('python', 'def best(paths, limit):\n    pass\nbest(data[1,2], ')).toBe('limit')
  expect(active('python', 'range(1, 2, 3, ')).toBe('')
  expect(active('python', '# range(')).toBe('')
  expect(active('python', 'len = 10\nval.other(')).toBe('')
})

test('custom output comparison skips omitted expectations and reports the first difference', () => {
  expect(compare('4  \r\n5\t\n', '4\n5')).toBe('输出一致')
  expect(compare('1\n2', '1\n2\n3')).toBe('首处不同在第 3 行，第 1 列')
  expect(compare('0\n', '')).toBe('首处不同在第 1 行，第 1 列')
  expect(compare('12\n183', '12\n184')).toBe('首处不同在第 2 行，第 3 列')
  expect(compare('anything')).toBe('运行完成')
  const diff = outputDiff('2\n3 \n6', '2\n3\n5')
  expect(diff.first).toBe(2)
  expect(diff.rows[1].note).toBe('末尾多了一个空格')
  expect(diff.rows[2].column).toBe(1)
  expect(outputDiff('2\n3 \n6', '2\n3\n5', true).first).toBe(3)
  expect(outputDiff('😃2','😃3').rows[0].column).toBe(2)
  expect(outputDiff('1\r\n','1').count).toBe(0)
  expect(outputDiff('1\n\n','1').rows[1].note).toBe('多出这一行')
  expect(outputDiff('1','1\n2').rows[1].note).toBe('缺少这一行')
  expect(outputDiff('\n'.repeat(20000), '1').rows.length).toBe(60)
  expect(outputDiff('', '\n').rows[0].note).toBe('缺少这一行')
  expect(outputDiff('👋 1','👋 2').rows[0].offset).toBe(3)
  expect(outputDiff('一二三','一二四').rows[0].column).toBe(3)
  const right = 'a '.repeat(50000) + 'b'
  const long = outputDiff(right, right.slice(0, -1))
  expect(long.rows[0].column).toBe(100001)
  const page = outputDiff('a\n0\nb\n1\nc', 'A\n0\nB\n1\nC', false, 3, 1)
  expect(page.rows.length).toBe(1)
  expect(page.previous).toBe(1)
  expect(page.next).toBe(5)
})

test('page navigation preserves nearby and distant differences without leaking previous output', () => {
  const expected = Array.from({ length: 1600 }, (_, i) => i + '😀2')
  const actual = expected.slice()
  const errors = [1, 128, 129, 512, 1537]
  for (const line of errors) actual[line - 1] = actual[line - 1].slice(0, -1) + '3'
  const pages = outputPages(actual.join('\r\n'), expected.join('\n'))
  for (const from of [512, 1, 120, 128, 129, 130, 1599, 1537, 659, 15, 256, 2048, 128]) {
    const p = pages(from)
    expect(p.first).toBe(1)
    expect(p.total).toBe(1600)
    expect(p.count).toBe(errors.length)
    expect(p.next).toBe(errors.find(n => n > from) || 0)
    expect(p.previous).toBe(errors.filter(n => n < from).at(-1) || 0)
    expect(p.rows.length).toBe(Math.max(0, Math.min(60, 1601 - from)))
    for (const r of p.rows) {
      expect(r.actual).toBe(actual[r.line - 1])
      expect(r.expected).toBe(expected[r.line - 1])
      expect(r.column).toBe(errors.includes(r.line) ? String(r.line - 1).length + 2 : 0)
    }
  }
  const noStandard = outputPages('\n'.repeat(20000))
  expect(noStandard(129).total).toBe(20000)
  expect(noStandard(20000).rows[0].actual).toBe('')
  expect(noStandard(71).next).toBe(0)
  const empty = outputPages('', '')
  expect(empty().rows.length).toBe(0)
  expect(empty(2).count).toBe(0)
  const trimmed = outputPages('a \n'.repeat(256), 'a\n'.repeat(256), true)
  expect(trimmed().count).toBe(0)
  expect(trimmed(257).previous).toBe(0)
  expect(trimmed(129).rows[0].note).toBe('忽略行尾空白后相同')
})

test('Hydro pretest sends just the typed case, including empty stdin, even with Hydro samples', async () => {
  const calls: string[] = []
  const s = createContest(async (action, arg) => {
    if (action === 'enter') return '{"stage":"running","problems":["A"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({
        label: 'A', title: 'sum', content: '```input1\n2 3\n```\n```output1\n5\n```',
        languages: [{ key: 'cc', ext: 'cpp', display: 'C++' }],
      })
    if (action === 'pretest') {
      const data = JSON.parse(arg)
      calls.push(JSON.stringify([data.input]))
      expect(data.lang).toBe('cc')
      expect(data.problem).toBe('A')
      expect(data.origin).toBe('internal')
      return JSON.stringify({ rid: 'b'.repeat(24) })
    }
    if (action === 'pretestResult') {
      expect(JSON.parse(arg).rid).toBe('b'.repeat(24))
      return JSON.stringify({ pending: false, code: 'AC', out: '42\n', ms: 7 })
    }
    if (action === 'submit' || action === 'run') calls.push(action)
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'int main(){}' })
  await s.execute('17 25')
  expect(s.lab.output()[0].out).toBe('42\n')
  s.edit({ sent: 'int main(){}' })
  expect(s.lab.outdated()).toBe(false)
  s.edit({ text: 'int main(){return 0;}' })
  expect(s.lab.outdated()).toBe(true)
  await s.execute('')
  expect(s.lab.outdated()).toBe(false)
  expect(calls.join(' ')).toBe('["17 25"] [""]')
})

test('abandoning a pretest never allows an old reply to replace a newer result', async () => {
  let resolveFirst!: (data: string) => void
  const first = new Promise<string>(resolve => { resolveFirst = resolve })
  let starts = 0
  const lab = practice(async (action, data) => {
    if (action === 'pretest') {
      starts++
      return JSON.stringify({ rid: (starts === 1 ? 'a' : 'b').repeat(24) })
    }
    if (action !== 'pretestResult') throw Error('unexpected ' + action)
    if (JSON.parse(data).rid === 'a'.repeat(24)) return first
    return JSON.stringify({ pending: false, code: 'AC', out: 'second\n', ms: 4 })
  })
  const older = lab.start('A', 'first', 'cc', '1', () => {})
  await Promise.resolve()
  await Promise.resolve()
  lab.stop()
  expect(lab.running()).toBe(false)
  await lab.start('B', 'second', 'py', '2', () => {})
  resolveFirst(JSON.stringify({ pending: false, code: 'AC', out: 'late\n' }))
  await older
  expect(lab.output()[0].out).toBe('second\n')
  expect(starts).toBe(2)
  lab.clear()
  expect(lab.output().length).toBe(0)
})

test('an unavailable Hydro pretest never falls back to running or submitting the code', async () => {
  const calls: string[] = []
  const lab = practice(async action => {
    calls.push(action)
    return JSON.stringify({ error: '评测服务不可用' })
  })
  await lab.start('A', 'int main(){}', 'cc', '', () => {})
  expect(calls.join(' ')).toBe('pretest')
  expect(lab.message()).toBe('评测服务不可用')
  expect(lab.running()).toBe(false)
  expect(lab.output().length).toBe(0)
})

test('downloads submit only a record id and respect history visibility and revocation', async () => {
  const rid = 'a'.repeat(24)
  const calls: string[] = []
  const s = createContest(async (action, arg) => {
    calls.push(action + arg)
    return calls.length === 1 ? '{"status":403,"error":"记录不可见"}' : '{"path":"A.cpp"}'
  })
  s.exam.set({ stage: 'running' })
  await s.downloadRecord(rid)
  s.page.set('history')
  await s.downloadRecord('../invalid')
  expect(calls.length).toBe(0)
  await s.downloadRecord(rid)
  expect(s.error()).toBe('记录不可见')
  expect(s.notice()).toBe('')
  s.exam.set({ stage: 'ended' })
  await s.downloadRecord(rid)
  expect(s.notice()).toBe('代码已下载到 A.cpp')
  s.revoked.set(true)
  await s.downloadRecord(rid)
  expect(calls.length).toBe(2)
  expect(calls[0]).toBe('downloadRecord' + JSON.stringify({ rid }))
})

test('only Hydro submissions survive leaving, with direct submission and no disk operations', async () => {
  const operations: string[] = []
  const request: Request = async (action, arg) => {
    operations.push(action)
    if (action === 'enter') return '{"stage":"running","problems":["A","B"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({
        label: JSON.parse(arg).problem,
        title: 'sum',
        content: 'text',
        languages: [{ key: 'cc', ext: 'cpp', display: 'C++' }],
      })
    if (action === 'submit') return '{"state":"received","rid":"777"}'
    if (action === 'history')
      return '{"records":[{"rid":"777","problem":"A","lang":"cc","time":10}],"more":false}'
    return '{}'
  }
  const s = createContest(request)
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'sent' })
  await s.send()
  s.edit({ text: 'unsent' })
  await s.pick('B')
  await s.pick('A')
  expect(s.draft().text).toBe('unsent')
  await s.leave()
  expect(s.draft().text).toBe('')
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  expect(s.draft().text).toBe('')
  s.page.set('history')
  expect(s.draft().text).toBe('')
  await s.leave()
  expect(operations.filter((a) => ['load', 'store', 'save', 'folder'].includes(a)).length).toBe(0)
  expect(operations.filter((a) => a === 'submit').length).toBe(1)
})

test('PDF-only statements open on entry, remember a page, and disappear at handover', async () => {
  const s = createContest(async (action, arg) => {
    if (action === 'enter') return '{"stage":"running","problems":["A","B"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({
        label: JSON.parse(arg).problem,
        title: 'statement',
        content: '',
        books: ['book.pdf'],
        languages: [{ key: 'cc' }],
      })
    if (action === 'file' || action === 'pdfPage')
      return JSON.stringify({
        id: 'fingerprint',
        total: 2,
        index: JSON.parse(arg).index,
        image: 'preview',
        ratio: 1.4,
      })
    if (action === 'status') return '{"status":403,"error":"已换机"}'
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  expect(s.book()?.index).toBe(0)
  s.rememberPage(1)
  s.rememberPage(2)
  expect(s.bookPosition()).toBe(1)
  expect(s.book()?.index).toBe(0)
  await s.pick('B')
  expect(s.book()?.index).toBe(0)
  await s.pick('A')
  expect(s.book()?.index).toBe(1)
  await s.openBook('book.pdf', 0)
  expect(s.bookPosition()).toBe(0)
  await s.tick()
  expect(s.book()).toBe(null)
  expect(s.bookList().length).toBe(0)
  expect(s.error()).toBe('已换机')
})

test('a late problem reply cannot revive a contest that has been closed', async () => {
  let release!: (value: string) => void
  let started!: () => void
  const loaded = new Promise<string>((resolve) => {
    release = resolve
  })
  const ready = new Promise<void>((resolve) => {
    started = resolve
  })
  const s = createContest(async (action, arg) => {
    if (action === 'status') return '{"stage":"running","problems":["A"],"editor":"internal"}'
    if (action === 'problem' && JSON.parse(arg).problem === 'A') {
      started()
      return loaded
    }
    if (action === 'problem')
      return '{"label":"A","title":"A","content":"old question","languages":[{"key":"cc"}]}'
    return '{}'
  })
  s.exam.set({ stage: 'waiting' })
  const poll = s.tick()
  await ready
  await s.leave()
  release('{"label":"A","title":"A","content":"old question","languages":[{"key":"cc"}]}')
  await poll
  expect(s.stage()).toBe('home')
  expect(s.question()).toBe(null)
  expect(s.draft().text).toBe('')
})

test('background results honor hidden verdicts, keep newest per problem and never steal the editor', async () => {
  const s = createContest(async (action, arg) => {
    if (action === 'enter' || action === 'status')
      return '{"stage":"running","problems":["A","B"],"editor":"internal"}'
    if (action === 'problem')
      return JSON.stringify({ label: JSON.parse(arg).problem, content: 'text', languages: [{ key: 'c' }] })
    if (action === 'history')
      return JSON.stringify({
        records: [
          { problem: 'B', text: '暂不公布', code: 'HIDDEN' },
          { problem: 'A', text: '通过' },
          { problem: 'A', text: '答案错误' },
        ],
      })
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'answer' })
  await s.tick()
  expect(s.verdicts().A).toBe('通过')
  expect(s.verdicts().B).toBe('待公布')
  expect(s.page()).toBe('work')
  await s.moveProblem(-1)
  expect(s.label()).toBe('A')
  await s.moveProblem(1)
  expect(s.label()).toBe('B')
  await s.moveProblem(-1)
  expect(s.draft().text).toBe('answer')
  await s.leave()
})

test('only switch between enabled operations in this contest stage', () => {
  const visible = (stage: string, can = { board: true, desk: true, print: true }) =>
    menu({ stage, can })
      .map(([action]) => action)
      .join(' ')
  expect(visible('confirm')).toBe('')
  expect(visible('waiting')).toBe('detail messages')
  expect(visible('running')).toBe('detail problems question board history messages print')
  expect(visible('running', { board: false, desk: false, print: false })).toBe(
    'detail problems question history',
  )
  expect(visible('ended')).toBe('summary board history')
  expect(menu({ stage: 'running', sharing: { ready: false } }).at(-1)?.[0]).toBe('share')
})

test('only the selected contest and its login are reachable from internal panels', () => {
  const path = '/d/school/contest/0123456789abcdef01234567'
  const base = 'https://oj.example.org' + path
  expect(permittedPaths(base, 'board').join(' ')).toBe(path + '/cc-board')
  expect(permittedPaths(base, 'capture').join(' ')).toBe(path + '/cc-camera')
  expect(permittedPaths(base, 'approval').join(' ')).toBe(path + '/cc /d/school/login /login')
})

test('a second direct submit cannot overtake the receipt or replace a later edit', async () => {
  let release!: (s: string) => void
  let requests = 0
  const s = createContest(async (action) => {
    if (action === 'enter') return '{"stage":"running","problems":["A"]}'
    if (action === 'problem') return '{"label":"A","content":"sum","languages":[{"key":"cc"}]}'
    if (action === 'submit') {
      requests++
      return new Promise<string>((resolve) => {
        release = resolve
      })
    }
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'first' })
  const sent = s.send()
  s.edit({ text: 'revised' })
  await s.send()
  expect(requests).toBe(1)
  release('{"state":"received","rid":"600000000000000000000001"}')
  expect(await sent).toBe('600000000000000000000001')
  expect(s.draft().sent).toBe('first')
  expect(s.draft().text).toBe('revised')
  expect(s.dirty()).toBe(true)
  await s.leave()
})

test('a pending code copy is discarded on exit and reconnect never retries it', async () => {
  let sent = 0
  const s = createContest(async (action) => {
    if (action === 'enter') return '{"stage":"running","problems":["A"],"editor":"internal"}'
    if (action === 'problem') return '{"label":"A","content":"sum","languages":[{"key":"cc"}]}'
    if (action === 'submit') {
      sent++
      return '{"error":"connection lost"}'
    }
    if (action === 'history') return '{"records":[],"more":false}'
    return '{}'
  })
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.edit({ text: 'unsure' })
  await s.send()
  expect(s.pending()?.code).toBe('unsure')
  await s.leave()
  expect(s.pending()).toBe(null)
  expect(s.draft().text).toBe('')
  s.exam.set({ stage: 'confirm' })
  await s.enter()
  s.page.set('history')
  await s.send(true)
  expect(sent).toBe(1)
  await s.leave()
})

test('deadline keeps unresolved receipts, never offers a late retry or invents a rejection', async () => {
  let count = 0,
    result = 'unknown'
  const s = createContest(async (action) => {
    if (action === 'submit') {
      count++
      return '{"error":"offline"}'
    }
    if (action === 'status') return '{"stage":"ended","summary":{"count":2}}'
    if (action === 'receipt') return JSON.stringify({ state: result })
    return '{}'
  })
  s.exam.set({ stage: 'running', problems: ['A'] })
  s.question.set({
    label: 'A',
    title: 'T',
    content: 'x',
    languages: [{ key: 'cc', ext: 'cpp', display: 'C++' }],
  })
  s.edit({ text: 'int main() {}', lang: 'cc' })
  await s.send()
  await s.tick()
  expect(s.page()).toBe('summary')
  expect(s.notice().includes('可重试')).toBe(false)
  expect(!!s.pending()).toBe(true)
  await s.send(true)
  expect(count).toBe(1)
  result = 'rejected'
  await s.verify()
  expect(s.pending()).toBe(null)
  expect(s.confirmation().includes('未交成功')).toBe(true)
  await s.leave()
  expect(s.confirmation()).toBe('')
})

test('a clock echo applies to the time already shown, not an incoming extension', async () => {
  const echoes: number[] = []
  const start = Date.now() - 60000
  const s = createContest(async (op, raw) => {
    if (op === 'status') {
      const body = JSON.parse(raw)
      expect(body.knownBegin).toBe(start)
      echoes.push(body.knownEnd)
      return JSON.stringify({ stage: 'running', begin: start, end: start + 240000, now: Date.now() })
    }
    return '{}'
  })
  s.exam.set({ stage: 'running', begin: start, end: start + 120000 })
  await s.tick()
  expect(s.exam().end).toBe(start + 240000)
  await s.tick()
  expect(echoes.join(',')).toBe([start + 120000, start + 240000].join(','))
})

test('offline at zero stops new attempts, preserves the draft and checks for an extension', async () => {
  let sent = 0
  const s = createContest(async (op) => {
    if (op === 'submit') sent++
    if (op === 'status') throw Error('offline')
    return '{}'
  })
  s.exam.set({ stage: 'running', end: Date.now() - 10 })
  s.question.set({
    label: 'A',
    title: 'T',
    content: 'x',
    languages: [{ key: 'cc', display: 'C++', ext: 'cpp' }],
  })
  s.edit({ text: 'int main(){}', lang: 'cc' })
  await s.send()
  expect(sent).toBe(0)
  expect(s.atDeadline()).toBe(true)
  expect(s.draft().text).toBe('int main(){}')
  s.exam.set({ stage: 'running', end: Date.now() + 50000 })
  expect(s.atDeadline()).toBe(false)
})

test('detached scoreboard stays on the visible part of its monitor', () => {
  const screen = { origin: { x: -1601, y: 25 }, size: { width: 1601, height: 875 } }
  expect(boardBounds(screen, false).origin.x).toBe(-1601)
  const right = boardBounds(screen, true)
  expect(right.origin.x + right.size.width).toBe(0)
  expect(right.origin.y).toBe(25)
  expect(right.size.height).toBe(875)
  const main = { id: 'main', primary: true, visibleBounds: { origin: { x: 0, y: 28 }, size: { width: 1200, height: 752 } } }
  const secondary = { id: 'other', visibleBounds: screen }
  expect(recoverBoard(right, [main, secondary])).toBe(null)
  expect(recoverBoard(right, [main])?.origin.x).toBe(600)
  expect(recoverBoard(right, [])).toBe(null)
  const outside = { ...right, origin: { x: 700, y: -1600 } }
  expect(recoverBoard(outside, [main, secondary], 'other')?.origin.x).toBe(right.origin.x)
  expect(recoverBoard({ ...right, origin: { x: -100, y: 120 } }, [main])).toBe(null)
})
