import type { FileHandle } from 'fs/promises'
import { NotesChannels } from '@memry/contracts/ipc-channels'
import type {
  NoteEventSource,
  NoteLinksChangedEvent,
  NoteUpdatedEvent
} from '@memry/contracts/notes-api'
import { createLogger } from '../../lib/logger'
import { openVaultFile } from '../../lib/paths'
import { broadcastToAllWindows } from '../../lib/window-broadcast'
import {
  deleteNoteCache,
  deleteNoteNames,
  extractDateFromPath,
  getNoteCacheById,
  getOutgoingLinks,
  getPropertyType,
  insertNoteCache,
  pathLinkKeys,
  reindexNoteNames,
  type IndexedAliases,
  reresolveLinks,
  resolveHeaderTagFlags,
  setMarkdownNoteLinks,
  setNoteLinks,
  setNoteProperties,
  setNoteTags,
  updateNoteCache
} from '@main/database/queries/notes'
import { classifyMarkdownContent, classifyMarkdownStat } from '@memry/shared/markdown-class'
import { scanTaskCheckboxStates } from '@memry/shared/task-block'
import { getIndexDatabase, type IndexDb } from '../../database'
import { extractWikiLinks } from '@memry/shared/wiki-target'
import { parseNote } from '../../vault/frontmatter'
import { inferPropertyType } from '../../vault/property-type'
import type { NoteProjectionRecord, ProjectionEvent, ProjectionProjector } from '../types'

const logger = createLogger('Projections:NoteState')

/**
 * The text of the note's HTML blocks changed: rebuild its links from the file
 * on disk plus the new text. A file that cannot be read keeps its links, and
 * a large file keeps none, as at indexing (note-sync.ts `syncLargeFileBodyToCache`).
 */
async function refreshMarkdownNoteLinks(vaultPath: string | null, noteId: string): Promise<void> {
  const db = getIndexDatabase()
  const note = getNoteCacheById(db, noteId)
  if (!vaultPath || note?.fileType !== 'markdown') return
  let raw: string
  // One handle for the size check and the read, so both see the same file.
  let file: FileHandle | null = null
  try {
    file = await openVaultFile(vaultPath, note.path)
    if (file === null) throw new Error(`Note file is missing: ${note.path}`)
    if (classifyMarkdownStat((await file.stat()).size)) return
    raw = await file.readFile('utf-8')
  } catch (error) {
    logger.warn('Keeping note links: file unreadable', { noteId, error })
    return
  } finally {
    await file?.close().catch(() => {})
  }
  if (classifyMarkdownContent(raw).sizeClass === 'large-file') return
  if (!isCurrentIndexDatabase(db) || getNoteCacheById(db, noteId)?.path !== note.path) return
  const before = linkKeys(db, noteId)
  setMarkdownNoteLinks(db, noteId, extractWikiLinks(parseNote(raw, note.path).content))
  announceLinkChanges(noteId, before, linkKeys(db, noteId))
}

/** One key per outbound link: the resolved target, or the title it names. */
function linkKeys(db: IndexDb, noteId: string): Map<string, string | null> {
  return new Map(
    getOutgoingLinks(db, noteId).map((link) => [
      `${link.targetId ?? ''}\u0000${link.targetTitle}`,
      link.targetId
    ])
  )
}

/**
 * Links rewritten here land after the renderer's own refresh for the note
 * save, so tell the source note and every target that gained or lost a
 * backlink. An empty `changes` refreshes their links panels and nothing else.
 */
function announceLinkChanges(
  noteId: string,
  before: Map<string, string | null>,
  after: Map<string, string | null>
): void {
  const unchanged = before.size === after.size && [...after.keys()].every((key) => before.has(key))
  if (unchanged) return
  const touched = new Set([noteId])
  for (const [key, targetId] of before) if (!after.has(key) && targetId) touched.add(targetId)
  for (const [key, targetId] of after) if (!before.has(key) && targetId) touched.add(targetId)
  for (const id of touched) {
    const event: NoteUpdatedEvent = { id, changes: {}, source: 'internal' }
    broadcastToAllWindows(NotesChannels.events.UPDATED, event)
  }
}

/** `source` is the cause of the name change, so the renderer can tell a sync apply from an edit. */
export function reresolveAndAnnounce(
  db: IndexDb,
  keys: readonly string[],
  source: NoteEventSource = 'internal'
): void {
  const { sourceIds, targetIds } = reresolveLinks(db, keys)
  if (sourceIds.length === 0 && targetIds.length === 0) return
  for (const id of new Set([...sourceIds, ...targetIds])) {
    const event: NoteUpdatedEvent = { id, changes: {}, source }
    broadcastToAllWindows(NotesChannels.events.UPDATED, event)
  }
  const changed: NoteLinksChangedEvent = { sourceIds, targetIds }
  broadcastToAllWindows(NotesChannels.events.LINKS_CHANGED, changed)
}

export interface NoteNamesChange {
  noteId: string
  title: string
  aliases: IndexedAliases
  path: string
  previousPath: string | null | undefined
}

export function projectNoteNames(
  db: IndexDb,
  change: NoteNamesChange,
  source: NoteEventSource = 'internal'
): void {
  const keys: string[] = reindexNoteNames(db, change)
  if (change.previousPath !== undefined && change.previousPath !== change.path) {
    keys.push(...pathLinkKeys(change.path))
    if (change.previousPath !== null) keys.push(...pathLinkKeys(change.previousPath))
  }
  reresolveAndAnnounce(db, keys, source)
}

/** Task ids of the body's task lines, in document order. */
const scanTaskIds = (markdown: string): string[] => [...scanTaskCheckboxStates(markdown).keys()]

/** Checkbox state of each task line: the task reconciler's acknowledged state. */
const scanTaskChecks = (markdown: string): Record<string, boolean> =>
  Object.fromEntries(scanTaskCheckboxStates(markdown))

/** Older than any file mtime, so every freshness check re-reads the body. */
const BODY_UNREAD = new Date(0).toISOString()

function persistMarkdownNote(
  note: Extract<NoteProjectionRecord, { kind: 'markdown' }>,
  source: NoteEventSource | undefined
): void {
  const db = getIndexDatabase()
  const existing = getNoteCacheById(db, note.noteId)
  // Tier 0 of ingest publishes identity only. Its null measurements mean
  // "not read yet", so they must not be written over a row that already
  // carries real ones, and no body-derived state can be rebuilt from them.
  const bodyUnread = note.parsedContent === null

  if (existing) {
    updateNoteCache(
      db,
      note.noteId,
      bodyUnread
        ? // `indexed_at` says when the body was last read. Stamping it now
          // would tell search reconcile the old FTS row is current, so a
          // body the backfill never reached stayed unsearchable (#3162).
          {
            path: note.path,
            title: note.title,
            modifiedAt: note.modifiedAt,
            indexedAt: BODY_UNREAD
          }
        : {
            path: note.path,
            title: note.title,
            emoji: note.emoji,
            iconColor: note.iconColor,
            cover: note.cover,
            frontmatterHash: note.frontmatterHash,
            taskIds: scanTaskIds(note.parsedContent ?? ''),
            taskChecks: scanTaskChecks(note.parsedContent ?? ''),
            localOnly: note.localOnly,
            contentHash: note.contentHash,
            wordCount: note.wordCount,
            characterCount: note.characterCount,
            snippet: note.snippet,
            modifiedAt: note.modifiedAt
          }
    )
  } else {
    insertNoteCache(db, {
      id: note.noteId,
      path: note.path,
      title: note.title,
      emoji: note.emoji,
      iconColor: note.iconColor ?? null,
      cover: note.cover ?? null,
      frontmatterHash: note.frontmatterHash ?? null,
      taskIds: note.parsedContent === null ? null : scanTaskIds(note.parsedContent),
      taskChecks: note.parsedContent === null ? null : scanTaskChecks(note.parsedContent),
      localOnly: note.localOnly,
      fileType: 'markdown',
      fileSize: note.fileSize ?? null,
      contentHash: note.contentHash,
      wordCount: note.wordCount,
      characterCount: note.characterCount,
      snippet: note.snippet,
      date: note.date ?? extractDateFromPath(note.path),
      createdAt: note.createdAt,
      modifiedAt: note.modifiedAt
    })
  }

  // A new note takes the links that already name it, so create-from-link
  // produces its backlink retroactively (#2209).
  projectNoteNames(
    db,
    {
      noteId: note.noteId,
      title: note.title,
      aliases: note.aliases === null ? { kind: 'unread' } : { kind: 'read', aliases: note.aliases },
      path: note.path,
      previousPath: existing ? existing.path : null
    },
    source
  )

  if (bodyUnread) return

  setNoteTags(db, note.noteId, { header: note.headerTags, inline: note.tags })
  setNoteProperties(
    db,
    note.noteId,
    note.properties ?? {},
    (name, value) => getPropertyType(db, name, value, inferPropertyType),
    'file'
  )

  // Null properties after a body read mark the large-file tier, which keeps no links.
  if (note.properties === null) {
    setNoteLinks(db, note.noteId, [])
    return
  }
  setMarkdownNoteLinks(db, note.noteId, note.wikiLinks)
}

function persistFileNote(note: Extract<NoteProjectionRecord, { kind: 'file' }>): void {
  const db = getIndexDatabase()
  const existing = getNoteCacheById(db, note.noteId)

  if (existing) {
    // A row retyped from markdown (#5412) still carries the tags, properties
    // and links read from the markdown that overwrote the blob; a file has none.
    if ((existing.fileType ?? 'markdown') === 'markdown') {
      setNoteTags(db, note.noteId, { header: [], inline: [] })
      setNoteProperties(
        db,
        note.noteId,
        {},
        (name, value) => getPropertyType(db, name, value, inferPropertyType),
        'file'
      )
      const before = linkKeys(db, note.noteId)
      setNoteLinks(db, note.noteId, [])
      announceLinkChanges(note.noteId, before, new Map())
    }
    updateNoteCache(db, note.noteId, {
      path: note.path,
      title: note.title,
      fileType: note.fileType,
      mimeType: note.mimeType,
      fileSize: note.fileSize,
      modifiedAt: note.modifiedAt
    })
  } else {
    insertNoteCache(db, {
      id: note.noteId,
      path: note.path,
      title: note.title,
      fileType: note.fileType,
      mimeType: note.mimeType,
      fileSize: note.fileSize,
      contentHash: null,
      wordCount: null,
      characterCount: null,
      snippet: null,
      emoji: null,
      iconColor: null,
      date: null,
      createdAt: note.createdAt,
      modifiedAt: note.modifiedAt
    })
  }
  projectNoteNames(db, {
    noteId: note.noteId,
    title: note.title,
    aliases: { kind: 'read', aliases: [] },
    path: note.path,
    previousPath: existing ? existing.path : null
  })
}

// Links to a deleted note stay in their sources' text, so their rows stay too,
// re-resolved to the next holder of the name or left unresolved.
function deleteNote(db: IndexDb, noteId: string): void {
  const path = getNoteCacheById(db, noteId)?.path
  const keys: string[] = deleteNoteNames(db, noteId)
  if (path !== undefined) keys.push(...pathLinkKeys(path))
  deleteNoteCache(db, noteId)
  reresolveAndAnnounce(db, keys)
}

/**
 * A vault switch or close can land while a pass awaits the disk. The handle is
 * read once and re-checked against the live one before any write: ids read
 * out of one vault's index must never be written into another's.
 */
function isCurrentIndexDatabase(db: IndexDb): boolean {
  try {
    return getIndexDatabase() === db
  } catch {
    return false
  }
}

export function createNoteDerivedStateProjector(
  getVaultPath: () => string | null
): ProjectionProjector {
  return {
    name: 'note-derived-state',
    handles(event: ProjectionEvent): boolean {
      return (
        event.type === 'note.upserted' ||
        event.type === 'note.deleted' ||
        event.type === 'note.text-extracted' ||
        event.type === 'note.header-tags-resolved'
      )
    },

    async project(event: ProjectionEvent): Promise<void> {
      if (event.type === 'note.deleted') {
        deleteNote(getIndexDatabase(), event.noteId)
        return
      }

      if (event.type === 'note.text-extracted') {
        await refreshMarkdownNoteLinks(getVaultPath(), event.noteId)
        return
      }

      if (event.type === 'note.header-tags-resolved') {
        resolveHeaderTagFlags(getIndexDatabase(), event.noteId, event.headerTags)
        return
      }

      if (event.type !== 'note.upserted') {
        return
      }

      const note = event.note

      if (note.kind === 'markdown') {
        persistMarkdownNote(note, event.source)
        return
      }

      persistFileNote(note)
    },

    async rebuild(): Promise<void> {
      // A row whose file is gone is the watcher's to remove: it syncs the
      // delete (`replayMissedRemovals` at vault open), where dropping the row
      // here would not (#3013). Every other row comes from project().
    },

    async reconcile(): Promise<void> {
      // See rebuild().
    }
  }
}
