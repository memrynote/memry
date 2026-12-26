import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const program = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'resolve-release-version.mjs'
)
// A kill for a hung child, not a performance bound: generous for a cold start on a loaded runner.
const SPAWN_TIMEOUT_MS = 60_000

// publish-release.yml runs this program on `gh release list --json tagName,isDraft,isPrerelease,createdAt`
// output and reads `tag` and `app_version` from GITHUB_OUTPUT.
describe('resolve-release-version CLI', () => {
  let dir
  let releasesFile
  let outputFile

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'resolve-release-version-'))
    releasesFile = path.join(dir, 'releases.json')
    outputFile = path.join(dir, 'github-output')
  })

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true })
  })

  function writeReleases(releases) {
    writeFileSync(releasesFile, JSON.stringify(releases))
  }

  /** Runs the program with only the env the workflow sets, so the runner's own env cannot leak in. */
  function run(args, { githubOutput } = {}) {
    const env = { PATH: process.env.PATH }
    if (process.env.SYSTEMROOT) env.SYSTEMROOT = process.env.SYSTEMROOT
    if (githubOutput) env.GITHUB_OUTPUT = githubOutput
    const result = spawnSync(process.execPath, [program, ...args], {
      encoding: 'utf8',
      env,
      timeout: SPAWN_TIMEOUT_MS
    })
    assert.equal(result.error, undefined)
    return result
  }

  function resolved(args) {
    const result = run(args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  it('resolves the first release of the day when no tag exists', () => {
    writeReleases([])
    assert.deepEqual(
      resolved(['--releases-file', releasesFile, '--date', '2026-05-02T10:00:00Z']),
      {
        appVersion: '2026.502.1',
        releaseIndex: 1,
        releaseName: 'Memry v2026-05-02',
        tag: 'v2026-05-02'
      }
    )
  })

  it('takes the next same-day suffix when that day is already tagged', () => {
    writeReleases([
      {
        createdAt: '2026-05-02T08:00:00Z',
        isDraft: false,
        isPrerelease: true,
        tagName: 'v2026-05-02'
      },
      {
        createdAt: '2026-05-01T08:00:00Z',
        isDraft: false,
        isPrerelease: false,
        tagName: 'v2026-05-01'
      }
    ])
    const result = resolved(['--releases-file', releasesFile, '--date', '2026-05-02T10:00:00Z'])
    assert.equal(result.tag, 'v2026-05-02.2')
    assert.equal(result.appVersion, '2026.502.2')
    assert.equal(result.releaseIndex, 2)
  })

  it('does not count the draft named by --ignore-tag', () => {
    writeReleases([{ createdAt: '2026-05-02T08:00:00Z', isDraft: true, tagName: 'v2026-05-02' }])
    const result = resolved([
      '--releases-file',
      releasesFile,
      '--ignore-tag',
      'v2026-05-02',
      '--date',
      '2026-05-02T10:00:00Z'
    ])
    assert.equal(result.tag, 'v2026-05-02')
    assert.equal(result.appVersion, '2026.502.1')
  })

  it('dates the release in --time-zone, which rolls 22:00Z into the next Istanbul day', () => {
    writeReleases([])
    const date = ['--releases-file', releasesFile, '--date', '2026-05-02T22:00:00Z']
    const istanbul = resolved([...date, '--time-zone', 'Europe/Istanbul'])
    assert.equal(istanbul.tag, 'v2026-05-03')
    assert.equal(istanbul.appVersion, '2026.503.1')
    assert.equal(resolved([...date, '--time-zone', 'UTC']).tag, 'v2026-05-02')
  })

  it('appends exactly tag, app_version, release_name and release_index to GITHUB_OUTPUT', () => {
    writeReleases([{ createdAt: '2026-05-02T08:00:00Z', isDraft: false, tagName: 'v2026-05-02' }])
    writeFileSync(outputFile, 'draft_tag=v2026-05-02\n')
    const result = run(['--releases-file', releasesFile, '--date', '2026-05-02T10:00:00Z'], {
      githubOutput: outputFile
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(
      readFileSync(outputFile, 'utf8'),
      [
        'draft_tag=v2026-05-02',
        'tag=v2026-05-02.2',
        'app_version=2026.502.2',
        'release_name=Memry v2026-05-02.2',
        'release_index=2',
        ''
      ].join('\n')
    )
  })

  const failures = [
    { args: () => ['--date', '2026-05-02T10:00:00Z'], message: /--releases-file is required/ },
    { args: (file) => ['--releases-file', file, '--bogus'], message: /Unknown argument: --bogus/ },
    { args: (file) => ['--releases-file', file, '--date', 'not-a-date'], message: /Invalid time/ },
    {
      args: (file) => ['--releases-file', file, '--time-zone', 'Mars/Base'],
      message: /Mars\/Base/
    },
    {
      args: (file) => ['--releases-file', file],
      message: /Release list JSON must be an array/,
      releases: { tagName: 'v2026-05-02' }
    }
  ]

  for (const { args, message, releases = [] } of failures) {
    it(`exits 2 and writes no output for ${message}`, () => {
      writeReleases(releases)
      const result = run(args(releasesFile), { githubOutput: outputFile })
      assert.equal(result.status, 2)
      assert.match(result.stderr, message)
      assert.equal(result.stdout, '')
      assert.equal(existsSync(outputFile), false)
    })
  }
})
