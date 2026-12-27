import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { excalidrawSubsetWorker } from './scripts/excalidraw-subset-worker-plugin'
import { pdfjsLegacy } from './scripts/pdfjs-legacy-plugin'

const appRoot = fileURLToPath(new URL('.', import.meta.url))
const workspaceRoot = resolve(appRoot, '../..')
const workspaceAliases = {
  '@memry/contracts': resolve(workspaceRoot, 'packages/contracts/src'),
  '@memry/domain-tasks': resolve(workspaceRoot, 'packages/domain-tasks/src'),
  '@memry/i18n': resolve(workspaceRoot, 'packages/i18n/src'),
  '@memry/shared': resolve(workspaceRoot, 'packages/shared/src')
} as const

// The e2e build also emits the record page, `e2e/fixtures/record.html` (#3541). Rollup emits a
// page only under the root, so Vite reads it as `src/renderer/record.html`; no other build has it.
const e2eBuild = process.env.VITE_MEMRY_E2E === '1'
const recordPage = resolve(appRoot, 'src/renderer/record.html')

function e2eRecordPage(): Plugin {
  return {
    name: 'memry-e2e-record-page',
    enforce: 'pre',
    resolveId: (id) => (id === recordPage ? id : null),
    load: (id) =>
      id === recordPage ? readFileSync(resolve(appRoot, 'e2e/fixtures/record.html'), 'utf8') : null
  }
}

const mainEntryPath = resolve(appRoot, 'src/renderer/src/main.tsx')
const mainWindowRootPath = resolve(appRoot, 'src/renderer/src/main-window-root.tsx')
const notePagePath = resolve(appRoot, 'src/renderer/src/pages/note.tsx')

function createStartupManualChunks() {
  const reachCache = new Map<string, boolean>()

  function isStaticallyReachableFrom(
    id: string,
    rootId: string,
    getModuleInfo: (id: string) => { importers: readonly string[] } | null
  ): boolean {
    const cacheKey = `${rootId}\0${id}`
    const cached = reachCache.get(cacheKey)
    if (cached !== undefined) return cached

    const visited = new Set<string>()
    const stack = [id]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (cur === rootId) {
        reachCache.set(cacheKey, true)
        return true
      }
      if (visited.has(cur)) continue
      visited.add(cur)
      const info = getModuleInfo(cur)
      if (!info) continue
      for (const importer of info.importers) {
        if (!visited.has(importer)) stack.push(importer)
      }
    }
    reachCache.set(cacheKey, false)
    return false
  }

  return function manualChunks(
    id: string,
    { getModuleInfo }: { getModuleInfo: (id: string) => { importers: readonly string[] } | null }
  ): string | undefined {
    // Keep entry points, Vite runtime helpers, CSS, and asset/worker URLs untouched.
    // CommonJS proxy modules (`\0...?commonjs-*` or `...?commonjs-*`) stay in the graph so
    // shared deps like `react-dom/client` remain pinned in `boot-vendor` instead of being
    // hoisted into a downstream manual chunk (which would pull that chunk into index.html).
    const queryIdx = id.indexOf('?')
    const query = queryIdx === -1 ? '' : id.slice(queryIdx)
    const isCommonJsProxy = query.startsWith('?commonjs')
    const isVirtualNonCjs = id.startsWith('\0') && !isCommonJsProxy
    if (
      isVirtualNonCjs ||
      (query && !isCommonJsProxy) ||
      id.endsWith('.css') ||
      id === mainEntryPath ||
      id === mainWindowRootPath ||
      id === notePagePath
    ) {
      return undefined
    }

    // Pin index.html boot modules explicitly so downstream manual chunks (e.g. vendor-blocknote
    // also importing react-dom/client) can never pull themselves into the initial HTML boot graph.
    if (isStaticallyReachableFrom(id, mainEntryPath, getModuleInfo)) {
      return id.includes('node_modules') ? 'boot-vendor' : 'boot-core'
    }

    // Consolidate MainWindowRoot's static dependency closure into coarse chunks
    // (avoiding ~115 tiny per-file `tauri://` ESM fetches on every cold boot).
    if (isStaticallyReachableFrom(id, mainWindowRootPath, getModuleInfo)) {
      if (!id.includes('node_modules')) return 'main-window-shell'
      if (
        id.includes('/@radix-ui/') ||
        id.includes('/@base-ui/') ||
        id.includes('/@floating-ui/') ||
        id.includes('/aria-hidden/') ||
        id.includes('/react-remove-scroll')
      ) {
        return 'vendor-ui'
      }
      if (id.includes('/motion/') || id.includes('/framer-motion/') || id.includes('/motion-')) {
        return 'vendor-motion'
      }
      if (id.includes('/@dnd-kit/')) return 'vendor-dnd'
      if (id.includes('/date-fns/')) return 'vendor-date-fns'
      if (id.includes('/zod/')) return 'vendor-zod'
      if (id.includes('/@hugeicons/') || id.includes('/lucide-react/')) return 'vendor-icons'
      return 'vendor-shell'
    }

    // Consolidate NotePage's static editor closure without touching lazy engines
    // (mermaid, pdfjs, katex, mind-map, local-graph, view-block, emoji-mart, ai-sdk, dialogs).
    if (isStaticallyReachableFrom(id, notePagePath, getModuleInfo)) {
      if (!id.includes('node_modules')) return 'note-page-core'
      if (
        id.includes('/prosemirror-') ||
        id.includes('/@tiptap/') ||
        id.includes('/orderedmap/') ||
        id.includes('/rope-sequence/') ||
        id.includes('/w3c-keyname/')
      ) {
        return 'vendor-prosemirror'
      }
      if (id.includes('/@blocknote/')) return 'vendor-blocknote'
      if (id.includes('/yjs/') || id.includes('/y-prosemirror/') || id.includes('/lib0/')) {
        return 'vendor-yjs'
      }
      if (id.includes('/@shikijs/') || id.includes('/shiki/')) return 'vendor-shiki'
      return 'vendor-note'
    }

    return undefined
  }
}

export default defineConfig({
  root: resolve(appRoot, 'src/renderer'),
  base: './',
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  define: {
    // react-grid-layout reads a bare `process.env` at runtime and the webview has no Node
    // `process`; no renderer source reads process.env, so replacing it with {} is safe.
    'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
    'process.env': '{}'
  },
  resolve: {
    alias: {
      ...workspaceAliases,
      '@renderer': resolve(appRoot, 'src/renderer/src'),
      '@': resolve(appRoot, 'src/renderer/src')
    }
  },
  plugins: [
    react(),
    tailwindcss(),
    excalidrawSubsetWorker(),
    pdfjsLegacy(),
    ...(e2eBuild ? [e2eRecordPage()] : [])
  ],
  // Excalidraw constructs its subset worker with `{ type: 'module' }`; see
  // scripts/excalidraw-subset-worker-plugin.ts.
  worker: { format: 'es' },
  // Vite's dep optimizer passes esbuild its entry points in scan-finish order, so two
  // re-optimizations can emit different chunk layouts under one `?v=` hash and the HTTP
  // cache then runs both side by side (two copies of @blocknote/core, "Duplicate use of
  // selection JSON ID"). Sorted entries make the layout depend only on the dependency list.
  optimizeDeps: {
    esbuildOptions: {
      plugins: [
        {
          name: 'sort-optimizer-entries',
          setup(build) {
            const { entryPoints } = build.initialOptions
            if (Array.isArray(entryPoints)) entryPoints.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          }
        }
      ]
    }
  },
  build: {
    outDir: resolve(appRoot, 'dist/renderer'),
    emptyOutDir: true,
    // The build holds about 3.3 GB of live heap (Rollup's AST and tree-shaking state for ~11k
    // modules), so `build:renderer*` run vite with a 6 GB heap: V8 aborts once four mark-compacts
    // in a row end above 80% of the limit while GC dominates (#6053). Gzipping ~75 MB of chunks
    // for the size report forced exactly those back-to-back mark-compacts at the end of the
    // build, and a desktop app loads its chunks from disk, so the report goes.
    reportCompressedSize: false,
    rollupOptions: {
      input: {
        index: resolve(appRoot, 'src/renderer/index.html'),
        ...(e2eBuild ? { record: recordPage } : {})
      },
      output: {
        manualChunks: createStartupManualChunks()
      },
      // Every per-icon module in @hugeicons/core-free-icons tags its array literal with
      // /*#__PURE__*/, which rollup only reads on calls; left alone it emits one notice per icon.
      onwarn(warning, defaultHandler) {
        const fromHugeicons =
          warning.id?.includes('@hugeicons/core-free-icons') ||
          warning.message.includes('@hugeicons/core-free-icons')
        if (warning.code === 'INVALID_ANNOTATION' && fromHugeicons) return
        defaultHandler(warning)
      }
    }
  }
})
