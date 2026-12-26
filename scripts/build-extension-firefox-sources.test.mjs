import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// The AMO source-review zip (publish-extension.yml) must let a reviewer rebuild the
// extension from a 3-package install. If the extension gains a workspace dependency
// the builder does not ship, the zip installs but no longer builds, and AMO rejects it.

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const SCRIPT = 'build-extension-firefox-sources.mjs'
const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']

const git = (args) =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

function hasTool(name) {
  try {
    execFileSync(name, ['-v'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function workspacePackages(workspaceYaml) {
  const block = workspaceYaml.match(/^packages:\n((?:[ \t]+-.*\n)+)/m)
  assert.ok(block, 'pnpm-workspace.yaml has no `packages:` list')
  return block[1]
    .split('\n')
    .map((line) => line.replace(/^[ \t]+-[ \t]*/, '').replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

// The script archives HEAD, so the closure is read from HEAD too.
function extensionClosureAtHead() {
  const globs = workspacePackages(git(['show', 'HEAD:pnpm-workspace.yaml']))
  const roots = globs
    .filter((g) => !g.startsWith('!') && g.endsWith('/*'))
    .map((g) => g.slice(0, -2))
  const dirByName = new Map()
  const manifests = new Map()
  for (const file of git(['ls-tree', '-r', '--name-only', 'HEAD', '--', ...roots]).split('\n')) {
    const match = file.match(/^([^/]+\/[^/]+)\/package\.json$/)
    if (!match || !roots.includes(match[1].split('/')[0])) continue
    const manifest = JSON.parse(git(['show', `HEAD:${file}`]))
    dirByName.set(manifest.name, match[1])
    manifests.set(match[1], manifest)
  }

  const closure = new Set()
  const queue = ['apps/extension']
  while (queue.length > 0) {
    const dir = queue.shift()
    if (closure.has(dir)) continue
    closure.add(dir)
    for (const field of DEP_FIELDS) {
      for (const [name, range] of Object.entries(manifests.get(dir)[field] ?? {})) {
        if (!String(range).startsWith('workspace:')) continue
        const depDir = dirByName.get(name)
        assert.ok(depDir, `${dir} depends on ${name} (${range}), which is not a workspace package`)
        queue.push(depDir)
      }
    }
  }
  return [...closure].toSorted((a, b) => a.localeCompare(b))
}

test(
  'the Firefox sources zip ships exactly the extension workspace closure',
  { skip: !(hasTool('zip') && hasTool('unzip')) && 'zip/unzip not installed' },
  () => {
    // Run the real script from a scratch root so its output stays out of the
    // checkout; GIT_DIR points its `git archive HEAD` at this repo.
    const scratch = mkdtempSync(path.join(tmpdir(), 'memry-ext-sources-test-'))
    try {
      mkdirSync(path.join(scratch, 'scripts'))
      copyFileSync(path.join(scriptDir, SCRIPT), path.join(scratch, 'scripts', SCRIPT))
      execFileSync(process.execPath, [path.join(scratch, 'scripts', SCRIPT)], {
        cwd: scratch,
        env: { ...process.env, GIT_DIR: git(['rev-parse', '--absolute-git-dir']).trim() },
        stdio: 'pipe'
      })
      const zip = path.join(scratch, 'apps/extension/.output/firefox-review-sources.zip')
      const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n')
      const workspaceYaml = execFileSync('unzip', ['-p', zip, 'pnpm-workspace.yaml'], {
        encoding: 'utf8'
      })

      const closure = extensionClosureAtHead()
      const shipped = entries
        .map((entry) => entry.match(/^([^/]+\/[^/]+)\/package\.json$/)?.[1])
        .filter(Boolean)
        .toSorted((a, b) => a.localeCompare(b))
      assert.deepEqual(shipped, closure, 'zipped workspace packages != extension workspace closure')
      assert.deepEqual(
        workspacePackages(workspaceYaml).toSorted((a, b) => a.localeCompare(b)),
        closure
      )
      assert.doesNotMatch(workspaceYaml, /^patchedDependencies:/m)
      assert.match(workspaceYaml, /^overrides:/m, 'trimming dropped the version overrides')
      assert.ok(entries.includes('SOURCE_CODE_REVIEW.md'), 'SOURCE_CODE_REVIEW.md missing')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
)
