import { eq, desc, asc, and, like, inArray, sql, count, type SQL } from 'drizzle-orm'
import {
  noteCache,
  noteTags,
  noteLinks,
  type NoteCache,
  type NewNoteCache
} from '@memry/db-schema/schema/notes-cache'
import type { IndexDb } from '../../types'
import { foldTag } from '@memry/shared/tag-fold'
import { tagFoldOf, tagIn } from '../tag-match'
import type { DrizzleDb } from '@memry/sync-client/item-handlers/types'
import { noteMetadata } from '@memry/db-schema/schema/note-metadata'

// ============================================================================
// Note Cache CRUD
// ============================================================================

/**
 * Prefix of the `pending_write_hash` of a note whose file holds bytes its CRDT
 * store may not hold yet (#5698, sync/writeback-baseline.ts `unstoredMark`). Never a content
 * hash, so it never names a file as Memry's own. `content_hash` keeps the
 * file's real hash, which the watcher's rename match needs. A moved hash keeps
 * it: only a writer that knows the store holds the bytes clears it.
 */
export const UNSTORED_FILE = 'unstored-file'
/** Matches every unstored mark: the bare prefix and the marks that carry what a write held. */
const UNSTORED_FILE_PATTERN = `${UNSTORED_FILE}%`

export function insertNoteCache(db: IndexDb, note: NewNoteCache): NoteCache {
  return db
    .insert(noteCache)
    .values(note)
    .onConflictDoUpdate({
      target: noteCache.id,
      set: {
        path: note.path,
        title: note.title,
        emoji: note.emoji,
        iconColor: note.iconColor,
        cover: note.cover,
        taskIds: note.taskIds,
        taskChecks: note.taskChecks,
        localOnly: note.localOnly,
        contentHash: note.contentHash,
        // A changed content hash supersedes a write still pending; the same hash
        // keeps it, as a crash's write-ahead record (sync/writeback-baseline.ts).
        // An omitted hash keeps both, and `UNSTORED_FILE` stays.
        ...(note.contentHash !== undefined
          ? {
              pendingWriteHash: sql`CASE WHEN ${noteCache.contentHash} IS excluded.content_hash OR ${noteCache.pendingWriteHash} LIKE ${UNSTORED_FILE_PATTERN} THEN ${noteCache.pendingWriteHash} ELSE NULL END`
            }
          : {}),
        wordCount: note.wordCount,
        characterCount: note.characterCount,
        snippet: note.snippet,
        date: note.date,
        modifiedAt: note.modifiedAt,
        indexedAt: new Date().toISOString()
      }
    })
    .returning()
    .get()
}

export function updateNoteCache(
  db: IndexDb,
  id: string,
  updates: Partial<Omit<NoteCache, 'id'>>
): NoteCache | undefined {
  return db
    .update(noteCache)
    .set({
      indexedAt: new Date().toISOString(),
      // A changed content hash supersedes a write still pending; the same hash
      // keeps it, as a crash's write-ahead record. A caller may set both
      // (sync/writeback-baseline.ts). An omitted hash keeps both, and
      // `UNSTORED_FILE` stays unless the caller sets the pending hash.
      ...(updates.contentHash !== undefined
        ? {
            pendingWriteHash: sql<
              string | null
            >`CASE WHEN ${noteCache.contentHash} IS ${updates.contentHash ?? null} OR ${noteCache.pendingWriteHash} LIKE ${UNSTORED_FILE_PATTERN} THEN ${noteCache.pendingWriteHash} ELSE NULL END`
          }
        : {}),
      ...updates
    })
    .where(eq(noteCache.id, id))
    .returning()
    .get()
}

export function deleteNoteCache(db: IndexDb, id: string): void {
  db.delete(noteCache).where(eq(noteCache.id, id)).run()
}

export function getNoteCacheById(db: IndexDb, id: string): NoteCache | undefined {
  return db.select().from(noteCache).where(eq(noteCache.id, id)).get()
}

export function getNoteCacheByPath(db: IndexDb, path: string): NoteCache | undefined {
  return db.select().from(noteCache).where(eq(noteCache.path, path)).get()
}

export function noteCacheExists(db: IndexDb, id: string): boolean {
  const result = db.select({ id: noteCache.id }).from(noteCache).where(eq(noteCache.id, id)).get()
  return result !== undefined
}

export function getLocalOnlyCount(db: IndexDb): number {
  const result = db
    .select({ count: count() })
    .from(noteCache)
    .where(eq(noteCache.localOnly, true))
    .get()
  return result?.count ?? 0
}

// ============================================================================
// Note Listing
// ============================================================================

/**
 * The columns `listNotes`'s `fields: 'tree'` shape actually maps (PR #1316).
 * Selecting only these keeps SQLite from reading the cached ~200-char `snippet`
 * — plus `mimeType`/`fileSize` and the six columns no list caller ever reads —
 * for every row of a whole-vault sidebar fetch that then throws them away.
 */
const NOTE_TREE_COLUMNS = {
  id: noteCache.id,
  path: noteCache.path,
  title: noteCache.title,
  date: noteCache.date,
  fileType: noteCache.fileType,
  emoji: noteCache.emoji,
  iconColor: noteCache.iconColor,
  taskIds: noteCache.taskIds,
  localOnly: noteCache.localOnly,
  wordCount: noteCache.wordCount,
  createdAt: noteCache.createdAt,
  modifiedAt: noteCache.modifiedAt
} as const

/** A `shape: 'tree'` row. Deliberately not a `NoteCache` — it has fewer columns. */
export type NoteTreeCacheRow = Pick<NoteCache, keyof typeof NOTE_TREE_COLUMNS>

export interface ListNotesOptions {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title' | 'position'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  /**
   * `'tree'` narrows the SQL projection to {@link NOTE_TREE_COLUMNS}. Defaults
   * to the full `note_cache` row so every existing caller is unaffected.
   */
  shape?: 'full' | 'tree'
  /** Journal entries are left out unless this is set. */
  includeJournals?: boolean
}

export function listNotesFromCache(
  db: IndexDb,
  options?: ListNotesOptions & { shape?: 'full' }
): NoteCache[]
export function listNotesFromCache(
  db: IndexDb,
  options: ListNotesOptions & { shape: 'tree' }
): NoteTreeCacheRow[]
export function listNotesFromCache(
  db: IndexDb,
  options: ListNotesOptions = {}
): NoteCache[] | NoteTreeCacheRow[] {
  const {
    folder,
    tags,
    sortBy = 'modified',
    sortOrder = 'desc',
    limit = 100,
    offset = 0,
    shape = 'full',
    includeJournals = false
  } = options

  const conditions: SQL[] = []

  if (!includeJournals) conditions.push(sql`${noteCache.date} IS NULL`)

  if (folder) {
    conditions.push(like(noteCache.path, `${folder}/%`))
  }

  let noteIdsWithTags: string[] | undefined
  if (tags && tags.length > 0) {
    const tagResults = db
      .select({
        noteId: noteTags.noteId,
        tagCount: sql<number>`count(distinct ${tagFoldOf(noteTags.tag)})`
      })
      .from(noteTags)
      .where(tagIn(noteTags.tag, tags))
      .groupBy(noteTags.noteId)
      .all()

    const wanted = new Set(tags.map(foldTag)).size
    noteIdsWithTags = tagResults.filter((r) => r.tagCount === wanted).map((r) => r.noteId)

    if (noteIdsWithTags.length === 0) {
      return []
    }

    conditions.push(inArray(noteCache.id, noteIdsWithTags))
  }

  const effectiveSortBy = sortBy === 'position' ? 'modified' : sortBy
  const sortColumn =
    effectiveSortBy === 'modified'
      ? noteCache.modifiedAt
      : effectiveSortBy === 'created'
        ? noteCache.createdAt
        : noteCache.title

  const orderFn = sortOrder === 'asc' ? asc : desc

  const where = conditions.length > 0 ? and(...conditions) : undefined

  if (shape === 'tree') {
    return db
      .select(NOTE_TREE_COLUMNS)
      .from(noteCache)
      .where(where)
      .orderBy(orderFn(sortColumn))
      .limit(limit)
      .offset(offset)
      .all()
  }

  return db
    .select()
    .from(noteCache)
    .where(where)
    .orderBy(orderFn(sortColumn))
    .limit(limit)
    .offset(offset)
    .all()
}

/**
 * Every cached file under `folder`, at any depth, journals included.
 *
 * LIKE is only the index-friendly first cut: `_` and `%` are wildcards to it,
 * and `my_notes/%` also matches `myXnotes/…`. The prefix check is what decides,
 * because the caller deletes the tasks these notes carry.
 */
export function listNoteCacheUnderFolder(
  db: IndexDb,
  folder: string
): Array<{ id: string; path: string }> {
  const prefix = `${folder.replace(/\/+$/, '')}/`
  return db
    .select({ id: noteCache.id, path: noteCache.path })
    .from(noteCache)
    .where(like(noteCache.path, `${prefix}%`))
    .all()
    .filter((row) => row.path.startsWith(prefix))
}

export function countNotes(db: IndexDb, folder?: string, includeJournals = false): number {
  const conditions: SQL[] = includeJournals ? [] : [sql`${noteCache.date} IS NULL`]

  if (folder) {
    conditions.push(like(noteCache.path, `${folder}/%`))
  }

  const result = db
    .select({ count: count() })
    .from(noteCache)
    .where(and(...conditions))
    .get()

  return result?.count ?? 0
}

// ============================================================================
// Bulk Operations
// ============================================================================

export function bulkInsertNotes(db: IndexDb, notes: NewNoteCache[]): void {
  if (notes.length === 0) return

  const batchSize = 100
  for (let i = 0; i < notes.length; i += batchSize) {
    const batch = notes.slice(i, i + batchSize)
    db.insert(noteCache).values(batch).run()
  }
}

export function clearNoteCache(db: IndexDb): void {
  db.delete(noteLinks).run()
  db.delete(noteTags).run()
  db.delete(noteCache).run()
}

export interface NoteCacheRefRow {
  id: string
  path: string
  title: string
}

/**
 * Every note in the index as `id`/`path`/`title`, journals included.
 *
 * Deliberately unfiltered, unlike {@link listNotesFromCache} (which pages): the one
 * caller walks the whole vault looking for notes that reference a given
 * attachment, and a journal that embeds a PDF has to count as a reference or
 * deleting the file would take the journal's embed with it.
 */
export function getAllNoteRefRows(db: IndexDb): NoteCacheRefRow[] {
  return db
    .select({ id: noteCache.id, path: noteCache.path, title: noteCache.title })
    .from(noteCache)
    .all()
}

export function getAllNoteIds(db: IndexDb): string[] {
  return db
    .select({ id: noteCache.id })
    .from(noteCache)
    .all()
    .map((r) => r.id)
}

/**
 * Every CRDT-backed note in the vault, most recently modified first.
 *
 * The order is the paced catch-up sweep's priority. `FullSyncRunner` queues
 * these ids in the order they arrive and the queue drains FIFO, so a note that
 * changed recently — by this user, or by the device this one is catching up
 * with — is both the note most likely to actually be stale and the note most
 * likely to be opened next. Unordered, this returned rowid order, which is
 * index-build order and says nothing about either. `idx_note_cache_modified`
 * already covers the sort.
 *
 * Ordering only, never filtering. The one-time legacy sweep (#2297) is the
 * only channel for body rows the change feed never serves, so it stays
 * exhaustive and every markdown note is still returned. A vault with uniform
 * mtimes (restored from backup, freshly cloned, bulk-imported) simply falls
 * back to an arbitrary order, which is what it had before.
 */
export function getAllCrdtNoteIds(db: IndexDb): string[] {
  return db
    .select({ id: noteCache.id })
    .from(noteCache)
    .where(eq(noteCache.fileType, 'markdown'))
    .orderBy(desc(noteCache.modifiedAt))
    .all()
    .map((r) => r.id)
}

/**
 * Every syncable markdown note and journal the DATA db holds, recent first
 * (#2299). The index cache can lack notes while it rebuilds; a vault sweep that
 * licenses snapshot claims must not skip them.
 */
export function getAllSyncableNoteMetadataIds(db: DrizzleDb): string[] {
  return db
    .select({ id: noteMetadata.id })
    .from(noteMetadata)
    .where(and(eq(noteMetadata.fileType, 'markdown'), eq(noteMetadata.localOnly, false)))
    .orderBy(desc(noteMetadata.modifiedAt))
    .all()
    .map((row) => row.id)
}

export function getNotesModifiedAfter(db: IndexDb, date: string): NoteCache[] {
  return db
    .select()
    .from(noteCache)
    .where(sql`${noteCache.modifiedAt} > ${date}`)
    .all()
}
