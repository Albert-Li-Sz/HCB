import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readdirSync } from 'node:fs'
import { build } from 'esbuild'
import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
const dir = import.meta.dirname
const require = createRequire(import.meta.url)
const ui = path.dirname(require.resolve('@hydrooj/ui-default/package.json'))

// Hydro uses webpack's require.context to resolve Prism grammars. Supply the same
// registry to esbuild, leaving the installed highlighter and sample pairing intact.
const prismContext = {
  name: 'hydro-prism-context',
  setup(builder) {
    builder.onLoad({ filter: /[\\/]highlighter[\\/]prismjs\.js$/ }, ({ path: file }) => {
      const source = readFileSync(file, 'utf8')
      const languages = Object.keys(createRequire(file)('prismjs/components.json').languages)
      const cases = languages.filter(id => id !== 'meta').map(id =>
        `case './prism-${id}.js': return require('prismjs/components/prism-${id}.js')`).join('\n')
      const contents = source.replace(/const files = require\.context\(.*\);/, () =>
        `const files = key => { switch (key) { ${cases} } };`)
      if (source === contents) throw Error('Hydro Prism loader changed, check statement integration')
      return { contents, loader: 'js' }
    })
  },
}
export function fingerprintText(name, source) {
  const text = source.replaceAll('\r\n', '\n')
  if (name !== 'Cargo.lock') return text
  // NSH can append unused platform patches when checking on Linux. They
  // aren't dependencies. Preserve all resolved packages and checksums.
  return text.replace(/\n\[\[patch\.unused\]\]\nname = "nsh-[a-z0-9-]+"\nversion = "[^"\n]+"\n(?=\n\[|$)/g, '')
}

export async function buildShell(inputs) {
  const file = (name) => readFileSync(path.join(dir, name), 'utf8')
  // The browser components use React. They should build identically before and after NSH generates its JSX config.
  const scratchpad = await build({
    absWorkingDir: dir,
    tsconfigRaw: {},
    metafile: !!inputs,
    entryPoints: ['web/scratchpad.js'],
    bundle: true,
    platform: 'browser',
    nodePaths: [path.join(dir, '../node_modules')],
    alias: {
      'vj/components/react/IconComponent': '@hydrooj/ui-default/components/react/IconComponent',
      'vj/context': './web/scratchpad-adapter.js',
      'vj/utils': './web/scratchpad-adapter.js',
      'vj/components/monaco/loader': './web/scratchpad-adapter.js',
    },
    format: 'iife',
    jsx: 'automatic',
    minify: true,
    write: false,
    outdir: 'scratchpad',
    target: 'safari16',
    loader: { '.ttf': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const statement = await build({
    absWorkingDir: dir,
    tsconfigRaw: {},
    metafile: !!inputs,
    entryPoints: ['web/statement.js'],
    bundle: true,
    platform: 'browser',
    alias: {
      'vj/misc/Page': '@hydrooj/ui-default/misc/Page',
      'vj/utils': './web/statement-adapter.js',
      'vj/components/notification/index': './web/statement-adapter.js',
      'vj/components/notification': './web/statement-adapter.js',
    },
    plugins: [prismContext],
    format: 'iife',
    minify: true,
    write: false,
    outdir: 'statement',
    target: 'safari16',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const asset = (bundle, ext) => {
    const source = bundle.outputFiles.find((f) => f.path.endsWith(ext)).text
    return JSON.stringify(ext === '.js' ? source.replaceAll(/<\/script/gi, '<\\/script') : source)
  }
  const theme = path.join(ui, 'public', 'theme-' + require('@hydrooj/ui-default/package.json').version + '.css')
  const js = await build({
    define: {
      __HYDRO_EDITOR__: asset(scratchpad, '.js'), __HYDRO_STYLE__: asset(scratchpad, '.css'),
      __HYDRO_STATEMENT__: asset(statement, '.js'), __HYDRO_THEME__: JSON.stringify(readFileSync(theme, 'utf8')),
    },
    loader: { '.css': 'text' },
    absWorkingDir: dir,
    tsconfigRaw: {},
    metafile: !!inputs,
    entryPoints: ['web/app.js'],
    alias: { nsh: './web/runtime.js' },
    bundle: true,
    platform: 'browser',
    target: 'safari16',
    minify: true,
    write: false,
    format: 'iife',
  })
  const css = await build({
    absWorkingDir: dir,
    tsconfigRaw: {},
    metafile: !!inputs,
    entryPoints: ['web/app.css'],
    bundle: true,
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl' },
    minify: true,
    write: false,
  })
  if (inputs) {
    for (const bundle of [js, css, scratchpad, statement]) {
      for (const output of Object.values(bundle.metafile.outputs)) {
        for (const name of Object.keys(output.inputs)) inputs.add(path.resolve(dir, name))
      }
    }
  }
  const meta = JSON.parse(file('nsh.json'))
  const hash = createHash('sha256')
  hash.update(readFileSync(path.join(dir, 'src/brand.png')))
  // A source fingerprint shared by all OS targets, even with CRLF checkouts.
  for (const name of ['App.tsx','Cargo.toml','Cargo.lock','nsh.json','nsh.lock','bundle.mjs',
    ...['src','web'].flatMap(d => readdirSync(path.join(dir,d)).sort()
      .filter(n => /\.(js|css|ts|tsx|rs|html)$/.test(n) && !n.endsWith('.generated.ts')).map(n => d+'/'+n))])
    hash.update(name+'\0'+fingerprintText(name, file(name))+'\0')
  const buildId = meta.build + '.' + hash.digest('hex').slice(0,12)
  const html = file('web/index.html')
    .replace('@BUILD_ID@', buildId)
    .replace('/*THEME*/', () => css.outputFiles[0].text)
    .replace('/*APP*/', () => js.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'))
  writeFileSync(path.join(dir, 'src/shell.generated.ts'), 'export default ' + JSON.stringify(html) + '\n')
  return html
}
