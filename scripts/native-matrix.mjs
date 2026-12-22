// A dispatch, a PR or a missing base always exercises all supported binaries.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const desktop = ['macos-latest', 'windows-latest', 'ubuntu-24.04', 'ubuntu-24.04-arm']
const platforms = { CC: [...desktop, 'macos-15-intel', 'windows-11-arm'], Desktop: desktop }

export function nativeMatrix(files) {
  const apps = new Set()
  for (const file of files || []) {
    if (/^cc\//.test(file)) apps.add('CC')
    else if (/^(desktop\/(?!scripts\/)|media-worker\/|resolver\/public\/js\/screen-layout\.)/.test(file)) apps.add('Desktop')
    else if (!/^(docs\/|README\.md$|\.github\/(cc|desktop)-updates\/|lib\/|templates\/|preview\/|test\/|video-relay\/|print-client\/|submit-client\/)/.test(file)) {
      // Shared build inputs or an unknown path: err on the side of a full build.
      return nativeMatrix(null)
    }
  }
  return Object.entries(platforms).flatMap(([app, systems]) =>
    !files || apps.has(app) ? systems.map(os => ({ app, os })) : [])
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let files = null
  if (process.env.GITHUB_EVENT_NAME === 'push' && /^[0-9a-f]{40}$/.test(process.env.BASE_SHA || '')) {
    try {
      files = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', process.env.BASE_SHA, 'HEAD'],
        { encoding: 'utf8' }).split('\0').filter(Boolean)
    } catch { console.warn('Base unavailable. Building all native applications.') }
  }
  console.log('include=' + JSON.stringify(nativeMatrix(files)))
}
