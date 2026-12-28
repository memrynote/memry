import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CHUNK_CRYPTO_OVERHEAD, expectedEncryptedTotal } from '../src/services/upload-size'
import { SET_VAULT_ICON_SQL } from '../src/services/sync'
import { NON_SYNC_USER_TABLES, SYNCED_CLOUD_DATA_TABLES } from '../src/services/user-encryption'

const migrationsDir = resolve(__dirname, '../migrations')

function migrationFiles(): string[] {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .toSorted()
}

function loadMigrationSql(file: string): string {
  return readFileSync(join(migrationsDir, file), 'utf8')
}

// Canonical schema = the ordered D1 migrations wrangler applies on deploy.
function loadSchemaSql(): string {
  return migrationFiles().map(loadMigrationSql).join('\n')
}

describe('D1 schema', () => {
  it('creates all foundational tables and indexes', () => {
    const db = new Database(':memory:')
    db.exec(loadSchemaSql())

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name)

    expect(tables).toEqual(
      expect.arrayContaining([
        'users',
        'otp_codes',
        'refresh_tokens',
        'user_identities',
        'devices',
        'sync_entitlements',
        'sync_vaults',
        'paddle_webhook_events',
        'paddle_grants',
        'app_store_grants',
        'app_store_notifications',
        'linking_sessions',
        'sync_items',
        'server_cursor_sequence',
        'device_sync_state',
        'rate_limits',
        'crdt_updates',
        'crdt_snapshots',
        'upload_sessions',
        'blob_chunks',
        'pack_backfill_dirty',
        'pack_backfill_state',
        'google_calendar_channels',
        'release_download_counts'
      ])
    )

    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => (row as { name: string }).name)

    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_users_email',
        'idx_users_lower_email',
        'idx_users_provider',
        'idx_otp_email',
        'idx_otp_expires',
        'idx_identity_user',
        'idx_devices_user',
        'idx_devices_user_active',
        'idx_devices_user_vault',
        'idx_sync_entitlements_subscription',
        'idx_sync_entitlements_customer',
        'idx_sync_vaults_user',
        'idx_refresh_user',
        'idx_refresh_device',
        'idx_refresh_tokens_expires',
        'idx_refresh_tokens_revoked_rotated',
        'idx_refresh_tokens_device_active',
        'idx_linking_user',
        'idx_linking_sessions_initiator',
        'idx_linking_expires',
        'idx_linking_status',
        'idx_sync_user_cursor',
        'idx_sync_type',
        'idx_sync_deleted',
        'idx_sync_items_user_vault_item',
        'idx_sync_items_deleted_docs',
        'idx_sync_items_signer_device',
        'idx_crdt_snapshots_created_note',
        'idx_device_sync_state_user',
        'idx_upload_user',
        'idx_upload_expires',
        'idx_blob_chunks_hash',
        'idx_blob_chunks_orphans',
        'idx_blob_chunks_r2_key',
        'idx_consumed_setup_tokens_user',
        'idx_pack_backfill_dirty_kind_ready',
        'idx_pack_replaced_user_vault_by',
        'idx_rate_limits_window_start',
        'idx_bootstrap_sessions_expires',
        'idx_google_channels_user',
        'idx_google_channels_device',
        'idx_google_channels_expires'
      ])
    )
  })

  it('cascades google_calendar_channels rows on user and device deletion', () => {
    // #given
    const db = new Database(':memory:')
    db.pragma('foreign_keys = ON')
    db.exec(loadSchemaSql())

    const channelFks = db
      .prepare('PRAGMA foreign_key_list(google_calendar_channels)')
      .all() as Array<{
      table: string
      from: string
      to: string
      on_delete: string
    }>

    // #then
    expect(channelFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'users',
          from: 'user_id',
          to: 'id',
          on_delete: 'CASCADE'
        }),
        expect.objectContaining({
          table: 'devices',
          from: 'device_id',
          to: 'id',
          on_delete: 'CASCADE'
        })
      ])
    )
  })

  it('defines expected foreign key relationships', () => {
    const db = new Database(':memory:')
    db.exec(loadSchemaSql())

    const refreshFks = db.prepare('PRAGMA foreign_key_list(refresh_tokens)').all() as Array<{
      table: string
      from: string
      to: string
      on_delete: string
    }>

    expect(refreshFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'users',
          from: 'user_id',
          to: 'id',
          on_delete: 'CASCADE'
        }),
        expect.objectContaining({
          table: 'devices',
          from: 'device_id',
          to: 'id',
          on_delete: 'CASCADE'
        })
      ])
    )

    const syncItemFks = db.prepare('PRAGMA foreign_key_list(sync_items)').all() as Array<{
      table: string
      from: string
      to: string
      on_delete: string
    }>

    expect(syncItemFks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table: 'users',
          from: 'user_id',
          to: 'id',
          on_delete: 'CASCADE'
        }),
        expect.objectContaining({ table: 'devices', from: 'signer_device_id', to: 'id' })
      ])
    )
  })

  it('stores sync records and cursors under a vault id', () => {
    const db = new Database(':memory:')
    db.exec(loadSchemaSql())

    const syncItemColumns = db.prepare('PRAGMA table_info(sync_items)').all() as Array<{
      name: string
    }>
    const cursorColumns = db.prepare('PRAGMA table_info(device_sync_state)').all() as Array<{
      name: string
    }>
    const crdtUpdateColumns = db.prepare('PRAGMA table_info(crdt_updates)').all() as Array<{
      name: string
    }>
    const crdtSnapshotColumns = db.prepare('PRAGMA table_info(crdt_snapshots)').all() as Array<{
      name: string
    }>
    const uploadSessionColumns = db.prepare('PRAGMA table_info(upload_sessions)').all() as Array<{
      name: string
    }>
    const blobChunkColumns = db.prepare('PRAGMA table_info(blob_chunks)').all() as Array<{
      name: string
    }>

    expect(syncItemColumns.map((column) => column.name)).toContain('vault_id')
    expect(cursorColumns.map((column) => column.name)).toContain('vault_id')
    expect(crdtUpdateColumns.map((column) => column.name)).toContain('vault_id')
    expect(crdtSnapshotColumns.map((column) => column.name)).toContain('vault_id')
    expect(crdtSnapshotColumns.map((column) => column.name)).toContain('revision')
    expect(uploadSessionColumns.map((column) => column.name)).toContain('vault_id')
    expect(blobChunkColumns.map((column) => column.name)).toContain('vault_id')
  })

  // Migrations are applied BEFORE the Worker deploys, so 0002 lands on rows the old
  // server wrote. Those rows must keep a NULL encrypted_size: the refund paths read
  // it as `?? total_size` (the plaintext they reserved), while the chunk cap and
  // `complete` need `expectedEncryptedTotal` to DERIVE the ciphertext total, which it
  // only does while the column is NULL. A backfill would break the second reader.
  describe('0002_upload_sessions_encrypted_size', () => {
    // A database at 0001 (pre-encrypted_size) with a user to own the sessions.
    const dbAtBaseline = () => {
      const db = new Database(':memory:')
      db.exec(loadMigrationSql('0001_baseline.sql'))
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      return db
    }

    const insertLegacySession = (db: Database.Database, id: string, totalSize: number) =>
      db
        .prepare(
          `INSERT INTO upload_sessions
             (id, user_id, vault_id, attachment_id, filename, total_size, chunk_count, expires_at, created_at)
           VALUES (?, 'user-1', 'vault-1', ?, 'f.bin', ?, 3, 1, 1)`
        )
        .run(id, `att-${id}`, totalSize)

    it('leaves encrypted_size NULL on rows written before the column existed', () => {
      // #given a database at 0001 with in-flight sessions the old server reserved plaintext for
      const db = dbAtBaseline()
      insertLegacySession(db, 's1', 5_000)
      insertLegacySession(db, 's2', 500_000)

      // #when 0002 is applied
      db.exec(loadMigrationSql('0002_upload_sessions_encrypted_size.sql'))

      // #then the legacy rows keep NULL, so the refunds fall back to the plaintext they
      // reserved AND the wire-byte checks still derive the ciphertext total
      const rows = db
        .prepare('SELECT id, total_size, encrypted_size FROM upload_sessions ORDER BY id')
        .all() as Array<{ id: string; total_size: number; encrypted_size: number | null }>

      expect(rows).toEqual([
        { id: 's1', total_size: 5_000, encrypted_size: null },
        { id: 's2', total_size: 500_000, encrypted_size: null }
      ])
    })

    // Backfilling encrypted_size is the tempting "fix" for the legacy refund and it
    // silently breaks every in-flight upload. No other test can catch that: the unit
    // suites hand-build session rows and never apply the SQL, so this is the only
    // place the migration meets the code that reads it.
    it('leaves legacy rows deriving the ciphertext total the old client still sends', () => {
      // #given a legacy 3-chunk session the old server reserved 5,000 plaintext bytes for
      const db = dbAtBaseline()
      insertLegacySession(db, 's1', 5_000)

      // #when 0002 is applied and the server reads the row back
      db.exec(loadMigrationSql('0002_upload_sessions_encrypted_size.sql'))
      const row = db
        .prepare('SELECT total_size, chunk_count, encrypted_size FROM upload_sessions WHERE id = ?')
        .get('s1') as { total_size: number; chunk_count: number; encrypted_size: number | null }

      // #then the chunk cap and `complete` expect CIPHERTEXT — the old client still puts
      // nonce||tag on the wire — which only holds while the column is NULL
      expect(expectedEncryptedTotal(row.total_size, row.chunk_count, row.encrypted_size)).toBe(
        5_000 + CHUNK_CRYPTO_OVERHEAD * 3
      )

      // #and the refund still pays back only the PLAINTEXT that was actually reserved
      expect(row.encrypted_size ?? row.total_size).toBe(5_000)
    })
  })

  // The revision token is what lets a client skip a snapshot download it does not
  // need. Existing rows must survive the migration with '' — the server coalesces
  // that at read time — rather than being rewritten by a backfill UPDATE over what
  // could be millions of rows inside a D1 migration.
  describe('0005_crdt_snapshot_revision', () => {
    it('leaves rows written before the column existed with an empty revision', () => {
      // #given a database at 0004 with a snapshot the old server wrote
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0005')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO crdt_snapshots
           (id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes, signer_device_id, created_at)
         VALUES ('snap-1', 'user-1', 'vault-1', 'note-1', 'user-1/k', 7, 42, 'device-a', 1700000000)`
      ).run()

      // #when 0005 is applied
      db.exec(loadMigrationSql('0005_crdt_snapshot_revision.sql'))

      // #then the row is untouched apart from the defaulted column, so the read-time
      // coalesce is what gives it a token
      expect(
        db.prepare('SELECT id, created_at, size_bytes, revision FROM crdt_snapshots').get()
      ).toEqual({ id: 'snap-1', created_at: 1700000000, size_bytes: 42, revision: '' })
    })
  })

  // #2280: the ms commit time is additive and never backfilled. A row the old server
  // wrote keeps NULL, which /sync/changes answers by omitting committedAtMs.
  describe('0010_sync_items_committed_at_ms', () => {
    it('keeps rows written before the column existed, with a NULL commit time', () => {
      // #given a database at 0009 with a record the old server wrote
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0010')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at)
         VALUES ('row-1', 'user-1', 'vault-1', 'task', 'task-1', 'k', 42, 'h', 's', 7, 1700000000, 1700000000)`
      ).run()

      // #when 0010 is applied
      db.exec(loadMigrationSql('0010_sync_items_committed_at_ms.sql'))

      // #then the row is untouched and the new column is nullable with no default
      expect(
        db.prepare('SELECT id, server_cursor, updated_at, committed_at_ms FROM sync_items').get()
      ).toEqual({ id: 'row-1', server_cursor: 7, updated_at: 1700000000, committed_at_ms: null })
      const column = (
        db.prepare('PRAGMA table_info(sync_items)').all() as Array<{
          name: string
          notnull: number
          dflt_value: unknown
        }>
      ).find((entry) => entry.name === 'committed_at_ms')
      expect(column).toMatchObject({ notnull: 0, dflt_value: null })
    })
  })

  // #2302: the tombstone marker and blob-missing columns are additive and never
  // backfilled. Existing live rows and unshed tombstones keep NULL in both.
  describe('0013_sync_items_tombstone_marker', () => {
    it('keeps existing live rows and tombstones untouched, with NULL marker columns', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0013')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      const insert = db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at, deleted_at, clock)
         VALUES (?, 'user-1', 'default', 'task', ?, 'k', 42, 'h', 's', ?, 1, 1, ?, '{"d":1}')`
      )
      insert.run('row-live', 'task-live', 7, null)
      insert.run('row-dead', 'task-dead', 8, 1700000000)

      db.exec(loadMigrationSql('0013_sync_items_tombstone_marker.sql'))

      expect(
        db
          .prepare(
            'SELECT id, blob_key, size_bytes, deleted_at, payload_purged_at, blob_missing_at FROM sync_items ORDER BY id'
          )
          .all()
      ).toEqual([
        {
          id: 'row-dead',
          blob_key: 'k',
          size_bytes: 42,
          deleted_at: 1700000000,
          payload_purged_at: null,
          blob_missing_at: null
        },
        {
          id: 'row-live',
          blob_key: 'k',
          size_bytes: 42,
          deleted_at: null,
          payload_purged_at: null,
          blob_missing_at: null
        }
      ])
      const columns = db.prepare('PRAGMA table_info(sync_items)').all() as Array<{
        name: string
        notnull: number
        dflt_value: unknown
      }>
      for (const name of ['payload_purged_at', 'blob_missing_at']) {
        expect(columns.find((entry) => entry.name === name)).toMatchObject({
          notnull: 0,
          dflt_value: null
        })
      }
    })
  })

  // #2408: the delete attestation column is additive and never backfilled.
  // Every existing row, live row, signed tombstone or #2302 marker, reads NULL:
  // unattested, which clients refuse to apply as a purged tombstone.
  describe('0015_sync_items_delete_attestation', () => {
    it('keeps existing rows untouched, with a NULL attestation', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0015')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      const insert = db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at, deleted_at, clock)
         VALUES (?, 'user-1', 'default', 'task', ?, ?, 42, 'h', 's', ?, 1, 1, ?, '{"d":1}')`
      )
      insert.run('row-live', 'task-live', 'k', 7, null)
      insert.run('row-marker', 'task-marker', '', 8, 1700000000)

      db.exec(loadMigrationSql('0015_sync_items_delete_attestation.sql'))

      expect(
        db
          .prepare(
            'SELECT id, blob_key, deleted_at, delete_attestation FROM sync_items ORDER BY id'
          )
          .all()
      ).toEqual([
        {
          id: 'row-live',
          blob_key: 'k',
          deleted_at: null,
          delete_attestation: null
        },
        {
          id: 'row-marker',
          blob_key: '',
          deleted_at: 1700000000,
          delete_attestation: null
        }
      ])
      const columns = db.prepare('PRAGMA table_info(sync_items)').all() as Array<{
        name: string
        notnull: number
        dflt_value: unknown
      }>
      expect(columns.find((entry) => entry.name === 'delete_attestation')).toMatchObject({
        notnull: 0,
        dflt_value: null
      })
    })
  })
  // The vault icon columns are additive and never backfilled: every existing
  // vault reads NULL and draws the default icon. The icon write is last writer
  // wins on the client's change time.
  describe('0016_sync_vaults_icon', () => {
    const setup = (): Database.Database => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0016')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO sync_vaults (id, user_id, vault_id, encrypted_name, name_nonce, created_at, updated_at)
         VALUES ('row-1', 'user-1', 'vault-a', 'enc', 'n', 1, 1)`
      ).run()
      db.exec(loadMigrationSql('0016_sync_vaults_icon.sql'))
      return db
    }
    const readIcon = (db: Database.Database): unknown =>
      db
        .prepare(
          "SELECT encrypted_name, encrypted_icon, icon_nonce, icon_updated_at FROM sync_vaults WHERE vault_id = 'vault-a'"
        )
        .get()
    const write = (db: Database.Database, icon: string | null, at: number): number =>
      db
        .prepare(SET_VAULT_ICON_SQL)
        .run(icon, icon === null ? null : 'nonce', at, 2, 'user-1', 'vault-a', at).changes

    it('keeps existing vaults untouched, with NULL icon columns', () => {
      expect(readIcon(setup())).toEqual({
        encrypted_name: 'enc',
        encrypted_icon: null,
        icon_nonce: null,
        icon_updated_at: null
      })
    })

    it('applies a newer write and ignores a stale or equal one', () => {
      const db = setup()
      expect(write(db, 'first', 100)).toBe(1)
      expect(write(db, 'stale', 50)).toBe(0)
      expect(write(db, 'same-time', 100)).toBe(0)
      expect(readIcon(db)).toMatchObject({ encrypted_icon: 'first', icon_updated_at: 100 })

      expect(write(db, null, 200)).toBe(1)
      expect(readIcon(db)).toMatchObject({
        encrypted_icon: null,
        icon_nonce: null,
        icon_updated_at: 200
      })
    })
  })

  // #7296: the scanned device's name and platform are additive and never
  // backfilled. Sessions scanned before migration 0028 keep NULL in both and
  // clients display the device as unknown.
  describe('0028_linking_new_device_label', () => {
    it('keeps existing linking_sessions rows untouched, with NULL device label columns', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0028')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES ('dev-1', 'user-1', 'Desktop', 'macos', '1.0.0', 'pk', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO linking_sessions
           (id, user_id, initiator_device_id, ephemeral_public_key, linking_secret_hash,
            new_device_public_key, new_device_confirm, status, expires_at, created_at)
         VALUES ('sess-1', 'user-1', 'dev-1', 'eph', 'hash', 'new-pk', 'confirm', 'scanned', 300, 1)`
      ).run()

      db.exec(loadMigrationSql('0028_linking_new_device_label.sql'))

      expect(
        db
          .prepare(
            'SELECT id, status, new_device_name, new_device_platform FROM linking_sessions WHERE id = ?'
          )
          .get('sess-1')
      ).toEqual({
        id: 'sess-1',
        status: 'scanned',
        new_device_name: null,
        new_device_platform: null
      })
      const columns = db.prepare('PRAGMA table_info(linking_sessions)').all() as Array<{
        name: string
        notnull: number
        dflt_value: unknown
      }>
      for (const name of ['new_device_name', 'new_device_platform']) {
        expect(columns.find((entry) => entry.name === name)).toMatchObject({
          notnull: 0,
          dflt_value: null
        })
      }
    })
  })

  // Additive key confirmation timestamp: existing users keep NULL so the server
  // distinguishes legacy unconfirmed free keys (replaceable only when cloud is
  // empty) from keys explicitly confirmed during paid activation.
  describe('0029_user_key_confirmed', () => {
    it('keeps existing users untouched, with a NULL key_confirmed_at column', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0029')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, kdf_salt, key_verifier, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 'legacy-salt', 'legacy-verifier', 1, 1)`
      ).run()

      db.exec(loadMigrationSql('0029_user_key_confirmed.sql'))

      expect(
        db
          .prepare('SELECT id, kdf_salt, key_verifier, key_confirmed_at FROM users WHERE id = ?')
          .get('user-1')
      ).toEqual({
        id: 'user-1',
        kdf_salt: 'legacy-salt',
        key_verifier: 'legacy-verifier',
        key_confirmed_at: null
      })
      const columns = db.prepare('PRAGMA table_info(users)').all() as Array<{
        name: string
        notnull: number
        dflt_value: unknown
      }>
      expect(columns.find((entry) => entry.name === 'key_confirmed_at')).toMatchObject({
        notnull: 0,
        dflt_value: null
      })

      const deviceSyncIndexes = db.prepare('PRAGMA index_list(device_sync_state)').all() as Array<{
        name: string
      }>
      expect(deviceSyncIndexes.map((idx) => idx.name)).toContain('idx_device_sync_state_user')
      const indexCols = db.prepare('PRAGMA index_info(idx_device_sync_state_user)').all() as Array<{
        seqno: number
        name: string
      }>
      expect(indexCols).toEqual([expect.objectContaining({ seqno: 0, name: 'user_id' })])
    })
  })

  describe('0030_sync_items_user_vault_item', () => {
    it('adds the composite (user_id, vault_id, item_id) index without modifying existing rows', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0030')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at)
         VALUES ('row-1', 'user-1', 'vault-1', 'task', 'task-1', 'k', 42, 'h', 's', 7, 1, 1)`
      ).run()

      db.exec(loadMigrationSql('0030_sync_items_user_vault_item.sql'))

      expect(
        db
          .prepare('SELECT id, user_id, vault_id, item_id FROM sync_items WHERE id = ?')
          .get('row-1')
      ).toEqual({
        id: 'row-1',
        user_id: 'user-1',
        vault_id: 'vault-1',
        item_id: 'task-1'
      })

      const syncItemIndexes = db.prepare('PRAGMA index_list(sync_items)').all() as Array<{
        name: string
      }>
      expect(syncItemIndexes.map((idx) => idx.name)).toContain('idx_sync_items_user_vault_item')
      const indexCols = db
        .prepare('PRAGMA index_info(idx_sync_items_user_vault_item)')
        .all() as Array<{
        seqno: number
        name: string
      }>
      expect(indexCols).toEqual([
        expect.objectContaining({ seqno: 0, name: 'user_id' }),
        expect.objectContaining({ seqno: 1, name: 'vault_id' }),
        expect.objectContaining({ seqno: 2, name: 'item_id' })
      ])
    })
  })

  describe('0031_crdt_snapshots_created_note', () => {
    it('adds the composite (user_id, vault_id, created_at, note_id) index without modifying existing rows', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0031')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO crdt_snapshots
           (id, user_id, vault_id, note_id, blob_key, sequence_num, size_bytes, signer_device_id, created_at, revision)
         VALUES ('snap-1', 'user-1', 'vault-1', 'note-1', 'k', 7, 42, 'dev-1', 1700000000, 'rev-1')`
      ).run()

      db.exec(loadMigrationSql('0031_crdt_snapshots_created_note.sql'))

      expect(
        db
          .prepare(
            'SELECT id, user_id, vault_id, note_id, created_at, revision FROM crdt_snapshots WHERE id = ?'
          )
          .get('snap-1')
      ).toEqual({
        id: 'snap-1',
        user_id: 'user-1',
        vault_id: 'vault-1',
        note_id: 'note-1',
        created_at: 1700000000,
        revision: 'rev-1'
      })

      const snapshotIndexes = db.prepare('PRAGMA index_list(crdt_snapshots)').all() as Array<{
        name: string
      }>
      expect(snapshotIndexes.map((idx) => idx.name)).toContain('idx_crdt_snapshots_created_note')
      const indexCols = db
        .prepare('PRAGMA index_info(idx_crdt_snapshots_created_note)')
        .all() as Array<{
        seqno: number
        name: string
      }>
      expect(indexCols).toEqual([
        expect.objectContaining({ seqno: 0, name: 'user_id' }),
        expect.objectContaining({ seqno: 1, name: 'vault_id' }),
        expect.objectContaining({ seqno: 2, name: 'created_at' }),
        expect.objectContaining({ seqno: 3, name: 'note_id' })
      ])
    })
  })

  describe('0032_cron_cleanup_indexes', () => {
    it('adds partial and expiry cleanup indexes idempotently without modifying existing rows', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0032')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES ('dev-1', 'user-1', 'Mac', 'macos', '1.0.0', 'pk', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES ('chunk-1', 'h1', 'user-1', 'vault-1', 'k1', 100, 0, 1)`
      ).run()
      db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at, deleted_at)
         VALUES ('row-1', 'user-1', 'vault-1', 'note', 'note-1', 'k', 42, 'h', 's', 7, 1, 1, 100)`
      ).run()
      db.prepare(
        `INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, rotated_at, revoked, created_at)
         VALUES ('rt-1', 'user-1', 'dev-1', 'th-1', 500, 200, 1, 100)`
      ).run()
      db.prepare(
        `INSERT INTO bootstrap_sessions (jti, user_id, device_id, vault_id, expires_at, created_at)
         VALUES ('bs-1', 'user-1', 'dev-1', 'vault-1', 500, 100)`
      ).run()

      const migrationSql = loadMigrationSql('0032_cron_cleanup_indexes.sql')
      db.exec(migrationSql)
      // Applying again must be idempotent (IF NOT EXISTS).
      db.exec(migrationSql)

      expect(
        db.prepare('SELECT id, ref_count FROM blob_chunks WHERE id = ?').get('chunk-1')
      ).toEqual({ id: 'chunk-1', ref_count: 0 })
      expect(
        db.prepare('SELECT id, item_type, deleted_at FROM sync_items WHERE id = ?').get('row-1')
      ).toEqual({ id: 'row-1', item_type: 'note', deleted_at: 100 })
      expect(
        db
          .prepare('SELECT id, expires_at, rotated_at, revoked FROM refresh_tokens WHERE id = ?')
          .get('rt-1')
      ).toEqual({ id: 'rt-1', expires_at: 500, rotated_at: 200, revoked: 1 })
      expect(
        db.prepare('SELECT jti, expires_at FROM bootstrap_sessions WHERE jti = ?').get('bs-1')
      ).toEqual({ jti: 'bs-1', expires_at: 500 })

      const indexNames = (table: string): string[] =>
        (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>).map(
          (idx) => idx.name
        )

      expect(indexNames('blob_chunks')).toContain('idx_blob_chunks_orphans')
      expect(indexNames('sync_items')).toContain('idx_sync_items_deleted_docs')
      expect(indexNames('refresh_tokens')).toEqual(
        expect.arrayContaining(['idx_refresh_tokens_expires', 'idx_refresh_tokens_revoked_rotated'])
      )
      expect(indexNames('bootstrap_sessions')).toContain('idx_bootstrap_sessions_expires')
    })
  })

  describe('0033_pack_backfill_dirty_and_read_indexes', () => {
    it('adds dirty-vault tracking tables and covering read indexes idempotently without modifying existing rows', () => {
      const db = new Database(':memory:')
      for (const file of migrationFiles().filter((name) => name < '0033')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'a@b.com', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES ('dev-1', 'user-1', 'Mac', 'macos', '1.0.0', 'pk', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO blob_chunks (id, hash, user_id, vault_id, r2_key, size_bytes, ref_count, created_at)
         VALUES ('chunk-1', 'h1', 'user-1', 'vault-1', 'user-1/vaults/vault-1/chunks/h1', 100, 0, 1)`
      ).run()
      db.prepare(
        `INSERT INTO refresh_tokens (id, user_id, device_id, token_hash, expires_at, rotated_at, revoked, created_at)
         VALUES ('rt-1', 'user-1', 'dev-1', 'th-1', 500, NULL, 0, 100)`
      ).run()

      const migrationSql = loadMigrationSql('0033_pack_backfill_dirty_and_read_indexes.sql')
      db.exec(migrationSql)
      db.exec(migrationSql)

      expect(
        db.prepare('SELECT id, r2_key, ref_count FROM blob_chunks WHERE id = ?').get('chunk-1')
      ).toEqual({
        id: 'chunk-1',
        r2_key: 'user-1/vaults/vault-1/chunks/h1',
        ref_count: 0
      })
      expect(
        db.prepare('SELECT id, device_id, revoked FROM refresh_tokens WHERE id = ?').get('rt-1')
      ).toEqual({ id: 'rt-1', device_id: 'dev-1', revoked: 0 })

      const indexNames = (table: string): string[] =>
        (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>).map(
          (idx) => idx.name
        )

      expect(indexNames('blob_chunks')).toContain('idx_blob_chunks_r2_key')
      expect(indexNames('refresh_tokens')).toContain('idx_refresh_tokens_device_active')
      expect(indexNames('pack_backfill_dirty')).toContain('idx_pack_backfill_dirty_kind_ready')
    })
  })

  describe('0034_auth_fk_and_cleanup_indexes', () => {
    it('adds auth, FK cascade, purge, and cleanup indexes idempotently without modifying existing rows', () => {
      const db = new Database(':memory:')
      db.pragma('foreign_keys = ON')
      for (const file of migrationFiles().filter((name) => name < '0034')) {
        db.exec(loadMigrationSql(file))
      }
      db.prepare(
        `INSERT INTO users (id, email, auth_method, created_at, updated_at)
         VALUES ('user-1', 'Mixed@Example.COM', 'otp', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES ('dev-1', 'user-1', 'Mac', 'macos', '1.0.0', 'pk', 1, 1)`
      ).run()
      db.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at, signer_device_id)
         VALUES ('si-1', 'user-1', 'vault-1', 'note', 'note-1', 'k', 42, 'h', 's', 1, 1, 1, 'dev-1'),
                ('si-null', 'user-1', 'vault-1', 'note', 'note-2', 'k2', 42, 'h2', 's2', 2, 1, 1, NULL)`
      ).run()
      db.prepare(
        `INSERT INTO google_calendar_channels
           (channel_id, user_id, device_id, source_id, token_hash, expires_at, created_at)
         VALUES ('ch-1', 'user-1', 'dev-1', 'src-1', 'th', 500, 1)`
      ).run()
      db.prepare(
        `INSERT INTO linking_sessions
           (id, user_id, initiator_device_id, ephemeral_public_key, linking_secret_hash, status, expires_at, created_at)
         VALUES ('ls-1', 'user-1', 'dev-1', 'eph', 'hash', 'pending', 500, 1)`
      ).run()
      db.prepare(
        `INSERT INTO consumed_setup_tokens (jti, user_id, expires_at)
         VALUES ('jti-1', 'user-1', 500)`
      ).run()
      db.prepare(
        `INSERT INTO pack_replaced_objects (pack_key, user_id, vault_id, replaced_by, removed_at)
         VALUES ('user-1/vaults/vault-1/packs/record/1.pack', 'user-1', 'vault-1', 'rewrite', 100)`
      ).run()
      db.prepare(
        `INSERT INTO rate_limits (key, count, window_start)
         VALUES ('rl-1', 3, 100)`
      ).run()

      const migrationSql = loadMigrationSql('0034_auth_fk_and_cleanup_indexes.sql')
      db.exec(migrationSql)
      db.exec(migrationSql)

      expect(db.prepare('SELECT id, email FROM users WHERE id = ?').get('user-1')).toEqual({
        id: 'user-1',
        email: 'Mixed@Example.COM'
      })
      expect(db.prepare('SELECT id, signer_device_id FROM sync_items ORDER BY id').all()).toEqual([
        { id: 'si-1', signer_device_id: 'dev-1' },
        { id: 'si-null', signer_device_id: null }
      ])
      expect(db.prepare('SELECT key, count, window_start FROM rate_limits').get()).toEqual({
        key: 'rl-1',
        count: 3,
        window_start: 100
      })

      const indexNames = (table: string): string[] =>
        (db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>).map(
          (idx) => idx.name
        )

      expect(indexNames('users')).toContain('idx_users_lower_email')
      expect(indexNames('sync_items')).toContain('idx_sync_items_signer_device')
      expect(indexNames('google_calendar_channels')).toContain('idx_google_channels_device')
      expect(indexNames('linking_sessions')).toContain('idx_linking_sessions_initiator')
      expect(indexNames('consumed_setup_tokens')).toContain('idx_consumed_setup_tokens_user')
      expect(indexNames('pack_replaced_objects')).toContain('idx_pack_replaced_user_vault_by')
      expect(indexNames('rate_limits')).toContain('idx_rate_limits_window_start')
    })

    it('keeps every foreign-key cascade under devices and users free of table scans', () => {
      const db = new Database(':memory:')
      db.pragma('foreign_keys = ON')
      db.exec(loadSchemaSql())

      const explain = (sql: string, param: string): string[] =>
        (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(param) as Array<{ detail: string }>).map(
          (row) => row.detail
        )

      for (const stage of ['pre-analyze', 'post-analyze'] as const) {
        if (stage === 'post-analyze') db.exec('ANALYZE')
        for (const [sql, param] of [
          ['DELETE FROM devices WHERE user_id = ?', 'u1'],
          ['DELETE FROM devices WHERE id = ?', 'd1'],
          ['DELETE FROM users WHERE id = ?', 'u1']
        ] as const) {
          const plan = explain(sql, param)
          const scans = plan.filter((detail) => detail.startsWith('SCAN '))
          expect(scans, `${stage} ${sql} unexpectedly scanned: ${plan.join(' | ')}`).toEqual([])
        }
      }
    })
  })

  // Structural guard: every user_id-bearing table in the migrated schema must be
  // explicitly classified as either synced cloud data (protected against legacy
  // key replacement) or a documented non-sync user table, and every synced table
  // must have a user_id-leading index so hasAnySyncedCloudData never full-scans.
  describe('user-encryption table classification', () => {
    it('classifies every user_id-bearing table without overlap or omissions', () => {
      const db = new Database(':memory:')
      db.exec(loadSchemaSql())

      const allTables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name)

      const userIdTables = allTables.filter((table) => {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
        return columns.some((column) => column.name === 'user_id')
      })

      const synced = new Set<string>(SYNCED_CLOUD_DATA_TABLES)
      const nonSync = new Set<string>(NON_SYNC_USER_TABLES)

      expect(synced.size).toBe(SYNCED_CLOUD_DATA_TABLES.length)
      expect(nonSync.size).toBe(NON_SYNC_USER_TABLES.length)

      const overlap = [...synced].filter((table) => nonSync.has(table))
      expect(overlap).toEqual([])

      const classified = [...synced, ...nonSync].toSorted()
      expect(classified).toEqual(userIdTables)
    })

    it('keeps a user_id-leading index on every SYNCED_CLOUD_DATA_TABLES entry', () => {
      const db = new Database(':memory:')
      db.exec(loadSchemaSql())

      const unindexed = SYNCED_CLOUD_DATA_TABLES.filter((table) => {
        const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string }>
        return !indexes.some((index) => {
          const cols = db.prepare(`PRAGMA index_info("${index.name}")`).all() as Array<{
            seqno: number
            name: string
          }>
          return cols.some((col) => col.seqno === 0 && col.name === 'user_id')
        })
      })

      expect(unindexed).toEqual([])
    })
  })
})
