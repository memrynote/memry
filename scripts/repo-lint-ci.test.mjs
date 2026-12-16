import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// Root `pnpm lint` runs in two jobs only, each gated on the diff: Desktop CI's `Static checks` (the
// `electron` regex of the ci-tier action, minus docs and landing) and Desktop Tauri CI's (the `include`
// regex of its plan job). A PR that touches only a linted tree neither regex names lints nothing, and
// a lint error it merges fails `Lint` for every other PR (#7711, #7721). Repo lint (repo-lint.yml)
// covers the rest. These cases derive the linted trees and fail for one no lint job starts on.
const repo = new URL('..', import.meta.url).pathname
const read = (path) => readFileSync(join(repo, path), 'utf8')

const desktopCi = read('.github/workflows/desktop-ci.yml')
const tauriCi = read('.github/workflows/desktop-tauri-ci.yml')
const repoLint = read('.github/workflows/repo-lint.yml')
const tier = read('.github/actions/ci-tier/tier.sh')

function capture(text, pattern, what) {
  const match = pattern.exec(text)
  assert.ok(match, `${what} not found; update scripts/repo-lint-ci.test.mjs with its new shape`)
  return match[1]
}

function globToRegExp(glob) {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*')
  return new RegExp(`^${body}$`)
}

const repoLintPaths = Array.from(
  repoLint
    .slice(repoLint.indexOf('pull_request:'), repoLint.indexOf('permissions:'))
    .matchAll(/^\s+- '([^']+)'$/gm),
  ([, path]) => path
)

// Each lint job, as the files whose diff starts it.
const lintJobs = [
  {
    workflow: desktopCi,
    name: 'Desktop CI',
    starts: (() => {
      const include = new RegExp(
        capture(
          tier,
          /electron=false\n\s+if printf[^\n]*grep -E '([^']+)'/,
          'the tier `electron` regex'
        )
      )
      const exclude = new RegExp(
        capture(desktopCi, /exclude: '([^']+)'/, 'the Desktop CI docs exclude')
      )
      return (file) => include.test(file) && !exclude.test(file)
    })()
  },
  {
    workflow: tauriCi,
    name: 'Desktop Tauri CI',
    starts: (() => {
      const include = new RegExp(
        capture(
          tauriCi,
          /include: '(\^\(apps\/desktop-tauri\/[^']+)'/,
          'the Desktop Tauri CI include regex'
        )
      )
      return (file) => include.test(file)
    })()
  },
  {
    workflow: repoLint,
    name: 'Repo lint',
    starts: (file) => repoLintPaths.some((glob) => globToRegExp(glob).test(file))
  }
]

// The workspace's top-level trees (pnpm-workspace.yaml), less those oxlint.config.mts ignores whole.
function lintedTrees() {
  const workspace = read('pnpm-workspace.yaml')
  const roots = Array.from(workspace.matchAll(/^ {2}- '?([a-z]+)\/\*'?$/gm), ([, root]) => root)
  const ignored = new Set(
    Array.from(read('oxlint.config.mts').matchAll(/'([a-z]+\/[^/']+)\/\*\*'/g), ([, tree]) => tree)
  )
  const tracked = spawnSync('git', ['ls-files', '--', ...roots], { cwd: repo, encoding: 'utf8' })
  assert.equal(tracked.status, 0, tracked.stderr)
  const trees = new Set(
    tracked.stdout
      .split('\n')
      .map((file) => file.split('/').slice(0, 2).join('/'))
      .filter((tree) => tree.includes('/') && !ignored.has(tree))
  )
  return [...trees].toSorted((a, b) => a.localeCompare(b))
}

describe('every linted tree has a PR job that runs root lint', () => {
  it('the three lint jobs still run `pnpm lint`', () => {
    for (const job of lintJobs) assert.match(job.workflow, /^\s+pnpm lint$/m, job.name)
  })

  it('finds the trees root lint covers', () => {
    const trees = lintedTrees()
    for (const tree of ['apps/desktop', 'apps/landing', 'packages/shared'])
      assert.ok(trees.includes(tree), tree)
    for (const tree of ['apps/ios', 'apps/raycast']) assert.ok(!trees.includes(tree), tree)
  })

  it('starts a lint job for a diff in each tree', () => {
    const uncovered = lintedTrees().filter(
      (tree) => !lintJobs.some((job) => job.starts(`${tree}/src/probe.ts`))
    )
    assert.deepEqual(
      uncovered,
      [],
      'a PR that touches only these trees starts no job that runs `pnpm lint`; add them to the ' +
        'pull_request paths of .github/workflows/repo-lint.yml'
    )
  })

  it('starts on every root lint input', () => {
    for (const path of [
      'oxlint.config.mts',
      'scripts/lint-baseline.json',
      'tools/oxlint/**',
      'package.json',
      'pnpm-lock.yaml'
    ])
      assert.ok(repoLintPaths.includes(path), path)
  })

  it('installs like Desktop CI: frozen lockfile, extension prepared before lint', () => {
    const install = repoLint.indexOf('pnpm install --frozen-lockfile --ignore-scripts')
    const prepare = repoLint.indexOf('pnpm --filter @memry/extension exec wxt prepare')
    const lint = repoLint.indexOf('\n          pnpm lint')
    assert.ok(install > 0 && prepare > install && lint > prepare)
  })
})
