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
  const match = /^v([1-9]\d{3})-(\d{2})-(\d{2})(?:\.([1-9]\d*))?$/.exec(tag)
  const invalidTag = 'Invalid calendar release tag; use vYYYY-MM-DD or vYYYY-MM-DD.N (N ≥ 2).'
  if (!match || match[0] !== tag) throw new Error(invalidTag)

  const [, year, month, day, suffix] = match
  const isoDate = `${year}-${month}-${day}`
  const date = new Date(`${isoDate}T00:00:00Z`)
  if (
    !Number.isFinite(date.getTime()) ||
    !date.toISOString().startsWith(isoDate) ||
    (suffix && (suffix === '1' || !Number.isSafeInteger(Number(suffix))))
  ) {
    throw new Error(invalidTag)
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
    dryRun: false,
    help: false,
    humanize: false,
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

  return options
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

/**
 * Point `latest.yml` at the installer as it exists after Authenticode signing.
 *
 * electron-updater refuses a download whose bytes do not match the `sha512` and
 * `size` in this manifest, and signing rewrites the file, so every existing NSIS
 * install would stop updating if the manifest kept the unsigned CI values.
 *
 * The Windows manifest describes exactly one file, and its digest appears twice
 * (once under `files[0]`, once at the top level). Anything else means the shape
 * changed and the caller must look before this rewrites the wrong field.
 */
export function rewriteWindowsUpdateManifest(yaml, { sha512, size }) {
  const fileEntries = yaml.match(/^\s*-\s+url:/gm) ?? []

  if (fileEntries.length !== 1) {
    throw new Error(
      `latest.yml should describe exactly one Windows file, found ${fileEntries.length}.`
    )
  }

  const shaLines = yaml.match(/^\s*sha512: .*$/gm) ?? []
  const sizeLines = yaml.match(/^\s*size: .*$/gm) ?? []

  if (shaLines.length !== 2 || sizeLines.length !== 1) {
    throw new Error(
      `latest.yml should carry two sha512 lines and one size line, found ${shaLines.length} and ${sizeLines.length}.`
    )
  }

  return yaml
    .replace(/^(\s*sha512: ).*$/gm, `$1${sha512}`)
    .replace(/^(\s*size: ).*$/gm, `$1${size}`)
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
