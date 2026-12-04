import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync
} from 'node:fs'
import path from 'node:path'

import {
  buildDiscordReleaseDispatchArgs,
  buildHomebrewCaskDispatchArgs,
  buildPromoteReleaseArgs,
  planPromotion
} from '../release-utils.mjs'
import { draftProblems } from './finish-release.mjs'

/**
 * `pnpm release -- --promote <tag>`: makes a published canary the latest release. The verify step
 * runs again on the assets as GitHub serves them, then the cask bump and the Discord post go out: a
 * prerelease turned into a release fires `released`, never `published`, so neither runs on its own.
 * Progress goes to `<stateRoot>/<tag>/promote-progress.json`, so a rerun after the PATCH runs only
 * what is owed.
 *
 * `gh` is `{ json(args), run(args) }` over the gh CLI. `verify({ assetDir, metadata, workDir })` is
 * the release verify step, `confirm(question)` the prompt, `stamp(metadata)` the agent API stamp.
 */
export async function promoteRelease({ tag, yes }, deps) {
  const { gh, log = console.log, stamp, stateRoot } = deps
  const progressFile = path.join(stateRoot, tag.replaceAll('/', '-'), 'promote-progress.json')
  let progress = readProgress(progressFile)
  const saveProgress = (patch) => {
    progress = { ...progress, ...patch }
    writeFileAtomic(progressFile, `${JSON.stringify(progress, null, 2)}\n`)
  }
  const readPlan = () => {
    const release = gh.json([
      'release',
      'view',
      tag,
      '--json',
      'databaseId,isDraft,isPrerelease,tagName,url'
    ])
    const releases = gh.json(['release', 'list', '--limit', '100', '--json', 'tagName,isLatest'])
    return { plan: planPromotion({ progress, release, releases }), release }
  }

  const { plan, release } = readPlan()
  const metadata = { appVersion: plan.appVersion, tag }

  if (plan.promote) {
    await verifyAndPromote({ deps, metadata, readPlan, release, saveProgress, yes })
  } else {
    log(
      `${tag} is already the promoted release. Still owed: ${plan.dispatches.join(', ') || 'nothing'}`
    )
  }

  const dispatches = {
    cask: ['Homebrew cask bump', buildHomebrewCaskDispatchArgs(metadata)],
    discord: ['Discord announcement', buildDiscordReleaseDispatchArgs({ tag })]
  }
  for (const step of plan.dispatches) {
    if (dispatchWorkflow({ gh, log }, ...dispatches[step])) {
      saveProgress({ [step]: true })
    }
  }
  stamp(metadata)

  const owed = plan.dispatches.filter((step) => progress[step] !== true)
  if (owed.length > 0) {
    log(
      `Still owed: ${owed.join(', ')}. Run the commands above, or rerun pnpm release -- --promote ${tag}`
    )
  }
  log(`  Next: pnpm release:reddit -- --tag ${tag}`)
}

async function verifyAndPromote({ deps, metadata, readPlan, release, saveProgress, yes }) {
  const { confirm, gh, log = console.log, repo, stateRoot, verify } = deps
  const { tag } = metadata
  const workDir = path.join(stateRoot, tag.replaceAll('/', '-'), 'promote')
  const assetDir = path.join(workDir, 'assets')
  const releaseId = String(release.databaseId)
  rmSync(workDir, { force: true, recursive: true })
  mkdirSync(assetDir, { recursive: true })

  gh.run(['release', 'download', tag, '--dir', assetDir])
  const problems = draftProblems({ assetDir, gh, releaseId, repo })
  if (problems.length > 0) {
    throw new Error(
      `The download of ${tag} does not match its published assets. Nothing was promoted.\n${problems.join('\n')}`
    )
  }
  verify({ assetDir, metadata, workDir })

  log('')
  log(`Promote ${release.url} (${metadata.appVersion}) to the latest release`)
  if (!yes && !(await confirm('Promote it? [y/N] '))) {
    throw new Error('Promotion cancelled')
  }

  // Read again right before the PATCH: a release published during the verify may be newer.
  if (!readPlan().plan.promote) {
    throw new Error(`${tag} changed during the verify. Nothing was promoted; rerun --promote.`)
  }
  gh.run(buildPromoteReleaseArgs({ releaseId, repo }))
  saveProgress({ cask: false, discord: false, promoted: true })
  log(`Promoted ${tag}: latest, no longer a prerelease`)
}

/** Dispatches a workflow; a failure prints the command to run by hand and returns false. */
export function dispatchWorkflow({ gh, log = console.log }, label, args) {
  try {
    gh.run(args)
    log(`Dispatched the ${label}`)
    return true
  } catch (error) {
    log(`${label} was not dispatched: ${error instanceof Error ? error.message : String(error)}`)
    log(`  Run: gh ${args.join(' ')}`)
    return false
  }
}

function readProgress(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

// A crash mid-write leaves the previous file whole: the rename replaces it in one step.
function writeFileAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  const fd = openSync(temp, 'w')
  try {
    writeSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temp, file)
}
