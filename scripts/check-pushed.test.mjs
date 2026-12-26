import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

const checkPushed = new URL('./check-pushed.mjs', import.meta.url).pathname
const oxfmtConfig = readFileSync(new URL('../.oxfmtrc.jsonc', import.meta.url))
const zeroSha = '0'.repeat(40)

// The env fixture check-staged-secrets.test.mjs flags as high-risk-secret-assignment.
const secretEnv = 'LOG_LEVEL=info\nAPI_TOKEN=a1b2c3d4e5f67890abcdef\n'
const cleanEnv = 'LOG_LEVEL=info\n'
const formattedTs = "export const greeting = 'hello'\n"
const unformattedTs = 'export const greeting = "hello";\n'

// Isolated from the user's git config, so no hooks, signing or default branch leak in.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

function makeRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'check-pushed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: gitEnv }).toString().trim()
  const write = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), content)
    }
  }
  const commit = (files, message = 'change') => {
    write(files)
    git('add', '--', ...Object.keys(files))
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  const run = (...args) => {
    const result = spawnSync(process.execPath, [checkPushed, ...args], {
      cwd: dir,
      env: gitEnv,
      encoding: 'utf8'
    })
    return { status: result.status, stderr: result.stderr }
  }

  git('init', '-q', '-b', 'main')
  const base = commit({ '.oxfmtrc.jsonc': oxfmtConfig, 'README.txt': 'base\n' }, 'base')
  return { dir, git, write, commit, run, base }
}

describe('check-pushed secret scan', () => {
  it('refuses a pushed commit that adds a secret and names file:line and rule', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'deploy/service.env': secretEnv })

    const { status, stderr } = repo.run('origin', head, repo.base)

    assert.equal(status, 1)
    assert.match(stderr, /deploy\/service\.env:2 high-risk-secret-assignment/)
  })

  it('passes a pushed commit with no secret and formatted files', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'deploy/service.env': cleanEnv, 'src/greeting.ts': formattedTs })

    assert.deepEqual(repo.run('origin', head, repo.base), { status: 0, stderr: '' })
  })
})

describe('check-pushed reads the pushed commit, not the working tree', () => {
  it('refuses a secret committed in the pushed commit even when the working tree removed it', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'deploy/service.env': secretEnv })
    repo.write({ 'deploy/service.env': cleanEnv })

    const { status, stderr } = repo.run('origin', head, repo.base)

    assert.equal(status, 1)
    assert.match(stderr, /deploy\/service\.env:2 high-risk-secret-assignment/)
  })

  it('passes a clean pushed commit even when the working tree adds a secret', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'deploy/service.env': cleanEnv })
    repo.write({ 'deploy/service.env': secretEnv })

    assert.equal(repo.run('origin', head, repo.base).status, 0)
  })
})

describe('check-pushed format check', () => {
  it('refuses an unformatted file in the pushed range and lists it', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'src/greeting.ts': unformattedTs })

    const { status, stderr } = repo.run('origin', head, repo.base)

    assert.equal(status, 1)
    assert.match(stderr, /not formatted:\n\n {2}src\/greeting\.ts\n/)
  })

  it('passes a formatted file in the pushed range', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'src/greeting.ts': formattedTs })

    assert.equal(repo.run('origin', head, repo.base).status, 0)
  })

  it('leaves out an unformatted file the push did not touch', (t) => {
    const repo = makeRepo(t)
    const tip = repo.commit({ 'src/legacy.ts': unformattedTs }, 'legacy')
    const head = repo.commit({ 'src/greeting.ts': formattedTs })

    assert.equal(repo.run('origin', head, tip).status, 0)
  })
})

describe('check-pushed new ref (remote sha of all zeros)', () => {
  // The base branch already on the remote carries a secret; a new branch on top adds a clean file.
  function newBranchOverSecretBase(t) {
    const repo = makeRepo(t)
    const remoteTip = repo.commit({ 'deploy/legacy.env': secretEnv }, 'already pushed')
    repo.git('update-ref', 'refs/remotes/origin/main', remoteTip)
    repo.git('switch', '-q', '-c', 'feature')
    const head = repo.commit({ 'src/greeting.ts': formattedTs })
    return { repo, head }
  }

  it('scans only commits not on any <remote>/* tracking ref', (t) => {
    const { repo, head } = newBranchOverSecretBase(t)
    repo.git('remote', 'add', 'origin', join(repo.dir, 'missing.git'))

    assert.equal(repo.run('origin', head, zeroSha).status, 0)
  })

  it('scans every commit when the remote is a URL with no tracking refs', (t) => {
    const { repo, head } = newBranchOverSecretBase(t)

    const { status, stderr } = repo.run(join(repo.dir, 'missing.git'), head, zeroSha)

    assert.equal(status, 1)
    assert.match(stderr, /deploy\/legacy\.env:2 high-risk-secret-assignment/)
  })
})

describe('check-pushed merge commits', () => {
  // `feature` is pushed at featureTip; `origin/other` already holds a secret the merge brings in.
  function featureMergingOther(t) {
    const repo = makeRepo(t)
    repo.git('switch', '-q', '-c', 'other')
    const otherTip = repo.commit({ 'deploy/other.env': secretEnv }, 'other')
    repo.git('update-ref', 'refs/remotes/origin/other', otherTip)
    repo.git('remote', 'add', 'origin', join(repo.dir, 'missing.git'))
    repo.git('switch', '-q', '-c', 'feature', repo.base)
    const featureTip = repo.commit({ 'src/greeting.ts': formattedTs }, 'feature')
    return { repo, featureTip }
  }

  it('leaves out the paths a clean merge takes from a parent', (t) => {
    const { repo, featureTip } = featureMergingOther(t)
    repo.git('merge', '-q', '--no-ff', '--no-edit', 'other')
    const head = repo.git('rev-parse', 'HEAD')

    assert.equal(repo.run('origin', head, featureTip).status, 0)
  })

  it('refuses a secret written during the merge itself', (t) => {
    const { repo, featureTip } = featureMergingOther(t)
    repo.git('merge', '-q', '--no-ff', '--no-commit', 'other')
    const head = repo.commit({ 'deploy/merge.env': secretEnv }, 'merge other')

    const { status, stderr } = repo.run('origin', head, featureTip)

    assert.equal(status, 1)
    assert.match(stderr, /deploy\/merge\.env:2 high-risk-secret-assignment/)
    assert.doesNotMatch(stderr, /deploy\/other\.env/)
  })
})

describe('check-pushed binary paths', () => {
  it('skips a media path even when its bytes read as a secret', (t) => {
    const repo = makeRepo(t)
    const head = repo.commit({ 'assets/logo.png': secretEnv })

    assert.equal(repo.run('origin', head, repo.base).status, 0)
  })
})

describe('check-pushed usage', () => {
  it('exits 2 with usage when an argument is missing', (t) => {
    const repo = makeRepo(t)

    const { status, stderr } = repo.run('origin', repo.base)

    assert.equal(status, 2)
    assert.match(stderr, /^Usage: node scripts\/check-pushed\.mjs/)
  })
})
