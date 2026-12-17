import { signal } from 'nsh'
import type { Request } from './model'

type Output = { input: string; out: string; err: string; reason: string; ms: number; memory?: number }
type Verdict = { pending: boolean; code: string; text: string; ms?: number; memory?: number; out?: string; diagnostic?: string }
export const sampleCode = {
  cpp: '#include <iostream>\nint main() {\n    int a, b;\n    std::cin >> a >> b;\n    std::cout << a + b << "\\n";\n}\n',
  python: 'a, b = map(int, input().split())\nprint(a + b)\n',
  c: '#include <stdio.h>\nint main(void) {\n    int a, b;\n    scanf("%d%d", &a, &b);\n    printf("%d\\n", a + b);\n    return 0;\n}\n',
  java: 'import java.util.Scanner;\nclass Main {\n    public static void main(String[] args) {\n        Scanner in = new Scanner(System.in);\n        System.out.println(in.nextInt() + in.nextInt());\n    }\n}',
}
export function practice(request: Request) {
  const running = signal(false),
    outdated = signal(false),
    message = signal(''),
    output = signal<Output[]>([])
  const target = signal(''),
    picked = signal<keyof typeof sampleCode>('cpp')
  const sample = signal(sampleCode.cpp)
  let id = 0
  let wake: (() => void) | undefined
  async function call<T>(action: string, payload: object): Promise<T> {
    const result = JSON.parse(await request(action, JSON.stringify(payload)))
    if (result.error) throw Error(result.error)
    return result
  }
  async function start(problem: string, code: string, lang: string, input: string, update: () => void) {
    if (running()) return
    const seq = ++id
    target.set(problem + ' 题')
    outdated.set(false)
    output.set([])
    running.set(true)
    message.set('正在发送到 Hydro…')
    try {
      if (!code.trim() || !lang) throw Error('请选择编程语言并填写代码')
      // Only the result lookup is repeated. Never resubmit code after a lost reply.
      const { rid } = await call<{ rid: string }>('pretest', { problem, code, lang, input, origin: 'internal' })
      if (seq !== id) return
      if (!/^[a-f0-9]{24}$/i.test(rid)) throw Error('Hydro 未返回自测编号，请确认已更新比赛插件')
      const deadline = Date.now() + 120000
      let delay = 400
      while (seq === id) {
        const result = await call<Verdict>('pretestResult', { problem, rid })
        if (seq !== id) return
        if (result.pending === false) {
          output.set([{
            input, out: result.out ?? '', err: result.diagnostic ?? '',
            reason: result.code === 'AC' ? '' : result.text || '自测失败',
            ms: result.ms ?? 0, memory: result.memory,
          }])
          message.set('')
          return
        }
        if (!result.pending) throw Error('Hydro 自测结果格式无效')
        if (Date.now() >= deadline) throw Error('等待自测超时，Hydro 可能仍在评测。')
        if (message() !== result.text) {
          message.set(result.text)
          update()
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay)
          wake = () => { clearTimeout(timer); resolve() }
        })
        if (seq === id) wake = undefined
        delay = Math.min(delay * 1.6, 3000)
      }
    } catch (err) {
      if (seq === id) message.set(err instanceof Error ? err.message : 'Hydro 自测失败')
    } finally {
      if (seq === id) running.set(false)
    }
  }
  function stop() {
    if (!running()) return
    id++
    wake?.()
    wake = undefined
    running.set(false)
    message.set('已停止等待，Hydro 可能仍在评测。')
  }
  function clear() {
    stop()
    message.set('')
    output.set([])
    target.set('')
    outdated.set(false)
    picked.set('cpp')
    sample.set(sampleCode.cpp)
  }
  return {
    running,
    outdated,
    message,
    output,
    target,
    start,
    stop,
    clear,
    picked,
    sample,
  }
}
