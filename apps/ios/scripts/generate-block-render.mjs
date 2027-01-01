// Builds the KaTeX and Mermaid assets for BlockRender.bundle, the page
// BlockWebRenderer.swift loads, from the dependencies desktop resolves.
//
//   node apps/ios/scripts/generate-block-render.mjs
import { createRequire } from 'node:module'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const desktop = createRequire(path.join(root, 'apps/desktop/package.json'))
const esbuild = createRequire(desktop.resolve('vite/package.json'))('esbuild')
const katex = path.dirname(desktop.resolve('katex/package.json'))
const streamdown = createRequire(
  path.join(root, 'apps/desktop/node_modules/@streamdown/mermaid/package.json')
)
const mermaid = path.dirname(streamdown.resolve('mermaid/package.json'))

const out = path.join(root, 'apps/ios/Memry/Resources/BlockRender.bundle')
rmSync(path.join(out, 'vendor'), { recursive: true, force: true })
mkdirSync(path.join(out, 'vendor/fonts'), { recursive: true })

copyFileSync(path.join(katex, 'dist/katex.min.js'), path.join(out, 'vendor/katex.min.js'))
copyFileSync(path.join(katex, 'dist/katex.min.css'), path.join(out, 'vendor/katex.min.css'))
copyFileSync(path.join(katex, 'LICENSE'), path.join(out, 'vendor/katex.LICENSE'))
// WebKit takes the first source in each @font-face, which is the woff2.
const fonts = readdirSync(path.join(katex, 'dist/fonts')).filter((name) => name.endsWith('.woff2'))
for (const font of fonts) {
  copyFileSync(path.join(katex, 'dist/fonts', font), path.join(out, 'vendor/fonts', font))
}
// Mermaid's prebuilt script embeds its own KaTeX and ignores the workspace override.
const { metafile } = await esbuild.build({
  absWorkingDir: root,
  stdin: {
    contents: `import mermaid from ${JSON.stringify(streamdown.resolve('mermaid'))}; window.mermaid = mermaid;`,
    resolveDir: root
  },
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'safari17',
  legalComments: 'eof',
  metafile: true,
  outfile: path.join(out, 'vendor/mermaid.min.js')
})
copyFileSync(path.join(mermaid, 'LICENSE'), path.join(out, 'vendor/mermaid.LICENSE'))

// Legal comments do not include every dependency's full license text.
const packageDirs = new Set()
for (const { inputs } of Object.values(metafile.outputs)) {
  for (const file of Object.keys(inputs)) {
    const match =
      /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?(?:@[^/]+\/)?[^/]+\//.exec(file)
    if (!match) continue
    const dir = path.resolve(root, file.slice(0, match.index + match[0].length))
    if (dir !== katex && dir !== mermaid) packageDirs.add(dir)
  }
}
const licenses = [...packageDirs].sort().map((dir) => {
  const { name, version } = desktop(path.join(dir, 'package.json'))
  const files = readdirSync(dir)
    .filter((file) => /^(licen[sc]e|copying|notice|copyright)(-mpl)?(\.(md|txt))?$/i.test(file))
    .sort()
  const texts = files.map((file) => readFileSync(path.join(dir, file), 'utf8').trimEnd())
  // FastDom publishes its complete MIT grant in its README, not a LICENSE file.
  if (name === 'fastdom' && texts.length === 0) {
    const text = readFileSync(path.join(dir, 'README.md'), 'utf8')
      .split(/\r?\n## License\r?\n/)[1]
      ?.split(/\r?\n## /)[0]
      .trim()
    if (text) texts.push(text)
  }
  if (texts.length === 0) throw new Error(`No shipped license found for ${name}@${version}`)
  return `${name}@${version}\n\n${texts.join('\n\n')}`
})
writeFileSync(
  path.join(out, 'vendor/mermaid.THIRD-PARTY-LICENSES.txt'),
  licenses.join('\n\n---\n\n') + '\n'
)

const android = path.join(root, 'apps/android/app/src/main/assets/blockrender')
rmSync(android, { recursive: true, force: true })
cpSync(out, android, { recursive: true })

const version = (dir) => desktop(path.join(dir, 'package.json')).version
console.log(
  `katex ${version(katex)} (${fonts.length} fonts), mermaid ${version(mermaid)} -> ${out}, ${android}`
)
