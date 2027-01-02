import { MAX_PRESIGN_TTL_SECONDS } from './r2-presign'
import { SYNCED_CLOUD_DATA_TABLES } from './user-encryption'
import type { Bindings } from '../types'

type ResetWorker = Pick<Bindings, 'DB' | 'STORAGE' | 'USER_SYNC_STATE'>

const PURGE_TABLES = [
  'bootstrap_sessions',
  'pack_bootstrap_enqueues',
  'pack_backfill_dirty',
  'pack_replaced_objects',
  'pack_orphan_sweep',
  'linking_sessions',
  'google_calendar_channels',
  'refresh_tokens',
  'encrypted_data_reset_challenges',
  ...SYNCED_CLOUD_DATA_TABLES,
  'devices'
] as const

// Scheduled Workers stop after 15 minutes. Do not let a second worker finish
// a reset and admit new uploads while the first can still delete R2 objects.
const CLAIM_SECONDS = 20 * 60

// A presigned PUT can finish after the reset, without a blob_chunks row. Revisit
// one page per idle tick. Only the server can allocate vault IDs after a reset.
async function sweepRetiredChunks({ DB, STORAGE }: ResetWorker, now: number) {
  const user = await DB.prepare(
    `UPDATE users SET reset_chunk_check_at = ?
     WHERE id = (
       SELECT id FROM users WHERE sync_reset_at IS NOT NULL AND reset_chunk_check_at <= ?
       ORDER BY reset_chunk_check_at, id LIMIT 1
     ) RETURNING id, reset_chunk_cursor, sync_reset_at`
  )
    .bind(now + CLAIM_SECONDS, now)
    .first<{ id: string; reset_chunk_cursor: string | null; sync_reset_at: number }>()
  if (!user) return

  const prefix = `${user.id}/vaults/`
  const page = await STORAGE.list({ prefix, cursor: user.reset_chunk_cursor ?? undefined })
  const chunks = new Map<string, string>()
  for (const { key } of page.objects) {
    const [vault, kind, hash, extra] = key.slice(prefix.length).split('/')
    if (vault && kind === 'chunks' && hash && extra === undefined) chunks.set(key, vault)
  }

  if (chunks.size) {
    // Read membership after listing so a vault created during the scan is protected.
    const active = await DB.prepare(
      `SELECT vault_id FROM sync_vaults WHERE user_id = ?
       AND vault_id IN (SELECT value FROM json_each(?))`
    )
      .bind(user.id, JSON.stringify([...new Set(chunks.values())]))
      .all<{ vault_id: string }>()
    const keep = new Set(active.results.map((row) => row.vault_id))
    const retired = [...chunks].filter(([, vault]) => !keep.has(vault)).map(([key]) => key)
    if (retired.length) await STORAGE.delete(retired)
  }

  await DB.prepare(
    `UPDATE users SET reset_chunk_cursor = ?, reset_chunk_check_at = ?
     WHERE id = ? AND sync_reset_at = ?`
  )
    .bind(
      page.truncated ? page.cursor : null,
      page.truncated ? now : now + 6 * 3600,
      user.id,
      user.sync_reset_at
    )
    .run()
}

export async function executeDueReset(env: ResetWorker) {
  const now = Math.floor(Date.now() / 1000)
  const db = env.DB
  const job = await db
    .prepare(
      `UPDATE encrypted_data_resets SET started_at = COALESCE(started_at, ?), retry_at = ?
     WHERE user_id = (
       SELECT user_id FROM encrypted_data_resets
       WHERE completed_at IS NULL AND delete_at <= ? AND (retry_at IS NULL OR retry_at <= ?)
       ORDER BY delete_at LIMIT 1
     ) RETURNING user_id, request_id, started_at`
    )
    .bind(now, now + CLAIM_SECONDS, now, now)
    .first<{ user_id: string; request_id: string; started_at: number }>()
  if (!job) {
    await sweepRetiredChunks(env, now)
    return false
  }

  const userId = job.user_id
  // Revocation orders installed iOS clients to erase local vaults. A cloud
  // reset expires the session instead, including all open sync sockets.
  await db.batch([
    db.prepare('DELETE FROM upload_sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM devices WHERE user_id = ?').bind(userId)
  ])
  const stub = env.USER_SYNC_STATE.get(env.USER_SYNC_STATE.idFromName(userId))
  const response = await stub.fetch(new Request('https://do/expire-sessions', { method: 'POST' }))
  if (!response.ok) throw new Error('Failed to close sync sessions during cloud reset')

  // Bounded work even for a large vault. A retry always starts at the first
  // remaining object. Never reopen sync until the encrypted prefix is empty.
  for (let page = 0; page < 25; page++) {
    const listedAt = Math.floor(Date.now() / 1000)
    const objects = await env.STORAGE.list({ prefix: `${userId}/` })
    if (objects.objects.length === 0) {
      const finished = Math.floor(Date.now() / 1000)
      // A PUT signed before disconnect can still land after the first empty list.
      // Keep registration closed and sweep again after all issued URLs expire.
      const drainAt = job.started_at + MAX_PRESIGN_TTL_SECONDS + 1
      if (listedAt < drainAt) {
        await db
          .prepare('UPDATE encrypted_data_resets SET retry_at = ? WHERE request_id = ?')
          .bind(drainAt, job.request_id)
          .run()
        return true
      }
      await db.batch([
        ...PURGE_TABLES.map((table) =>
          db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId)
        ),
        db
          .prepare(
            `UPDATE users SET kdf_salt = NULL, key_verifier = NULL, key_confirmed_at = NULL,
           storage_used = 0, reset_chunk_cursor = NULL, reset_chunk_check_at = 0,
           sync_reset_at = ?, updated_at = ? WHERE id = ?`
          )
          .bind(finished, finished, userId),
        db
          .prepare(
            'UPDATE encrypted_data_resets SET completed_at = ?, retry_at = NULL WHERE request_id = ?'
          )
          .bind(finished, job.request_id)
      ])
      return true
    }
    await env.STORAGE.delete(objects.objects.map((object) => object.key))
  }
  await db
    .prepare('UPDATE encrypted_data_resets SET retry_at = NULL WHERE request_id = ?')
    .bind(job.request_id)
    .run()
  return true
}
