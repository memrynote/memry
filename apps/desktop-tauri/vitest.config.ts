import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { pdfjsLegacy } from './scripts/pdfjs-legacy-plugin'

const appRoot = import.meta.dirname
const workspaceRoot = resolve(appRoot, '../..')
const pkg = (name: string) => resolve(workspaceRoot, 'packages', name, 'src')

// Port of the `shared` and `renderer` projects of apps/desktop/config/vitest.config.ts. `shared`
// keeps only the packages the Tauri app keeps (#3560 section 5); the CI renderer-tests shards
// split the files of both projects.
export default defineConfig({
  resolve: {
    alias: {
      '@memry/contracts': pkg('contracts'),
      '@memry/db-schema': pkg('db-schema'),
      '@memry/domain-inbox': pkg('domain-inbox'),
      '@memry/domain-notes': pkg('domain-notes'),
      '@memry/domain-tasks': pkg('domain-tasks'),
      '@memry/rpc': pkg('rpc'),
      '@memry/shared': pkg('shared'),
      '@memry/storage-data': pkg('storage-data'),
      '@memry/storage-vault': pkg('storage-vault'),
      '@memry/sync-core': pkg('sync-core'),
      '@renderer': resolve(appRoot, 'src/renderer/src'),
      '@': resolve(appRoot, 'src/renderer/src'),
      '@tests': resolve(appRoot, 'tests')
    }
  },
  test: {
    globals: true,
    passWithNoTests: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'shared',
          root: appRoot,
          environment: 'node',
          include: [
            '../../packages/contracts/src/**/*.{test,spec}.{ts,tsx}',
            '../../packages/domain-tasks/src/**/*.{test,spec}.{ts,tsx}',
            '../../packages/article-extract/src/**/*.{test,spec}.{ts,tsx}',
            '../../packages/shared/src/**/*.{test,spec}.{ts,tsx}'
          ],
          setupFiles: ['tests/setup.ts'],
          // apps/desktop's root defaults, which its `shared` project inherits.
          pool: 'threads',
          isolate: true,
          testTimeout: 10000,
          hookTimeout: 10000
        }
      },
      {
        extends: true,
        plugins: [react(), pdfjsLegacy()],
        test: {
          name: 'renderer',
          root: appRoot,
          environment: 'jsdom',
          include: ['src/renderer/**/*.{test,spec}.{ts,tsx}', 'scripts/*.test.ts'],
          setupFiles: ['tests/setup.ts', 'tests/setup-dom.ts'],
          // `threads`, as in apps/desktop: tests such as renderer-process-env-tz-is-inert document
          // its per-worker `process.env`.
          pool: 'threads',
          isolate: true,
          css: true,
          // `@react-sigma/core` is the one dependency a test drives for real rather than stubbing
          // (local-graph-panel-sigma-lifecycle.test.tsx needs its genuine recreate rule); inlined,
          // `vi.mock('sigma')` applies to it.
          server: { deps: { inline: ['@react-sigma/core'] } },
          testTimeout: 30000,
          hookTimeout: 30000,
          environmentOptions: { jsdom: { resources: 'usable' } }
        }
      }
    ]
  }
})
