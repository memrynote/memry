import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import type { Rollup } from 'vite'
import { pdfjsLegacy } from './pdfjs-legacy-plugin'

// The shipped pdfjs-dist files stand in for the emitted chunk and worker asset.
const require = createRequire(import.meta.url)
const dist = (path: string): string => readFileSync(require.resolve(`pdfjs-dist/${path}`), 'utf8')
const LEGACY_MAIN = dist('legacy/build/pdf.min.mjs')
const MODERN_MAIN = dist('build/pdf.min.mjs')
const LEGACY_WORKER = dist('legacy/build/pdf.worker.min.mjs')
const MODERN_WORKER = dist('build/pdf.worker.min.mjs')

const chunk = (fileName: string, code: string, moduleIds: string[]): Rollup.OutputChunk =>
  ({ type: 'chunk', fileName, code, moduleIds }) as Rollup.OutputChunk
const asset = (fileName: string, source: string | Uint8Array): Rollup.OutputAsset =>
  ({ type: 'asset', fileName, source }) as Rollup.OutputAsset

const APP = chunk('assets/index-A.js', 'export const a=1;', ['/r/src/renderer/src/main.tsx'])
const legacyMain = chunk('assets/file-block-B.js', LEGACY_MAIN, [
  '/r/node_modules/pdfjs-dist/legacy/build/pdf.mjs',
  '/r/node_modules/react-pdf/dist/index.js'
])
const legacyWorker = asset('assets/pdf.worker.min-C.mjs', LEGACY_WORKER)

function generateBundle(...outputs: Array<Rollup.OutputChunk | Rollup.OutputAsset>): void {
  const hook = pdfjsLegacy().generateBundle
  if (typeof hook !== 'function') throw new Error('pdfjsLegacy must expose generateBundle')
  const bundle = Object.fromEntries(outputs.map((output) => [output.fileName, output]))
  hook.call({} as never, {} as never, bundle, false) as void
}

describe('pdfjsLegacy build-output check', () => {
  it('passes the legacy main build and worker, which install both APIs', () => {
    expect(() => generateBundle(APP, legacyMain, legacyWorker)).not.toThrow()
  })

  it('fails when the main chunk holds the modern build', () => {
    // The module id names neither build, as when a future alias or copy hides it.
    const modernMain = chunk('assets/file-block-B.js', MODERN_MAIN, [
      '/r/node_modules/pdfjs-dist/dist/pdf.mjs'
    ])
    expect(() => generateBundle(APP, modernMain, legacyWorker)).toThrow(
      /file-block-B\.js calls Promise\.withResolvers and URL\.parse without a polyfill/
    )
  })

  it('fails when a chunk bundles a modern pdfjs-dist module next to the legacy build', () => {
    const both = chunk('assets/file-block-B.js', `${LEGACY_MAIN}${MODERN_MAIN}`, [
      '/r/node_modules/pdfjs-dist/legacy/build/pdf.mjs',
      '/r/node_modules/pdfjs-dist/build/pdf.mjs'
    ])
    expect(() => generateBundle(APP, both, legacyWorker)).toThrow(
      /file-block-B\.js bundles the modern pdf\.js build/
    )
  })

  it('fails when the emitted worker is the modern build', () => {
    const modernWorker = asset(
      'assets/pdf.worker.min-C.mjs',
      new TextEncoder().encode(MODERN_WORKER)
    )
    expect(() => generateBundle(APP, legacyMain, modernWorker)).toThrow(
      /pdf\.worker\.min-C\.mjs calls Promise\.withResolvers and URL\.parse without a polyfill/
    )
  })

  it('fails when the build holds no pdf.js', () => {
    expect(() => generateBundle(APP)).toThrow(/could not find pdf\.js/)
  })
})
