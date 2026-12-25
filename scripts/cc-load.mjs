import { execFileSync } from 'node:child_process'
if (!process.env.CCS_TEST_MONGO_URI)
  throw Error('Set CCS_TEST_MONGO_URI to an isolated test MongoDB instance')
const env = { ...process.env, HCB_CC_LOAD: process.env.HCB_CC_LOAD || '500' }
if (env.HCB_CC_CAMERA_RECOVERY === '1') {
  env.HCB_CC_CLIENT_WORKER = '1'
  env.HCB_CC_MONITOR = '1'
}
execFileSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--dir',
    'test',
    '--silent=false',
    '--reporter=verbose',
    'test/contest-mongo.test.ts',
    '-t',
    'authorizes a native',
  ],
  { env, stdio: 'inherit' },
)
