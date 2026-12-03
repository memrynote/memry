// The leftover list of Step 43 (#3560, Design sections 1 and 2), deleted with scripts/cutover/ in
// that step's last commit.
//
// No arguments: every tracked file of apps/desktop with no file at the same relative path under
// apps/desktop-tauri, as a Markdown table grouped by top-level folder. Each row has one fate:
// `moved` when a file with the same stem exists under apps/desktop-tauri or crates/ (stems compare
// lowercased with `-` read as `_`, so vault-watcher.ts finds vault_watcher.rs), `deleted-by-design`
// when DELETED_BY_DESIGN names it, else `missing`. Exits 1 on a `missing` row.
//
// --readers: every path under apps/desktop that the rest of the repo names (the section 2
// `git grep`), one row per hit with its fate: `same path in apps/desktop-tauri` when that file
// exists, else the first READER_FATES rule that matches. Exits 1 on a row without a fate.
import { execFileSync } from 'node:child_process'
import { basename, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const ELECTRON = 'apps/desktop/'
const TAURI = 'apps/desktop-tauri/'

// Files Tauri does not need, by path under apps/desktop.
const DELETED_BY_DESIGN = [
  {
    path: /^config\/electron-builder[^/]*\.yml$|^electron-builder\.env/,
    reason: 'electron-builder packaging config; Tauri does not package with electron-builder'
  },
  {
    path: /^config\/playwright\.config\.ts$/,
    reason: 'Playwright config of the Electron e2e suite; the Tauri suite runs on WebdriverIO'
  },
  {
    path: /^electron\.vite\.config\.ts$/,
    reason: 'electron-vite build config; apps/desktop-tauri/vite.config.ts builds the Tauri app'
  },
  { path: /^native\//, reason: 'Electron native helpers; the Rust crates replace them' },
  { path: /^build\//, reason: 'electron-builder build resources' }
]

// Stems that name a role, not a module (index.ts, types.ts): a file with one of them counts as
// moved only through the same relative path, since some file in the Tauri tree always shares it.
const GENERIC_STEMS = new Set(['index', 'types', 'utils', 'constants', 'helpers'])

// Fates of readers outside the app, first match wins: `reader` matches the reading file, `path`
// the apps/desktop path it names. The generators are the ones #3560 Design section 6 deletes.
// Section 6's history citations need each line read (a Rust test can also read apps/desktop at
// run time), so they get no rule here; Step 43 adds the rules it decides.
const READER_FATES = [
  {
    reader:
      /^crates\/(memry-desktop\/tests\/fixtures\/gen-[a-z-]+-vectors|memry-core\/tests\/fixtures\/gen-checklist-plain-vectors|memry-ml\/tests\/golden\/generate(-audio)?)\.mjs$/,
    path: /^/,
    fate: 'generator deleted; its output freezes at electron-final (section 6)'
  }
]

const MAX_COUNTERPARTS = 3

function git(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
  } catch (error) {
    // git grep exits 1 when nothing matches.
    if (error.status === 1 && args[0] === 'grep') return ''
    throw error
  }
}

const tracked = (root, dir) => git(root, ['ls-files', '-z', '--', dir]).split('\0').filter(Boolean)

const stemOf = (path) => basename(path, extname(path)).toLowerCase().replaceAll('-', '_')

// The top-level folder of a path under apps/desktop; src/ splits into src/main, src/renderer, ...
function folderOf(path) {
  const parts = path.split('/')
  if (parts.length === 1) return '.'
  return parts[0] === 'src' && parts.length > 2 ? `src/${parts[1]}` : parts[0]
}

const cell = (text) => text.replaceAll('|', '\\|')
const table = (head, rows) =>
  [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`)

function leftovers(root, log) {
  const electron = tracked(root, ELECTRON).map((path) => path.slice(ELECTRON.length))
  const counterparts = tracked(root, TAURI).concat(tracked(root, 'crates/'))
  const tauriPaths = new Set(
    counterparts.filter((path) => path.startsWith(TAURI)).map((path) => path.slice(TAURI.length))
  )
  const byStem = new Map()
  for (const path of counterparts) {
    const stem = stemOf(path)
    byStem.set(stem, [...(byStem.get(stem) ?? []), path])
  }

  const rows = []
  let same = 0
  let missing = 0
  for (const path of electron.toSorted()) {
    if (tauriPaths.has(path)) {
      same++
      continue
    }
    const stem = stemOf(path)
    const found = GENERIC_STEMS.has(stem) ? [] : (byStem.get(stem) ?? [])
    const design = DELETED_BY_DESIGN.find((rule) => rule.path.test(path))
    let fate
    let detail
    if (found.length > 0) {
      fate = 'moved'
      const more = found.length - MAX_COUNTERPARTS
      detail = found.slice(0, MAX_COUNTERPARTS).join(', ') + (more > 0 ? ` (+${more} more)` : '')
    } else if (design) {
      fate = 'deleted-by-design'
      detail = design.reason
    } else {
      fate = 'missing'
      detail = ''
      missing++
    }
    rows.push([folderOf(path), path, fate, detail])
  }
  rows.sort((a, b) => (a[0] === b[0] ? 0 : a[0] < b[0] ? -1 : 1))

  log.log(table(['Folder', 'File', 'Fate', 'Counterpart or reason'], rows).join('\n'))
  log.log(`\n${same} of ${electron.length} files have a file at the same path under ${TAURI}.`)
  if (missing > 0)
    log.error(`leftovers: ${missing} missing files; copy them or add a DELETED_BY_DESIGN reason`)
  return missing > 0 ? 1 : 0
}

function readers(root, log) {
  const hits = git(root, [
    'grep',
    // --text: a binary file (a generated Swift binding is one) prints its hits, not "Binary
    // file ... matches"; -z: NUL after the file name and the line number.
    '--text',
    '-z',
    '-n',
    '-o',
    '-E',
    'apps/desktop/[A-Za-z0-9_./@-]+',
    '--',
    '.',
    ':!apps/desktop',
    ':!apps/cli',
    ':!release-notes',
    ':!pnpm-lock.yaml'
  ])
  // Every tracked file and folder under apps/desktop-tauri, relative to it.
  const tauri = new Set()
  for (const file of tracked(root, TAURI)) {
    const parts = file.slice(TAURI.length).split('/')
    for (let i = 1; i <= parts.length; i++) tauri.add(parts.slice(0, i).join('/'))
  }
  const rows = []
  let blank = 0
  for (const hit of hits.split('\n').filter(Boolean)) {
    const [reader, line, match] = hit.split('\0')
    // Prose ends a path with a period or a slash; neither is part of the file name.
    const path = match.replace(/[./]+$/, '')
    const relative = path.slice(ELECTRON.length)
    let fate = ''
    if (tauri.has(relative)) fate = `same path in ${TAURI}`
    else
      fate =
        READER_FATES.find((rule) => rule.reader.test(reader) && rule.path.test(path))?.fate ?? ''
    if (fate === '') blank++
    rows.push([reader, line, path, fate])
  }

  log.log(table(['Reader', 'Line', 'Path', 'Fate'], rows).join('\n'))
  if (blank > 0)
    log.error(`leftovers --readers: ${blank} readers without a fate; add a READER_FATES rule`)
  return blank > 0 ? 1 : 0
}

// Runs on the repo at `root`. Returns the exit code.
export function run(args, root = REPO, log = console) {
  return args.includes('--readers') ? readers(root, log) : leftovers(root, log)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(run(process.argv.slice(2)))
