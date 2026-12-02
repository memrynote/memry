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
  const monthDay = `${month}${pad2(day)}`

  return {
    appVersion: `${year}.${monthDay}.${releaseIndex}`,
    releaseIndex,
    releaseName: `Memry ${tag}`,
    tag
  }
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

    if (arg === '--tag') {
      options.tag = readRequiredValue(argv, index, arg)
      index += 1
      continue
    }

    if (arg.startsWith('--tag=')) {
      options.tag = arg.slice('--tag='.length)
      continue
    }

    if (arg === '--promote') {
      options.promote = readRequiredValue(argv, index, arg)
      index += 1
      continue
    }

    if (arg.startsWith('--promote=')) {
      options.promote = arg.slice('--promote='.length)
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
    const rejected = [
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

  return options
}

/**
 * The app version a release tag `v<YYYY>-<MM>-<DD>[.n]` carries, the inverse of
 * `buildDateReleaseVersion`.
 */
export function appVersionFromReleaseTag(tag) {
  const match = /^v(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?$/.exec(tag)

  if (!match) {
    throw new Error(`${tag} is not a release tag (v<YYYY>-<MM>-<DD>[.n])`)
  }

  const [, year, month, day, index = '1'] = match
  return `${year}.${Number(month)}${day}.${Number(index)}`
}

/** Only a published canary is promoted: a draft was never checked, a release is already public. */
export function assertPromotable(release) {
  if (release.isDraft) {
    throw new Error(
      `Release ${release.tagName} is a draft. Publish it as a canary first: pnpm release -- --canary`
    )
  }

  if (!release.isPrerelease) {
    throw new Error(`Release ${release.tagName} is not a prerelease. Only a canary is promoted.`)
  }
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

function readRequiredValue(argv, index, flag) {
  const value = argv[index + 1]
  if (!value) {
    throw new Error(`${flag} requires a value`)
  }
  return value
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function pad2(value) {
  return String(value).padStart(2, '0')
}
