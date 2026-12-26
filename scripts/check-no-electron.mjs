#!/usr/bin/env node
/**
 * Fails when an Electron leftover is tracked after the Tauri cutover (#3560
 * section 7): a path of the deleted Electron app or packages, or a line naming
 * Electron, Playwright or the `window.api` bridge.
 *
 *   node scripts/check-no-electron.mjs          scan every tracked file
 *   node scripts/check-no-electron.mjs --seed   print an allowlist draft
 *
 * Every hit prints as `file:line pattern` (`file (path) pattern` for a path
 * hit). A hit that must stay goes into `scripts/check-no-electron.allowlist.json`
 * as `{ "path", "pattern", "reason" }`:
 * - `path` is a glob (`*` within a segment, `**` across segments) and also
 *   covers everything under a matching directory.
 * - `pattern` is the pattern name as printed; omit it to cover every pattern.
 * - `reason` is required. An entry without one fails, and so does an entry
 *   that no longer matches any hit.
 *
 * Seeding (Step 43): `node scripts/check-no-electron.mjs --seed >
 * scripts/check-no-electron.allowlist.json`, then write a reason into each
 * entry, or delete the file the entry names. Seeded reasons are empty, so the
 * guard fails until each one is written.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Anchored to this file, not the caller's cwd, so a run from `crates/` still
// scans the whole repo (the lesson recorded in check-line-ceilings.mjs).
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const ALLOWLIST_PATH = 'scripts/check-no-electron.allowlist.json'

const DELETED_PACKAGES =
  'app-core|rpc|storage-data|storage-vault|sync-client|sync-core|domain-notes|domain-inbox|importers|db-schema'

export const PATH_PATTERNS = [
  { name: '^apps/desktop-tauri/', regex: /^apps\/desktop-tauri\// },
  {
    name: `^packages/(${DELETED_PACKAGES})/`,
    regex: new RegExp(`^packages/(${DELETED_PACKAGES})/`)
  },
  { name: 'electron-builder', regex: /electron-builder/ },
  { name: 'electron.vite', regex: /electron.vite/ },
  { name: 'playwright.config', regex: /playwright\.config/ },
  { name: 'electron', regex: /electron/i }
]

export const CONTENT_PATTERNS = [
  { name: '@memry/desktop-tauri', regex: /@memry\/desktop-tauri/ },
  { name: 'desktop-tauri', regex: /desktop-tauri/ },
  { name: 'apps/desktop/src/main', regex: /apps\/desktop\/src\/main/ },
  { name: 'apps/desktop/src/preload', regex: /apps\/desktop\/src\/preload/ },
  // `\b` keeps `window.apiKey` and the like out; the bridge is `window.api`.
  { name: 'window.api', regex: /window\.api\b/ },
  { name: 'electron-vite', regex: /electron-vite/ },
  { name: 'ELECTRON_RUN_AS_NODE', regex: /ELECTRON_RUN_AS_NODE/ },
  { name: "from 'electron'", regex: /from\s+['"]electron['"]/ },
  { name: '@playwright/test', regex: /@playwright\/test/ },
  { name: 'playwright-memry', regex: /playwright-memry/ },
  { name: '@memry/app-core', regex: /@memry\/app-core/ },
  { name: '@memry/rpc', regex: /@memry\/rpc/ },
  { name: '@memry/sync-client', regex: /@memry\/sync-client/ }
]

// The guard, its test and its allowlist spell out every pattern and carry
// `electron` in their names.
const SELF = new Set([
  'scripts/check-no-electron.mjs',
  'scripts/check-no-electron.test.mjs',
  ALLOWLIST_PATH
])

// Content is not scanned here; path patterns still apply.
const CONTENT_SKIP = [
  'pnpm-lock.yaml',
  'release-notes/**',
  'apps/ios/SpikeEvidence/**',
  'packages/contracts/test-vectors/**',
  'apps/landing/src/lib/blog.ts',
  // Docs pages and historical growth memos are not kept in step with the code.
  'apps/docs/src/**',
  'marketing/growth/**'
].map(globRegex)

// History in these trees stays: lines that mention `electron-final` or sit in
// a comment are not scanned.
const HISTORY_TREES = [
  'crates/**',
  'apps/ios/**',
  'packages/contracts/**',
  'packages/swift/**',
  'packages/kotlin/**'
].map(globRegex)
const COMMENT_LINE = /^(\/\/|\/\*|\*|#(?!\[)|<!--|--)/

function escapeRegex(text) {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}

/** `*` stays within a path segment, `**` crosses segments, and a match also covers everything under it. */
export function globRegex(glob) {
  const source = glob
    .split('**')
    .map((part) => part.split('*').map(escapeRegex).join('[^/]*'))
    .join('.*')
  return new RegExp(`^${source}(/.*)?$`)
}

/** Git's own test: a NUL byte in the first 8000 bytes means binary. */
function isBinary(bytes) {
  return bytes.subarray(0, 8000).includes(0)
}

/**
 * @param {{ files: string[], read: (file: string) => Buffer | null, allowlist: unknown[] }} input
 *   `read` returns null for a tracked file with no text on disk.
 * @returns {{ violations: { file: string, line: number | null, pattern: string }[], problems: string[] }}
 */
export function checkNoElectron({ files, read, allowlist }) {
  const problems = []
  const entries = allowlist.map((entry, index) => {
    const label = `allowlist entry ${index} (${entry?.path ?? 'no path'})`
    if (typeof entry?.path !== 'string' || entry.path === '')
      problems.push(`${label}: missing path`)
    if (typeof entry?.reason !== 'string' || entry.reason.trim() === '') {
      problems.push(`${label}: missing reason`)
    }
    return { entry, label, matcher: globRegex(String(entry?.path ?? '')), used: false }
  })

  const violations = []
  const report = (violation) => {
    const covering = entries.filter(
      ({ entry, matcher }) =>
        matcher.test(violation.file) &&
        (entry?.pattern === undefined || entry.pattern === violation.pattern)
    )
    for (const covered of covering) covered.used = true
    if (covering.length === 0) violations.push(violation)
  }

  for (const file of files) {
    if (SELF.has(file)) continue
    for (const { name, regex } of PATH_PATTERNS) {
      if (regex.test(file)) report({ file, line: null, pattern: name })
    }
    if (CONTENT_SKIP.some((skip) => skip.test(file))) continue
    const bytes = read(file)
    if (bytes === null) {
      // Its content is unknown, so an entry that covers it cannot be called stale. The full
      // checkout in CI still can.
      for (const entry of entries) if (entry.matcher.test(file)) entry.used = true
      continue
    }
    if (isBinary(bytes)) continue
    const historyTree = HISTORY_TREES.some((tree) => tree.test(file))
    bytes
      .toString('utf8')
      .split('\n')
      .forEach((text, index) => {
        if (historyTree && (text.includes('electron-final') || COMMENT_LINE.test(text.trim()))) {
          return
        }
        for (const { name, regex } of CONTENT_PATTERNS) {
          if (regex.test(text)) report({ file, line: index + 1, pattern: name })
        }
      })
  }

  for (const { used, label } of entries) {
    if (!used) problems.push(`${label}: matches nothing; delete the entry`)
  }
  return { violations, problems }
}

export function gitFiles(root) {
  // The repo's file list is over 1 MiB, execFileSync's default maxBuffer (ENOBUFS).
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
    .split('\0')
    .filter(Boolean)
}

export function formatViolation({ file, line, pattern }) {
  return line === null ? `${file} (path) ${pattern}` : `${file}:${line} ${pattern}`
}

function readTracked(root, file) {
  try {
    return readFileSync(join(root, file))
  } catch (error) {
    // Left out by a sparse checkout (agent worktrees skip `marketing/`), deleted from the working
    // tree but still in the index, or a tracked symlink to a directory: there is no text to scan.
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return null
    throw error
  }
}

function main(argv) {
  const files = gitFiles(repoRoot)
  const read = (file) => readTracked(repoRoot, file)

  if (argv.includes('--seed')) {
    const { violations } = checkNoElectron({ files, read, allowlist: [] })
    const seen = new Set()
    const draft = []
    for (const { file, pattern } of violations) {
      const key = `${file}\0${pattern}`
      if (seen.has(key)) continue
      seen.add(key)
      draft.push({ path: file, pattern, reason: '' })
    }
    process.stdout.write(`${JSON.stringify(draft, null, 2)}\n`)
    return 0
  }

  const allowlist = JSON.parse(readFileSync(join(repoRoot, ALLOWLIST_PATH), 'utf8'))
  if (!Array.isArray(allowlist)) {
    console.error(`check-no-electron: ${ALLOWLIST_PATH} must hold a JSON array`)
    return 1
  }
  const { violations, problems } = checkNoElectron({ files, read, allowlist })
  for (const violation of violations) console.error(formatViolation(violation))
  for (const problem of problems) console.error(problem)
  if (violations.length > 0 || problems.length > 0) {
    console.error(
      `check-no-electron: ${violations.length} Electron leftover(s), ${problems.length} allowlist problem(s). ` +
        `Remove the leftover, or allowlist it with a reason (see the header of scripts/check-no-electron.mjs).`
    )
    return 1
  }
  console.log(`check-no-electron: passed (${files.length} tracked files)`)
  return 0
}

// realpath: a symlinked path (macOS `/var` -> `/private/var`) still counts as a direct run.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
