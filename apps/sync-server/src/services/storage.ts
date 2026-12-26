import { chunkHeldSql } from './chunk-holds'
import { assertPaidSyncAccess } from './entitlements'

export interface StorageBreakdown {
  used: number
  limit: number
  breakdown: {
    notes: number
    attachments: number
    crdt: number
    other: number
  }
}

export async function getStorageBreakdown(
  db: D1Database,
  userId: string
): Promise<StorageBreakdown> {
  const [entitlement, categories, crdtResult, attachmentResult] = await Promise.all([
    assertPaidSyncAccess(db, userId),
    db
      .prepare(
        'SELECT item_type, SUM(size_bytes) as total_bytes FROM sync_items WHERE user_id = ? AND deleted_at IS NULL GROUP BY item_type'
      )
      .bind(userId)
      .all<{ item_type: string; total_bytes: number }>(),

    db
      .prepare(
        `SELECT
           (
             SELECT COALESCE(SUM(size_bytes), 0)
             FROM crdt_snapshots
             WHERE user_id = ?
           ) + (
             SELECT COALESCE(SUM(length(update_data)), 0)
             FROM crdt_updates
             WHERE user_id = ?
           ) as total_bytes`
      )
      .bind(userId, userId)
      .first<{ total_bytes: number }>(),

    // Attachment bytes live in blob_chunks, not sync_items (#3537). Count the
    // chunks still charged to storage_used: a held chunk at ref_count 0 keeps its
    // bytes charged until its last hold is released (chunk-holds.ts).
    db
      .prepare(
        `SELECT COALESCE(SUM(c.size_bytes), 0) as total_bytes
         FROM blob_chunks c
         WHERE c.user_id = ? AND (c.ref_count > 0 OR ${chunkHeldSql('c')})`
      )
      .bind(userId)
      .first<{ total_bytes: number }>()
  ])

  const breakdown = {
    notes: 0,
    attachments: attachmentResult?.total_bytes ?? 0,
    crdt: crdtResult?.total_bytes ?? 0,
    other: 0
  }

  for (const row of categories.results ?? []) {
    switch (row.item_type) {
      case 'note':
      case 'journal':
        breakdown.notes += row.total_bytes
        break
      default:
        breakdown.other += row.total_bytes
    }
  }

  return { used: entitlement.storage_used, limit: entitlement.storage_limit, breakdown }
}
