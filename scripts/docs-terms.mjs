#!/usr/bin/env node
// Term guard for the docs site (#3559 section 1): fails with `file:line term`
// for Electron-era terms outside `<!-- legacy:start -->`..`<!-- legacy:end -->`.
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const LEGACY_START = /^<!--\s*legacy:start\s*-->$/
const LEGACY_END = /^<!--\s*legacy:end\s*-->$/
const MIN_OPENING_SENTENCE = 40

// Pages that describe the migration from Electron or the update bridge, and the
// pages where #3559 section 3 asks for one legacy note. Paths relative to apps/docs/src.
export const LEGACY_ALLOWED_PAGES = new Set([
  'guide/install.md',
  'architecture/electron-migration.md',
  'contribute/electron-profile-format.md',
  'contribute/releasing.md',
  'contribute/gotchas.md',
  'architecture/monorepo.md',
  'architecture/ipc.md',
  'architecture/observability.md'
])

// A debug build binds the inspector shortcuts, and contributor pages document them.
const USER_PAGE = /^(guide|user-guide)\//

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
}

function literal(term, flags = '') {
  return {
    term,
    pattern: new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(term)}(?![A-Za-z0-9_])`, `g${flags}`)
  }
}

function databaseFile(name) {
  return {
    term: name,
    pattern: new RegExp(
      `(?<![A-Za-z0-9_])(?<!\\.memry/core/)${escapeRegExp(name)}(?![A-Za-z0-9_])`,
      'g'
    )
  }
}

export const BANNED_TERMS = [
  // `electronic` is an ordinary word; `electron-builder` and friends report their own term.
  { term: 'Electron', pattern: /(?<![A-Za-z0-9_])electron(?!ic)/gi },
  literal('Chromium', 'i'),
  literal('electron-builder'),
  literal('electron-updater'),
  literal('electron-vite'),
  literal('electron-log'),
  literal('ELECTRON_RUN_AS_NODE'),
  literal('better-sqlite3'),
  literal('classic-level'),
  literal('y-leveldb'),
  // Prose writes the store as `LevelDB`.
  literal('leveldb', 'i'),
  literal('ensure-native'),
  literal('safeStorage'),
  literal('keytar'),
  literal('userData'),
  literal('preload'),
  literal('ipcMain'),
  literal('ipcRenderer'),
  literal('BrowserWindow'),
  literal('window.api'),
  literal('@memry/rpc'),
  literal('@memry/app-core'),
  literal('Playwright'),
  literal('DevTools'),
  { ...literal('Cmd+Opt+I'), userPagesOnly: true },
  { ...literal('Ctrl+Shift+I'), userPagesOnly: true },
  databaseFile('data.db'),
  databaseFile('index.db')
]

// Link targets are not scanned, so a link to /architecture/electron-migration passes.
// Blanking keeps column positions, so the label text is still checked.
function blank(match) {
  return ' '.repeat(match.length)
}

function blankLinkTargets(line) {
  return line
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, blank)
    .replace(/^\s*\[[^\]]+\]:\s+\S+.*$/, blank)
    .replace(/\b(?:href|src)\s*=\s*("[^"]*"|'[^']*')/gi, blank)
}

function termsInLine(line, page) {
  const matches = []
  for (const banned of BANNED_TERMS) {
    if (banned.userPagesOnly && !USER_PAGE.test(page)) continue
    for (const match of line.matchAll(banned.pattern)) {
      matches.push({ term: banned.term, start: match.index, end: match.index + match[0].length })
    }
  }
  // Report the most specific term: `electron-builder`, not also `Electron`.
  const kept = matches.filter(
    (inner) =>
      !matches.some(
        (outer) =>
          outer !== inner &&
          outer.start <= inner.start &&
          outer.end >= inner.end &&
          outer.end - outer.start > inner.end - inner.start
      )
  )
  return [...new Set(kept.toSorted((a, b) => a.start - b.start).map((match) => match.term))]
}

// `page` is the path relative to apps/docs/src with forward slashes.
export function checkPage(page, text) {
  const findings = []
  const lines = text.split(/\r?\n/)
  let regionStart = null
  lines.forEach((rawLine, index) => {
    const lineNumber = index + 1
    const trimmed = rawLine.trim()
    if (LEGACY_START.test(trimmed)) {
      if (regionStart !== null) {
        findings.push({ line: lineNumber, term: 'nested legacy:start' })
        return
      }
      regionStart = lineNumber
      if (!LEGACY_ALLOWED_PAGES.has(page)) {
        findings.push({ line: lineNumber, term: 'legacy region outside allow list' })
      }
      // The opening sentence is the first non-blank line: a blank line after the
      // HTML comment keeps the region's text Markdown.
      const opening = lines.slice(index + 1).find((next) => next.trim() !== '') ?? ''
      if (opening.trim().length < MIN_OPENING_SENTENCE || LEGACY_END.test(opening.trim())) {
        findings.push({ line: lineNumber, term: 'legacy region without opening sentence' })
      }
      return
    }
    if (LEGACY_END.test(trimmed)) {
      if (regionStart === null)
        findings.push({ line: lineNumber, term: 'legacy:end without legacy:start' })
      regionStart = null
      return
    }
    if (regionStart !== null) return
    for (const term of termsInLine(blankLinkTargets(rawLine), page)) {
      findings.push({ line: lineNumber, term })
    }
  })
  if (regionStart !== null)
    findings.push({ line: regionStart, term: 'legacy:start without legacy:end' })
  return findings
}

function listMarkdown(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listMarkdown(full))
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(full)
  }
  return files
}

// Returns `{ file, line, term }` findings; `file` is relative to `root`.
export function checkDocsTerms({ root = repoRoot, pages = [] } = {}) {
  const docs = path.join(root, 'apps/docs/src')
  const files =
    pages.length > 0 ? pages.map((page) => path.resolve(page)) : listMarkdown(docs).toSorted()
  const findings = []
  for (const file of files) {
    const page = path.relative(docs, file).split(path.sep).join('/')
    if (page.startsWith('../') || path.isAbsolute(page)) {
      throw new Error(`docs terms: ${file} is not under ${docs}`)
    }
    const relativeFile = path.relative(root, file).split(path.sep).join('/')
    for (const finding of checkPage(page, readFileSync(file, 'utf8'))) {
      findings.push({ file: relativeFile, ...finding })
    }
  }
  return { files: files.length, findings }
}

function runCli() {
  const { files, findings } = checkDocsTerms({ pages: process.argv.slice(2) })
  for (const { file, line, term } of findings) console.log(`${file}:${line} ${term}`)
  if (findings.length > 0) {
    const pages = new Set(findings.map((finding) => finding.file)).size
    console.error(
      `docs terms: ${findings.length} findings in ${pages} of ${files} pages under apps/docs/src`
    )
    process.exit(1)
  }
  console.error(`docs terms: ${files} pages clean`)
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  try {
    runCli()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }
}
