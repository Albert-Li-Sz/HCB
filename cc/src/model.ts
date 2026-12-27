import { batch, computed, signal } from 'nsh'
import { sharingScope } from './navigation'

export type Request = (action: string, arg: string) => Promise<string>
import { practice } from './practice'
type Message = {
  id: string
  time: number
  text: string
  replies: string[]
  announcement: boolean
  important?: boolean
  corrected?: boolean
  topic: string
  claimed: boolean
  unread: boolean
}
const taskLabels: Record<string, string> = {
  pending: '等待打印',
  processing: '正在打印',
  printing: '正在打印',
  done: '已打印',
  printed: '已打印',
  failed: '打印失败',
  canceled: '已取消',
}
export const printLabel = (state: string) => taskLabels[state] || '状态待核对'
type Task = { id: string; title: string; status: string; time: number }
type Stage = 'home' | 'pending' | 'confirm' | 'waiting' | 'running' | 'ended'
type Sharing = {
  policyId?: string
  webcam: boolean
  rear?: boolean
  rearState?: string
  audio: boolean
  audioOn?: boolean
  archive?: boolean
  clips?: boolean
  health?: {
    ack?: { ms: number; kbps: number }
    recording?: boolean
    recordIssue?: boolean
    backlog?: number
  }
  recording: boolean
  broadcast: boolean
  relay: boolean
  blocked: boolean
  screenOn: boolean
  webcamOn: boolean
  ready: boolean
}
type Book = { image: string; id: string; index: number; total: number; ratio: number }
type Exam = {
  warmup?: number
  helpEnabled?: boolean
  help?: number
  retention?: string
  trial?: string
  testPrintEnabled?: boolean
  testPrint?: number
  review?: { at: number; text: string; done: boolean }
  summary?: {
    withheld?: boolean
    count?: number
    time?: number
    rid?: string
    problem?: string
    verdict?: string
  }
  mediaIssue?: string
  mediaUnavailable?: boolean
  allowEntryWithMissingMedia?: boolean
  sharing?: Sharing
  returning?: boolean
  stage: Stage
  can?: { board: boolean; desk: boolean; print: boolean; printStatus?: boolean }
  unread?: number
  notifications?: { id: string; announcement: boolean; corrected: boolean; topic: string; text: string }[]
  title?: string
  team?: string
  account?: string
  editor?: 'internal'
  problems?: string[]
  seat?: string
  takeover?: boolean
  revision?: number
  begin?: number
  end?: number
  now?: number
}
function mediaWarning(e: Exam) {
  if (e.stage !== 'running' && e.stage !== 'waiting') return ''
  const p = e.sharing
  // An explicitly empty issue is the server's grace period while an
  // approved preview connects. Older replies may omit this field entirely.
  const missing = p && !p.ready && e.mediaIssue !== '' ? [
    !p.screenOn && '屏幕',
    p.webcam && !p.webcamOn && '摄像头',
    p.audio && !p.audioOn && '麦克风',
  ].filter(Boolean).join('、') : ''
  const issue = e.mediaUnavailable ? '共享服务暂不可用' : p?.blocked ? '中转不可用' :
    e.mediaIssue || (missing && missing + '共享中断') ||
    (p?.rear && p.rearState !== 'online' && '后置机位未连接')
  if (!issue) return ''
  const advice = e.mediaUnavailable || p?.blocked ? '服务恢复后请重新确认共享' :
    p?.rear && p.rearState !== 'online' && !missing ? '请检查后置机位' : '请打开「检查共享」恢复连接'
  return issue + '。' + (e.stage === 'running' ? '可继续答题和交题，系统会提醒考点管理员。' : '') + advice + '。'
}
type Language = { key: string; display: string; ext: string; pretest?: boolean }
type Problem = {
  label: string
  title: string
  content: string
  languages: Language[]
  books?: string[]
  pictures?: { name: string; src: string }[]
  html?: boolean
  translations?: string[]
  language?: string
  files?: { name: string; size: number }[]
}
type Draft = {
  text: string
  lang: string
  sent?: string
}
type RecordRow = {
  rid: string
  problem: string
  lang: string
  language?: string
  time: number
  text: string
  pending: boolean
  code?: string
}
type Receipt = {
  receivedAt?: number
  state: 'received' | 'pending' | 'unknown' | 'rejected'
  rid?: string
  reason?: string
}
type Send = {
  nonce: string
  problem: string
  lang: string
  code: string
  origin: 'internal'
}
type Page =
  | 'summary'
  | 'work'
  | 'history'
  | 'exit'
  | 'practice'
  | 'messages'
  | 'print'
  | 'tools'
  | 'share'
const empty = (): Draft => ({ text: '', lang: '' })
const errorText = (error: unknown) => (error instanceof Error ? error.message : '连接失败，请重试')
export function duration(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
export function time(ms: number) {
  const d = new Date(ms)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':')
}
export function syntax(ext?: string) {
  const aliases: Record<string, string> = {
    py: 'python',
    py3: 'python',
    cc: 'cpp',
    cxx: 'cpp',
    rs: 'rust',
    js: 'javascript',
    kt: 'kotlin',
    cs: 'csharp',
  }
  return ext && Object.hasOwn(aliases, ext) ? aliases[ext] : ext || 'text'
}
export function createContest(request: Request, nonce = () => crypto.randomUUID().replaceAll('-', '')) {
  const address = signal(''),
    base = signal(''),
    auth = signal(''),
    expires = signal(0)
  const exam = signal<Exam>({ stage: 'home' }),
    stage = computed(() => exam().stage)
  const busy = signal(false),
    error = signal(''),
    notice = signal(''),
    mediaNotice = signal(''),
    offline = signal(false)
  const timeNow = signal(Date.now()),
    offset = signal(0),
    page = signal<Page>('work')
  const question = signal<Problem | null>(null),
    draft = signal<Draft>(empty())
  const focus = signal<'split' | 'read' | 'write'>('split')
  const pending = signal<Send | null>(null)
  const confirmation = signal('')
  const last = signal(''),
    revoked = signal(false)
  const marked = signal<string[]>([])
  const drafts = new Map<string, Draft>()
  const questions = new Map<string, Problem>()
  const label = computed(() => question()?.label || '')
  const language = computed(() => question()?.languages.find((l) => l.key === draft().lang))
  const left = computed(() =>
    duration((stage() === 'waiting' ? exam().begin : exam().end || 0)! - timeNow() - offset()),
  )
  const atDeadline = () => stage() === 'running' && !!exam().end && Date.now() + offset() >= exam().end!
  const countdown = computed(() => duration(expires() - timeNow()))
  const dirty = computed(() => !!draft().text && draft().text !== draft().sent)
  const lab = practice(request)
  const book = signal<Book | null>(null),
    bookName = signal(''),
    pdfZoom = signal(100)
  const consentRequired = signal(false)
  const sharing = computed(() => exam().sharing),
    shareReady = computed(() => {
      const e = exam()
      if (e.allowEntryWithMissingMedia ?? e.returning) return true
      return !e.mediaUnavailable && (!e.sharing || (e.sharing.ready && !e.sharing.blocked))
    })
  const scrolls = new Map<string, number>()
  const bookPages = new Map<string, number>()
  const shareTitle = computed(() =>
    !sharing()
      ? ''
      : sharing()?.blocked
        ? '中转不可用'
        : exam().mediaIssue
          ? '检查共享'
          : sharing()?.ready
            ? '共享正常'
            : '检查共享',
  )
  const pdfMode = signal('page')
  const bookList = computed(() => question()?.books || [])
  function resetBook() {
    book.set(null)
    bookName.set('')
    pdfZoom.set(100)
  }
  async function showPDF(name: string, index?: number) {
    const problem = label(),
      key = problem + '/' + name
    const old = book()
    const at = index ?? bookPages.get(key) ?? 0
    const next =
      old && bookName() === name
        ? await call<Book>('pdfPage', { id: old.id, index: at })
        : await call<Book>('file', { problem, name, view: true, index: at })
    if (!next.image || !next.total) throw Error('无法打开 PDF 题册')
    bookPages.set(key, next.index)
    bookName.set(name)
    book.set(next)
  }
  // Keep the last reading position separate from the cached full-resolution page.
  function bookPosition() {
    return bookPages.get(label() + '/' + bookName()) ?? book()?.index ?? 0
  }
  function rememberPage(index: number) {
    const pdf = book()
    if (pdf && Number.isInteger(index) && index >= 0 && index < pdf.total)
      bookPages.set(label() + '/' + bookName(), index)
  }
  function openBook(name: string, index?: number) {
    if (!name) {
      resetBook()
      return
    }
    return run(async () => {
      await showPDF(name, index)
      page.set('work')
      if (focus() === 'write') focus.set('split')
    })
  }
  function stopShare() {
    return run(async () => {
      await call('closeCapture', { slot: 'main' })
      await status()
    })
  }
  const zoom = signal(15)
  const inbox = signal<Message[]>([]),
    tasks = signal<Task[]>([])
  const askText = signal(''),
    topic = signal(''),
    printCode = signal(''),
    printName = signal(''),
    pendingPrint = signal('')
  // Keep one local undo only until the next edit, send or end of access.
  let previousPrint: { code: string; name: string } | undefined
  const unread = computed(() => exam().unread || 0)
  const filePath = signal(''),
    viewChanged = signal(''),
    verdicts = signal<Record<string, string>>({})
  const latestResults = signal<RecordRow[]>([])
  const unsubmitted = () => [...drafts].filter(([, d]) => d.text && d.text !== d.sent).map(([id]) => id)
  let previousPage: Page = 'work'
  let preferredLanguage = 'cc'
  let polling = false
  let epoch = 0
  let refreshResultsAt = 0
  // The old machine must never retain the team's code after a confirmed handover.
  function revoke() {
    consentRequired.set(false)
    mediaNotice.set('')
    lab.clear()
    clearServices()
    drafts.clear()
    questions.clear()
    batch(() => {
      revoked.set(true)
      notice.set('')
      last.set('')
      marked.set([])
      auth.set('')
      pending.set(null)
      draft.set(empty())
      question.set(null)
      exam.set({ stage: stage() })
      previousPage = 'work'
      page.set('work')
    })
  }
  async function call<T>(action: string, payload: object = {}): Promise<T> {
    const current = epoch
    const reply = JSON.parse(await request(action, JSON.stringify(payload)))
    if (current !== epoch) throw Error('操作已取消')
    if (reply.error) {
      if (reply.status === 403 && action === 'status' && stage() !== 'home') revoke()
      throw Error(reply.error)
    }
    return reply as T
  }
  async function run(job: () => Promise<void>) {
    if (busy()) return
    // Foreground actions take priority over a late background refresh.
    epoch++
    busy.set(true)
    error.set('')
    notice.set('')
    try {
      await job()
    } catch (err) {
      error.set(errorText(err))
    } finally {
      busy.set(false)
    }
  }
  function edit(change: Partial<Draft>) {
    if (!label() || revoked() || stage() !== 'running') return
    const previous = draft()
    const next = { ...previous, ...change }
    if (lab.target() === label() + ' 题' && (previous.text !== next.text || previous.lang !== next.lang))
      lab.outdated.set(true)
    if (change.lang) preferredLanguage = change.lang
    drafts.set(label(), next)
    draft.set(next)
  }
  async function loadProblem(problem: string, language?: string, refresh = false) {
    if (revoked() || stage() !== 'running') return
    const session = epoch
    const cached = questions.get(problem)
    const q =
      offline() && cached && !refresh
        ? cached
        : await call<Problem>('problem', { problem, language: language || cached?.language })
    if (!q) throw Error('请先选择本场题目')
    if (q.label !== problem || !Array.isArray(q.languages) || typeof q.content !== 'string')
      throw Error('题面格式无效，请联系工作人员')
    if (problem !== label() || refresh) resetBook()
    questions.set(problem, q)
    if (refresh && cached && cached.language !== q.language) {
      viewChanged.set('')
      notice.set('')
    } else if (refresh && cached) {
      viewChanged.set(cached.content !== q.content ? cached.content : '')
      notice.set(cached.content !== q.content ? '题面已更新，可在题目工具中查看上一版' : '已核对最新题面')
    } else viewChanged.set('')
    const old = drafts.get(problem) || empty()
    batch(() => {
      question.set(q)
      draft.set({
        ...old,
        lang:
          q.languages.find((l) => l.key === (old.lang || preferredLanguage))?.key ||
          q.languages[0]?.key ||
          '',
      })
      if (lab.target() === problem + ' 题' && old.lang !== draft().lang) lab.outdated.set(true)
      page.set('work')
    })
    if (
      !q.content.trim() &&
      q.books?.length &&
      !book() &&
      !revoked() &&
      !offline() &&
      stage() === 'running'
    ) {
      try {
        await showPDF(q.books[0])
      } catch (e) {
        if (session === epoch) error.set(errorText(e))
      }
    }
    if (session !== epoch) return
    if (!q.languages.length) error.set('该题暂无可用的单文件编程语言，请联系裁判')
  }
  function pick(problem: string) {
    return run(() => loadProblem(problem))
  }
  function moveProblem(delta: number) {
    const problems = exam().problems || []
    if (busy() || page() !== 'work' || !problems.length) return
    const index = problems.indexOf(label())
    if (index < 0 || index + delta < 0 || index + delta >= problems.length) return
    return pick(problems[index + delta])
  }
  async function applyExam(next: Exam) {
    if (!['pending', 'confirm', 'waiting', 'running', 'ended'].includes(next.stage))
      throw Error('无法识别比赛状态，请核对插件版本')
    // A partial status reply cannot authorize a camera, even with stale flags.
    if (next.mediaUnavailable) next = { ...next, sharing: undefined }
    const session = epoch
    const canReadPrint = next.can?.print || next.can?.printStatus
    if (!canReadPrint) clearPrint()
    if (!next.can?.desk) inbox.set([])
    if (
      (page() === 'share' && !next.sharing) ||
      (page() === 'print' && !canReadPrint) ||
      (page() === 'messages' && !next.can?.desk)
    ) {
      page.set('work')
    }
    if (next.review && next.review.at !== exam().review?.at)
      notice.set((next.review.done ? '工作人员已处理 · ' : '工作人员提示 · ') + next.review.text)
    const changed = sharingScope(next.sharing) !== sharingScope(sharing())
    // Missing media must never force an exit or a consent dialog on entry.
    // After an outage the normal sharing page still requires explicit selection.
    if (!next.sharing || !['running', 'waiting'].includes(next.stage) || next.sharing.ready ||
        next.sharing.blocked || exam().mediaUnavailable || sharing()?.blocked || stage() === 'confirm') {
      consentRequired.set(false)
    } else if (changed && (stage() === 'running' || stage() === 'waiting')) {
      consentRequired.set(true)
    }
    // A simultaneous editor or network error must not hide this alert.
    // Dismissal lasts until the issue changes, including after recovery.
    const warning = mediaWarning(next)
    if (warning !== mediaWarning(exam())) mediaNotice.set(warning)
    if (next.now) offset.set(next.now - Date.now())
    timeNow.set(Date.now())
    const justEnded = stage() !== 'ended'
    const ended = next.stage === 'ended'
    exam.set(ended ? { ...next, problems: exam().problems || [...questions.keys()] } : next)
    if (offline()) error.set('')
    offline.set(false)
    if (next.stage !== 'pending') auth.set('')
    if (next.stage === 'running' && page() === 'practice') lab.clear()
    if (next.stage === 'running' && page() !== 'exit' && !question() && next.problems?.length)
      await loadProblem(next.problems[0])
    if (session !== epoch) return
    if (ended) {
      if (justEnded) lab.clear()
      if (page() === 'exit') previousPage = 'summary'
      else if (justEnded || !['history', 'summary'].includes(page())) page.set('summary')
    }
  }
  async function status() {
    const current = exam()
    await applyExam(await call<Exam>('status', { inboxBadges: true, knownBegin: current.begin, knownEnd: current.end }))
  }
  function connect(manual = false) {
    return run(async () => {
      const reply = await call<{ code?: string; base: string; expires: number }>('connect', {
        address: address().trim(),
        manual,
      })
      auth.set(reply.code || '')
      expires.set(reply.expires)
      base.set(reply.base)
      exam.set({ stage: 'pending' })
      revoked.set(false)
      await status()
    })
  }
  function enter() {
    return run(async () => {
      if (stage() !== 'confirm' || !shareReady()) return
      await applyExam(await call<Exam>('enter', { revision: exam().revision, takeover: !!exam().takeover }))
    })
  }
  function toggleMark() {
    const id = label()
    marked.set(marked().includes(id) ? marked().filter((v) => v !== id) : [...marked(), id])
  }
  function resolved(s: Send, result: Receipt) {
    if (result.state === 'rejected') {
      pending.set(null)
      const reason =
        stage() === 'ended'
          ? '已截止，未交成功，可联系裁判'
          : result.reason || '本次提交被拒绝，请核对后重新提交'
      confirmation.set(s.problem + ' 题 · ' + reason)
      error.set(confirmation())
      notice.set('')
    } else if (result.state === 'received') {
      const d = drafts.get(s.problem)
      if (d) {
        drafts.set(s.problem, { ...d, sent: s.code })
      }
      refreshResultsAt = 0
      verdicts.set({ ...verdicts(), [s.problem]: '已收' })
      if (s.problem === label()) edit({ sent: s.code })
      pending.set(null)
      const text = s.problem + ' 题 · Hydro 已收到' + (result.rid ? ' #' + result.rid : '，编号暂未公开')
      last.set(text + (result.receivedAt ? ' · ' + time(result.receivedAt) : ''))
      confirmation.set(last())
      error.set('')
      // Keep the receipt in the status bar without repeating it above the result.
      notice.set(result.rid ? '' : text)
    } else
      notice.set(
        result.state === 'unknown' && stage() === 'running'
          ? '暂未查到收件记录，可重试同一份代码'
          : '正在核对 Hydro 收件结果，请勿重复提交',
      )
  }
  async function send(retry = false) {
    if (busy() || stage() !== 'running' || revoked() || (retry ? !pending() : pending())) return
    if (atDeadline()) {
      notice.set('倒计时已结束，正在向 Hydro 核对截止时间和收件记录。')
      await tick()
      return
    }
    let received: string | undefined
    await run(async () => {
      const d = draft()
      if (!retry && (!label() || !d.text.trim() || !language())) throw Error('请选择题目、编程语言和非空代码')
      const s: Send = retry
        ? pending()!
        : {
            problem: label(),
            nonce: nonce(),
            lang: d.lang,
            code: d.text,
            origin: 'internal',
          }
      confirmation.set('')
      pending.set(s)
      try {
        const result = JSON.parse(await request('submit', JSON.stringify(s)))
        if (result.error) {
          if (!retry && result.status >= 400 && result.status < 500 && result.status !== 408) {
            pending.set(null)
          }
          throw Error(result.error)
        }
        resolved(s, result)
        if (result.state === 'received') received = result.rid
      } catch (err) {
        if (pending()) throw Error('尚未确认 Hydro 是否收到，先核对回执。' + errorText(err))
        throw err
      }
    })
    return received
  }
  async function verify() {
    const sent = pending()
    if (sent && !revoked()) resolved(sent, await call<Receipt>('receipt', { nonce: sent.nonce }))
  }
  function updateVerdicts(rows: RecordRow[]) {
    const latest = { ...verdicts() }
    // Hydro returns newest first. A page of older history never replaces a newer result.
    const seen = new Set<string>()
    for (const r of rows) {
      if (seen.has(r.problem)) continue
      seen.add(r.problem)
      latest[r.problem] = r.pending ? '评测中' : r.code === 'HIDDEN' ? '待公布' : r.text
    }
    verdicts.set(latest)
  }
  async function refreshResults() {
    if (stage() !== 'running' || pending() || Date.now() < refreshResultsAt) return
    const result = await call<{ records: RecordRow[]; more: boolean }>('history')
    if (!Array.isArray(result.records)) return
    latestResults.set(result.records)
    updateVerdicts(result.records)
    refreshResultsAt = Date.now() + (result.records.some((r) => r.pending) ? 3000 : 60000)
  }
  function clearPrint() {
    previousPrint = undefined
    tasks.set([])
    printCode.set('')
    printName.set('')
    pendingPrint.set('')
  }
  function clearServices() {
    confirmation.set('')
    resetBook()
    bookPages.clear()
    scrolls.clear()
    inbox.set([])
    clearPrint()
    askText.set('')
    topic.set('')
    filePath.set('')
    viewChanged.set('')
    latestResults.set([])
    verdicts.set({})
    refreshResultsAt = 0
  }
  async function messages() {
    const m = await call<{ items: Message[]; unread: number }>('messages', { inboxBadges: true })
    inbox.set(m.items)
    exam.set({ ...exam(), unread: m.unread })
  }
  async function queue() {
    const t = await call<{ tasks: Task[] }>('printStatus')
    tasks.set(t.tasks)
  }
  function service(p: 'messages' | 'print') {
    if (revoked()) return
    return run(async () => {
      if (p === 'messages') {
        if (!askText() && page() !== 'messages') topic.set(label())
        await messages()
      }
      if (p === 'print') await queue()
      page.set(p)
    })
  }
  async function delivered(ids: string[]) {
    if (!ids.length || revoked() || !exam().can?.desk) return
    await call('read', { delivered: true, ids })
  }
  // A visible reply clears its own badge, never a newer correction or another
  // team's notification. This is separate from legacy human confirmation.
  async function opened(ids: string[]) {
    if (page() !== 'messages' || revoked() || !exam().can?.desk) return
    const visible = inbox().filter(m => m.unread && ids.includes(m.id)).slice(0, 10).map(m => m.id)
    if (!visible.length) return
    const result = await call<{ opened?: string[] }>('read', { opened: true, ids: visible })
    if (revoked() || !exam().can?.desk || !result.opened?.length) return
    const opened = new Set(result.opened)
    let count = 0
    const next = inbox().map(m => {
      if (!m.unread || !opened.has(m.id)) return m
      count++
      return { ...m, unread: false }
    })
    if (count) batch(() => {
      inbox.set(next)
      exam.set({ ...exam(), unread: Math.max(0, unread() - count) })
    })
    return result.opened
  }
  function ask() {
    return run(async () => {
      if (stage() !== 'running' || revoked() || !exam().can?.desk) return
      if (!askText().trim()) throw Error('请先填写问题描述')
      await call('ask', { content: askText().trim(), problem: topic() })
      askText.set('')
      notice.set('已送达工作人员，回复将在这里显示')
      await messages()
    })
  }
  function previewPrint(code: string, name = '', source: 'file' | 'input' | 'clear' = 'file') {
    if (page() !== 'print' || stage() !== 'running' || revoked() || !exam().can?.print) return
    if (pendingPrint()) throw Error('请先查收上一份打印申请')
    if ((source === 'file' && !code.trim()) || /[\u0000\ufffd]/.test(code))
      throw Error('请选择非空 UTF-8 文本文件或粘贴代码')
    if (code.length > 65535) throw Error('打印内容不能超过 65535 个字符')
    previousPrint = source !== 'input' && printCode() && (code !== printCode() || name !== printName())
      ? { code: printCode(), name: printName() } : undefined
    printName.set(code ? name || 'code.txt' : '')
    printCode.set(code)
    error.set('')
  }
  function undoPrintEdit() {
    if (previousPrint && !pendingPrint()) previewPrint(previousPrint.code, previousPrint.name, 'input')
  }
  function print() {
    return run(async () => {
      if (page() !== 'print' || stage() !== 'running' || revoked()) return
      if (!exam().can?.print && !(exam().can?.printStatus && pendingPrint())) return
      const code = printCode()
      if (!code.trim()) return
      // Keep only the request number beside the user's existing preview.
      // After a timeout this button can query the number, never resend text.
      const checking = pendingPrint()
      const id = checking || nonce()
      previousPrint = undefined
      pendingPrint.set(id)
      const receipt = await call<{ queued?: boolean; taskId?: string; taskStatus?: string }>(
        checking ? 'printStatus' : 'print', checking ? { nonce: id } : { code, filename: printName(), nonce: id })
      if (!receipt.queued) throw Error('尚未查到打印任务，请核对队列或联系打印员，勿重复发送。')
      pendingPrint.set('')
      printName.set('')
      printCode.set('')
      const state = receipt.taskStatus ? ' · ' + printLabel(receipt.taskStatus) : ''
      const help = receipt.taskStatus === 'failed' || receipt.taskStatus === 'canceled' ? '，请联系打印员核对' : '，请勿重复发送'
      notice.set(receipt.taskId ? '已查到打印任务 ' + receipt.taskId + state + help : '打印任务已排队，请勿重复发送')
      await queue()
    })
  }
  function downloadRecord(rid: string) {
    if (revoked() || page() !== 'history' || !['running', 'ended'].includes(stage()) || !/^[a-f0-9]{24}$/.test(rid)) return
    return run(async () => {
      const reply = await call<{ path: string }>('downloadRecord', { rid })
      if (!reply.path) throw Error('未收到代码保存路径')
      notice.set('代码已下载到 ' + reply.path)
    })
  }
  function file(name: string) {
    return run(async () => {
      const reply = await call<{ path: string }>('file', { name, problem: label() })
      filePath.set(reply.path)
      notice.set('附件已下载到 ' + reply.path)
    })
  }
  function execute(input: string, update: () => void = () => {}) {
    if (revoked() || stage() !== 'running' || atDeadline() || !label()) return
    return lab.start(label(), draft().text, draft().lang, input, update)
  }
  async function tick() {
    timeNow.set(Date.now())
    if (busy() || polling || revoked() || stage() === 'home') return
    polling = true
    const current = epoch
    try {
      await status()
      if (epoch === current && pending() && stage() !== 'waiting' && !busy()) await verify()
      if (epoch !== current || busy() || revoked() || stage() === 'ended') return
      if (page() === 'messages' && exam().can?.desk) await messages()
      if (page() === 'print' && (exam().can?.print || exam().can?.printStatus)) await queue()
      if (epoch === current && !busy()) {
        // A history read is optional. Its failure does not turn a successful heartbeat into an outage.
        try {
          await refreshResults()
        } catch {
          if (epoch === current) refreshResultsAt = Date.now() + 15000
        }
      }
    } catch (err) {
      if (epoch !== current) return
      if (!revoked()) offline.set(true)
      error.set(errorText(err))
    } finally {
      polling = false
    }
  }
  function askExit() {
    if (busy()) return
    epoch++
    if (page() !== 'exit') previousPage = page()
    page.set('exit')
  }
  function stay() {
    page.set(previousPage)
  }
  async function leave() {
    if (busy()) return
    epoch++
    busy.set(true)
    notice.set('')
    try {
      if ((await call<{ deferred?: boolean }>('exit'))?.deferred) {
        busy.set(false)
        return false
      }
    } catch {
      notice.set('本机已断开，服务器未确认退出。下次入场请核对机位。')
    }
    consentRequired.set(false)
    mediaNotice.set('')
    lab.clear()
    clearServices()
    zoom.set(15)
    drafts.clear()
    preferredLanguage = 'cc'
    questions.clear()
    batch(() => {
      exam.set({ stage: 'home' })
      auth.set('')
      base.set('')
      question.set(null)
      draft.set(empty())
      address.set('')
      pending.set(null)
      offline.set(false)
      revoked.set(false)
      last.set('')
      offset.set(0)
      expires.set(0)
      marked.set([])
      error.set('')
      busy.set(false)
      page.set('work')
      focus.set('split')
    })
  }
  return {
    book,
    bookList,
    pdfMode,
    openBook,
    bookPosition,
    rememberPage,
    bookName,
    pdfZoom,
    sharing,
    consentRequired,
    shareReady,
    shareTitle,
    stopShare,
    scrolls,
    lab,
    zoom,
    inbox,
    tasks,
    askText,
    topic,
    unread,
    service,
    delivered,
    opened,
    ask,
    print,
    previewPrint,
    printUndo: () => previousPrint ? (printCode() ? '撤销替换' : '撤销清空') : '',
    undoPrintEdit,
    printCode,
    printName,
    pendingPrint,
    file,
    downloadRecord,
    execute,
    filePath,
    viewChanged,
    unsubmitted,
    verdicts,
    latestResults,
    confirmation,
    updateProblem: (lang?: string) => run(() => loadProblem(label(), lang, true)),
    address,
    base,
    auth,
    exam,
    stage,
    busy,
    error,
    notice,
    mediaNotice,
    offline,
    page,
    question,
    draft,
    focus,
    pending,
    marked,
    label,
    language,
    left,
    countdown,
    atDeadline,
    dirty,
    last,
    revoked,
    edit,
    pick,
    moveProblem,
    connect,
    enter,
    refresh: () => run(status),
    toggleMark,
    send,
    verify: () => run(verify),
    tick,
    askExit,
    stay,
    leave,
    timeNow,
  }
}
export type Store = ReturnType<typeof createContest>
