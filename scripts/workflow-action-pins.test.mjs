import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'

// These workflows hold publish and deploy secrets (store upload keys, Cloudflare credentials, the
// App Store Connect key, a contents:write token). A third-party action referenced by a tag or branch
// runs whatever its owner moves that ref to, with those secrets in reach. So every third-party action
// in them is pinned to a full commit SHA, with the version it was resolved from in a trailing comment.
// GitHub-owned actions/* and local ./ actions are trusted and stay on tags.
const repo = new URL('..', import.meta.url).pathname
const files = [
  '.github/workflows/publish-extension.yml',
  '.github/workflows/publish-release.yml',
  '.github/workflows/release-drafter.yml',
  '.github/workflows/signpath-test.yml',
  '.github/workflows/sync-server-deploy-production.yml',
  '.github/workflows/sync-server-deploy-staging.yml',
  '.github/workflows/ios-testflight.yml'
]
const uses = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/
const pinned = /^[^@\s]+@[0-9a-f]{40}$/

it('pins every third-party action in secret-bearing workflows to a commit SHA', () => {
  const unpinned = []
  for (const file of files) {
    readFileSync(join(repo, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const match = uses.exec(line)
        if (!match) return
        const [, ref, rest] = match
        if (ref.startsWith('actions/') || ref.startsWith('./')) return
        if (!pinned.test(ref) || !/^\s+#\s*\S/.test(rest)) unpinned.push(`${file}:${i + 1} ${ref}`)
      })
  }
  assert.deepEqual(unpinned, [], 'pin to <owner>/<repo>@<40-char sha> # <version>')
})
