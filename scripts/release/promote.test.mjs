import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { promoteRelease } from './promote.mjs'

const TAG = 'v2026-12-02'

/**
 * GitHub as the gh CLI sees it: one canary with one asset, a release list, and every `gh` call
 * recorded. `fail` names the calls that error, by their first workflow or `PATCH`.
 */
function fakeGitHub({ fail = [] } = {}) {
  const bytes = Buffer.from('canary bytes')
  const release = {
    databaseId: 42,
    isDraft: false,
    isPrerelease: true,
    tagName: TAG,
    url: `https://github.com/o/r/releases/tag/${TAG}`
  }
  const releases = [
    { isLatest: true, tagName: 'v2026-12-01' },
    { isLatest: false, tagName: TAG }
  ]
  const calls = []
  const gh = {
    json(args) {
      calls.push(args)
      if (args[0] === 'release' && args[1] === 'view') return { ...release }
      if (args[0] === 'release' && args[1] === 'list')
        return releases.map((entry) => ({ ...entry }))
      assert.equal(args.at(-1), 'repos/o/r/releases/42/assets?per_page=100')
      return [
        [
          {
            digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
            id: 1,
            name: 'latest.yml',
            size: bytes.length
          }
        ]
      ]
    },
    run(args) {
      calls.push(args)
      if (args[0] === 'release' && args[1] === 'download') {
        writeFileSync(path.join(args.at(-1), 'latest.yml'), bytes)
        return
      }
      if (args.includes('PATCH')) {
        if (fail.includes('PATCH')) throw new Error('gh api PATCH failed')
        release.isPrerelease = false
        for (const entry of releases) entry.isLatest = entry.tagName === TAG
        return
      }
      if (fail.includes(args[2])) throw new Error(`gh workflow run ${args[2]} failed`)
    }
  }
  return { calls, gh, release, releases }
}

const patches = (calls) => calls.filter((args) => args.includes('PATCH'))
const workflows = (calls) => calls.filter((args) => args[0] === 'workflow').map((args) => args[2])

function withStateRoot(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'promote-'))
  return Promise.resolve(fn(dir)).finally(() => rmSync(dir, { force: true, recursive: true }))
}

const promote = (world, stateRoot, { verify = () => {} } = {}) =>
  promoteRelease(
    { tag: TAG, yes: true },
    {
      confirm: async () => true,
      gh: world.gh,
      log: () => {},
      repo: 'o/r',
      stamp: () => {},
      stateRoot,
      verify
    }
  )

const progressOf = (stateRoot) => {
  const file = path.join(stateRoot, TAG, 'promote-progress.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

describe('pnpm release -- --promote', () => {
  it('verifies, PATCHes once, dispatches the cask and Discord, and records each', () =>
    withStateRoot(async (stateRoot) => {
      const world = fakeGitHub()
      let verified = 0
      await promote(world, stateRoot, { verify: () => (verified += 1) })

      assert.equal(verified, 1)
      assert.equal(patches(world.calls).length, 1)
      assert.deepEqual(workflows(world.calls), ['publish-homebrew-cask.yml', 'discord-release.yml'])
      assert.deepEqual(progressOf(stateRoot), { cask: true, discord: true, promoted: true })
      assert.deepEqual(readdirSync(path.join(stateRoot, TAG)).toSorted(), [
        'promote',
        'promote-progress.json'
      ])
    }))

  it('sends no PATCH when a newer release became latest during the verify', () =>
    withStateRoot(async (stateRoot) => {
      const world = fakeGitHub()
      const hotfix = () => {
        for (const entry of world.releases) entry.isLatest = false
        world.releases.push({ isLatest: true, tagName: 'v2026-12-03' })
      }

      await assert.rejects(
        promote(world, stateRoot, { verify: hotfix }),
        /latest release v2026-12-03 .* is newer than v2026-12-02/
      )
      assert.deepEqual(patches(world.calls), [])
      assert.deepEqual(workflows(world.calls), [])
      assert.equal(progressOf(stateRoot), null)
    }))

  it('records nothing when the PATCH fails, so a rerun promotes from the start', () =>
    withStateRoot(async (stateRoot) => {
      const world = fakeGitHub({ fail: ['PATCH'] })

      await assert.rejects(promote(world, stateRoot), /gh api PATCH failed/)
      assert.equal(progressOf(stateRoot), null)
      assert.deepEqual(workflows(world.calls), [])
    }))

  it('keeps a failed dispatch owed, and the rerun sends only that one', () =>
    withStateRoot(async (stateRoot) => {
      const world = fakeGitHub({ fail: ['discord-release.yml'] })
      await promote(world, stateRoot)
      assert.deepEqual(progressOf(stateRoot), { cask: true, discord: false, promoted: true })

      const calls = []
      const rerun = {
        gh: {
          json: (args) => (calls.push(args), world.gh.json(args)),
          run: (args) => void calls.push(args)
        }
      }
      let verified = 0
      await promote(rerun, stateRoot, { verify: () => (verified += 1) })

      assert.equal(verified, 0)
      assert.deepEqual(patches(calls), [])
      assert.deepEqual(workflows(calls), ['discord-release.yml'])
      assert.deepEqual(progressOf(stateRoot), { cask: true, discord: true, promoted: true })
    }))
})
