import path from 'node:path'
import { readFileSync } from 'node:fs'
import { buildWorker, desktop, dirs, exe, nativeTest, nsh, platform, root, run, ui } from './tools.mjs'

const action = process.argv[2]
if (action === 'setup') {
  run('go', ['version'])
  run('cargo', ['--version'])
  nsh('--version')
  buildWorker()
  nsh('check')
} else if (action === 'test') {
  run('go', ['mod', 'verify'])
  run('go', ['vet', './...'])
  nsh('check')
  run(process.execPath, [path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', ui])
  nsh('test')
  run(process.execPath, ['scripts/ui-smoke.mjs', '--desktop'], root)
} else if (action === 'native-test') {
  const fixture = path.join(dirs(path.join(desktop, 'build', 'worker')), 'isolated' + exe)
  run('go', ['build', '-o', fixture, './tests/isolated'])
  process.env.HCB_DEV_WORKER = fixture
  nativeTest('Desktop.test.tsx')
  nativeTest('src/center.test.tsx')
  nativeTest('src/sites.test.tsx')
  nativeTest('AlertsHover.test.tsx')
  nativeTest('App.tsx', {
    input: readFileSync(path.join(desktop, 'tests', 'native.steps')),
  })
  if (platform === 'linux' && process.env.HCB_LINUX_TEST_APP) {
    // Exercise the exact packaged launcher and companion on a private X11 bus.
    run('bash', ['scripts/linux-smoke.sh', process.env.HCB_LINUX_TEST_APP])
  }
} else if (action === 'dev') {
  buildWorker()
  nsh('dev')
} else {
  throw Error('Expected setup, test, native-test or dev')
}
