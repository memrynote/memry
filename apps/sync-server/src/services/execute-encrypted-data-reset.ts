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
  if (!job) return false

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
    const objects = await env.STORAGE.list({ prefix: `${userId}/` })
    if (objects.objects.length === 0) {
      const finished = Math.floor(Date.now() / 1000)
      // A PUT signed before disconnect can still land after the first empty list.
      // Keep registration closed and sweep again after all issued URLs expire.
      const drainAt = job.started_at + MAX_PRESIGN_TTL_SECONDS + 1
      if (finished < drainAt) {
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
           storage_used = 0, sync_reset_at = ?, updated_at = ? WHERE id = ?`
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
