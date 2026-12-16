import { execFileSync } from 'node:child_process'

// hdiutil can briefly report a busy temporary volume on shared macOS runners.
// Only retry a busy volume. Signing, verification and other errors are final.
export function createDmg(name, payload, output, execute = execFileSync) {
  const args = ['create', '-ov', '-format', 'UDZO', '-volname', name, '-srcfolder', payload, output]
  for (let attempt = 0; ; attempt++) {
    try {
      execute('hdiutil', args, {
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C' },
        stdio: ['ignore', 'inherit', 'pipe'],
      })
      return
    } catch (error) {
      if (attempt >= 3 || !/create failed - Resource busy/i.test(error.stderr || '')) throw error
      execute('/bin/sleep', [String(2 ** attempt)])
    }
  }
}
