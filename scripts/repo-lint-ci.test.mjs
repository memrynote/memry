import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// Root `pnpm lint` runs in two jobs only, each gated on the diff: Desktop CI's `Static checks` (the
// `electron` regex of the ci-tier action, minus docs and landing) and Desktop Tauri CI's (the `include`
// regex of its plan job). A PR that touches only files neither regex names lints nothing, and a lint
// error it merges fails `Lint` for every other PR (#7711, #7721). Repo lint (repo-lint.yml) covers the
// rest. These cases derive every tracked file oxlint lints and fail for one no lint job starts on.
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
    .replace(/\*\*\//g, '\x01')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*')
    .replaceAll('\x01', '(?:.*/)?')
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
      const plan = capture(
        tauriCi,
        /^  plan:\n((?: {4}.*\n|\n)+)/m,
        'the Desktop Tauri CI plan job'
      )
      const include = new RegExp(
        capture(
          plan,
          /^ {8}id: paths\n {8}uses: \.\/\.github\/actions\/paths-changed\n {8}with:\n(?: {10}.*\n)*? {10}include: '([^'\n]+)'$/m,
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

// Every tracked file oxlint lints: its extensions, less the `ignorePatterns` of oxlint.config.mts.
function lintedFiles() {
  const config = read('oxlint.config.mts')
  const block = capture(
    config,
    /ignorePatterns: \[\n([\s\S]*?)\n {2}\],/,
    'the oxlint ignorePatterns'
  )
  const ignored = Array.from(
    block.replace(/^\s*\/\/.*$/gm, '').matchAll(/'([^'\n]+)'/g),
    ([, glob]) => globToRegExp(glob)
  )
  const tracked = spawnSync('git', ['ls-files', '-z'], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 1 << 28
  })
  assert.equal(tracked.status, 0, tracked.stderr)
  return tracked.stdout
    .split('\0')
    .filter((file) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file))
    .filter((file) => !ignored.some((glob) => glob.test(file)))
}

// The part of the tree a missing job leaves unlinted: two path segments, or a root file.
const treeOf = (file) => (file.includes('/') ? file.split('/').slice(0, 2).join('/') : file)

// The Lint step of repo-lint.yml, whole: problems that leave it green without linting.
function lintStepProblems(workflow) {
  const problems = []
  const step = /^ {6}- name: Lint\n((?: {8,}.*\n|\n)*)/m.exec(workflow)?.[1]
  if (step === undefined) return ['no `Lint` step']
  const run =
    '        run: |\n          pnpm --filter @memry/extension exec wxt prepare\n          pnpm lint\n'
  if (step.replace(/\n+$/, '\n') !== run)
    problems.push('the Lint step is not exactly the two commands')
  if (/^\s+if:|continue-on-error/m.test(workflow)) problems.push('an `if` or `continue-on-error`')
  if (workflow.includes('||')) problems.push('a `||`')
  return problems
}

describe('every file root lint covers has a PR job that runs it', () => {
  it('the three lint jobs still run `pnpm lint`', () => {
    for (const job of lintJobs) assert.match(job.workflow, /^\s+pnpm lint$/m, job.name)
  })

  it('finds the files root lint covers', () => {
    const files = lintedFiles()
    for (const file of [
      'apps/landing/src/App.tsx',
      'packages/shared/src/index.ts',
      'oxlint.config.mts'
    ])
      assert.ok(files.includes(file), file)
    assert.ok(files.some((file) => file.startsWith('marketing/')))
    for (const prefix of ['apps/ios/', 'apps/raycast/', 'tools/oxlint/'])
      assert.ok(!files.some((file) => file.startsWith(prefix)), prefix)
  })

  it('starts a lint job for a diff in each file', () => {
    const uncovered = [
      ...new Set(
        lintedFiles()
          .filter((file) => !lintJobs.some((job) => job.starts(file)))
          .map(treeOf)
      )
    ]
    assert.deepEqual(
      uncovered,
      [],
      'a PR that touches only these paths starts no job that runs `pnpm lint`; add them to the ' +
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

  it('the Lint step lints: exactly the two commands, never skipped or tolerated', () => {
    assert.deepEqual(lintStepProblems(repoLint), [])
    const lint = '          pnpm lint\n'
    for (const mutated of [
      repoLint.replace('      - name: Lint\n', '      - name: Lint\n        if: false\n'),
      repoLint.replace(
        '      - name: Lint\n',
        '      - name: Lint\n        continue-on-error: true\n'
      ),
      repoLint.replace(lint, '          true || pnpm lint\n'),
      repoLint.replace(lint, '          pnpm lint --help\n')
    ]) {
      assert.notEqual(mutated, repoLint)
      assert.notDeepEqual(lintStepProblems(mutated), [])
    }
  })
})
