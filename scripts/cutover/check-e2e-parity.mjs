// The ledger of e2e ports (Step 43, #3560): apps/desktop-tauri/e2e/PARITY.md has one row per
// Electron spec under apps/desktop/tests/e2e, keyed by its stem (the file name without .e2e.ts).
// The Tauri column holds the port's path under apps/desktop-tauri/e2e, `pending`, or `dropped`.
//
// No arguments (CI): fails on an Electron spec without a row, a row for a spec that no longer
// exists, a path that does not exist, a port under another stem without a reason, and a `dropped`
// row without a reason from DROP_REASONS. A `pending` row whose same-stem port now exists is
// reported, not failed: open port PRs land without editing this file.
// --write: rewrites PARITY.md, one fixed-format line per row, so a fill changes only its own line.
// Same-stem ports fill in, new Electron specs get a `pending` row, removed ones lose theirs.
// Hand-written cells (a pending note, a renamed port, a drop) are kept.
// --strict (Step 43, before the Electron suite is deleted): also fails on every `pending` row,
// and on a `pending` row whose port exists.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const ELECTRON_DIR = 'apps/desktop/tests/e2e'
const TAURI_DIR = 'apps/desktop-tauri/e2e'
const PARITY = `${TAURI_DIR}/PARITY.md`
const SUFFIX = '.e2e.ts'
const PENDING = 'pending'
const DROPPED = 'dropped'

// The only reasons a spec may be dropped. A drop's Reason cell starts with the key; `stems`, when
// set, also limits the key to those specs.
const DROP_REASONS = {
  'electron-updater': {
    text: 'exercises electron-updater, which the Tauri updater replaces'
  },
  'pdfjs-worker-chromium': {
    text: "exercises the pdf.js worker under Electron's Chromium"
  },
  'playwright-memry-attach': {
    text: 'exercises the playwright-memry attach to a running Electron app'
  },
  // The Electron CRDT store process (preflight child, probe timeout, in-memory fallback) has no
  // Tauri counterpart: bodies live in the vault's data.db, and a store that cannot be written
  // opens read-only (specs/editor/core-readonly-window.e2e.ts).
  'crdt-store-process': {
    text: 'exercises the Electron-only CRDT store process',
    stems: [
      'crdt-store-late-open',
      'in-memory-session-edits-survive-store',
      'restored-tab-in-memory-keeps-note-body'
    ]
  }
}

const stemOf = (file) => basename(file).slice(0, -SUFFIX.length)
const specFiles = (dir) =>
  readdirSync(dir, { recursive: true })
    .filter((file) => file.endsWith(SUFFIX))
    .map((file) => file.split('\\').join('/'))
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))

// Reads the specs of both apps: the Electron stems, and each Tauri stem with its paths under
// apps/desktop-tauri/e2e.
function readSpecs(root) {
  const electron = specFiles(join(root, ELECTRON_DIR)).map(stemOf).toSorted()
  const tauri = new Map()
  for (const file of specFiles(join(root, TAURI_DIR, 'specs'))) {
    const stem = stemOf(file)
    tauri.set(stem, [...(tauri.get(stem) ?? []), `specs/${file}`])
  }
  return { electron, tauri }
}

const unquote = (cell) => cell.replace(/^`(.*)`$/, '$1')

// The table rows of PARITY.md as a stem -> { tauri, reason } map. Lines outside the table are
// the generated header and are not read.
function parseParity(text) {
  const rows = new Map()
  const errors = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim())
    if (cells[0] === 'Electron spec' || /^:?-+:?$/.test(cells[0])) continue
    if (cells.length !== 3) {
      errors.push(`malformed row (want 3 cells): ${line}`)
      continue
    }
    const [stem, tauri, reason] = [unquote(cells[0]), unquote(cells[1]), cells[2]]
    if (rows.has(stem)) errors.push(`${stem}: more than one row`)
    else rows.set(stem, { tauri, reason })
  }
  return { rows, errors }
}

// Compares the rows with the specs on disk. `fixable` lists what --write repairs; `errors` lists
// what needs a hand edit. `rows` is the table --write writes, in Electron stem order. With `fill`
// off, a `pending` row whose port exists stays pending in `rows` and is listed in `info`.
function reconcile({ electron, tauri }, parsed, exists, { strict = false, fill = true } = {}) {
  const errors = [...parsed.errors]
  const fixable = []
  const info = []
  const seen = new Set()
  const rows = []
  for (const stem of electron) {
    if (seen.has(stem)) errors.push(`${stem}: two Electron specs share this stem`)
    seen.add(stem)
    const ports = tauri.get(stem) ?? []
    const port = ports.length === 1 ? ports[0] : undefined
    const row = parsed.rows.get(stem)
    if (ports.length > 1 && (!row || row.tauri === PENDING))
      errors.push(`${stem}: ${ports.join(' and ')} share the stem; name one in the row`)
    if (!row) {
      fixable.push(`${stem}: no row`)
      rows.push({ stem, tauri: port ?? PENDING, reason: '' })
      continue
    }
    rows.push({ stem, ...row })
    if (row.tauri === PENDING) {
      if (port && !fill) {
        info.push(`${stem}: row says pending, but ${port} exists`)
      } else if (port) {
        fixable.push(`${stem}: row says pending, but ${port} exists`)
        rows[rows.length - 1] = { stem, tauri: port, reason: '' }
      } else if (strict) {
        errors.push(`${stem}: pending (--strict)`)
      }
    } else if (row.tauri === DROPPED) {
      const key = row.reason.split(':')[0].trim()
      const allowed = DROP_REASONS[key]
      if (!allowed) {
        errors.push(`${stem}: dropped needs a reason from: ${Object.keys(DROP_REASONS).join(', ')}`)
      } else if (allowed.stems && !allowed.stems.includes(stem)) {
        errors.push(`${stem}: ${key} drops only ${allowed.stems.join(', ')}`)
      }
      if (ports.length > 0) errors.push(`${stem}: dropped, but ${ports.join(' and ')} exists`)
    } else if (
      !row.tauri.startsWith('specs/') ||
      !row.tauri.endsWith(SUFFIX) ||
      row.tauri.split('/').includes('..')
    ) {
      errors.push(`${stem}: Tauri spec "${row.tauri}" is not specs/**${SUFFIX}, pending or dropped`)
    } else if (!exists(row.tauri)) {
      errors.push(`${stem}: ${row.tauri} does not exist`)
    } else if (stemOf(row.tauri) !== stem && row.reason === '') {
      errors.push(`${stem}: ${row.tauri} has another stem; say in Reason what it covers`)
    }
  }
  for (const stem of parsed.rows.keys())
    if (!seen.has(stem)) fixable.push(`${stem}: no Electron spec ${ELECTRON_DIR}/${stem}${SUFFIX}`)
  return { rows, errors, fixable, info }
}

const cell = (tauri) => (tauri === PENDING || tauri === DROPPED ? tauri : `\`${tauri}\``)

function renderParity(rows) {
  return [
    '# Electron e2e parity',
    '',
    `One row per Electron spec in \`${ELECTRON_DIR}\`, named by its stem (the file name without`,
    `\`${SUFFIX}\`). The Tauri spec column holds the port's path under \`${TAURI_DIR}\`, \`pending\`,`,
    'or `dropped`.',
    '',
    '`node scripts/cutover/check-e2e-parity.mjs` checks this file against both suites, and',
    '`--write` regenerates it: a port with the same stem fills in, a new Electron spec gets a',
    '`pending` row, and a removed one loses its row. Edit the Tauri spec and Reason cells by hand',
    'for a pending note, a port under another stem (its path plus what it covers), or a drop.',
    '`--write` keeps those cells. Without a flag, a `pending` row whose port exists is reported',
    'and passes, so a port PR need not edit this file. `--strict` (Step 43) also fails on every',
    '`pending` row.',
    '',
    'A `dropped` row names one of these reasons first:',
    '',
    ...Object.entries(DROP_REASONS).map(
      ([key, { text, stems }]) =>
        `- \`${key}\`: ${text}${stems ? ` (${stems.map((stem) => `\`${stem}\``).join(', ')})` : ''}.`
    ),
    '',
    ...table(rows.map((row) => [`\`${row.stem}\``, cell(row.tauri), row.reason])),
    ''
  ].join('\n')
}

// One unpadded line per row: a padded table re-pads every row when one path grows the column, and
// parallel port PRs would then conflict. The prettier-ignore comment keeps oxfmt from padding it.
const line = (cells) => `|${cells.map((text) => (text ? ` ${text} ` : ' ')).join('|')}|`
function table(body) {
  return [
    '<!-- prettier-ignore -->',
    line(['Electron spec', 'Tauri spec', 'Reason']),
    line(['---', '---', '---']),
    ...body.map(line)
  ]
}

// Reads the ledger in one call (no exists-then-read race); a missing ledger reads as empty.
function readParity(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

// Runs the check (or --write) on the repo at `root`. Returns the exit code.
export function run(args, root = REPO, log = console) {
  const write = args.includes('--write')
  const path = join(root, PARITY)
  const text = readParity(path)
  const strict = args.includes('--strict')
  const result = reconcile(
    readSpecs(root),
    parseParity(text),
    (spec) => existsSync(join(root, TAURI_DIR, spec)),
    { strict, fill: write || strict }
  )
  const rendered = renderParity(result.rows)
  if (write) {
    for (const message of result.fixable) log.log(`e2e parity: fixed ${message}`)
    if (rendered !== text) writeFileSync(path, rendered)
  } else {
    for (const message of result.fixable) log.error(`e2e parity: ${message} (run --write)`)
    if (result.fixable.length === 0 && result.errors.length === 0 && rendered !== text)
      log.error(`e2e parity: ${PARITY} is not what --write produces (run --write)`)
  }
  for (const message of result.info) log.log(`e2e parity: ${message} (--write fills it)`)
  for (const message of result.errors) log.error(`e2e parity: ${message}`)
  const failed = result.errors.length > 0 || (!write && rendered !== text)
  if (!failed) log.log(`e2e parity: ${result.rows.length} Electron specs, ${PARITY} OK`)
  return failed ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(run(process.argv.slice(2)))
