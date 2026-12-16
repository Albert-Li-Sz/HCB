import { syntax } from '../src/model'
import { request } from './runtime'
const names = {
  cpp: 'C++',
  c: 'C',
  python: 'Python',
  java: 'Java',
  go: 'Go',
  rust: 'Rust',
  javascript: 'JavaScript',
}
export function checks(s, ui) {
  const { button, line, item, para, x, info } = ui
  let state = {},
    generation = 0
  const clear = () => {
    generation++
    state = {}
  }
  const online = () => ['confirm', 'waiting'].includes(s.stage())
  const remote = () => online() && !!s.exam().warmup
  const visible = () => s.page() === 'practice' && !s.revoked()
  const match = () => state.langs?.find((l) => syntax(l.ext || l.key) === s.lab.picked())
  function html() {
    const e = s.exam()
    return (
      '<h2>设备与连接</h2>' +
      line(
        button('diagnose', state.tools ? '重新检查' : '检查环境', '', '', state.busy),
        online() && e.sharing ? button('share', '检查共享') : '',
      ) +
      para(
        online()
          ? '向本场工作人员报告延迟、可用和缺少的语言，不上传程序和本机路径。'
          : '连接比赛后还可检查网络和本场服务。',
      ) +
      (state.network ? item(x(state.network)) : '') +
      (state.tools
        ? item('已限制 · 仅能在 CC 内打开本场允许的资料，交题不能上传文件。') +
          item('仅提醒 · 共享中断会通知工作人员，不自动扣分或停交。') +
          item('无法确认 · 其他软件、外接设备和机房网络策略。CC 不修改电脑设置。')
        : '') +
      (state.tools
        ? Object.entries(names)
            .map(
              ([k, n]) =>
                '<div class="review"><span>' +
                n +
                '</span><strong>' +
                x(state.tools[k] || '本机未检测到') +
                '</strong></div>',
            )
            .join('')
        : '') +
      (state.langs ? para('自测题允许的语言 · ' + state.langs.map((l) => l.display).join('、')) : '') +
      (online()
        ? line(
            remote() ? button('trial-submit', '提交自测到 Hydro', '', '', state.busy || !match()) : '',
            state.rid || e.trial ? button('trial-result', '查询自测结果', '', '', state.busy) : '',
            e.testPrintEnabled ? button('trial-print', '发送测试小票到工作台', '', '', state.busy) : '',
          ) +
          para(
            remote()
              ? '先检查环境，再发送左侧自测代码。只在开赛前进入 Hydro 自测队列，不计入比赛。'
              : '本场暂未开放远程试题。可在本机运行左侧样例。',
          ) +
          (e.testPrintEnabled ? para('测试请求只送达工作人员，不进入出纸队列。') : '')
        : '') +
      '<p role="status">' +
      x(state.message || '') +
      '</p>'
    )
  }
  const refresh = () => {
    const el = document.getElementById('checks')
    if (visible() && el) el.innerHTML = html()
  }
  async function run(action) {
    if (!visible() || state.busy) return
    const id = ++generation
    const owns = () => id === generation && visible()
    async function call(op, data = {}) {
      if (!owns()) throw Error('已取消')
      const result = JSON.parse(await request(op, JSON.stringify(data)))
      if (!owns()) throw Error('已取消')
      if (result.error) throw Error(result.error)
      return result
    }
    state.busy = true
    state.message = '正在检查…'
    refresh()
    try {
      if (action === 'diagnose') {
        state.tools = await call('tools')
        state.message = '环境检查完成。缺少本机工具仍可使用 Hydro 交题。'
        if (online()) {
          const delays = []
          for (let i = 0; i < 3; i++) {
            const start = performance.now()
            try {
              if ((await call('ping')).now) delays.push(performance.now() - start)
            } catch {
              if (!owns()) return
            }
          }
          if (!delays.length) throw Error('三次检测均未收到回复，请检查网络并重试')
          const latency = Math.round(delays.reduce((a, b) => a + b) / delays.length)
          state.network =
            'Hydro · ' +
            delays.length +
            '/3 次连接成功，平均 ' +
            latency +
            ' ms，最慢 ' +
            Math.round(Math.max(...delays)) +
            ' ms'
          const keys = Object.keys(names)
          await call('check', {
            latency,
            replies: delays.length,
            tools: keys.filter((k) => state.tools[k]),
            missing: keys.filter((k) => !state.tools[k]),
          })
          if (remote()) state.langs = (await call('trialConfig')).languages
        }
      } else if (action === 'trial-print') {
        await call('trialPrint')
        state.message = '测试请求已送达工作台，不会出纸。'
      } else if (action === 'trial-submit' && remote() && match()) {
        const result = await call('trial', { lang: match().key, code: s.lab.sample() })
        state.rid = result.rid
        state.message = '自测已入队 #' + result.rid + '，请稍后查询评测结果。'
      } else if (action === 'trial-result') {
        const result = await call('trialResult')
        state.message = 'Hydro 自测 · ' + result.text
      }
    } catch (err) {
      if (owns()) state.message = err.message
    } finally {
      if (id === generation) {
        state.busy = false
        refresh()
        info()
      }
    }
  }
  return { html, clear, run }
}
