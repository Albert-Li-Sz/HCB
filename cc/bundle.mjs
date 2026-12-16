import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { build } from 'esbuild'
import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
const dir = import.meta.dirname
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
  const editor = (ext) => {
    const source = scratchpad.outputFiles.find((f) => f.path.endsWith(ext)).text
    return JSON.stringify(ext === '.js' ? source.replaceAll(/<\/script/gi, '<\\/script') : source)
  }
  const js = await build({
    define: { __HYDRO_EDITOR__: editor('.js'), __HYDRO_STYLE__: editor('.css') },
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
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl' },
    minify: true,
    write: false,
  })
  if (inputs) {
    for (const bundle of [js, css, scratchpad]) {
      for (const output of Object.values(bundle.metafile.outputs)) {
        for (const name of Object.keys(output.inputs)) inputs.add(path.resolve(dir, name))
      }
    }
  }
  const meta = JSON.parse(file('nsh.json'))
  const hash = createHash('sha256')
  // A source fingerprint shared by all OS targets, even with CRLF checkouts.
  for (const name of ['App.tsx','Cargo.lock','nsh.json','nsh.lock','bundle.mjs',
    ...['src','web'].flatMap(d => readdirSync(path.join(dir,d)).sort()
      .filter(n => /\.(js|css|ts|rs|html)$/.test(n) && !n.endsWith('.generated.ts')).map(n => d+'/'+n))])
    hash.update(name+'\0'+file(name).replaceAll('\r\n','\n')+'\0')
  const buildId = meta.build + '.' + hash.digest('hex').slice(0,12)
  const html = file('web/index.html')
    .replace('@BUILD_ID@', buildId)
    .replace('/*THEME*/', () => css.outputFiles[0].text)
    .replace('/*APP*/', () => js.outputFiles[0].text.replaceAll(/<\/script/gi, '<\\/script'))
  writeFileSync(path.join(dir, 'src/shell.generated.ts'), 'export default ' + JSON.stringify(html) + '\n')
  return html
}
