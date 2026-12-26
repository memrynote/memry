import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// apps/raycast is linted by the repo's oxlint only in Raycast CI, after `npm ci` resolves its types
// (#7720: root lint without them failed feat/tauri-v2 on three false positives). These cases pin
// both halves: root lint skips the folder, and every raycast diff runs the scoped lint.
const repo = new URL('..', import.meta.url).pathname
const workflow = readFileSync(join(repo, '.github/workflows/raycast-ci.yml'), 'utf8')

function lintedFiles(env) {
  const result = spawnSync(
    join(repo, 'node_modules/.bin/oxlint'),
    ['--format', 'json', 'apps/raycast/src'],
    { cwd: repo, encoding: 'utf8', env: { ...process.env, OXLINT_TYPE_AWARE: '0', ...env } }
  )
  // oxlint prints this, not JSON, when the ignore patterns leave no file.
  if (result.stdout.includes('No files found to lint')) return 0
  return JSON.parse(result.stdout).number_of_files
}

describe('apps/raycast lint scope', () => {
  it('root lint skips apps/raycast', () => {
    assert.equal(lintedFiles({ OXLINT_RAYCAST: '' }), 0)
  })

  it('OXLINT_RAYCAST=1 lints apps/raycast with the root config', () => {
    assert.ok(lintedFiles({ OXLINT_RAYCAST: '1' }) > 0)
  })
})

describe('Raycast CI runs the scoped repo lint', () => {
  const prPaths = new Set(
    Array.from(
      workflow
        .slice(workflow.indexOf('pull_request:'), workflow.indexOf('push:'))
        .matchAll(/^\s+- '([^']+)'$/gm),
      ([, path]) => path
    )
  )

  it('starts on raycast diffs and on every root lint input', () => {
    for (const path of [
      'apps/raycast/**',
      'oxlint.config.mts',
      'scripts/lint-baseline.json',
      'tools/oxlint/**',
      'package.json',
      'pnpm-lock.yaml'
    ])
      assert.ok(prPaths.has(path), path)
  })

  it('lints apps/raycast after npm ci, under OXLINT_RAYCAST=1, failing on warnings', () => {
    const install = workflow.indexOf('run: npm ci')
    const lint = workflow.indexOf('pnpm exec oxlint --deny-warnings apps/raycast')
    assert.ok(install > 0 && lint > install)
    assert.match(workflow.slice(install, lint), /OXLINT_RAYCAST: '1'/)
  })
})
