import type { PackKindName } from './pack-format'
import type { Guard, VaultScope } from './pack-index-write'

/**
 * Dirty-vault tracking for `pack_backfill` (migration 0033).
 *
 * Every write to `sync_items`, `crdt_updates`, or `crdt_snapshots`, and every
 * kind reset or re-anchor, stamps `(user_id, vault_id, item_kind)` in
 * `pack_backfill_dirty` inside the same D1 batch that commits the write.
 *
 * Concurrency and fairness invariants:
 * - `dirty_at` records the first write's timestamp and is kept unchanged on
 *   conflict so long-waiting vaults stay oldest-first and cannot be starved.
 * - `dirty_seq` increments on every write so `clearDirtyScope` and
 *   `deferDirtyScope` compare-and-swap on the sequence read before inspection
 *   and never drop a concurrent write that landed mid-check or mid-backfill.
 * - `ready_at` defers vaults waiting on `PACK_SETTLE_SECONDS` or at the
 *   listing cap so intermediate cron ticks skip them via the
 *   `(item_kind, ready_at, dirty_at)` index.
 */

export const markPackKindDirty = (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName,
  now = Math.floor(Date.now() / 1000),
  guard?: Guard
): D1PreparedStatement =>
  guard
    ? db
        .prepare(
          `INSERT INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
           SELECT ?, ?, ?, 0, ?, 1 WHERE ${guard.sql}
           ON CONFLICT (user_id, vault_id, item_kind) DO UPDATE SET
             ready_at = 0,
             dirty_seq = pack_backfill_dirty.dirty_seq + 1`
        )
        .bind(scope.userId, scope.vaultId, kind, now, ...guard.bind)
    : db
        .prepare(
          `INSERT INTO pack_backfill_dirty (user_id, vault_id, item_kind, ready_at, dirty_at, dirty_seq)
           VALUES (?, ?, ?, 0, ?, 1)
           ON CONFLICT (user_id, vault_id, item_kind) DO UPDATE SET
             ready_at = 0,
             dirty_seq = pack_backfill_dirty.dirty_seq + 1`
        )
        .bind(scope.userId, scope.vaultId, kind, now)

/** Un-defers a vault's dirty rows after a rollup frees pack slots. */
export const resetDirtyReadyAt = (
  db: D1Database,
  scope: VaultScope,
  guard: Guard
): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE pack_backfill_dirty SET ready_at = 0
       WHERE user_id = ? AND vault_id = ? AND ready_at > 0 AND ${guard.sql}`
    )
    .bind(scope.userId, scope.vaultId, ...guard.bind)

export const readDirtySeq = async (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName
): Promise<number | null> => {
  const row = await db
    .prepare(
      `SELECT dirty_seq FROM pack_backfill_dirty
       WHERE user_id = ? AND vault_id = ? AND item_kind = ?`
    )
    .bind(scope.userId, scope.vaultId, kind)
    .first<{ dirty_seq: number }>()
  return row?.dirty_seq ?? null
}

export const clearDirtyScope = (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName,
  expectedSeq: number
): D1PreparedStatement =>
  db
    .prepare(
      `DELETE FROM pack_backfill_dirty
       WHERE user_id = ? AND vault_id = ? AND item_kind = ? AND dirty_seq = ?`
    )
    .bind(scope.userId, scope.vaultId, kind, expectedSeq)

export const deferDirtyScope = (
  db: D1Database,
  scope: VaultScope,
  kind: PackKindName,
  readyAt: number,
  expectedSeq: number
): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE pack_backfill_dirty SET ready_at = ?
       WHERE user_id = ? AND vault_id = ? AND item_kind = ? AND dirty_seq = ?`
    )
    .bind(readyAt, scope.userId, scope.vaultId, kind, expectedSeq)
