/**
 * Writes `src-tauri/agent-mcp/desktop-api-pending.json`: every desktop API operation whose
 * service has no function yet, with the step (29 to 34) that ports it. The registry test owns
 * the rule (`src/renderer/src/agent-mcp/desktop-api-registry.test.ts`), so this runs it in its
 * write mode; an unimplemented operation of no later step fails the run instead of being listed.
 *
 * Run from apps/desktop-tauri: `tsx scripts/generate-desktop-api-pending.ts`.
 */
import { spawnSync } from 'node:child_process'

const run = spawnSync(
  'pnpm',
  [
    'exec',
    'vitest',
    'run',
    '--config',
    'vitest.config.ts',
    '--project',
    'renderer',
    'src/renderer/src/agent-mcp/desktop-api-registry.test.ts',
    '--testNamePattern',
    'writes desktop-api-pending.json'
  ],
  {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, MEMRY_WRITE_DESKTOP_API_PENDING: '1' },
    stdio: 'inherit',
    shell: process.platform === 'win32'
  }
)
process.exit(run.status ?? 1)
