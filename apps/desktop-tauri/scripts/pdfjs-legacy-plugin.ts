import type { Plugin, Rollup } from 'vite'

// pdfjs-dist 5's main build and worker call `Promise.withResolvers` (Safari 17.4,
// WebKitGTK 2.44) and `URL.parse` (Safari 18, WebKitGTK 2.46) with no polyfill, so
// PDFs fail on the app's WebKit floor (macOS 13 ships Safari 16). The legacy build
// of the same version installs both with core-js before its first call. This
// plugin resolves the bare `pdfjs-dist` (react-pdf's import) to that build;
// `src/renderer/src/lib/pdfjs-worker.ts` points the worker at the legacy worker.
//
// Nothing fails at runtime on a current engine, so `generateBundle` fails the
// build when a chunk bundles a modern pdfjs-dist module, when a chunk holding
// pdf.js or the emitted pdf.js worker calls one of these APIs without the
// core-js install, or when the output holds neither (a check that finds nothing
// proves nothing). The module check is separate because a chunk holding both
// builds passes the text check on the legacy build's installs.

const PDFJS_LEGACY_MAIN = 'pdfjs-dist/legacy/build/pdf.mjs'
const PDFJS_MODULE_SEGMENT = '/pdfjs-dist/'
const PDFJS_MODERN_MODULE_SEGMENT = '/pdfjs-dist/build/'
const PDFJS_WORKER_ASSET = /(^|\/)pdf\.worker[^/]*\.mjs$/

// The calls and core-js's `$({ target: 'URL', stat: true, ... }, { parse: ... })`
// installs, minified or not.
const FLOOR_APIS = [
  {
    api: 'Promise.withResolvers',
    call: /\bPromise\.withResolvers\(/,
    install: /target:\s*["']Promise["'][^}]*\}\s*,\s*\{\s*withResolvers:/
  },
  {
    api: 'URL.parse',
    call: /\bURL\.parse\(/,
    install: /target:\s*["']URL["'][^}]*\}\s*,\s*\{\s*parse:/
  }
] as const

function unpolyfilledCalls(code: string): string[] {
  return FLOOR_APIS.filter(({ call, install }) => call.test(code) && !install.test(code)).map(
    ({ api }) => api
  )
}

const fixHint =
  `Resolve pdfjs-dist to ${PDFJS_LEGACY_MAIN} (pdfjsLegacy() in the plugins), import no ` +
  'pdfjs-dist/build/ path, and load pdfjs-dist/legacy/build/pdf.worker.min.mjs.'

function pdfjsOutputs(bundle: Rollup.OutputBundle): Array<{ fileName: string; code: string }> {
  const outputs: Array<{ fileName: string; code: string }> = []
  for (const output of Object.values(bundle)) {
    if (output.type === 'chunk') {
      const ids = output.moduleIds.map((id) => id.replaceAll('\\', '/'))
      const modern = ids.find((id) => id.includes(PDFJS_MODERN_MODULE_SEGMENT))
      if (modern) {
        throw new Error(
          `${output.fileName} bundles the modern pdf.js build (${modern}). ${fixHint}`
        )
      }
      if (ids.some((id) => id.includes(PDFJS_MODULE_SEGMENT))) {
        outputs.push({ fileName: output.fileName, code: output.code })
      }
    } else if (PDFJS_WORKER_ASSET.test(output.fileName)) {
      const { source } = output
      const code = typeof source === 'string' ? source : new TextDecoder().decode(source)
      outputs.push({ fileName: output.fileName, code })
    }
  }
  return outputs
}

function checkPdfjsBundle(bundle: Rollup.OutputBundle): void {
  const outputs = pdfjsOutputs(bundle)
  if (outputs.length === 0) {
    throw new Error('could not find pdf.js (a pdfjs-dist chunk or pdf.worker asset) in the build')
  }
  for (const { fileName, code } of outputs) {
    const missing = unpolyfilledCalls(code)
    if (missing.length > 0) {
      throw new Error(
        `${fileName} calls ${missing.join(' and ')} without a polyfill, so PDFs fail on WebKit ` +
          `before Safari 18 / WebKitGTK 2.46. ${fixHint}`
      )
    }
  }
}

export function pdfjsLegacy(): Plugin {
  return {
    name: 'pdfjs-legacy',
    config: () => ({
      // Exactly the bare specifier: `pdfjs-dist/legacy/...` subpaths resolve as they are.
      resolve: { alias: [{ find: /^pdfjs-dist$/, replacement: PDFJS_LEGACY_MAIN }] }
    }),
    generateBundle(_options, bundle) {
      checkPdfjsBundle(bundle)
    }
  }
}
