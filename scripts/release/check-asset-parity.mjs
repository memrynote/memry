#!/usr/bin/env node
// Step 44 (#3561): the asset-name contract between `<baseline>`, the last Electron production
// release, and a Tauri release. Shipped updaters, the landing download and the Homebrew cask fetch
// release assets by name, so every baseline name needs a counterpart: the same name with the
// baseline's version replaced by the tag's. `.blockmap` files are ignored (no Tauri updater reads
// them), and a name `required-assets.mjs` marks optional (a delta) may be absent.
// Usage: node scripts/release/check-asset-parity.mjs <tag> [--baseline <tag>] [--repo <owner/name>]
//          [--baseline-repo <owner/name>]
//   --baseline       default: the latest release of --baseline-repo
//   --repo           the repo of <tag> (default memrynote/memry; the rehearsal candidate is on
//                    memrynote/memry-update-rehearsal)
//   --baseline-repo  default memrynote/memry
// Prints the new names. Exits 1 naming every baseline asset without a counterpart.
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'

import { appVersionFromReleaseTag } from '../release-utils.mjs'
import { isMain } from './is-main.mjs'
import { releaseAssets } from './required-assets.mjs'
import { publishedName } from './vpk-args.mjs'

const REPO = 'memrynote/memry'

/** The app version of a release tag `v<YYYY>-<MM>-<DD>[.n]` or a rehearsal tag `rehearsal-<V>`. */
export function releaseVersion(tag) {
  return tag.startsWith('rehearsal-')
    ? tag.slice('rehearsal-'.length)
    : appVersionFromReleaseTag(tag)
}

/** No Tauri updater reads electron-builder's `.blockmap` files. */
const counted = (names) => names.filter((name) => !name.endsWith('.blockmap'))

/**
 * `{ missing, absentOptional, added }` between the baseline and the candidate asset lists, each a
 * `{ version, names }`. A baseline name's counterpart is its published name (the retired x64
 * Setup maps to `X64_SETUP_NAME`, vpk-args.mjs) with the baseline version replaced.
 */
export function checkAssetParity(baseline, candidate) {
  const candidateNames = new Set(counted(candidate.names))
  const { optional } = releaseAssets(candidate.version)
  const counterparts = new Set()
  const missing = []
  const absentOptional = []
  for (const name of counted(baseline.names)) {
    const counterpart = publishedName(name).replaceAll(baseline.version, candidate.version)
    counterparts.add(counterpart)
    if (candidateNames.has(counterpart)) continue
    if (optional.includes(counterpart)) absentOptional.push(counterpart)
    else missing.push(counterpart === name ? name : `${name} (expected ${counterpart})`)
  }
  const added = [...candidateNames].filter((name) => !counterparts.has(name))
  return { missing, absentOptional, added }
}

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', timeout: 120_000 }).trim()

/** The asset names of `tag` on `repo`, over gh REST. */
export function listReleaseAssets(repo, tag) {
  const id = gh(['api', `repos/${repo}/releases/tags/${tag}`, '--jq', '.id'])
  const names = gh([
    'api',
    '--paginate',
    `repos/${repo}/releases/${id}/assets?per_page=100`,
    '--jq',
    '.[].name'
  ])
  return names.split('\n').filter(Boolean)
}

export function latestReleaseTag(repo) {
  return gh(['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name'])
}

/**
 * Runs the check and returns the lines to print; throws naming the missing names. `deps` holds
 * `listAssets(repo, tag)` and `latestTag(repo)`.
 */
export function runCli(
  argv,
  { listAssets = listReleaseAssets, latestTag = latestReleaseTag } = {}
) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      baseline: { type: 'string' },
      repo: { type: 'string', default: REPO },
      'baseline-repo': { type: 'string', default: REPO }
    }
  })
  const [tag] = positionals
  if (!tag || positionals.length > 1) {
    throw new Error(
      'usage: check-asset-parity.mjs <tag> [--baseline <tag>] [--repo <owner/name>] [--baseline-repo <owner/name>]'
    )
  }
  const baselineRepo = values['baseline-repo']
  const baselineTag = values.baseline ?? latestTag(baselineRepo)
  if (baselineTag === tag && baselineRepo === values.repo) {
    throw new Error(
      `The baseline is ${tag} itself. Pass the last Electron release with --baseline.`
    )
  }
  const baseline = {
    version: releaseVersion(baselineTag),
    names: listAssets(baselineRepo, baselineTag)
  }
  if (baseline.names.length === 0) throw new Error(`${baselineRepo} ${baselineTag} lists no assets`)
  const candidate = { version: releaseVersion(tag), names: listAssets(values.repo, tag) }
  const { missing, absentOptional, added } = checkAssetParity(baseline, candidate)

  const lines = [
    ...absentOptional.map((name) => `absent, optional: ${name}`),
    ...added.map((name) => `new: ${name}`)
  ]
  if (missing.length > 0) {
    throw new Error(
      [
        `${tag} lacks a counterpart of these ${baselineTag} assets:`,
        ...missing.map((name) => `missing: ${name}`),
        ...lines
      ].join('\n')
    )
  }
  return [...lines, `${tag} carries every asset name of ${baselineTag}`]
}

if (isMain(import.meta)) {
  try {
    for (const line of runCli(process.argv.slice(2))) console.log(line)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
