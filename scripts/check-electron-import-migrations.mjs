#!/usr/bin/env node
/**
 * Checks the Tauri importer against the frozen Electron source, not the Tauri tree on main.
 * For both Drizzle journals, every timestamp and SQL migration must match the importer fixture.
 * The final journal entries must also be accepted ledger ends (#7484).
 *
 *   node scripts/check-electron-import-migrations.mjs [ref]   (default refs/tags/electron-final)
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ELECTRON_FINAL = 'refs/tags/electron-final'
const ref = process.argv[2] ?? ELECTRON_FINAL
const commit = execFileSync(
  'git',
  ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`],
  {
    cwd: repoRoot,
    encoding: 'utf8'
  }
).trim()
if (ref === ELECTRON_FINAL && commit !== 'b997fbd47f5a69965f2ac9baaef3abb1f67426cd') {
  throw new Error(`${ELECTRON_FINAL} resolved to unexpected commit ${commit}`)
}
const LIVE = 'apps/desktop/src/main/database'
const FIXTURE = 'crates/memry-desktop/tests/fixtures/electron-schema'
const TABLES = 'crates/memry-desktop/src/electron_import/vault_db/tables/mod.rs'
const DIRS = [
  ['drizzle-data', 'ELECTRON_DATA_LEDGER_ENDS'],
  ['drizzle-index', 'ELECTRON_INDEX_LEDGER_ENDS']
]

function atRef(path) {
  return execFileSync('git', ['show', `${commit}:${path}`], { cwd: repoRoot, encoding: 'utf8' })
}

function entries(json) {
  return JSON.parse(json).entries.map(({ tag, when }) => ({ tag, when }))
}

function ledgerEnds(source, name) {
  const match = source.match(new RegExp(`${name}: &\\[i64\\] =\\s*&\\[([^\\]]*)\\]`))
  if (!match) throw new Error(`${TABLES}: ${name} not found`)
  return match[1]
    .split(',')
    .map((n) => n.trim().replaceAll('_', ''))
    .filter(Boolean)
    .map(Number)
}

const tables = readFileSync(join(repoRoot, TABLES), 'utf8')
const problems = []
for (const [dir, endsName] of DIRS) {
  const shipped = entries(atRef(`${LIVE}/${dir}/meta/_journal.json`))
  if (shipped.length === 0) throw new Error(`${ref}: ${dir} has an empty migration journal`)
  const fixtureDir = join(repoRoot, FIXTURE, dir)
  const known = new Map(
    entries(readFileSync(join(fixtureDir, 'meta/_journal.json'), 'utf8')).map((e) => [e.tag, e])
  )
  for (const { tag, when } of shipped) {
    const entry = known.get(tag)
    if (!entry) {
      problems.push(`${dir}/${tag} is on ${ref} but not in ${FIXTURE}/${dir}`)
    } else if (entry.when !== when) {
      problems.push(`${dir}/${tag}: when ${when} on ${ref}, ${entry.when} in the fixture`)
    } else if (
      atRef(`${LIVE}/${dir}/${tag}.sql`) !== readFileSync(join(fixtureDir, `${tag}.sql`), 'utf8')
    ) {
      problems.push(`${dir}/${tag}.sql differs between ${ref} and the fixture`)
    }
  }
  const last = shipped.at(-1)
  if (!ledgerEnds(tables, endsName).includes(last.when)) {
    problems.push(
      `${dir}: ${ref}'s last migration ${last.tag} (${last.when}) is not in ${endsName}`
    )
  }
}

if (problems.length > 0) {
  console.error(`The Electron vault import does not read every migration on ${ref}:`)
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    `Reconcile the migration and journal in ${FIXTURE}, add its \`when\` to the ` +
      `ledger ends in ${TABLES}, and map any table or column it adds (#7484).`
  )
  process.exit(1)
}
console.log(`The Electron vault import reads every migration on ${ref}.`)
