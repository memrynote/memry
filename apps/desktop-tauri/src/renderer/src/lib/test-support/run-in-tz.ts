import { execFileSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Runs an ESM module body in a real child `node` process with `TZ` set to `tz`, and parses its
 * stdout as JSON.
 *
 * Vitest's renderer project runs on the `threads` pool, where `process.env` is a per-worker copy:
 * assigning `process.env.TZ` at runtime never reaches the C++ `tzset` that would move the clock,
 * so the process stays pinned to the host's zone no matter what the test sets. A child process is
 * the only way to prove timezone-dependent code on a CI runner that sits at UTC, where a timezone
 * bug and its fix can otherwise look identical.
 *
 * `script` must end with `process.stdout.write(JSON.stringify(result))`. Any module it imports by
 * path must itself be import-free (or import only other import-free modules) — bare `node` type-
 * strips on import but does not resolve the project's path aliases or extensionless specifiers.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the type parameter is the caller's assertion about data crossing an untyped boundary (JSON, IPC, mock lookup) or a type-level equality check
export function runInTz<T>(tz: string, script: string): T {
  const out = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8'
  })
  return JSON.parse(out)
}

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..')

/**
 * `runInTz` for a module that imports through the renderer's path aliases or extensionless
 * specifiers: the child loads `tsx`, which resolves them from `tsconfig.web.json`.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the type parameter is the caller's assertion about data crossing an untyped boundary (JSON, IPC, mock lookup) or a type-level equality check
export function runTsInTz<T>(tz: string, script: string): T {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', script],
    {
      cwd: APP_ROOT,
      env: { ...process.env, TZ: tz, TSX_TSCONFIG_PATH: 'tsconfig.web.json' },
      encoding: 'utf8'
    }
  )
  return JSON.parse(out)
}
