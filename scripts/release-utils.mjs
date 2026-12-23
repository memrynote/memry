import { assertHumanizedReleaseNotesForPublish } from './release-notes-utils.mjs'

const defaultReleaseTimeZone = 'Europe/Istanbul'
const releaseListFields = ['tagName', 'name', 'isDraft', 'isPrerelease', 'createdAt']

export function buildDateReleaseVersion({
  date = new Date(),
  existingTags = [],
  ignoreTag,
  timeZone = defaultReleaseTimeZone
} = {}) {
  const { year, month, day } = getDateParts(date, timeZone)
  const baseTag = `v${year}-${pad2(month)}-${pad2(day)}`
  const releaseIndex = nextReleaseIndex(baseTag, existingTags, ignoreTag)
  const tag = releaseIndex === 1 ? baseTag : `${baseTag}.${releaseIndex}`

  return {
    appVersion: appVersionFromReleaseTag(tag),
    releaseIndex,
    releaseName: `Memry ${tag}`,
    tag
  }
}

export function appVersionFromReleaseTag(tag) {
  const version = calendarVersion(tag)
  if (!version) {
    throw new Error(
      'Invalid calendar release tag; input is not a release tag (vYYYY-MM-DD or vYYYY-MM-DD.N, N ≥ 2).'
    )
  }
  return version
}

export function calendarVersion(tag) {
  const match = /^v([1-9]\d{3})-(\d{2})-(\d{2})(?:\.([1-9]\d*))?$/.exec(tag)
  if (!match || match[0] !== tag) return null
  const [, year, month, day, suffix] = match
  const isoDate = `${year}-${month}-${day}`
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (
    !Number.isFinite(date.getTime()) ||
    !date.toISOString().startsWith(isoDate) ||
    (suffix && (suffix === '1' || !Number.isSafeInteger(Number(suffix))))
  ) {
    return null
  }
  return `${year}.${Number(`${month}${day}`)}.${suffix ?? '1'}`
}

export function selectDraftRelease(releases, tag) {
  if (tag) {
    const release = releases.find((candidate) => candidate.tagName === tag)
    if (!release) {
      throw new Error(`Release ${tag} was not found`)
    }

    if (!release.isDraft) {
      throw new Error(`Release ${tag} is not a draft`)
    }

    return release
  }

  const drafts = releases
    .filter((release) => release.isDraft)
    .toSorted(
      (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    )

  if (drafts.length === 0) {
    throw new Error('No draft release found')
  }

  return drafts[0]
}

export function parseReleaseArgs(argv) {
  const options = {
    canary: false,
    candidateOnly: false,
    dryRun: false,
    help: false,
    humanize: false,
    promote: undefined,
    restart: false,
    smoke: false,
    tag: undefined,
    watch: true,
    yes: false
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--') {
      continue
    }

    const selector = /^(--tag|--promote)(?:=(.*))?$/s.exec(arg)
    if (selector) {
      const [, flag, inline] = selector
      const key = flag.slice(2)
      if (options[key] !== undefined) throw new Error(`Duplicate ${flag}`)
      const value = inline ?? argv[++index]
      const trimmed = value?.trim()
      if (
        !trimmed ||
        trimmed !== value ||
        trimmed.startsWith('-') ||
        trimmed === '.' ||
        trimmed === '..'
      ) {
        throw new Error(`${flag} requires a value`)
      }
      options[key] = value
      continue
    }

    if (arg === '--candidate-only') {
      options.candidateOnly = true
      continue
    }

    if (arg === '--canary') {
      options.canary = true
      continue
    }

    if (arg === '--dry-run') {
      options.dryRun = true
      continue
    }

    if (arg === '--humanize') {
      options.humanize = true
      continue
    }

    if (arg === '--no-watch') {
      options.watch = false
      continue
    }

    if (arg === '--restart') {
      options.restart = true
      continue
    }

    if (arg === '--smoke') {
      options.smoke = true
      continue
    }

    if (arg === '--yes' || arg === '-y') {
      options.yes = true
      continue
    }

    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }

    throw new Error(`Unknown argument: ${arg}`)
  }

  // A dry run of the humanizer leaves the draft untouched, so the humanized-notes check that
  // follows could never pass.
  if (options.dryRun && options.humanize) {
    throw new Error(
      '--dry-run cannot be combined with --humanize: a dry run does not edit the draft. Run `pnpm release:humanize -- --tag <draft>` first, then `pnpm release --dry-run`.'
    )
  }

  // Promotion publishes nothing new: it flips a published canary, so no build or draft flag applies.
  if (options.promote !== undefined) {
    appVersionFromReleaseTag(options.promote)
    const rejected = [
      ['--candidate-only', options.candidateOnly],
      ['--canary', options.canary],
      ['--dry-run', options.dryRun],
      ['--humanize', options.humanize],
      ['--no-watch', !options.watch],
      ['--restart', options.restart],
      ['--smoke', options.smoke],
      ['--tag', options.tag !== undefined]
    ].filter(([, set]) => set)

    if (rejected.length > 0) {
      throw new Error(
        `--promote takes no ${rejected.map(([flag]) => flag).join(', ')}: it promotes a published canary and accepts only --yes.`
      )
    }
  }

  if (options.dryRun && !options.watch) {
    throw new Error('--dry-run needs to watch the build to download artifacts; omit --no-watch')
  }
  if (options.smoke && (options.dryRun || !options.watch)) {
    throw new Error('--smoke requires publishing; omit --dry-run and --no-watch')
  }
  if (options.candidateOnly) {
    if (options.canary || options.dryRun || options.smoke || !options.watch) {
      throw new Error(
        '--candidate-only cannot be combined with --canary, --dry-run, --smoke or --no-watch'
      )
    }
    // Persist the safer channel so an unflagged resume cannot publish a candidate as latest.
    options.canary = true
  }

  return options
}

const promoteDispatches = ['cask', 'discord']

/**
 * What `pnpm release -- --promote <tag>` does. A fresh promotion verifies, PATCHes and dispatches
 * the cask and Discord workflows. When this Mac recorded that the PATCH landed (`progress`), a rerun
 * runs only the dispatches still owed. Refused: a draft; a release that is not a prerelease, naming
 * the dispatches an interrupted promotion may still owe; a canary older than the latest release,
 * which would move the cask and the landing download back to it.
 */
export function planPromotion({ progress, release, releases }) {
  const tag = release.tagName

  if (release.isDraft) {
    throw new Error(
      `Release ${tag} is a draft. Publish it as a canary first: pnpm release -- --canary`
    )
  }

  const appVersion = appVersionFromReleaseTag(tag)

  if (!release.isPrerelease) {
    if (progress?.promoted) {
      return {
        appVersion,
        dispatches: promoteDispatches.filter((step) => progress[step] !== true),
        promote: false
      }
    }

    const commands = [
      buildHomebrewCaskDispatchArgs({ appVersion, tag }),
      buildDiscordReleaseDispatchArgs({ tag })
    ].map((args) => `  gh ${args.join(' ')}`)
    throw new Error(
      `Release ${tag} is not a prerelease. Only a canary is promoted.\nIf a --promote of it stopped after the release became latest, the cask and Discord dispatches may still be owed:\n${commands.join('\n')}`
    )
  }

  const latest = releases.find((candidate) => candidate.isLatest && candidate.tagName !== tag)

  if (latest) {
    const latestVersion = releaseTagVersionOrThrow(latest.tagName, tag)
    if (compareAppVersions(latestVersion, appVersion) > 0) {
      throw new Error(
        `The latest release ${latest.tagName} (${latestVersion}) is newer than ${tag} (${appVersion}). Promoting ${tag} would move the cask and the download back to it.`
      )
    }
  }

  return { appVersion, dispatches: [...promoteDispatches], promote: true }
}

function releaseTagVersionOrThrow(latestTag, tag) {
  try {
    return appVersionFromReleaseTag(latestTag)
  } catch (error) {
    throw new Error(`Cannot tell whether ${tag} is newer than the latest release ${latestTag}.`, {
      cause: error
    })
  }
}

function compareAppVersions(left, right) {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)
  const index = a.findIndex((part, position) => part !== b[position])
  return index === -1 ? 0 : a[index] - b[index]
}

/**
 * A resumed release keeps the channel it was dispatched with. Otherwise a canary resumed without
 * `--canary` would publish as the latest release and bump the Homebrew cask.
 */
export function assertSameChannel(state, { canary }) {
  if (!state.completed.includes('dispatch') || state.canary === canary) {
    return
  }

  const started = state.canary ? 'as a canary' : 'as a release'
  const rerun = state.canary ? 'with --canary' : 'without --canary'
  throw new Error(
    `${state.draftTag} was dispatched ${started}. Rerun ${rerun}, or add --restart to start over.`
  )
}

export function buildPromoteReleaseArgs({ releaseId, repo }) {
  return [
    'api',
    '--method',
    'PATCH',
    '--silent',
    `repos/${repo}/releases/${releaseId}`,
    '-F',
    'prerelease=false',
    '-f',
    'make_latest=true'
  ]
}

export function buildHomebrewCaskDispatchArgs({ appVersion, tag }) {
  return [
    'workflow',
    'run',
    'publish-homebrew-cask.yml',
    '--ref',
    'main',
    '-f',
    `tag=${tag}`,
    '-f',
    `app_version=${appVersion}`
  ]
}

// Flipping a prerelease to a release emits `released`, not `published`, so discord-release.yml
// never runs on its own for a promoted canary.
export function buildDiscordReleaseDispatchArgs({ tag }) {
  return ['workflow', 'run', 'discord-release.yml', '--ref', 'main', '-f', `tag=${tag}`]
}

/**
 * The draft check before `release.mjs` dispatches the workflow. Dry runs included: the workflow's
 * `setup-release` packs the draft's humanized notes and fails without them.
 */
export function assertDraftReadyForDispatch({ body = '', draftTag, dryRun, expectedTag }) {
  try {
    assertHumanizedReleaseNotesForPublish({ body, draftTag, expectedTag })
  } catch (error) {
    if (!dryRun) throw error
    throw new Error(`${error.message}\nA dry run needs them too: the workflow packs these notes.`, {
      cause: error
    })
  }
}

export function buildHumanizeReleaseArgs({ dryRun, tag, yes }) {
  const args = ['scripts/humanize-release-notes.mjs', '--tag', tag]

  if (dryRun) {
    args.push('--dry-run')
  }

  if (yes) {
    args.push('--yes')
  }

  return args
}

export function getReleaseListFields() {
  return [...releaseListFields]
}

export function extractWorkflowRunId(output) {
  const urlMatch = output.match(/\/actions\/runs\/(\d+)/)
  if (urlMatch) {
    return urlMatch[1]
  }

  const viewMatch = output.match(/\bgh run view\s+(\d+)\b/)
  return viewMatch?.[1] ?? null
}

export function selectDispatchedWorkflowRun(runs, dispatchedAfter) {
  const dispatchedAfterTime = dispatchedAfter.getTime()

  return (
    runs
      .filter((run) => run.event === 'workflow_dispatch')
      .filter((run) => new Date(run.createdAt).getTime() >= dispatchedAfterTime)
      .toSorted(
        (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
      )
      .at(0) ?? null
  )
}

function getDateParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    day: '2-digit',
    month: '2-digit',
    timeZone,
    year: 'numeric'
  })
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  )

  return {
    day: Number(parts.day),
    month: Number(parts.month),
    year: Number(parts.year)
  }
}

function nextReleaseIndex(baseTag, existingTags, ignoreTag) {
  const escapedBaseTag = escapeRegExp(baseTag)
  const tagPattern = new RegExp(`^${escapedBaseTag}(?:\\.(\\d+))?$`)
  let highestIndex = 0

  for (const tag of existingTags) {
    if (tag === ignoreTag) {
      continue
    }

    const match = tagPattern.exec(tag)
    if (!match) {
      continue
    }

    const index = match[1] ? Number(match[1]) : 1
    if (Number.isInteger(index) && index > highestIndex) {
      highestIndex = index
    }
  }

  return highestIndex + 1
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function pad2(value) {
  return String(value).padStart(2, '0')
}
