import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

const prePushPath = new URL('../.husky/pre-push', import.meta.url).pathname
const prePush = readFileSync(prePushPath, 'utf8')

// Fake pnpm: the hook runs no pnpm script, so any call fails the push.
const fakePnpm = `#!/bin/sh
exit 1
`

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-'))
  const repo = join(root, 'repo')
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'pnpm'), fakePnpm)
  chmodSync(join(bin, 'pnpm'), 0o755)
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  execFileSync('git', ['init', '-q', '--bare', join(root, 'origin.git')])
  execFileSync('git', ['clone', '-q', join(root, 'origin.git'), repo], { stdio: 'pipe' })
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  const commit = (path, body) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), body)
    git('add', path)
    git('commit', '-q', '-m', path)
  }
  commit('README.md', 'base\n')
  git('push', '-q', 'origin', 'HEAD:main')
  git('fetch', '-q', 'origin')
  git('checkout', '-q', '-b', 'pre-push-fixture', 'origin/main')
  const runHook = () =>
    spawnSync('sh', [prePushPath], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    })
  return { root, git, commit, runHook }
}

describe('pre-push hook policy', () => {
  it('leaves lint, typecheck, and test suites to GitHub Actions', () => {
    assert.doesNotMatch(prePush, /MEMRY_HOOK_STRICT/)

    for (const command of [
      'pnpm repair:links',
      'pnpm check:contracts',
      'pnpm check:architecture',
      'pnpm typecheck:packages',
      'pnpm lint',
      'pnpm ipc:check',
      'pnpm typecheck:desktop',
      'pnpm test:desktop',
      'pnpm typecheck:sync-server',
      'pnpm test:sync-server'
    ]) {
      assert.doesNotMatch(prePush, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    }
  })

  it('pushes a code change that touches no docs', () => {
    const fx = makeFixture()
    try {
      fx.commit('apps/desktop/src/feature.ts', 'export const a = 1\n')
      fx.commit('apps/sync-server/src/route.ts', 'export const b = 1\n')
      const result = fx.runHook()
      assert.equal(result.status, 0, result.stderr)
    } finally {
      rmSync(fx.root, { recursive: true, force: true })
    }
  })
})
