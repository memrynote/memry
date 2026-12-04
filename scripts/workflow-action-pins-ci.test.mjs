import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { it } from 'node:test'

// A tag or branch ref (`@v2`, `@stable`) can be moved by whoever controls the action's repo, and the
// next run executes the new code with this repo's secrets and caches. A commit SHA cannot move. So
// every third-party action in these files is pinned to a full SHA with the version as a comment.
// GitHub's own `actions/*` and the repo's local `./` actions are outside this check.
const repo = new URL('..', import.meta.url).pathname
const files = [
  '.github/workflows/nightly-proptest.yml',
  '.github/workflows/sync-server-ci.yml',
  '.github/workflows/turbo-cache.yml',
  '.github/workflows/landing-ci.yml',
  '.github/workflows/react-doctor.yml',
  '.github/actions/sccache/action.yml'
]

const usesLine = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/

function thirdPartyUses(file) {
  return readFileSync(join(repo, file), 'utf8')
    .split('\n')
    .map((line, i) => ({ match: usesLine.exec(line), line: i + 1 }))
    .filter(({ match }) => match && !match[1].startsWith('./') && !match[1].startsWith('actions/'))
    .map(({ match, line }) => ({ ref: match[1], rest: match[2], where: `${file}:${line}` }))
}

it('pins every third-party action in the nightly, sync and cache workflows to a commit SHA', () => {
  const uses = files.flatMap(thirdPartyUses)
  assert.ok(uses.length > 0, 'expected third-party actions in the checked files')
  const floating = uses
    .filter(({ ref, rest }) => !/@[0-9a-f]{40}$/.test(ref) || !/^\s+#\s*\S/.test(rest))
    .map(({ ref, where }) => `${where} ${ref}`)
  assert.deepEqual(floating, [], 'pin to `owner/repo@<40-char sha> # <version>`')
})
