import { invokeNsh, platform, root, run } from '../desktop/scripts/tools.mjs'
import path from 'node:path'

import { buildShell } from './bundle.mjs'
if (process.argv[2] !== 'package') await buildShell()
const cwd = import.meta.dirname
process.env.CARGO_BUILD_JOBS ??= '2'
process.env.CARGO_PROFILE_DEV_DEBUG ??= '0'
const nsh = (...args) => invokeNsh(args, { cwd })
function check() {
  nsh('check')
  run(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', cwd], cwd)
}
switch (process.argv[2]) {
  case 'dev':
    nsh('dev')
    break
  case 'package':
    await import('./pack.mjs')
    break
  case 'test':
    run('cargo', ['tree', '--locked', '--depth', '0'], cwd)
    check()
    nsh('test')
    break
  case 'check':
    check()
    break
  case 'native':
    nsh('test', '--target', platform, 'Contest.test.tsx')
    break
  default:
    throw Error('Expected dev, check, package, test or native')
}
