import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core'
import type { RelationKind } from '@memry/contracts/relation-uri'
import { sql } from 'drizzle-orm'
import { nocaseText } from './nocase.ts'
import type { FileType } from '@memry/shared/file-types'
import type { VectorClock } from '@memry/contracts/sync-api'
export { PropertyTypes, type PropertyType } from '@memry/contracts/property-types'

export const noteCache = sqliteTable(
  'note_cache',
  {
    id: text('id').primaryKey(),
    path: text('path').notNull().unique(),
    title: text('title').notNull(),
    // File type discriminator: 'markdown' | 'pdf' | 'image' | 'audio' | 'video'
    fileType: text('file_type').$type<FileType>().notNull().default('markdown'),
    // MIME type for the file (e.g., 'application/pdf', 'image/png')
    mimeType: text('mime_type'),
    // File size in bytes
    fileSize: integer('file_size'),
    // Attachment ID for synced binary files (links to R2 blob)
    attachmentId: text('attachment_id'),
    emoji: text('emoji'), // T003: Emoji icon for visual identification (markdown only)
    iconColor: text('icon_color'),
    // Raw frontmatter `cover` value when it parses as a cover (markdown only)
    cover: text('cover'),
    // Hash of the parsed frontmatter the row was built from (markdown only). Null
    // until the frontmatter has been read. The watcher compares an outside edit
    // against it to tell a header change, which the note record carries to
    // peers, from a body-only edit, which the CRDT carries (#6675).
    frontmatterHash: text('frontmatter_hash'),
    // Ids of the `{task:<id>}` lines in the body, in document order (markdown
    // only). Null until the body has been read.
    taskIds: text('task_ids', { mode: 'json' }).$type<string[]>(),
    // Checkbox state of each `{task:<id>}` line in the bytes the app last
    // acknowledged (markdown only). Null until then. The task reconciler follows
    // a line only when the file's checkbox moved away from this state.
    taskChecks: text('task_checks', { mode: 'json' }).$type<Record<string, boolean>>(),
    localOnly: integer('local_only', { mode: 'boolean' }).default(false),
    // Content hash for change detection (markdown only - nullable for other types)
    contentHash: text('content_hash'),
    // Hash of the bytes a write-back is writing, set before the file write and
    // cleared once content_hash records them, so a crash between the two does
    // not read Memry's own bytes as an outside edit (sync/writeback-baseline.ts).
    pendingWriteHash: text('pending_write_hash'),
    // Word count (markdown only - nullable for other types)
    wordCount: integer('word_count'),
    // Unified: characterCount for activity level calculation (markdown only)
    characterCount: integer('character_count'),
    // Cached snippet for list views (markdown only - first ~150 chars)
    snippet: text('snippet'),
    // Unified: date field for journal entries (YYYY-MM-DD), null for regular notes
    date: text('date'),
    clock: text('clock', { mode: 'json' }).$type<VectorClock>(),
    syncedAt: text('synced_at'),
    createdAt: text('created_at').notNull(),
    modifiedAt: text('modified_at').notNull(),
    indexedAt: text('indexed_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
  },
  (table) => [
    index('idx_note_cache_path').on(table.path),
    index('idx_note_cache_modified').on(table.modifiedAt),
    // Index for journal date-based queries (heatmap, calendar)
    index('idx_note_cache_date').on(table.date),
    // Index for filtering by file type
    index('idx_note_cache_file_type').on(table.fileType)
  ]
)

export const noteTags = sqliteTable(
  'note_tags',
  {
    noteId: text('note_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    tag: nocaseText('tag').notNull(),
    position: integer('position').notNull().default(0),
    // When the note was pinned to this tag (null = not pinned)
    pinnedAt: text('pinned_at'),
    // true: in the frontmatter `tags:` header. false: only an inline #tag in the
    // body. null: written before 0024 and not resolved yet (vault/header-tag-backfill.ts).
    inHeader: integer('in_header', { mode: 'boolean' })
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.tag] }),
    index('idx_note_tags_tag').on(table.tag),
    index('idx_note_tags_pinned').on(table.pinnedAt),
    index('idx_note_tags_tag_header').on(table.tag, table.inHeader)
  ]
)

export const noteLinks = sqliteTable(
  'note_links',
  {
    sourceId: text('source_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    targetId: text('target_id'),
    targetTitle: text('target_title').notNull(),
    // nameKey(target_title), so a name change re-resolves exactly the rows it
    // can move. NULL on rows written before index migration 0027 until
    // vault/note-names-backfill.ts fills it.
    targetKey: text('target_key')
  },
  (table) => [
    primaryKey({ columns: [table.sourceId, table.targetTitle] }),
    index('idx_note_links_target').on(table.targetId),
    index('idx_note_links_target_key').on(table.targetKey)
  ]
)

export const noteNames = sqliteTable(
  'note_names',
  {
    noteId: text('note_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    display: text('display').notNull(),
    kind: text('kind').$type<'title' | 'alias'>().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.key] }),
    index('idx_note_names_key').on(table.key)
  ]
)

// ============================================================================
// T004: Note Properties Table (rebuildable cache from frontmatter)
// ============================================================================

export const noteProperties = sqliteTable(
  'note_properties',
  {
    noteId: text('note_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    value: text('value'), // JSON-encoded for arrays and complex types
    type: text('type').notNull(), // PropertyType enum
    // Whether the value was a string (#5721): `value` cannot tell a quoted
    // '2026-01-02' from a date. Null on rows older builds wrote.
    yamlString: integer('yaml_string', { mode: 'boolean' })
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.name] }),
    index('idx_note_properties_name').on(table.name),
    index('idx_note_properties_value').on(table.value)
  ]
)

// ============================================================================
// T005: Property Definitions Table (vault-wide schema, NOT rebuildable)
// ============================================================================

export const propertyDefinitions = sqliteTable('property_definitions', {
  name: text('name').primaryKey(),
  type: text('type').notNull(), // PropertyType enum
  options: text('options'), // JSON array for select/multiselect
  defaultValue: text('default_value'),
  color: text('color'),
  createdAt: text('created_at')
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  // Sync columns. The data DB's copy of this table is a synced row; the index
  // DB's copy is a rebuildable cache and leaves both null.
  clock: text('clock', { mode: 'json' }).$type<VectorClock>(),
  syncedAt: text('synced_at')
})

// ============================================================================
// Type Exports
// ============================================================================

/**
 * Which entities a note's relation-typed properties point at. Index DB only,
 * rebuilt from note payloads/files exactly like note_links — never synced.
 */
export const propertyRefs = sqliteTable(
  'property_refs',
  {
    sourceNoteId: text('source_note_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    propertyName: text('property_name').notNull(),
    // Widened as the relation grammar grows (canvas, journal). Safe without a
    // migration: the column is plain TEXT and this table is a rebuildable
    // index-DB cache, never synced — an older build simply rebuilds it.
    targetType: text('target_type').$type<RelationKind>().notNull(),
    targetId: text('target_id').notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.sourceNoteId, table.propertyName, table.targetType, table.targetId]
    }),
    index('idx_property_refs_target').on(table.targetType, table.targetId)
  ]
)

/**
 * Rows per `memry-portal` fence in a note body, derived from the body by the
 * portal-refs projector and rebuildable from the vault, never synced. A fence
 * has one row per root anchor (`root` is its position in `blocks`), or a single
 * row with `root` 0 and a NULL `anchor` when it shows a whole note or is a search.
 *
 * `source_note_id` and `anchor` are NULL for a search portal, and `anchor` is
 * NULL for a whole-note portal. There is deliberately no foreign key: a row
 * must outlive a deleted source note, because the host still shows the portal
 * and the delete guard asks who still points there. The host's rows are
 * deleted with the host by the projector.
 */
export const portalRefs = sqliteTable(
  'portal_refs',
  {
    hostNoteId: text('host_note_id').notNull(),
    // Position among the host's `memry-portal` fences, counting unreadable ones.
    ordinal: integer('ordinal').notNull(),
    sourceNoteId: text('source_note_id'),
    anchor: text('anchor'),
    root: integer('root').notNull().default(0),
    kind: text('kind').$type<'note' | 'blocks' | 'search'>().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.hostNoteId, table.ordinal, table.root] }),
    index('idx_portal_refs_source').on(table.sourceNoteId, table.anchor)
  ]
)

/**
 * `[[Note#^anchor]]` links per source note, for a block's usage count.
 * `note_links` keeps only the note half. `target_key` is the name key of the
 * note half as written (title, alias or path form), resolved at read time.
 */
export const blockLinkRefs = sqliteTable(
  'block_link_refs',
  {
    sourceNoteId: text('source_note_id').notNull(),
    targetKey: text('target_key').notNull(),
    anchor: text('anchor').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.sourceNoteId, table.targetKey, table.anchor] }),
    index('idx_block_link_refs_target').on(table.targetKey, table.anchor)
  ]
)

export type BlockLinkRefRow = typeof blockLinkRefs.$inferSelect

export type PortalRefRow = typeof portalRefs.$inferSelect
export type NewPortalRefRow = typeof portalRefs.$inferInsert

export type PropertyRefRow = typeof propertyRefs.$inferSelect
export type NewPropertyRefRow = typeof propertyRefs.$inferInsert

export type NoteCache = typeof noteCache.$inferSelect
export type NewNoteCache = typeof noteCache.$inferInsert
export type NoteTag = typeof noteTags.$inferSelect
export type NewNoteTag = typeof noteTags.$inferInsert
export type NoteLink = typeof noteLinks.$inferSelect
export type NewNoteLink = typeof noteLinks.$inferInsert
export type NoteName = typeof noteNames.$inferSelect
export type NoteProperty = typeof noteProperties.$inferSelect
export type NewNoteProperty = typeof noteProperties.$inferInsert
export type PropertyDefinition = typeof propertyDefinitions.$inferSelect
export type NewPropertyDefinition = typeof propertyDefinitions.$inferInsert

// ============================================================================
// Property Type Constants
// ============================================================================

// ============================================================================
// T110: Note Snapshots Table (version history)
// ============================================================================

export const noteSnapshots = sqliteTable(
  'note_snapshots',
  {
    id: text('id').primaryKey(), // nanoid(12) snapshot ID
    noteId: text('note_id')
      .notNull()
      .references(() => noteCache.id, { onDelete: 'cascade' }),
    // Column is 'content' in DB but stores full file content (frontmatter + markdown body)
    fileContent: text('content').notNull(),
    title: text('title').notNull(), // Title at snapshot time (for display)
    wordCount: integer('word_count').notNull().default(0),
    contentHash: text('content_hash').notNull(), // For deduplication
    reason: text('reason').notNull(), // 'auto' | 'significant'
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
  },
  (table) => [
    index('idx_note_snapshots_note_id').on(table.noteId),
    index('idx_note_snapshots_created').on(table.createdAt)
  ]
)

export type NoteSnapshot = typeof noteSnapshots.$inferSelect
export type NewNoteSnapshot = typeof noteSnapshots.$inferInsert

// Snapshot reason constants
export const SnapshotReasons = {
  MANUAL: 'manual', // User explicitly saved a version
  AUTO: 'auto', // Auto-save triggered snapshot
  TIMER: 'timer', // Periodic timer (e.g., every 5 minutes of editing)
  SIGNIFICANT: 'significant', // Significant content change detected
  CLOSE: 'close' // Tab/window/app close — bypass word threshold
} as const

export type SnapshotReason = (typeof SnapshotReasons)[keyof typeof SnapshotReasons]
