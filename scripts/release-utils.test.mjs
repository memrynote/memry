import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildHumanizedReleaseMarker } from './release-notes-utils.mjs'
import {
  appVersionFromReleaseTag,
  assertDraftReadyForDispatch,
  assertSameChannel,
  buildDateReleaseVersion,
  buildDiscordReleaseDispatchArgs,
  buildHomebrewCaskDispatchArgs,
  buildHumanizeReleaseArgs,
  buildPromoteReleaseArgs,
  extractWorkflowRunId,
  getReleaseListFields,
  parseReleaseArgs,
  planPromotion,
  selectDispatchedWorkflowRun,
  selectDraftRelease
} from './release-utils.mjs'
import { markStepDone, parseReleaseState } from './velopack-release-utils.mjs'

describe('release helpers', () => {
  it('builds publish-day date tags and semver-safe app versions', () => {
    const result = buildDateReleaseVersion({
      date: new Date('2026-05-08T10:00:00Z'),
      existingTags: [],
      timeZone: 'Europe/Istanbul'
    })

    assert.deepEqual(result, {
      appVersion: '2026.508.1',
      releaseIndex: 1,
      releaseName: 'Memry v2026-05-08',
      tag: 'v2026-05-08'
    })
  })

  it('uses the next same-day suffix when a publish-date tag already exists', () => {
    const result = buildDateReleaseVersion({
      date: new Date('2026-05-08T10:00:00Z'),
      existingTags: ['v2026-05-08', 'v2026-05-08.2', 'v2026-05-07'],
      timeZone: 'Europe/Istanbul'
    })

    assert.deepEqual(result, {
      appVersion: '2026.508.3',
      releaseIndex: 3,
      releaseName: 'Memry v2026-05-08.3',
      tag: 'v2026-05-08.3'
    })
  })

  it('derives the app version from the shared release tag', () => {
    assert.equal(appVersionFromReleaseTag('v2026-05-08'), '2026.508.1')
    assert.equal(appVersionFromReleaseTag('v2026-12-11.2'), '2026.1211.2')
    assert.throws(() => appVersionFromReleaseTag('v2026-02-29'), /Invalid calendar release tag/)
    assert.throws(() => appVersionFromReleaseTag('v2026-12-11.1'), /Invalid calendar release tag/)
  })

  it('ignores the current draft tag when resolving the final publish tag', () => {
    const result = buildDateReleaseVersion({
      date: new Date('2026-05-08T10:00:00Z'),
      existingTags: ['v2026-05-08'],
      ignoreTag: 'v2026-05-08',
      timeZone: 'Europe/Istanbul'
    })

    assert.equal(result.tag, 'v2026-05-08')
    assert.equal(result.appVersion, '2026.508.1')
  })

  it('selects the newest draft release by default', () => {
    const draft = selectDraftRelease([
      {
        createdAt: '2026-05-07T10:00:00Z',
        isDraft: true,
        tagName: 'old-draft'
      },
      {
        createdAt: '2026-05-08T10:00:00Z',
        isDraft: true,
        tagName: 'vnext'
      },
      {
        createdAt: '2026-05-09T10:00:00Z',
        isDraft: false,
        tagName: 'v2026-05-09'
      }
    ])

    assert.equal(draft.tagName, 'vnext')
  })

  it('requires an explicitly selected tag to be a draft', () => {
    assert.throws(
      () =>
        selectDraftRelease(
          [
            {
              createdAt: '2026-05-08T10:00:00Z',
              isDraft: false,
              tagName: 'v2026-05-08'
            }
          ],
          'v2026-05-08'
        ),
      /not a draft/
    )
  })

  it('parses release launcher flags', () => {
    assert.deepEqual(
      parseReleaseArgs(['--', '--tag', 'vnext', '--humanize', '--no-watch', '--yes']),
      {
        canary: false,
        dryRun: false,
        help: false,
        humanize: true,
        promote: undefined,
        restart: false,
        smoke: false,
        tag: 'vnext',
        watch: false,
        yes: true
      }
    )
  })

  it('rejects --dry-run with --humanize, which can never pass the draft check', () => {
    for (const argv of [
      ['--dry-run', '--humanize'],
      ['--humanize', '--tag', 'vnext', '--dry-run']
    ]) {
      assert.throws(
        () => parseReleaseArgs(argv),
        /--dry-run cannot be combined with --humanize.*pnpm release:humanize/
      )
    }
    assert.equal(parseReleaseArgs(['--dry-run']).dryRun, true)
  })

  it('requires humanized notes for the resolved tag before dispatch, dry runs included', () => {
    for (const dryRun of [true, false]) {
      assert.throws(
        () =>
          assertDraftReadyForDispatch({
            body: '## Changelog\n- a change',
            draftTag: 'vnext',
            dryRun,
            expectedTag: 'v2026-11-18'
          }),
        /not been humanized for v2026-11-18[\s\S]*--tag vnext/,
        `dryRun ${dryRun}`
      )
      assert.throws(
        () =>
          assertDraftReadyForDispatch({
            body: `${buildHumanizedReleaseMarker('v2026-11-17')}\n## Fixes`,
            draftTag: 'vnext',
            dryRun,
            expectedTag: 'v2026-11-18'
          }),
        /humanized for v2026-11-17/,
        `dryRun ${dryRun}`
      )
      assert.doesNotThrow(() =>
        assertDraftReadyForDispatch({
          body: `${buildHumanizedReleaseMarker('v2026-11-18')}\n## Fixes`,
          draftTag: 'vnext',
          dryRun,
          expectedTag: 'v2026-11-18'
        })
      )
    }
  })

  it('parses the local pipeline flags', () => {
    assert.deepEqual(parseReleaseArgs(['--restart', '--smoke']), {
      canary: false,
      dryRun: false,
      help: false,
      humanize: false,
      promote: undefined,
      restart: true,
      smoke: true,
      tag: undefined,
      watch: true,
      yes: false
    })
  })

  it('parses --canary with the publish flags it runs with', () => {
    const options = parseReleaseArgs(['--', '--canary', '--smoke', '--yes'])
    assert.deepEqual(
      [options.canary, options.smoke, options.yes, options.promote],
      [true, true, true, undefined]
    )
    assert.equal(parseReleaseArgs([]).canary, false)
  })

  it('parses --promote <tag> and refuses every build and draft flag with it', () => {
    assert.equal(parseReleaseArgs(['--promote', 'v2026-12-02']).promote, 'v2026-12-02')
    assert.equal(parseReleaseArgs(['--promote=v2026-12-02.2', '-y']).promote, 'v2026-12-02.2')
    assert.throws(() => parseReleaseArgs(['--promote']), /--promote requires a value/)

    for (const [flag, ...argv] of [
      ['--canary', '--canary'],
      ['--dry-run', '--dry-run'],
      ['--humanize', '--humanize'],
      ['--no-watch', '--no-watch'],
      ['--restart', '--restart'],
      ['--smoke', '--smoke'],
      ['--tag', '--tag', 'vnext']
    ]) {
      assert.throws(
        () => parseReleaseArgs(['--promote', 'v2026-12-02', ...argv]),
        new RegExp(`--promote takes no ${flag}: .*accepts only --yes`),
        flag
      )
    }
  })

  it('reads the app version back from a release tag', () => {
    for (const date of ['2026-05-08T10:00:00Z', '2026-12-02T10:00:00Z']) {
      for (const existingTags of [[], ['v2026-05-08', 'v2026-12-02', 'v2026-12-02.2']]) {
        const { appVersion, tag } = buildDateReleaseVersion({
          date: new Date(date),
          existingTags,
          timeZone: 'Europe/Istanbul'
        })
        assert.equal(appVersionFromReleaseTag(tag), appVersion, tag)
      }
    }
    for (const tag of ['vnext', 'ort-static-1.31.0-r3', 'v2026-12-2', 'v2026-12-02-rc']) {
      assert.throws(() => appVersionFromReleaseTag(tag), /is not a release tag/, tag)
    }
  })

  it('promotes only a published prerelease', () => {
    const canary = { isDraft: false, isPrerelease: true, tagName: 'v2026-12-02' }
    assert.deepEqual(planPromotion({ progress: {}, release: canary, releases: [] }), {
      appVersion: '2026.1202.1',
      dispatches: ['cask', 'discord'],
      promote: true
    })
    assert.throws(
      () =>
        planPromotion({
          progress: {},
          release: { isDraft: true, isPrerelease: false, tagName: 'vnext' },
          releases: []
        }),
      /vnext is a draft.*--canary/
    )
  })

  it('refuses a canary older than the latest release, comparing versions as numbers', () => {
    const plan = (tag, latest) =>
      planPromotion({
        progress: {},
        release: { isDraft: false, isPrerelease: true, tagName: tag },
        releases: [
          { isLatest: false, tagName: 'v2026-12-20' },
          { isLatest: true, tagName: latest },
          { isLatest: false, tagName: tag }
        ]
      })

    for (const [tag, latest] of [
      ['v2026-12-02', 'v2026-12-05'],
      ['v2026-12-01.2', 'v2026-12-01.3'],
      ['v2026-09-30', 'v2026-10-01'],
      ['v2026-12-31', 'v2027-01-01']
    ]) {
      assert.throws(
        () => plan(tag, latest),
        new RegExp(`latest release ${latest} .* is newer than ${tag}`),
        `${tag} under ${latest}`
      )
    }
    for (const [tag, latest] of [
      ['v2026-12-01', 'v2026-09-30'],
      ['v2026-12-01.2', 'v2026-12-01'],
      ['v2027-01-01', 'v2026-12-31']
    ]) {
      assert.equal(plan(tag, latest).promote, true, `${tag} over ${latest}`)
    }
    assert.throws(
      () => plan('v2026-12-02', 'ort-static-1.31.0-r3'),
      /Cannot tell whether v2026-12-02 is newer than the latest release ort-static-1\.31\.0-r3/
    )
  })

  it('runs only the dispatches a promotion recorded as still owed', () => {
    const promoted = { isDraft: false, isPrerelease: false, tagName: 'v2026-12-02' }
    const rerun = (progress) => planPromotion({ progress, release: promoted, releases: [] })

    assert.deepEqual(rerun({ cask: false, discord: false, promoted: true }), {
      appVersion: '2026.1202.1',
      dispatches: ['cask', 'discord'],
      promote: false
    })
    assert.deepEqual(rerun({ cask: true, discord: false, promoted: true }).dispatches, ['discord'])
    assert.deepEqual(rerun({ cask: true, discord: true, promoted: true }).dispatches, [])

    for (const progress of [{}, null]) {
      assert.throws(
        () => rerun(progress),
        (error) =>
          /v2026-12-02 is not a prerelease\. Only a canary is promoted\./.test(error.message) &&
          error.message.includes(
            'gh workflow run publish-homebrew-cask.yml --ref main -f tag=v2026-12-02 -f app_version=2026.1202.1'
          ) &&
          error.message.includes(
            'gh workflow run discord-release.yml --ref main -f tag=v2026-12-02'
          )
      )
    }
  })

  it('pins the promotion PATCH and the cask and Discord dispatches', () => {
    assert.deepEqual(buildPromoteReleaseArgs({ releaseId: '42', repo: 'o/r' }), [
      'api',
      '--method',
      'PATCH',
      '--silent',
      'repos/o/r/releases/42',
      '-F',
      'prerelease=false',
      '-f',
      'make_latest=true'
    ])
    assert.deepEqual(
      buildHomebrewCaskDispatchArgs({ appVersion: '2026.1202.1', tag: 'v2026-12-02' }),
      [
        'workflow',
        'run',
        'publish-homebrew-cask.yml',
        '--ref',
        'main',
        '-f',
        'tag=v2026-12-02',
        '-f',
        'app_version=2026.1202.1'
      ]
    )
    assert.deepEqual(buildDiscordReleaseDispatchArgs({ tag: 'v2026-12-02' }), [
      'workflow',
      'run',
      'discord-release.yml',
      '--ref',
      'main',
      '-f',
      'tag=v2026-12-02'
    ])
  })

  it('resumes a dispatched release only on the channel it was dispatched with', () => {
    const fresh = parseReleaseState(null, { draftTag: 'vnext' })
    const reread = (state) =>
      parseReleaseState(JSON.parse(JSON.stringify(state)), { draftTag: 'vnext' })
    const canary = reread(markStepDone(fresh, 'dispatch', { canary: true, runId: '7' }))
    const release = reread(markStepDone(fresh, 'dispatch', { canary: false, runId: '7' }))
    const { canary: _dropped, ...older } = markStepDone(fresh, 'dispatch', { runId: '7' })

    assert.doesNotThrow(() => assertSameChannel(fresh, { canary: true }))
    assert.doesNotThrow(() => assertSameChannel(canary, { canary: true }))
    assert.throws(
      () => assertSameChannel(canary, { canary: false }),
      /vnext was dispatched as a canary\. Rerun with --canary, or add --restart/
    )
    assert.throws(
      () => assertSameChannel(release, { canary: true }),
      /dispatched as a release\. Rerun without --canary/
    )
    assert.doesNotThrow(() => assertSameChannel(reread(older), { canary: false }))
  })

  it('builds humanizer args from release flags', () => {
    assert.deepEqual(buildHumanizeReleaseArgs({ dryRun: false, tag: 'vnext', yes: true }), [
      'scripts/humanize-release-notes.mjs',
      '--tag',
      'vnext',
      '--yes'
    ])

    assert.deepEqual(buildHumanizeReleaseArgs({ dryRun: true, tag: 'vnext', yes: false }), [
      'scripts/humanize-release-notes.mjs',
      '--tag',
      'vnext',
      '--dry-run'
    ])
  })

  it('uses only gh release list fields supported by GitHub CLI', () => {
    assert.deepEqual(getReleaseListFields(), [
      'tagName',
      'name',
      'isDraft',
      'isPrerelease',
      'createdAt'
    ])
  })

  it('extracts the created workflow run id from gh workflow run output', () => {
    const output = [
      '✓ Created workflow_dispatch event for publish-release.yml at main',
      'https://github.com/memrynote/memry/actions/runs/25571212462',
      '',
      'To see the created workflow run, try: gh run view 25571212462'
    ].join('\n')

    assert.equal(extractWorkflowRunId(output), '25571212462')
  })

  it('selects only workflow runs created after dispatch started', () => {
    const run = selectDispatchedWorkflowRun(
      [
        {
          createdAt: '2026-05-08T17:50:00Z',
          databaseId: 25570944125,
          event: 'workflow_dispatch',
          url: 'https://github.com/memrynote/memry/actions/runs/25570944125'
        },
        {
          createdAt: '2026-05-08T17:55:10Z',
          databaseId: 25571212462,
          event: 'workflow_dispatch',
          url: 'https://github.com/memrynote/memry/actions/runs/25571212462'
        }
      ],
      new Date('2026-05-08T17:55:00Z')
    )

    assert.equal(run.databaseId, 25571212462)
  })
})
