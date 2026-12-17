import { signal } from 'nsh'
import { compare } from './compare'
import type { Request } from './model'

type Output = { out: string; err: string; reason: string; ms: number }
type Run = { build: Output | null; rows: Output[] }
type Example = { input: string; expected?: string }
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
    output = signal<(Output & { input: string; expected?: string; match: string })[]>([])
  const target = signal(''),
    picked = signal<keyof typeof sampleCode>('cpp')
  const sample = signal(sampleCode.cpp)
  const cases = [
    { input: '2 3\n', expected: '5\n' },
    { input: '-4 8\n', expected: '4\n' },
  ]
  let id = 0
  async function start(label: string, code: string, language: string, inputs: Example[], standard?: string) {
    if (running() || !inputs.length) return
    const seq = ++id
    target.set(label)
    outdated.set(false)
    output.set([])
    running.set(true)
    message.set('正在本机运行 · 编译最长 30 秒，运行最长 4 秒')
    try {
      const res: Run & { error?: string } = JSON.parse(
        await request(
          'run',
          JSON.stringify({ id: seq, code, language, inputs: inputs.map((i) => i.input), standard }),
        ),
      )
      if (seq !== id) return
      if (res.error) throw Error(res.error)
      if (res.build?.reason) {
        message.set('编译未通过 · ' + res.build.reason + '\n' + res.build.err + res.build.out)
        return
      }
      const rows = res.rows.map((r, i) => ({
        ...r,
        input: inputs[i].input,
        expected: inputs[i].expected,
        match: r.reason || compare(r.out, inputs[i].expected),
      }))
      output.set(rows)
      // The contest panel compares against its editable expectation, while
      // the compiler check uses fixed cases and needs a batch summary.
      if (inputs.every((test) => test.expected === undefined)) {
        message.set(res.build?.err || '')
        return
      }
      message.set(
        (rows.every((r) => r.match === '输出一致') ? '全部样例通过 · 尚未提交' : label + ' · 本机运行结束') +
          (res.build?.err ? '\n' + res.build.err : ''),
      )
    } catch (err) {
      if (seq === id) message.set(err instanceof Error ? err.message : '本机运行失败')
    } finally {
      if (seq === id) running.set(false)
    }
  }
  function stop() {
    if (running()) void request('stop', JSON.stringify({ id })).catch(() => {})
  }
  function clear() {
    stop()
    id++
    running.set(false)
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
    cases,
  }
}
