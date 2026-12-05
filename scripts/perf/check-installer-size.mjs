#!/usr/bin/env node
// The installer size budget (Step 41, #3558): every macOS and Windows installer of a release is at
// most 100 MiB, every Linux installer at most 150 MiB.
// Usage: node scripts/perf/check-installer-size.mjs <asset-dir> --version V [--set ci|release]
//   --set ci       the macOS and Linux installers the CI build jobs stage (default)
//   --set release  ci plus the Windows Setups the Mac packs and signs
// The Velopack full packages are update downloads, not installers: reported with no limit.
// Prints a Markdown table and exits 1 naming every installer over the limit and every missing file.
import { statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'
import { ciAssets, releaseAssets } from '../release/required-assets.mjs'

// #3558 Design, budgets: "installer at most 100 MB per platform with ML models downloaded on demand",
// measured as 104,857,600 bytes (#3558 Design, installer size).
export const INSTALLER_LIMIT_BYTES = 104_857_600
// Kaan, 5 Dec: Linux gets 150 MiB, a departure from #3558. The AppImage measured 139,614,712
// bytes (133 MiB) in the 4 Nov rehearsal; 150 MiB keeps it passing with about 17 MiB of headroom.
export const LINUX_INSTALLER_LIMIT_BYTES = 157_286_400

const INSTALLER_PATTERN = /\.(?:dmg|exe|AppImage|deb)$/
const LINUX_INSTALLER_PATTERN = /\.(?:AppImage|deb)$/
const UPDATE_PACKAGE_PATTERN = /-full\.nupkg$/
const SETS = { ci: ciAssets, release: releaseAssets }
const USAGE = 'usage: check-installer-size.mjs <asset-dir> --version V [--set ci|release]'

function installerLimit(name) {
  if (LINUX_INSTALLER_PATTERN.test(name)) return LINUX_INSTALLER_LIMIT_BYTES
  return INSTALLER_PATTERN.test(name) ? INSTALLER_LIMIT_BYTES : null
}

/** The required assets of `set` this check sizes: installers with the limit, full packages with none. */
export function sizedAssets(version, set) {
  return SETS[set](version)
    .required.filter((name) => INSTALLER_PATTERN.test(name) || UPDATE_PACKAGE_PATTERN.test(name))
    .map((name) => ({ name, limit: installerLimit(name) }))
}

/** One row per sized asset of `dir` and the failures among them. */
export function checkInstallerSizes(dir, version, set) {
  const rows = sizedAssets(version, set).map(({ name, limit }) => {
    let bytes
    try {
      bytes = statSync(path.join(dir, name)).size
    } catch (error) {
      if (error.code === 'ENOENT') return { name, bytes: null, limit, result: 'missing' }
      throw error
    }
    if (limit === null) return { name, bytes, limit, result: 'report' }
    return { name, bytes, limit, result: bytes <= limit ? 'pass' : 'over' }
  })
  const failures = rows
    .filter((row) => row.result === 'missing' || row.result === 'over')
    .map((row) =>
      row.result === 'missing'
        ? `missing: ${row.name}`
        : `over: ${row.name} is ${row.bytes} bytes, limit ${row.limit}`
    )
  return { rows, failures }
}

const mib = (bytes) => (bytes / 1024 / 1024).toFixed(1)

export function formatTable(rows) {
  const lines = [
    '| asset | bytes | MiB | limit MiB | result |',
    '| --- | ---: | ---: | ---: | --- |'
  ]
  for (const { name, bytes, limit, result } of rows) {
    lines.push(
      `| ${name} | ${bytes ?? '-'} | ${bytes === null ? '-' : mib(bytes)} | ${limit === null ? '-' : mib(limit)} | ${result} |`
    )
  }
  return lines.join('\n')
}

export function runCli(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      version: { type: 'string' },
      set: { type: 'string', default: 'ci' }
    }
  })
  const [dir] = positionals
  if (!dir || !values.version || !SETS[values.set]) throw new Error(USAGE)
  const { rows, failures } = checkInstallerSizes(dir, values.version, values.set)
  console.log(formatTable(rows))
  for (const failure of failures) console.error(`installer size: ${failure}`)
  return failures.length === 0 ? 0 : 1
}

if (isMain(import.meta)) {
  try {
    process.exitCode = runCli(process.argv.slice(2))
  } catch (error) {
    console.error(`installer size: ${error.message}`)
    process.exitCode = 1
  }
}
