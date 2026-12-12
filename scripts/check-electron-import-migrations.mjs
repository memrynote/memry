#!/usr/bin/env node
/**
 * Fails when main ships an Electron drizzle migration the Electron vault import does not read.
 *
 * Electron releases ship from main. The Tauri import (crates/memry-desktop/src/electron_import)
 * reads a source database only when its `__drizzle_migrations` ledger ends at one of
 * `ELECTRON_{DATA,INDEX}_LEDGER_ENDS`, entries of the frozen journal in
 * crates/memry-desktop/tests/fixtures/electron-schema. A migration that reaches main but not that
 * fixture makes every Electron release built after it fail the first Tauri launch with
 * `electron-schema` (#7484: index migration 0040). The crate's
 * `electron_schema_fixture_matches_live_migrations` test compares the fixture with
 * apps/desktop on the same commit, which on feat/tauri-v2 lags main until a merge; this script
 * compares it with main itself.
 *
 * For each of drizzle-data and drizzle-index it checks that every migration in `<ref>`'s journal
 * is in the fixture with the same `when` and the same SQL, and that the last one is an accepted
 * ledger end.
 *
 *   node scripts/check-electron-import-migrations.mjs [ref]   (default origin/main)
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ref = process.argv[2] ?? 'origin/main'
const LIVE = 'apps/desktop/src/main/database'
const FIXTURE = 'crates/memry-desktop/tests/fixtures/electron-schema'
const TABLES = 'crates/memry-desktop/src/electron_import/vault_db/tables/mod.rs'
const DIRS = [
  ['drizzle-data', 'ELECTRON_DATA_LEDGER_ENDS'],
  ['drizzle-index', 'ELECTRON_INDEX_LEDGER_ENDS']
]

function atRef(path) {
  return execFileSync('git', ['show', `${ref}:${path}`], { cwd: repoRoot, encoding: 'utf8' })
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
  if (last && !ledgerEnds(tables, endsName).includes(last.when)) {
    problems.push(
      `${dir}: ${ref}'s last migration ${last.tag} (${last.when}) is not in ${endsName}`
    )
  }
}

if (problems.length > 0) {
  console.error(`The Electron vault import does not read every migration on ${ref}:`)
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    `Copy the migration and the journal into ${FIXTURE} and ${LIVE}, add its \`when\` to the ` +
      `ledger ends in ${TABLES}, and map any table or column it adds (#7484).`
  )
  process.exit(1)
}
console.log(`The Electron vault import reads every migration on ${ref}.`)
