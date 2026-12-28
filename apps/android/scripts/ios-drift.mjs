#!/usr/bin/env node

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_BUFFER = 128 * 1024 * 1024
const RENAME_LIMIT = '2000'
const COMMIT_SEP = '\x1e'
const FIELD_SEP = '\x1f'

const WATCHED_AREAS = Object.freeze([
  {
    id: 'ios',
    label: 'iOS app, share & widgets',
    prefixes: ['apps/ios/']
  },
  {
    id: 'core',
    label: 'Rust core',
    prefixes: ['crates/memry-core/src/']
  },
  {
    id: 'contracts',
    label: 'Shared contracts & vectors',
    prefixes: ['packages/contracts/']
  },
  {
    id: 'swift-bindings',
    label: 'Swift UniFFI bindings',
    prefixes: ['packages/swift/']
  },
  {
    id: 'kotlin-bindings',
    label: 'Kotlin UniFFI bindings',
    prefixes: ['packages/kotlin/']
  },
  {
    id: 'shared-locales',
    label: 'Shared locale inputs',
    prefixes: ['packages/i18n/src/locales/', 'packages/i18n/src/shared/']
  },
  {
    id: 'server-routes',
    label: 'Sync server routes & gates',
    prefixes: ['apps/sync-server/src/routes/', 'apps/sync-server/src/middleware/']
  },
  {
    id: 'sync-protocol-doc',
    label: 'Sync protocol architecture doc',
    exact: ['apps/docs/src/architecture/sync-protocol.md']
  }
])

const IPAD_TITLE_RE = /\b(?:ipad|tablet)\b/i
const IPAD_PATH_RE = /(?:^|\/)[^/]*(?:ipad|tablet|split|sidebar)[^/]*$/i

function matchWatchedAreas(filePath) {
  if (!filePath) return []
  const matched = []
  for (const area of WATCHED_AREAS) {
    const hitPrefix = area.prefixes?.some((prefix) => filePath.startsWith(prefix)) ?? false
    const hitExact = area.exact?.includes(filePath) ?? false
    if (hitPrefix || hitExact) matched.push(area.id)
  }
  return matched
}

function classifyChangePaths(path, oldPath) {
  const areaSet = new Set([...matchWatchedAreas(path), ...matchWatchedAreas(oldPath)])
  return [...areaSet].toSorted((a, b) => a.localeCompare(b))
}

function parseNameStatusZ(raw) {
  const trimmed = raw.replace(/^[\0\r\n]+/, '').replace(/[\0\r\n]+$/, '')
  if (!trimmed) return []
  const tokens = trimmed.split('\0')
  const entries = []
  let index = 0
  while (index < tokens.length) {
    const rawStatus = tokens[index]
    index += 1
    if (!rawStatus) continue
    const status = rawStatus[0]
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[index] ?? ''
      const newPath = tokens[index + 1] ?? ''
      index += 2
      entries.push({
        status,
        rawStatus,
        path: newPath,
        oldPath,
        areas: classifyChangePaths(newPath, oldPath)
      })
    } else {
      const path = tokens[index] ?? ''
      index += 1
      entries.push({
        status,
        rawStatus,
        path,
        oldPath: null,
        areas: classifyChangePaths(path, null)
      })
    }
  }
  return entries
}

function gitSpawn(repoDir, args) {
  const result = spawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER
  })
  if (result.error) {
    throw new Error(`Failed to execute git: ${result.error.message}`)
  }
  return result
}

function gitChecked(repoDir, args, errorPrefix) {
  const result = gitSpawn(repoDir, args)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(detail ? `${errorPrefix}: ${detail}` : errorPrefix)
  }
  return result.stdout
}

function assertFullHistory(repoDir) {
  const shallowOut = gitChecked(
    repoDir,
    ['rev-parse', '--is-shallow-repository'],
    'Unable to inspect repository history'
  ).trim()
  if (shallowOut === 'true') {
    throw new Error(
      'Missing git history: repository is a shallow clone. Fetch full history (git fetch --unshallow) before running android:ios-drift.'
    )
  }
  const commonDir = gitChecked(
    repoDir,
    ['rev-parse', '--git-common-dir'],
    'Unable to locate git common directory'
  ).trim()
  const resolvedCommonDir = resolve(repoDir, commonDir)
  if (existsSync(resolve(resolvedCommonDir, 'shallow'))) {
    throw new Error(
      'Missing git history: shallow boundary file detected. Fetch full history before running android:ios-drift.'
    )
  }
}

function resolveCommit(repoDir, ref, label) {
  const res = gitSpawn(repoDir, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])
  if (res.status !== 0) {
    throw new Error(
      `Unable to resolve ${label} commit "${ref}": commit not found in local history (missing history or invalid ref).`
    )
  }
  const sha = res.stdout.trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`Resolved ${label} ref "${ref}" is not a full 40-character SHA: ${sha}`)
  }
  return sha
}

function assertAncestry(repoDir, baseSha, targetSha) {
  const res = gitSpawn(repoDir, ['merge-base', '--is-ancestor', baseSha, targetSha])
  if (res.status === 0) return
  if (res.status === 1) {
    throw new Error(
      `Invalid ancestry range: base ${baseSha} is not an ancestor of target ${targetSha}.`
    )
  }
  const detail = (res.stderr || res.stdout || '').trim()
  throw new Error(
    `Unable to verify ancestry for ${baseSha}..${targetSha} (possible missing history): ${detail}`
  )
}

function sortFileChanges(files) {
  return files.toSorted((a, b) => {
    const pathCmp = a.path.localeCompare(b.path)
    if (pathCmp !== 0) return pathCmp
    return (a.oldPath ?? '').localeCompare(b.oldPath ?? '')
  })
}

function parseLogRecords(raw) {
  const records = []
  for (const chunk of raw.split(COMMIT_SEP)) {
    if (!chunk) continue
    const parts = chunk.split(FIELD_SEP)
    if (parts.length < 4) continue
    const sha = parts[0].trim()
    const parentsRaw = parts[1].trim()
    const subject = parts[2]
    const diffRaw = parts.slice(3).join(FIELD_SEP)
    if (!/^[0-9a-f]{40}$/.test(sha)) continue
    const allFiles = parseNameStatusZ(diffRaw)
    const watchedFiles = sortFileChanges(allFiles.filter((file) => file.areas.length > 0))
    const unwatchedCount = allFiles.length - watchedFiles.length
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : []
    records.push({
      sha,
      parents,
      subject,
      watchedFiles,
      unwatchedCount
    })
  }
  return records
}

function computeFlags(record, isMerge, branchCommits = []) {
  const areas = new Set()
  let hasRename = false
  let hasDeletion = false
  for (const file of record.watchedFiles) {
    for (const area of file.areas) areas.add(area)
    if (file.status === 'R') hasRename = true
    if (file.status === 'D') hasDeletion = true
  }
  for (const branchCommit of branchCommits) {
    for (const area of branchCommit.areas) areas.add(area)
    if (branchCommit.flags.includes('renames')) hasRename = true
    if (branchCommit.flags.includes('deletions')) hasDeletion = true
  }
  const sortedAreas = [...areas].toSorted((a, b) => a.localeCompare(b))
  const flags = []
  if (isMerge && record.watchedFiles.length === 0 && branchCommits.length > 0) {
    flags.push('net-empty-merge')
  }
  if (
    (record.unwatchedCount > 0 && record.watchedFiles.length > 0) ||
    sortedAreas.length > 1 ||
    branchCommits.some((commit) => commit.flags.includes('mixed'))
  ) {
    flags.push('mixed')
  }
  if (hasRename) flags.push('renames')
  if (hasDeletion) flags.push('deletions')

  const allInspectedFiles = [
    ...record.watchedFiles,
    ...branchCommits.flatMap((commit) => commit.watchedFiles)
  ]
  const touchesNonIpadWatchedPath = allInspectedFiles.some(
    (file) => !IPAD_PATH_RE.test(file.path) || (file.oldPath && !IPAD_PATH_RE.test(file.oldPath))
  )
  if (IPAD_TITLE_RE.test(record.subject) && touchesNonIpadWatchedPath) {
    flags.push('ipad-title-non-ipad-paths')
  }

  return { areas: sortedAreas, flags }
}

function inspectMergeBranchCommits(repoDir, firstParent, mergeSha) {
  const raw = gitChecked(
    repoDir,
    [
      '-c',
      `diff.renameLimit=${RENAME_LIMIT}`,
      'log',
      '--reverse',
      '--no-merges',
      '--root',
      '-M',
      '--name-status',
      '-z',
      `--format=${COMMIT_SEP}%H${FIELD_SEP}%P${FIELD_SEP}%s${FIELD_SEP}`,
      `${firstParent}..${mergeSha}`
    ],
    `Failed to inspect branch commits for merge ${mergeSha}`
  )
  const parsed = parseLogRecords(raw)
  const matching = []
  for (const record of parsed) {
    if (record.watchedFiles.length === 0) continue
    const { areas, flags } = computeFlags(record, false)
    matching.push({
      sha: record.sha,
      subject: record.subject,
      areas,
      flags,
      watchedFiles: record.watchedFiles,
      unwatchedCount: record.unwatchedCount
    })
  }
  return matching
}

function collectDrift({ repoDir, baseRef, targetRef }) {
  gitChecked(repoDir, ['rev-parse', '--git-dir'], 'Not a git repository')
  assertFullHistory(repoDir)

  const baseSha = resolveCommit(repoDir, baseRef, 'base')
  const targetSha = resolveCommit(repoDir, targetRef, 'target')
  assertAncestry(repoDir, baseSha, targetSha)

  const netRaw =
    baseSha === targetSha
      ? ''
      : gitChecked(
          repoDir,
          [
            '-c',
            `diff.renameLimit=${RENAME_LIMIT}`,
            'diff',
            '-M',
            '--name-status',
            '-z',
            baseSha,
            targetSha
          ],
          `Failed to compute aggregate diff for ${baseSha}..${targetSha}`
        )
  const netFiles = sortFileChanges(parseNameStatusZ(netRaw).filter((file) => file.areas.length > 0))

  const firstParentRaw =
    baseSha === targetSha
      ? ''
      : gitChecked(
          repoDir,
          [
            '-c',
            `diff.renameLimit=${RENAME_LIMIT}`,
            'log',
            '-m',
            '--first-parent',
            '--reverse',
            '-M',
            '--name-status',
            '-z',
            `--format=${COMMIT_SEP}%H${FIELD_SEP}%P${FIELD_SEP}%s${FIELD_SEP}`,
            `${baseSha}..${targetSha}`
          ],
          `Failed to read first-parent history for ${baseSha}..${targetSha}`
        )

  const firstParentRecords = parseLogRecords(firstParentRaw)
  const entries = []
  let totalBranchCommitsMatching = 0

  for (const record of firstParentRecords) {
    const isMerge = record.parents.length > 1
    const branchCommits = isMerge
      ? inspectMergeBranchCommits(repoDir, record.parents[0], record.sha)
      : []
    if (record.watchedFiles.length === 0 && branchCommits.length === 0) {
      continue
    }
    totalBranchCommitsMatching += branchCommits.length
    const { areas, flags } = computeFlags(record, isMerge, branchCommits)
    entries.push({
      sha: record.sha,
      parents: record.parents,
      kind: isMerge ? 'merge' : 'commit',
      subject: record.subject,
      areas,
      flags,
      watchedFiles: record.watchedFiles,
      unwatchedCount: record.unwatchedCount,
      branchCommits
    })
  }

  const areaSummary = WATCHED_AREAS.map((area) => {
    const files = netFiles.filter((file) => file.areas.includes(area.id))
    const countBy = (status) => files.filter((file) => file.status === status).length
    const firstParentCommits = entries.filter((entry) => entry.areas.includes(area.id)).length
    const mergeBranchCommits = entries.reduce(
      (sum, entry) =>
        sum + entry.branchCommits.filter((commit) => commit.areas.includes(area.id)).length,
      0
    )
    return {
      id: area.id,
      label: area.label,
      netFiles: files.length,
      added: countBy('A'),
      modified: countBy('M'),
      deleted: countBy('D'),
      renamed: countBy('R'),
      copied: countBy('C'),
      typeChanged: countBy('T'),
      firstParentCommits,
      mergeBranchCommits
    }
  })

  return {
    baseRef,
    targetRef,
    baseSha,
    targetSha,
    totalFirstParentScanned: firstParentRecords.length,
    matchingFirstParentCount: entries.length,
    matchingMergeCount: entries.filter((entry) => entry.kind === 'merge').length,
    matchingBranchCommitCount: totalBranchCommitsMatching,
    netFiles,
    areaSummary,
    entries
  }
}

function formatFileLine(file) {
  if (file.status === 'R' || file.status === 'C') {
    return `${file.rawStatus} \`${file.oldPath}\` -> \`${file.path}\``
  }
  return `${file.rawStatus} \`${file.path}\``
}

function countStatuses(files) {
  const counts = { A: 0, M: 0, D: 0, R: 0, C: 0, T: 0 }
  for (const file of files) {
    if (file.status in counts) counts[file.status] += 1
  }
  return counts
}

function renderMarkdown(report) {
  const lines = []
  const statusCounts = countStatuses(report.netFiles)
  const baseNote = report.baseRef !== report.baseSha ? ` (requested \`${report.baseRef}\`)` : ''
  const targetNote =
    report.targetRef !== report.targetSha ? ` (requested \`${report.targetRef}\`)` : ''

  lines.push('# iOS-to-Android parity drift report')
  lines.push('')
  lines.push(`- Base: \`${report.baseSha}\`${baseNote}`)
  lines.push(`- Target: \`${report.targetSha}\`${targetNote}`)
  lines.push(`- Range: \`${report.baseSha}..${report.targetSha}\``)
  lines.push(
    `- First-parent commits scanned: ${report.totalFirstParentScanned} (${report.matchingFirstParentCount} matching watched areas, ${report.matchingMergeCount} merges)`
  )
  lines.push(`- Merge branch commits touching watched areas: ${report.matchingBranchCommitCount}`)
  lines.push(
    `- Net watched files changed: ${report.netFiles.length} (A: ${statusCounts.A}, M: ${statusCounts.M}, D: ${statusCounts.D}, R: ${statusCounts.R}, C: ${statusCounts.C}, T: ${statusCounts.T})`
  )
  lines.push('')
  lines.push('## Watched areas')
  lines.push('')
  for (const area of WATCHED_AREAS) {
    const patterns = [...(area.prefixes ?? []), ...(area.exact ?? [])]
      .map((pattern) => `\`${pattern}\``)
      .join(', ')
    lines.push(`- \`${area.id}\`: ${area.label} (${patterns})`)
  }
  lines.push('')
  lines.push('## Summary by area')
  lines.push('')
  lines.push(
    '| Area | Net files | Added | Modified | Deleted | Renamed | First-parent commits | Merge branch commits |'
  )
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const row of report.areaSummary) {
    lines.push(
      `| \`${row.id}\` | ${row.netFiles} | ${row.added} | ${row.modified} | ${row.deleted} | ${row.renamed} | ${row.firstParentCommits} | ${row.mergeBranchCommits} |`
    )
  }
  lines.push('')
  lines.push('## First-parent history')
  lines.push('')
  if (report.entries.length === 0) {
    lines.push('No watched changes in range.')
    lines.push('')
  } else {
    for (const entry of report.entries) {
      const shortSha = entry.sha.slice(0, 10)
      const areaText = entry.areas.join(', ')
      const flagText = entry.flags.length > 0 ? ` | flags: ${entry.flags.join(', ')}` : ''
      const mixedNote =
        entry.unwatchedCount > 0 ? ` (+${entry.unwatchedCount} unwatched files)` : ''
      lines.push(`### \`${shortSha}\` (${entry.kind}) ${entry.subject}`)
      lines.push('')
      lines.push(`- Full SHA: \`${entry.sha}\` | areas: ${areaText}${flagText}${mixedNote}`)
      if (entry.watchedFiles.length === 0) {
        lines.push('- Net diff against first parent: none in watched areas')
      } else {
        lines.push(`- Net diff against first parent (${entry.watchedFiles.length} watched files):`)
        for (const file of entry.watchedFiles) {
          lines.push(`  - ${formatFileLine(file)}`)
        }
      }
      if (entry.kind === 'merge') {
        if (entry.branchCommits.length === 0) {
          lines.push('- Branch commits touching watched areas: none')
        } else {
          lines.push(`- Branch commits touching watched areas (${entry.branchCommits.length}):`)
          for (const branchCommit of entry.branchCommits) {
            const branchShort = branchCommit.sha.slice(0, 10)
            const branchFlags =
              branchCommit.flags.length > 0 ? ` | flags: ${branchCommit.flags.join(', ')}` : ''
            const branchUnwatched =
              branchCommit.unwatchedCount > 0 ? ` (+${branchCommit.unwatchedCount} unwatched)` : ''
            lines.push(
              `  - \`${branchShort}\` ${branchCommit.subject} [areas: ${branchCommit.areas.join(', ')}${branchFlags}]${branchUnwatched}`
            )
            for (const file of branchCommit.watchedFiles) {
              lines.push(`    - ${formatFileLine(file)}`)
            }
          }
        }
      }
      lines.push('')
    }
  }

  lines.push('## Net file changes')
  lines.push('')
  if (report.netFiles.length === 0) {
    lines.push('No watched files changed between base and target.')
    lines.push('')
  } else {
    for (const area of WATCHED_AREAS) {
      const files = report.netFiles.filter((file) => file.areas.includes(area.id))
      if (files.length === 0) continue
      lines.push(`### \`${area.id}\` (${files.length})`)
      lines.push('')
      for (const file of files) {
        lines.push(`- ${formatFileLine(file)}`)
      }
      lines.push('')
    }
  }

  return `${lines.join('\n')}\n`
}

function parseArgs(argv) {
  const options = {
    baseRef: null,
    targetRef: null,
    outPath: null,
    repoDir: null,
    format: 'markdown'
  }
  const args = [...argv]
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') continue
    if (arg === '--help' || arg === '-h') {
      return { help: true }
    }
    const readValue = (flag) => {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for ${flag}`)
      }
      index += 1
      return value
    }
    if (arg === '--base') {
      options.baseRef = readValue('--base')
    } else if (arg === '--target') {
      options.targetRef = readValue('--target')
    } else if (arg === '--out') {
      options.outPath = readValue('--out')
    } else if (arg === '--repo') {
      options.repoDir = readValue('--repo')
    } else if (arg === '--format') {
      options.format = readValue('--format')
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!options.baseRef) throw new Error('Missing required argument: --base <sha>')
  if (!options.targetRef) throw new Error('Missing required argument: --target <sha>')
  if (options.format !== 'markdown' && options.format !== 'json') {
    throw new Error(`Unsupported --format "${options.format}": expected "markdown" or "json"`)
  }
  return options
}

function usage() {
  return [
    'Usage: pnpm android:ios-drift -- --base <sha> --target <sha> --out <file> [--repo <dir>] [--format markdown|json]',
    '',
    'Lists iOS, core, contract, binding, shared locale, sync-server route, and sync-protocol doc drift',
    'across a verified full-history ancestry range, inspecting both merge net diffs and branch commits.'
  ].join('\n')
}

function runCli(argv, cwd = process.cwd()) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(`${usage()}\n`)
    return 0
  }
  const repoDir = options.repoDir
    ? resolve(cwd, options.repoDir)
    : execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd,
        encoding: 'utf8'
      }).trim()
  const report = collectDrift({
    repoDir,
    baseRef: options.baseRef,
    targetRef: options.targetRef
  })
  const output =
    options.format === 'json' ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdown(report)
  if (options.outPath && options.outPath !== '-') {
    const resolvedOut = resolve(cwd, options.outPath)
    mkdirSync(dirname(resolvedOut), { recursive: true })
    writeFileSync(resolvedOut, output, 'utf8')
  } else {
    process.stdout.write(output)
  }
  return 0
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  try {
    process.exitCode = runCli(process.argv.slice(2))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`android:ios-drift: ${message}\n`)
    process.exitCode = 1
  }
}
