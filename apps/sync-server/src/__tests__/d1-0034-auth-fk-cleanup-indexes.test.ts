import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deleteUserData } from '../services/account-deletion'
import { cleanupStaleRateLimits } from '../services/cleanup'
import { purgeDeletedDocumentBodies } from '../services/document-body-purge'
import { REWRITE_PENDING } from '../services/pack-replaced-objects'
import { getUserByEmail } from '../services/user'
import type { Bindings } from '../types'
import { createMemoryR2, createSqliteD1, type SqliteD1 } from './d1-sqlite'

let harness: SqliteD1

const explain = (sql: string, bindings: unknown[] = []): string[] =>
  (
    harness.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(bindings as never[])) as Array<{
      detail: string
    }>
  ).map((row) => row.detail)

beforeEach(() => {
  harness = createSqliteD1()
  harness.raw.pragma('foreign_keys = ON')
})

afterEach(() => {
  harness.close()
  vi.restoreAllMocks()
})

describe('0034 D1 auth, FK cascade, purge, and cleanup indexes', () => {
  it('resolves mixed-case and duplicate-case emails via idx_users_lower_email without scanning users', async () => {
    harness.raw.transaction(() => {
      const insert = harness.raw.prepare(
        `INSERT INTO users (id, email, email_verified, auth_method, created_at, updated_at)
         VALUES (?, ?, 1, 'otp', ?, ?)`
      )
      for (let i = 0; i < 200; i++) {
        insert.run(`u-${i}`, `user${i}@example.com`, 1000 + i, 1000 + i)
      }
      // Legacy mixed-case row created first, lowercase duplicate created later.
      insert.run('u-upper', 'Alice.Legacy@Example.COM', 100, 100)
      insert.run('u-lower', 'alice.legacy@example.com', 200, 200)
      // Two mixed-case rows only: oldest wins.
      insert.run('u-mixed-old', 'Bob@Example.COM', 50, 50)
      insert.run('u-mixed-new', 'BOB@example.com', 60, 60)
    })()

    const sql =
      'SELECT * FROM users WHERE lower(email) = ? ORDER BY email = ? DESC, created_at ASC LIMIT 1'
    for (const stage of ['pre-analyze', 'post-analyze'] as const) {
      if (stage === 'post-analyze') harness.raw.exec('ANALYZE')
      const plan = explain(sql, ['alice.legacy@example.com', 'alice.legacy@example.com'])
      expect(
        plan.some((line) => line.includes('idx_users_lower_email')),
        stage
      ).toBe(true)
      expect(
        plan.some((line) => line.startsWith('SCAN users')),
        stage
      ).toBe(false)
    }

    const dup = await getUserByEmail(harness.db, '  ALICE.legacy@EXAMPLE.com ')
    expect(dup?.id).toBe('u-lower')

    const mixed = await getUserByEmail(harness.db, 'bob@example.com')
    expect(mixed?.id).toBe('u-mixed-old')

    const missing = await getUserByEmail(harness.db, 'nobody@example.com')
    expect(missing).toBeNull()
  })

  it('cascades device and account deletion with FKs enabled using indexes only and preserves other users', async () => {
    const now = 1_700_000_000
    harness.raw.transaction(() => {
      for (const [id, email] of [
        ['user-a', 'a@example.com'],
        ['user-b', 'b@example.com']
      ] as const) {
        harness.raw
          .prepare(
            `INSERT INTO users (id, email, email_verified, auth_method, created_at, updated_at)
             VALUES (?, ?, 1, 'otp', ?, ?)`
          )
          .run(id, email, now, now)
      }
      const insertDev = harness.raw.prepare(
        `INSERT INTO devices (id, user_id, name, platform, app_version, auth_public_key, created_at, updated_at)
         VALUES (?, ?, 'Mac', 'macos', '1.0.0', ?, ?, ?)`
      )
      insertDev.run('dev-a-1', 'user-a', 'pk-a-1', now, now)
      insertDev.run('dev-a-2', 'user-a', 'pk-a-2', now, now)
      insertDev.run('dev-b-1', 'user-b', 'pk-b-1', now, now)

      const insertItem = harness.raw.prepare(
        `INSERT INTO sync_items
           (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
            signature, server_cursor, created_at, updated_at, signer_device_id)
         VALUES (?, ?, 'v1', 'note', ?, 'k', 64, 'h', 's', ?, ?, ?, ?)`
      )
      // Mix of dev-a-1, dev-a-2, NULL, and user-b items to exercise partial index and isolation.
      insertItem.run('si-a-1', 'user-a', 'n-a-1', 1, now, now, 'dev-a-1')
      insertItem.run('si-a-2', 'user-a', 'n-a-2', 2, now, now, 'dev-a-2')
      insertItem.run('si-a-null', 'user-a', 'n-a-null', 3, now, now, null)
      for (let i = 0; i < 200; i++) {
        insertItem.run(
          `si-b-${i}`,
          'user-b',
          `n-b-${i}`,
          i + 1,
          now,
          now,
          i % 5 === 0 ? null : 'dev-b-1'
        )
      }

      const insertChan = harness.raw.prepare(
        `INSERT INTO google_calendar_channels
           (channel_id, user_id, device_id, source_id, token_hash, expires_at, created_at)
         VALUES (?, ?, ?, 'src', 'th', ?, ?)`
      )
      insertChan.run('ch-a-1', 'user-a', 'dev-a-1', now + 3600, now)
      insertChan.run('ch-b-1', 'user-b', 'dev-b-1', now + 3600, now)

      const insertLink = harness.raw.prepare(
        `INSERT INTO linking_sessions
           (id, user_id, initiator_device_id, ephemeral_public_key, linking_secret_hash, status, expires_at, created_at)
         VALUES (?, ?, ?, 'eph', 'hash', 'pending', ?, ?)`
      )
      insertLink.run('ls-a-1', 'user-a', 'dev-a-1', now + 3600, now)
      insertLink.run('ls-b-1', 'user-b', 'dev-b-1', now + 3600, now)

      const insertTok = harness.raw.prepare(
        `INSERT INTO consumed_setup_tokens (jti, user_id, expires_at) VALUES (?, ?, ?)`
      )
      insertTok.run('tok-a', 'user-a', now + 3600)
      insertTok.run('tok-b', 'user-b', now + 3600)
      insertTok.run('tok-null', null, now + 3600)

      const insertPack = harness.raw.prepare(
        `INSERT INTO pack_replaced_objects (pack_key, user_id, vault_id, replaced_by, removed_at)
         VALUES (?, ?, 'v1', 'pack-1', ?)`
      )
      insertPack.run('user-a/vaults/v1/packs/record/1.pack', 'user-a', now)
      insertPack.run('user-b/vaults/v1/packs/record/1.pack', 'user-b', now)
    })()

    for (const stage of ['pre-analyze', 'post-analyze'] as const) {
      if (stage === 'post-analyze') harness.raw.exec('ANALYZE')

      const devPlan = explain('DELETE FROM devices WHERE user_id = ?', ['user-a'])
      expect(
        devPlan.some((l) => l.includes('idx_sync_items_signer_device')),
        stage
      ).toBe(true)
      expect(
        devPlan.some((l) => l.includes('idx_google_channels_device')),
        stage
      ).toBe(true)
      expect(
        devPlan.some((l) => l.includes('idx_linking_sessions_initiator')),
        stage
      ).toBe(true)
      expect(
        devPlan.filter((l) => l.startsWith('SCAN ')),
        stage
      ).toEqual([])

      const tokPlan = explain('DELETE FROM consumed_setup_tokens WHERE user_id = ?', ['user-a'])
      expect(
        tokPlan.some((l) => l.includes('idx_consumed_setup_tokens_user')),
        stage
      ).toBe(true)
      expect(
        tokPlan.filter((l) => l.startsWith('SCAN ')),
        stage
      ).toEqual([])

      const userPlan = explain('DELETE FROM users WHERE id = ?', ['user-a'])
      expect(
        userPlan.some((l) => l.includes('idx_pack_replaced_user_vault_by')),
        stage
      ).toBe(true)
      expect(
        userPlan.some((l) => l.includes('idx_consumed_setup_tokens_user')),
        stage
      ).toBe(true)
      expect(
        userPlan.filter((l) => l.startsWith('SCAN ')),
        stage
      ).toEqual([])
    }

    // Deleting a single device sets signer_device_id = NULL on its sync_items and cascades channels/linking.
    harness.raw.prepare('DELETE FROM devices WHERE id = ?').run('dev-a-1')
    expect(
      harness.raw.prepare('SELECT signer_device_id FROM sync_items WHERE id = ?').get('si-a-1')
    ).toEqual({ signer_device_id: null })
    expect(
      harness.raw.prepare('SELECT signer_device_id FROM sync_items WHERE id = ?').get('si-a-2')
    ).toEqual({ signer_device_id: 'dev-a-2' })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM google_calendar_channels WHERE device_id = ?')
        .get('dev-a-1')
    ).toEqual({ c: 0 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM linking_sessions WHERE initiator_device_id = ?')
        .get('dev-a-1')
    ).toEqual({ c: 0 })

    // Full account deletion removes all user-a rows (including pack_replaced_objects via FK cascade)
    // while leaving user-b and NULL-user tokens untouched.
    const env = { DB: harness.db, STORAGE: createMemoryR2() } as unknown as Bindings
    await deleteUserData(env, 'user-a', 'a@example.com')

    expect(
      harness.raw.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get('user-a')
    ).toEqual({ c: 0 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM pack_replaced_objects WHERE user_id = ?')
        .get('user-a')
    ).toEqual({ c: 0 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM consumed_setup_tokens WHERE user_id = ?')
        .get('user-a')
    ).toEqual({ c: 0 })

    expect(
      harness.raw.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get('user-b')
    ).toEqual({ c: 1 })
    expect(
      harness.raw.prepare('SELECT COUNT(*) AS c FROM sync_items WHERE user_id = ?').get('user-b')
    ).toEqual({ c: 200 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM google_calendar_channels WHERE user_id = ?')
        .get('user-b')
    ).toEqual({ c: 1 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM linking_sessions WHERE user_id = ?')
        .get('user-b')
    ).toEqual({ c: 1 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM pack_replaced_objects WHERE user_id = ?')
        .get('user-b')
    ).toEqual({ c: 1 })
    expect(
      harness.raw
        .prepare('SELECT COUNT(*) AS c FROM consumed_setup_tokens WHERE jti IN (?, ?)')
        .get('tok-b', 'tok-null')
    ).toEqual({ c: 2 })
  })

  it('uses idx_pack_replaced_user_vault_by across purge updates and rewrite ordering without temp B-tree', async () => {
    const now = 1_700_000_000
    const storage = createMemoryR2()
    harness.raw.transaction(() => {
      for (const uid of ['u-1', 'u-2']) {
        harness.raw
          .prepare(
            `INSERT INTO users (id, email, email_verified, auth_method, created_at, updated_at)
             VALUES (?, ? || '@example.com', 1, 'otp', ?, ?)`
          )
          .run(uid, uid, now, now)
      }
      harness.raw
        .prepare(
          `INSERT INTO sync_items
             (id, user_id, vault_id, item_type, item_id, blob_key, size_bytes, content_hash,
              signature, server_cursor, created_at, updated_at, deleted_at)
           VALUES ('del-1', 'u-1', 'v1', 'note', 'note-dead', 'k', 10, 'h', 's', 1, ?, ?, ?)`
        )
        .run(now, now, now)
      harness.raw
        .prepare(
          `INSERT INTO crdt_updates
             (id, user_id, vault_id, note_id, update_data, sequence_num, signer_device_id, created_at)
           VALUES ('upd-1', 'u-1', 'v1', 'note-dead', X'0102', 1, 'dev-1', ?)`
        )
        .run(now)

      const insPack = harness.raw.prepare(
        `INSERT INTO pack_replaced_objects (pack_key, user_id, vault_id, replaced_by, removed_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      insPack.run('u-1/vaults/v1/packs/crdt_update/0-10-a.pack', 'u-1', 'v1', 'rollup-1', now + 500)
      insPack.run('u-1/vaults/v1/packs/record/0-10-r.pack', 'u-1', 'v1', REWRITE_PENDING, now + 100)
      insPack.run('u-2/vaults/v1/packs/crdt_update/0-10-b.pack', 'u-2', 'v1', 'rollup-2', now + 500)
      for (let i = 0; i < 100; i++) {
        insPack.run(`u-2/vaults/v2/packs/record/${i}.pack`, 'u-2', 'v2', `p-${i}`, now + i)
      }
    })()

    await storage.put('u-1/vaults/v1/packs/crdt_update/0-10-a.pack', new Uint8Array([1]).buffer)
    await storage.put('u-2/vaults/v1/packs/crdt_update/0-10-b.pack', new Uint8Array([2]).buffer)

    const purgeUpdateSql = `UPDATE pack_replaced_objects SET removed_at = 0
      WHERE user_id = ? AND vault_id = ? AND instr(pack_key, '/packs/crdt_update/') > 0
        AND replaced_by <> '${REWRITE_PENDING}'
      RETURNING pack_key`
    const rewriteOrderSql = `SELECT pack_key, cover_from, cover_through FROM pack_replaced_objects
      WHERE user_id = ? AND vault_id = ? AND replaced_by = '${REWRITE_PENDING}'
      ORDER BY removed_at ASC, pack_key ASC
      LIMIT 5`
    const pendingExistsSql = `SELECT EXISTS (SELECT 1 FROM pack_replaced_objects
      WHERE user_id = ? AND vault_id = ? AND replaced_by = '${REWRITE_PENDING}') AS pending`

    for (const stage of ['pre-analyze', 'post-analyze'] as const) {
      if (stage === 'post-analyze') harness.raw.exec('ANALYZE')

      const p1 = explain(purgeUpdateSql, ['u-1', 'v1'])
      expect(
        p1.some((l) => l.includes('idx_pack_replaced_user_vault_by')),
        stage
      ).toBe(true)
      expect(
        p1.some((l) => l.startsWith('SCAN pack_replaced_objects')),
        stage
      ).toBe(false)

      const p2 = explain(rewriteOrderSql, ['u-1', 'v1'])
      expect(
        p2.some((l) => l.includes('idx_pack_replaced_user_vault_by')),
        stage
      ).toBe(true)
      expect(
        p2.some((l) => l.includes('TEMP B-TREE')),
        stage
      ).toBe(false)

      const p3 = explain(pendingExistsSql, ['u-1', 'v1'])
      expect(
        p3.some((l) => l.includes('idx_pack_replaced_user_vault_by')),
        stage
      ).toBe(true)
    }

    await purgeDeletedDocumentBodies(harness.db, storage, 'u-1', 'v1', ['note-dead'])

    // Target user+vault's replaced body pack was made due and deleted; other user's stayed untouched.
    expect(await storage.head('u-1/vaults/v1/packs/crdt_update/0-10-a.pack')).toBeNull()
    expect(await storage.head('u-2/vaults/v1/packs/crdt_update/0-10-b.pack')).not.toBeNull()
    expect(
      harness.raw
        .prepare('SELECT removed_at FROM pack_replaced_objects WHERE pack_key = ?')
        .get('u-2/vaults/v1/packs/crdt_update/0-10-b.pack')
    ).toEqual({ removed_at: now + 500 })
  })

  it('cleans stale rate_limits via idx_rate_limits_window_start and keeps fresh rows', async () => {
    const nowSec = 1_700_000_000
    vi.spyOn(Date, 'now').mockReturnValue(nowSec * 1000)

    harness.raw.transaction(() => {
      const ins = harness.raw.prepare(
        'INSERT INTO rate_limits (key, count, window_start) VALUES (?, 1, ?)'
      )
      for (let i = 0; i < 10; i++) ins.run(`stale-${i}`, nowSec - 7200 + i)
      for (let i = 0; i < 200; i++) ins.run(`fresh-${i}`, nowSec - 100 + i)
    })()

    for (const stage of ['pre-analyze', 'post-analyze'] as const) {
      if (stage === 'post-analyze') harness.raw.exec('ANALYZE')
      const plan = explain('DELETE FROM rate_limits WHERE window_start < ?', [nowSec - 3600])
      expect(
        plan.some((l) => l.includes('idx_rate_limits_window_start')),
        stage
      ).toBe(true)
      expect(
        plan.some((l) => l.startsWith('SCAN rate_limits')),
        stage
      ).toBe(false)
    }

    const deleted = await cleanupStaleRateLimits(harness.db)
    expect(deleted).toBe(10)
    expect(harness.raw.prepare('SELECT COUNT(*) AS c FROM rate_limits').get()).toEqual({ c: 200 })
  })
})
