/**
 * Stored assets of items this device deleted, waiting out the grace period
 * before their server chunks are freed (#3015).
 *
 * One row per (item type, item id), written when this device raises the
 * delete. A note or inbox delete that arrives from a peer writes nothing here:
 * the device that deleted the item frees its assets, so the work runs once per
 * delete. A canvas delete from a peer writes a `peer-canvas` row (#6721): the
 * deleter may be iOS, which frees nothing, so this device releases the
 * canvas's holds and dereferences only its own uploads. An older build reads
 * an unknown type as a note with no attachments and drops the row.
 * `attachmentIds` captures a note's attachment references at delete time,
 * because the note's metadata row is removed with the note. An inbox item that
 * was never filed records its one attachment id the same way. A canvas keeps its
 * `canvas_assets` rows after its soft delete, so its column stays null.
 *
 * @module db/schema/deleted-asset-releases
 */

import { sqliteTable, text, integer, primaryKey } from 'drizzle-orm/sqlite-core'

export const deletedAssetReleases = sqliteTable(
  'deleted_asset_releases',
  {
    itemType: text('item_type').$type<'note' | 'canvas' | 'peer-canvas' | 'inbox'>().notNull(),
    itemId: text('item_id').notNull(),
    /** Epoch ms of the delete; the grace period runs from here. */
    deletedAt: integer('deleted_at').notNull(),
    attachmentIds: text('attachment_ids', { mode: 'json' }).$type<string[] | null>()
  },
  (table) => [primaryKey({ columns: [table.itemType, table.itemId] })]
)

export type DeletedAssetReleaseRow = typeof deletedAssetReleases.$inferSelect
