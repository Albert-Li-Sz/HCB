import { execFileSync } from 'node:child_process'
if (!process.env.CCS_TEST_MONGO_URI)
  throw Error('Set CCS_TEST_MONGO_URI to an isolated test MongoDB instance')
const env = { ...process.env, HCB_CC_LOAD: process.env.HCB_CC_LOAD || '500' }
execFileSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--silent=false',
    '--reporter=verbose',
    'test/contest-mongo.test.ts',
    '-t',
    'authorizes a native',
  ],
  { env, stdio: 'inherit' },
)
