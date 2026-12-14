#!/usr/bin/env node
// The installer size budget (Step 41, #3558): every macOS installer of a release is at most 100 MiB,
// every Windows installer at most 110 MiB, every Linux installer at most 180 MiB.
// Usage: node scripts/perf/check-installer-size.mjs <asset-dir> --version V [--set ci|release|linux]
//        node scripts/perf/check-installer-size.mjs --list --version V [--set ...]
//   --list         print the names the set checks, one per line, and size nothing
//   --set ci       the macOS and Linux installers the CI build jobs stage (default)
//   --set release  ci plus the Windows Setups the Mac packs and signs
//   --set linux    the AppImage and the Linux full package alone (the update bridge rehearsal)
// The Velopack full packages are update downloads, not installers: reported with no limit.
// Prints a Markdown table and exits 1 naming every installer over the limit and every missing file.
import { statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isMain } from '../release/is-main.mjs'
import { ciAssets, releaseAssets } from '../release/required-assets.mjs'
import { assetNames } from '../release/vpk-args.mjs'

// #3558 Design, budgets: "installer at most 100 MB per platform with ML models downloaded on demand",
// measured as 104,857,600 bytes (#3558 Design, installer size).
export const INSTALLER_LIMIT_BYTES = 104_857_600
// Kaan, 5 Dec: Linux gets its own budget, a departure from #3558. Kaan, 10 Dec (#7415): 180 MiB,
// up from 150. The AppImage bundles WebKitGTK (about 60 MB compressed) and, since #4849, the
// worker, the CLI, pdfium and the sandbox assets: 197.8 MiB in the 9 Dec rehearsal, about 168 MiB
// projected with the zstd squashfs (`vpk-pack.mjs`) and opt-level "s" (#7414). Electron's AppImage is 253 MiB.
export const LINUX_INSTALLER_LIMIT_BYTES = 188_743_680
// Kaan, 13 Dec (#7590): Windows gets 110 MiB, a departure from #3558; macOS stays at 100. A Setup
// is Velopack's 6 MB installer program plus the whole full package, and the Windows binaries are
// larger than the macOS ones: 113.5 and 108.3 MiB (x64, arm64) in the 10 Dec rehearsal, with a
// separate CLI binary that #7590 folded into the app binary.
export const WINDOWS_INSTALLER_LIMIT_BYTES = 115_343_360

const INSTALLER_PATTERN = /\.(?:dmg|exe|AppImage|deb)$/
const LINUX_INSTALLER_PATTERN = /\.(?:AppImage|deb)$/
const WINDOWS_INSTALLER_PATTERN = /\.exe$/
const UPDATE_PACKAGE_PATTERN = /-full\.nupkg$/
/** The Linux installer and full package under their published names: the rehearsal's set. */
function linuxAssets(version) {
  const linux = assetNames('linux-x64', version)
  return { required: [linux.appImage, linux.full], optional: [] }
}

const SETS = { ci: ciAssets, release: releaseAssets, linux: linuxAssets }
const USAGE =
  'usage: check-installer-size.mjs <asset-dir>|--list --version V [--set ci|release|linux]'

function installerLimit(name) {
  if (LINUX_INSTALLER_PATTERN.test(name)) return LINUX_INSTALLER_LIMIT_BYTES
  if (WINDOWS_INSTALLER_PATTERN.test(name)) return WINDOWS_INSTALLER_LIMIT_BYTES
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
      set: { type: 'string', default: 'ci' },
      list: { type: 'boolean', default: false }
    }
  })
  const [dir] = positionals
  if (!values.version || !SETS[values.set] || (!dir && !values.list)) throw new Error(USAGE)
  if (values.list) {
    for (const { name } of sizedAssets(values.version, values.set)) console.log(name)
    return 0
  }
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
