import { closeSync, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { handlerDatabase, transaction } from './statements'

const APPLICATION_ID = 0x4d525359 // MRSY
// Both 0007 files count. New Cloud migrations require an explicit standalone upgrade.
const CLOUD_MIGRATIONS = 36
const VERSION = 39
const sessions = `
  CREATE TABLE private_authority (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    instance_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    setup_epoch TEXT
  );
  INSERT INTO private_authority (id, instance_id, generation)
    SELECT 1, instance_id, generation FROM operator_credentials ORDER BY rowid DESC LIMIT 1;
  ALTER TABLE devices ADD COLUMN setup_epoch TEXT;
  DELETE FROM linking_sessions;
`
const enrollment = `
  CREATE TABLE operator_credentials (
    digest BLOB PRIMARY KEY NOT NULL,
    instance_id TEXT NOT NULL,
    generation TEXT NOT NULL,
    owner_id TEXT REFERENCES users(id),
    expires_at INTEGER NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0
  );
  ALTER TABLE devices ADD COLUMN registration_id TEXT;
`
const LAST_MIGRATION = '0035_paddle_event_order.sql'

interface StoreOptions {
  file: string
  mode: 'create' | 'open' | 'cold'
  migrationsDir: string
}

function migrations(dir: string) {
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.sql') && file <= LAST_MIGRATION)
    .toSorted()
  if (files.length !== CLOUD_MIGRATIONS || files.at(-1) !== LAST_MIGRATION) {
    throw new Error('Incomplete SQLite migrations. Check the server installation.')
  }
  return [
    ...files.map((file) => readFileSync(join(dir, file), 'utf8')),
    enrollment,
    readFileSync(join(dir, '0036_crdt_update_receipts.sql'), 'utf8'),
    sessions
  ]
}

function schema(db: DatabaseSync) {
  return db
    .prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
}

function verify(db: DatabaseSync, scripts: string[]) {
  if (db.prepare('PRAGMA application_id').get()?.application_id !== APPLICATION_ID) {
    throw new Error(
      'Unknown or interrupted SQLite initialization. Check the volume before starting.'
    )
  }
  const version = db.prepare('PRAGMA user_version').get()?.user_version
  if (typeof version !== 'number' || version < 1) {
    throw new Error('Invalid SQLite version. Check the volume or restore a verified backup.')
  }
  if (version > VERSION) {
    throw new Error(`SQLite schema ${version} is newer than ${VERSION}. Use a compatible server.`)
  }
  const expected = new DatabaseSync(':memory:')
  try {
    for (const sql of scripts.slice(0, version)) expected.exec(sql)
    if (!isDeepStrictEqual(schema(db), schema(expected))) {
      throw new Error('SQLite schema mismatch. Check the volume or restore a verified backup.')
    }
  } finally {
    expected.close()
  }
  if (
    db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get()
  ) {
    throw new Error('SQLite integrity check failed. Restore a verified backup.')
  }
  return version
}

export function openSnapshot(file: string, migrationsDir: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    if (verify(db, migrations(migrationsDir)) !== VERSION) throw new Error('Wrong snapshot version')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function openSqliteStore({ file, mode, migrationsDir }: StoreOptions) {
  const scripts = migrations(migrationsDir)
  if (mode === 'create') {
    if (
      ['', '-journal', '-wal', '-shm'].some((suffix) =>
        lstatSync(file + suffix, { throwIfNoEntry: false })
      )
    ) {
      throw new Error('Existing SQLite state. Check the volume before initializing.')
    }
    closeSync(openSync(file, 'wx', 0o600))
  } else {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size === 0) {
      throw new Error('Missing or empty SQLite database. Check the volume before starting.')
    }
  }

  // mode=rw also forbids creation if the mount disappears after the check.
  const db = new DatabaseSync(pathToFileURL(file).href + '?mode=rw')
  try {
    db.exec('PRAGMA locking_mode = EXCLUSIVE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON')
    transaction(db, () => {
      const version = mode === 'create' ? 0 : verify(db, scripts)
      if (version === VERSION) return
      if (mode === 'cold') throw new Error('Upgrade the server before backup')
      for (const sql of scripts.slice(version)) db.exec(sql)
      db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${VERSION}`)
    })
    return { db: handlerDatabase(db), sqlite: db, close: () => db.close() }
  } catch (error) {
    db.close()
    if (error instanceof Error && 'errcode' in error) {
      const reason =
        error.errcode === 5
          ? 'SQLite is locked. Stop the other server before starting.'
          : 'SQLite open or migration failed. Check the database and server installation.'
      throw new Error(reason, { cause: error })
    }
    throw error
  }
}
