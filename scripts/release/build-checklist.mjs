#!/usr/bin/env node
// Writes the parity checklist of a release, apps/docs/src/contribute/release-checklist.md (Step 44, #3561).
// Usage: node scripts/release/build-checklist.mjs [--out <path>]
//
// Rows: one per page under apps/docs/src/user-guide/, one per id in the `## Parity rows` section of
// the step issues #3518 to #3560 (read with `gh`), and RELEASE_ROWS. A row in PLATFORMS gets one
// line per platform listed there, every other row one macOS arm64 e2e line. A rerun keeps the
// Result and Evidence of every line whose Id and Platform still exist, and moves a line that holds a
// result but whose row is gone to "Retired rows", so regenerating never drops recorded evidence.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { isMain } from './is-main.mjs'

const REPO_ROOT = path.join(import.meta.dirname, '..', '..')
const GUIDE_DIR = path.join(REPO_ROOT, 'apps/docs/src/user-guide')
const DEFAULT_OUT = path.join(REPO_ROOT, 'apps/docs/src/contribute/release-checklist.md')
const REPO = 'memrynote/memry'
// Steps 01 to 43 of epic #3517. Step 44 (#3561) owns this page and lists no parity rows.
const STEP_ISSUES = Array.from({ length: 3560 - 3518 + 1 }, (_, i) => 3518 + i)

const MAC = 'macOS arm64'
const WIN = 'Windows 11 ARM64'
const LINUX = 'Ubuntu 24.04'
const E2E = [MAC, WIN, LINUX].map((os) => `${os} e2e`)
const CANDIDATE = [MAC, WIN, LINUX].map((os) => `${os} candidate`)
const DEFAULT_PLATFORMS = [`${MAC} e2e`]
// Deep links, notifications, EventKit and keychain depend on the installed, signed bundle, so #3561
// walks them again on the installed candidate.
const E2E_AND_CANDIDATE = [...E2E, ...CANDIDATE]
const EVENTKIT = [`${MAC} e2e`, `${MAC} candidate`]

/** Rows #3561 walks on more than macOS: tray, global shortcuts, deep links, notifications, EventKit,
 * file watcher, keychain and WebView rendering. An id here that no input lists fails the build. */
export const PLATFORMS = new Map([
  // Tray
  ['inv09#8', E2E],
  ['inv09#9', E2E],
  ['guide:menu-bar', E2E],
  // Global shortcuts
  ['inv09#19', E2E],
  ['inv09#20', E2E],
  // File watcher
  ['inv11#26', E2E],
  // Deep links
  ['inv09#29', E2E_AND_CANDIDATE],
  ['inv09#74', E2E_AND_CANDIDATE],
  ['inv07#49', E2E_AND_CANDIDATE],
  ['inv06#73', E2E_AND_CANDIDATE],
  ['inv10#30', E2E_AND_CANDIDATE],
  // Notifications
  ['inv12#60', E2E_AND_CANDIDATE],
  ['inv12#26', E2E_AND_CANDIDATE],
  ['inv09#51', E2E_AND_CANDIDATE],
  ['inv09#52', E2E_AND_CANDIDATE],
  ['inv09#53', E2E_AND_CANDIDATE],
  ['inv04#43', E2E_AND_CANDIDATE],
  // Keychain
  ['inv06#57', E2E_AND_CANDIDATE],
  ['inv06#59', E2E_AND_CANDIDATE],
  ['inv09#38', E2E_AND_CANDIDATE],
  // EventKit (macOS only)
  ['inv07#36', EVENTKIT],
  ['inv07#37', EVENTKIT]
])

const RELEASE_ROWS = [
  {
    id: 'rel:webview-rendering',
    row: 'WebView rendering: WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux',
    owner: '#3561',
    platforms: E2E
  },
  {
    id: 'rel:file-text-worker',
    row: 'File-text worker: OCR text of an image fixture and text of a PDF fixture',
    owner: '#3542',
    platforms: E2E
  },
  {
    id: 'rel:cli-shim',
    row: 'CLI shim: install, `memrynote --json vault current`, uninstall',
    owner: '#3552',
    platforms: E2E
  },
  {
    id: 'rel:eventkit-prompt',
    row: 'EventKit permission prompt on the first calendar access',
    owner: '#3546',
    platforms: EVENTKIT
  },
  {
    id: 'rel:assert-payload',
    row: '`node scripts/release/assert-payload.mjs <payload-dir> <os>` passes on the candidate payload',
    owner: '#3556',
    platforms: CANDIDATE
  },
  {
    id: 'rel:telemetry-upgrade-vs-clean',
    row: 'Telemetry rehearsal: sandboxed Electron upgrade and clean Tauri install produce distinguishable outcomes (`runtime`, `launch_kind`, `migration_mode`, `install_hash`)',
    owner: '#7981',
    platforms: DEFAULT_PLATFORMS
  },
  {
    id: 'rel:telemetry-save-recovery',
    row: 'Telemetry rehearsal: failed note save followed by successful retry (`note_save_failed` + `note_save_recovered`) differs from an unresolved failure',
    owner: '#7981',
    platforms: DEFAULT_PLATFORMS
  },
  {
    id: 'rel:telemetry-opt-out-upgrade',
    row: 'Telemetry rehearsal: opted-out Electron upgrade (and corrupt `telemetry.json`) sends zero telemetry or diagnostic log bytes',
    owner: '#7981',
    platforms: DEFAULT_PLATFORMS
  },
  {
    id: 'rel:telemetry-alert-rehearsal',
    row: 'Telemetry rehearsal: exercise one failure and its pause-distribution alert via `scripts/analytics/release-decision.mjs` on a sandboxed upgrade',
    owner: '#7981',
    platforms: DEFAULT_PLATFORMS
  }
]

const HEADER =
  '| Id | Row | Owner | Platform | Result | Evidence |\n| --- | --- | --- | --- | --- | --- |'
const PARITY_ROW = /^- `(inv\d+#[^`]+)`\s*(.*)$/

function cell(text) {
  return text.replaceAll('\n', ' ').replaceAll('|', '\\|').trim()
}

function tableLine(cells) {
  return `| ${cells.join(' | ')} |`
}

function guideRows(guideDir) {
  return readdirSync(guideDir, { recursive: true })
    .filter((file) => file.endsWith('.md'))
    .map((file) => file.split(path.sep).join('/'))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((file) => {
      const heading = readFileSync(path.join(guideDir, file), 'utf8').match(/^# (.+)$/m)
      const title = heading ? heading[1].trim() : file
      return {
        id: `guide:${file.slice(0, -'.md'.length)}`,
        row: `[${title}](../user-guide/${file})`,
        owner: '-'
      }
    })
}

function parityRows(issueBodies) {
  const rows = new Map()
  for (const [issue, body] of issueBodies) {
    const lines = body.split(/\r?\n/)
    const start = lines.findIndex((line) => line.trim() === '## Parity rows')
    if (start === -1) throw new Error(`#${issue} has no "## Parity rows" section`)
    for (const line of lines.slice(start + 1)) {
      if (line.startsWith('## ')) break
      const match = line.match(PARITY_ROW)
      if (!match) continue
      const [, id, title] = match
      const row = rows.get(id)
      if (row) row.owners.push(`#${issue}`)
      else rows.set(id, { id, row: title || id, owners: [`#${issue}`] })
    }
  }
  return [...rows.values()].map(({ owners, ...row }) => ({ ...row, owner: owners.join(', ') }))
}

function lineKey(id, platform) {
  return `${id}\u0000${platform}`
}

/** The lines of every table on an existing page, keyed by Id and Platform. */
function recordedLines(page) {
  const lines = new Map()
  for (const line of page.split(/\r?\n/)) {
    if (!line.startsWith('|') || /^\|\s*(Id\s*\||-{3})/.test(line)) continue
    const cells = line
      .split(/(?<!\\)\|/)
      .slice(1, -1)
      .map((c) => c.trim())
    if (cells.length !== 6) continue
    const [id, row, owner, platform, result, evidence] = cells
    lines.set(lineKey(id.replaceAll('`', ''), platform), { row, owner, result, evidence })
  }
  return lines
}

function table(rows, recorded) {
  const lines = []
  for (const { id, row, owner, platforms } of rows) {
    for (const platform of platforms ?? PLATFORMS.get(id) ?? DEFAULT_PLATFORMS) {
      const key = lineKey(id, platform)
      const kept = recorded.get(key)
      recorded.delete(key)
      lines.push(
        tableLine([
          `\`${id}\``,
          cell(row),
          owner,
          platform,
          kept?.result ?? '',
          kept?.evidence ?? ''
        ])
      )
    }
  }
  return `${HEADER}\n${lines.join('\n')}`
}

/**
 * The checklist page for the guide pages under `guideDir`, the parity rows of `issueBodies`
 * (issue number to body) and the release rows, keeping the results recorded on `existingPage`.
 */
export function buildChecklist({ guideDir, issueBodies, existingPage = '' }) {
  const guide = guideRows(guideDir)
  const parity = parityRows(issueBodies)
  const ids = new Set([...guide, ...parity, ...RELEASE_ROWS].map((row) => row.id))
  const unknown = [...PLATFORMS.keys()].filter((id) => !ids.has(id))
  if (unknown.length > 0) {
    throw new Error(`per-OS rows no input lists (renamed in an issue?): ${unknown.join(', ')}`)
  }

  const recorded = recordedLines(existingPage)
  const sections = [
    ['User guide pages', table(guide, recorded)],
    ['Parity rows of the step issues', table(parity, recorded)],
    ['Release rows', table(RELEASE_ROWS, recorded)]
  ]
  const retired = [...recorded]
    .filter(([, line]) => line.result || line.evidence)
    .map(([key, line]) => {
      const [id, platform] = key.split('\u0000')
      return tableLine([`\`${id}\``, line.row, line.owner, platform, line.result, line.evidence])
    })
  if (retired.length > 0) sections.push(['Retired rows', `${HEADER}\n${retired.join('\n')}`])

  return `${INTRO}\n${sections.map(([title, body]) => `## ${title}\n\n${body}\n`).join('\n')}`
}

const INTRO = `# Release parity checklist

Before the first Tauri release is published as a canary (gate G2 of Step 44, [#3561](https://github.com/memrynote/memry/issues/3561)), every line of this page needs a result. The page lists one row per user guide page, one row per parity row id that a step issue of epic [#3517](https://github.com/memrynote/memry/issues/3517) names in its \`Parity rows\` section, and the release rows of Step 44.

## How to walk a line

- **Platform** names where the line runs. An \`e2e\` line runs on an e2e build of the release commit (feature \`e2e\`, driven over WebDriver): macOS arm64 on a Mac, Windows 11 ARM64 and Ubuntu 24.04 in the vm-repro VMs with the e2e artifacts of that commit. A \`candidate\` line runs on the installed, signed release candidate, because deep links, notifications, EventKit and the keychain depend on the installed bundle.
- **Result** is \`pass\`, \`fail\` with the issue number, or \`n/a\` with the reason in Evidence. A failed line opens a GitHub issue labelled \`ready-for-agent\`, blocks G2, and is fixed in a separate PR.
- **Evidence** links the screenshots, logs or run that show the result.

## Regenerate

Run \`node scripts/release/build-checklist.mjs\` with \`gh\` signed in. It reads the user guide directory and the step issues #3518 to #3560, so a new guide page or parity row appears as a new line. It keeps the Result and Evidence of every line whose Id and Platform still exist, and moves a line with a result whose row is gone to Retired rows. Edit only the Result and Evidence columns by hand.
`

function fetchIssueBody(issue) {
  return execFileSync('gh', ['api', `repos/${REPO}/issues/${issue}`, '--jq', '.body'], {
    encoding: 'utf8',
    timeout: 60_000
  })
}

if (isMain(import.meta)) {
  const { values } = parseArgs({ options: { out: { type: 'string', default: DEFAULT_OUT } } })
  const issueBodies = new Map(STEP_ISSUES.map((issue) => [issue, fetchIssueBody(issue)]))
  const existingPage = existsSync(values.out) ? readFileSync(values.out, 'utf8') : ''
  writeFileSync(values.out, buildChecklist({ guideDir: GUIDE_DIR, issueBodies, existingPage }))
  console.log(`wrote ${path.relative(process.cwd(), values.out)}`)
}
