import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { excalidrawSubsetWorker } from './excalidraw-subset-worker-plugin'

const EXCALIDRAW_CHUNK =
  '/repo/node_modules/.pnpm/@excalidraw+excalidraw@0.18.1/node_modules/@excalidraw/excalidraw/dist/prod/chunk-K2UTITRG.js'

type ResolveId = (source: string, importer: string | undefined) => string | null
type Load = (id: string) => string | null

function hooks(): { resolveId: ResolveId; load: Load } {
  const plugin = excalidrawSubsetWorker()
  if (typeof plugin.resolveId !== 'function' || typeof plugin.load !== 'function') {
    throw new Error('excalidrawSubsetWorker must expose function hooks')
  }
  const resolveId = plugin.resolveId
  const load = plugin.load
  return {
    resolveId: (source, importer) =>
      resolveId.call({} as never, source, importer, { isEntry: false } as never) as string | null,
    load: (id) => load.call({} as never, id) as string | null
  }
}

describe('excalidrawSubsetWorker', () => {
  it('runs before Vite resolves relative imports, in builds only', () => {
    const plugin = excalidrawSubsetWorker()
    expect(plugin.enforce).toBe('pre')
    expect(plugin.apply).toBe('build')
  })

  it('replaces the lazy subset-worker chunk with a module that builds the worker as its own entry', () => {
    const { resolveId, load } = hooks()

    const id = resolveId('./subset-worker.chunk.js', EXCALIDRAW_CHUNK)
    expect(id).toMatch(/^\0excalidraw-subset-worker-url:/)

    const code = load(id as string)
    expect(code).toContain(
      'import workerUrl from "/repo/node_modules/.pnpm/@excalidraw+excalidraw@0.18.1/node_modules/@excalidraw/excalidraw/dist/prod/subset-worker.chunk.js?worker&url"'
    )
    expect(code).toContain('export const WorkerUrl = new URL(workerUrl, import.meta.url)')
  })

  it('normalizes Windows importer paths', () => {
    const { resolveId, load } = hooks()
    const id = resolveId(
      './subset-worker.chunk.js',
      'C:\\repo\\node_modules\\@excalidraw\\excalidraw\\dist\\prod\\chunk-K2UTITRG.js'
    )
    expect(load(id as string)).toContain(
      '"C:/repo/node_modules/@excalidraw/excalidraw/dist/prod/subset-worker.chunk.js?worker&url"'
    )
  })

  it('leaves every other import alone', () => {
    const { resolveId, load } = hooks()
    expect(resolveId('./subset-shared.chunk.js', EXCALIDRAW_CHUNK)).toBeNull()
    expect(resolveId('./subset-worker.chunk.js', '/repo/src/renderer/src/main.tsx')).toBeNull()
    expect(resolveId('./subset-worker.chunk.js', undefined)).toBeNull()
    expect(load('/repo/src/renderer/src/main.tsx')).toBeNull()
  })
})

// Minified chunk text as Vite emits it, with no whitespace around `from`.
const WORKER_URL_CHUNK =
  'const r=""+new URL("subset-worker.chunk-Worker.js",import.meta.url).href;export{r as WorkerUrl};'
const SELF_CONTAINED_WORKER = 'var a=1;self.onmessage=()=>postMessage(a);'

describe('excalidrawSubsetWorker build-output check (#2530)', () => {
  const outDirs: string[] = []
  afterEach(() => {
    for (const dir of outDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function outDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'memry-subset-worker-'))
    outDirs.push(dir)
    mkdirSync(join(dir, 'assets'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }

  function writeBundle(dir: string): void {
    const hook = excalidrawSubsetWorker().writeBundle
    if (typeof hook !== 'function')
      throw new Error('excalidrawSubsetWorker must expose writeBundle')
    hook.call({} as never, { dir } as never, {}) as void
  }

  const cleanBuild = {
    'assets/vendor-A.js': 'export const v=1;',
    'assets/subset-worker.chunk-Url.js': WORKER_URL_CHUNK,
    'assets/subset-worker.chunk-Worker.js': SELF_CONTAINED_WORKER
  }

  it('passes when every subset-worker chunk is self-contained', () => {
    expect(() => writeBundle(outDir(cleanBuild))).not.toThrow()
  })

  it('fails when the worker chunk imports the renderer entry chunk', () => {
    const dir = outDir({
      ...cleanBuild,
      'assets/subset-worker.chunk-Worker.js': `import{a as b}from"./index-Entry.js";${SELF_CONTAINED_WORKER}`
    })
    expect(() => writeBundle(dir)).toThrow(
      /subset-worker\.chunk-Worker\.js statically imports \.\/index-Entry\.js.*#2530/s
    )
  })

  it('fails when the worker chunk imports a shared renderer chunk', () => {
    const dir = outDir({
      ...cleanBuild,
      'assets/subset-worker.chunk-Worker.js': `import"./vendor-A.js";${SELF_CONTAINED_WORKER}`
    })
    expect(() => writeBundle(dir)).toThrow(/statically imports \.\/vendor-A\.js/)
  })

  it('fails when the WorkerUrl chunk re-exports from another chunk', () => {
    const dir = outDir({
      ...cleanBuild,
      'assets/subset-worker.chunk-Url.js': 'export{v as WorkerUrl}from"./vendor-A.js";'
    })
    expect(() => writeBundle(dir)).toThrow(/subset-worker\.chunk-Url\.js statically imports/)
  })

  it('ignores dynamic imports, which the worker does not run when it loads', () => {
    const dir = outDir({
      ...cleanBuild,
      'assets/subset-worker.chunk-Worker.js': `${SELF_CONTAINED_WORKER}import("./vendor-A.js");`
    })
    expect(() => writeBundle(dir)).not.toThrow()
  })

  it('fails when the build has no subset-worker chunk', () => {
    const withoutWorker = Object.fromEntries(
      Object.entries(cleanBuild).filter(([name]) => !name.includes('subset-worker'))
    )
    expect(() => writeBundle(outDir(withoutWorker))).toThrow(/could not find .*subset worker/)
  })
})
