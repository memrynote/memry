/**
 * Note CRUD, listing, folders, tags/links, file import, and small utilities.
 * Pulled from notes.ts during the Phase 3.1 split
 * (.claude/plans/tech-debt-remediation.md).
 *
 * @module vault/notes-crud
 */

import { foldTag } from '@memry/shared/tag-fold'
import { getNoteMetadataById } from '@memry/storage-data'
import path from 'path'
import fs from 'fs/promises'
import type { Stats } from 'fs'
import type { NoteCache } from '@memry/db-schema/schema/notes-cache'
import { shell } from 'electron'
import { and, desc, eq } from 'drizzle-orm'
import {
  parseNote,
  serializeNote,
  serializeUpdatedNote,
  extractTags,
  writePropertiesToRoot,
  generateContentHash,
  type NoteFrontmatter
} from './frontmatter'
import { syncNoteToCache, deleteNoteFromCache } from './note-sync'
import {
  assertFolderDeleteKeepsCaseTwins,
  assertFolderRenameKeepsCaseTwins,
  deleteCaseTwin
} from './case-twin-file'
import { caseTwinOwnFile } from './case-twin-off-file'
import { assertOwnHeaderCoverUnchanged } from './case-twin-own-file'
import { isCaseTwinOffFile, sharesCaseTwinFile } from './case-twin-shared-file'
import {
  announceFolderMove,
  moveFolderHoldingWritebacks,
  moveIndexedNotesWithFolder,
  type FolderMovedNote
} from './folder-move-index'
import {
  compareHeaderTags,
  nextHeaderTags,
  nextNoteFrontmatter,
  writeNoteInOrder,
  type HeaderTagChange
} from './note-write'
import { classifyMarkdownStat, classifyMarkdownContent } from '@memry/shared/markdown-class'
import { hasPendingWriteback, takeWritebackTurn } from '../sync/crdt-writeback'
import { baselineAfterWrite, feedBodyEdit, writeFedBodyEdit } from '../sync/writeback-baseline'
import { feedExternalEditToCrdt } from '../sync/crdt-external-feed'
import {
  atomicWrite,
  deleteFile,
  ensureDirectory,
  listDirectories,
  generateNotePath,
  generateUniquePath
} from './file-ops'
import { moveDirectory } from './move-directory'
import { recordDropCopyFailure } from './activity-log'
import { copyImportedFile } from './import-copy'
import { markAddedChecklistLinesPlain } from '../import/_shared/checklist-tasks'
import {
  getNoteCacheById,
  getNoteCacheByPath,
  getNoteTags,
  ensureTagDefinitions,
  getNotePropertiesAsRecord,
  resolveLinkTarget,
  updateNoteCache
} from '@main/database/queries/notes'
import { scanTaskCheckboxStates } from '@memry/shared/task-block'
import { reconcileTaskCheckboxesLazily } from '../tasks/reconcile-markdown-tasks-lazy'
import { folderConfigs } from '@memry/db-schema/schema/folder-configs'
import { inboxItems } from '@memry/db-schema/schema/inbox'
import {
  deleteNotePosition,
  dropFolderPositions,
  carryFolderPositions,
  placeNewItemAtTop
} from '@main/database/queries/note-positions'
import { getDatabase, getIndexDatabase } from '../database'
import { NoteError, NoteErrorCode } from '../lib/errors'
import { openVaultFile, readVaultFile } from '../lib/paths'
import { vaultFolderPath, windowsTrimsFolderName } from '@memry/storage-vault'
import { generateNoteId } from '../lib/id'
import {
  NotesChannels,
  type HeaderTagEdit,
  type NoteAliasEdit,
  type NoteSizeClass,
  type NoteLargeFileInfo
} from '@memry/contracts/notes-api'
import type { FolderInfo } from '@memry/contracts/templates-api'
import type { PlainChecklistsOption } from '@memry/contracts/plain-checklists'
import { readFolderConfig } from './folders'
import { createLogger } from '../lib/logger'
import { trackMainLog } from '../telemetry/diagnostics'
import { markExpectedWarning } from '../telemetry/expected-conditions'
import { getFileType, getExtension, isBinaryNoteRow } from '@memry/shared/file-types'
import { getStatus, getConfig } from './status'
import { followJournalFolderMove } from './journal-folder-follow'
import { createTreeFolderFilter } from './folder-visibility'
import { isAttachmentStoreRow, isInAttachmentStore } from '@memry/shared/attachment-store'
import {
  assertFolderTreeWritable,
  assertFolderWritable,
  assertNoteWritable,
  assertParentFolderWritable
} from '../vault-locks/registry'
import {
  emitNoteEvent,
  getDefaultNoteDir,
  getVaultRoot,
  toAbsolutePath,
  toRelativePath
} from './notes-io'
import { maybeCreateSignificantSnapshot } from './notes-versions'
import { noteToListItem } from './notes-queries'
import { createRemindersService, type RemindersServiceHooks } from '@memry/app-core/reminders'
import { syncNoteDateReminders, clearNoteDateReminders } from '../notes/note-date-reminders'
import {
  enqueueLocalSyncCreate,
  enqueueLocalSyncDelete,
  enqueueLocalSyncUpdate
} from '../sync/local-mutations'

const logger = createLogger('VaultNotesCrud')

// Forwards app-core reminder writes to the sync queue. app-core cannot import
// desktop sync code directly (architecture boundary), so this is injected.
const reminderSyncHooks: RemindersServiceHooks = {
  onMutate: (op, id, snapshot) => {
    if (op === 'create') enqueueLocalSyncCreate('reminder', id)
    else if (op === 'update') enqueueLocalSyncUpdate('reminder', id)
    else enqueueLocalSyncDelete('reminder', id, snapshot)
  }
}

// ============================================================================
// Types
// ============================================================================

export interface Note {
  id: string
  path: string
  title: string
  content: string
  frontmatter: NoteFrontmatter
  created: Date
  modified: Date
  tags: string[]
  headerTags: string[]
  aliases: string[]
  wordCount: number
  properties: Record<string, unknown>
  emoji?: string | null
  iconColor?: string | null
  /** See the same fields on the contracts `Note`, which this shape feeds. */
  sizeClass?: NoteSizeClass
  largeFile?: NoteLargeFileInfo | null
  contentOmitted?: boolean
}

export interface NoteListItem {
  id: string
  path: string
  title: string
  created: Date
  modified: Date
  tags: string[]
  /**
   * Null until the file's body has been read. Vault ingest lists a new file
   * from `stat` alone, so a freshly added row is not measured yet.
   */
  wordCount: number | null
  snippet?: string | null
  emoji?: string | null
  iconColor?: string | null
  localOnly?: boolean
  properties?: Record<string, unknown>
  fileType?: 'markdown' | 'pdf' | 'image' | 'audio' | 'video'
  mimeType?: string | null
  fileSize?: number | null
  /** Set on journal entries, which only `includeJournals` lists return. */
  journalDate?: string | null
}

export interface FileMetadata {
  id: string
  path: string
  absolutePath: string
  title: string
  fileType: 'pdf' | 'image' | 'audio' | 'video'
  mimeType: string | null
  fileSize: number | null
  created: Date
  modified: Date
  transcription?: string | null
  transcriptionStatus?: 'pending' | 'processing' | 'complete' | 'failed' | null
}

export interface NoteCreateInput extends PlainChecklistsOption {
  /** Preset note id (importers that save attachments under the id before the
   *  note exists, to avoid a create-then-update round trip). Defaults to a new id. */
  id?: string
  title: string
  content?: string
  folder?: string
  tags?: string[]
  template?: string
  properties?: Record<string, unknown>
  /** Explicit icon wins over the template's; omit to inherit the template's. */
  emoji?: string | null
  iconColor?: string | null
  /** ISO timestamps to preserve on import; default to now when omitted. */
  created?: string
  modified?: string
}

export interface NoteUpdateInput {
  id: string
  title?: string
  content?: string
  headerTags?: HeaderTagEdit
  /** Full replacement list from the shipped agent API (`NoteUpdateSchema.tags`). */
  tags?: string[]
  frontmatter?: Record<string, unknown>
  properties?: Record<string, unknown>
  propertyPatch?: Record<string, unknown>
  ignoreInlineTags?: boolean
  emoji?: string | null
  iconColor?: string | null
  aliases?: Pick<NoteAliasEdit, 'add' | 'remove'>
}

export interface NoteUpdateOutcome {
  note: Note
  headerTagChange: HeaderTagChange
}

/**
 * Which per-note fields `listNotes` should build. Omit for the full shape —
 * `'tree'` drops what the sidebar never reads (`snippet`, `mimeType`,
 * `fileSize`) so a whole-vault sidebar fetch stops shipping them.
 */
export type NoteListFields = 'full' | 'tree'

export interface NoteListOptions {
  folder?: string
  tags?: string[]
  sortBy?: 'modified' | 'created' | 'title' | 'position'
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  includeProperties?: boolean
  fields?: NoteListFields
  /** Also list journal entries (the sidebar, when the journal folder is shown). */
  includeJournals?: boolean
}

export interface NoteListResponse {
  notes: NoteListItem[]
  total: number
  hasMore: boolean
}

export type {
  NoteLink,
  BacklinkContext,
  Backlink,
  NoteLinksResponse
} from '@memry/contracts/notes-api'

export interface ImportFilesInput {
  sourcePaths: string[]
  targetFolder?: string
  options?: PlainChecklistsOption
}

export interface ImportedFileInfo {
  destPath: string
  filename: string
  fileType: string
}

export interface ImportFilesResult {
  success: boolean
  imported: number
  failed: number
  errors: string[]
  importedFiles: ImportedFileInfo[]
}

// ============================================================================
// Create
// ============================================================================

export async function createNote(input: NoteCreateInput): Promise<Note> {
  assertFolderWritable(input.folder)
  // `input.folder` is vault-relative, so a note created inside a folder lands
  // in that folder. Only an unplaced note falls back to `defaultNoteFolder`.
  const notesDir = input.folder ? getVaultRoot() : getDefaultNoteDir()
  const db = getIndexDatabase()
  const dataDb = getDatabase()

  let templateContent = ''
  let templateTags: string[] = []
  let templateProperties: Record<string, unknown> = {}
  let templateIcon: string | null = null

  // Loaded lazily, like the folder and template modules below.
  let templateId = input.template
  if (!templateId && input.tags?.length) {
    const { loadResolvedTags } = await import('../tags/schema/read')
    const resolved = loadResolvedTags(dataDb)
    templateId = input.tags
      .map((tag) => resolved.get(foldTag(tag))?.template?.id)
      .find((id) => id !== undefined)
  }
  if (!templateId && input.folder) {
    const { getFolderTemplate } = await import('./folders')
    templateId = (await getFolderTemplate(input.folder)) ?? undefined
  }

  if (templateId) {
    const { getTemplate, applyTemplate } = await import('./templates')
    const template = await getTemplate(templateId)
    if (template) {
      const applied = applyTemplate(template, input.title)
      templateContent = applied.content
      templateTags = applied.tags
      templateProperties = applied.properties
      templateIcon = applied.icon
    }
  }

  let filePath = generateNotePath(notesDir, input.title, input.folder)
  filePath = await generateUniquePath(filePath)

  const mergedTags = [...new Set([...templateTags, ...(input.tags ?? [])])]

  const noteId = input.id ?? generateNoteId()
  const now = new Date().toISOString()
  const created = input.created ?? now
  const modified = input.modified ?? now

  // User keys only — no Memry keys in the file; empty frontmatter → no YAML block
  const frontmatter: NoteFrontmatter = {}
  if (mergedTags.length > 0) frontmatter.tags = mergedTags

  const properties = { ...templateProperties, ...input.properties }
  if (Object.keys(properties).length > 0) {
    Object.assign(frontmatter, writePropertiesToRoot(frontmatter, properties))
  }

  const body = input.content?.trim() ? input.content : templateContent
  const content = input.plainChecklists ? markAddedChecklistLinesPlain(body) : body
  // Icon is Memry sidecar state (index DB), never frontmatter — same as updateNote.
  const emoji = input.emoji === undefined ? templateIcon : input.emoji
  const iconColor = emoji === null ? null : (input.iconColor ?? null)
  const fileContent = serializeNote(frontmatter, content)

  await atomicWrite(filePath, fileContent)

  const relativePath = toRelativePath(filePath)

  const syncResult = syncNoteToCache(
    db,
    {
      id: noteId,
      path: relativePath,
      fileContent,
      frontmatter,
      parsedContent: content,
      title: input.title,
      createdAt: created,
      modifiedAt: modified,
      emoji,
      iconColor
    },
    { isNew: true }
  )

  ensureTagDefinitions(dataDb, mergedTags)

  // Sidebar order. Derived from the path the note actually landed at, not from
  // `input.folder`, because an unplaced note lands under `defaultNoteFolder`.
  placeNewItemAtTop(dataDb, relativePath, path.posix.dirname(relativePath).replace(/^\.$/, ''))

  const note: Note = {
    id: noteId,
    path: relativePath,
    title: input.title,
    content,
    frontmatter,
    created: new Date(created),
    modified: new Date(modified),
    tags: mergedTags,
    headerTags: extractTags(frontmatter),
    aliases: frontmatter.aliases ?? [],
    wordCount: syncResult.wordCount,
    properties,
    emoji,
    iconColor
  }

  emitNoteEvent(NotesChannels.events.CREATED, {
    note: noteToListItem(note),
    source: 'internal'
  })

  try {
    await syncNoteDateReminders(note.id, content, createRemindersService(dataDb, reminderSyncHooks))
  } catch (err) {
    logger.warn('Failed to sync note_date reminders on create', { noteId: note.id, err })
  }

  if (mergedTags.length > 0) {
    emitNoteEvent('notes:tags-changed', undefined)
  }

  return note
}

// ============================================================================
// Read
// ============================================================================

/**
 * What a large-file-class note reports: identity plus cached metadata, and no
 * body. The editor never mounts for these, so there is nothing to hand it — and
 * for the over-ceiling case the bytes were never read in the first place.
 */
function largeFileNote(
  db: ReturnType<typeof getIndexDatabase>,
  id: string,
  cached: NonNullable<ReturnType<typeof getNoteCacheById>>
): Note {
  return {
    id,
    path: cached.path,
    title: cached.title,
    content: '',
    frontmatter: {},
    created: new Date(cached.createdAt),
    modified: new Date(cached.modifiedAt),
    tags: getNoteTags(db, id),
    headerTags: [],
    aliases: [],
    wordCount: cached.wordCount ?? 0,
    properties: getNotePropertiesAsRecord(db, id),
    emoji: cached.emoji ?? null,
    iconColor: cached.iconColor ?? null
  }
}

export async function getNoteById(id: string): Promise<Note | null> {
  const db = getIndexDatabase()

  const cached = getNoteCacheById(db, id)
  if (!cached) {
    return null
  }

  const file = await openVaultFile(getVaultRoot(), cached.path)
  let fileContent: string | null = null
  let stats: Stats | null = null
  try {
    // Classify before reading. A file over the byte ceiling must never become a
    // JS string: V8 caps one at ~512 MB, and well below that a 250 MB read is a
    // main-process allocation and GC pause on its own. `stat` settles those
    // without touching the bytes.
    stats = file === null ? null : await file.stat().catch(() => null)
    const bySize = stats ? classifyMarkdownStat(stats.size) : null
    if (bySize) {
      logger.info('Note is large-file class by size; body not read', {
        id,
        path: cached.path,
        fileBytes: bySize.fileBytes
      })
      return {
        ...largeFileNote(db, id, cached),
        sizeClass: bySize.sizeClass,
        largeFile: {
          reason: bySize.reason,
          fileBytes: bySize.fileBytes,
          largestBlockBytes: bySize.largestBlockBytes
        },
        contentOmitted: true
      }
    }

    fileContent = file === null ? null : await file.readFile('utf-8')
  } finally {
    await file?.close()
  }

  // `null` = file truly missing (ENOENT). An empty string is a VALID empty
  // note — since the frontmatter diet (#697) a note with no tags/properties and
  // no body serializes to a 0-byte file, so `!fileContent` would wrongly treat
  // every empty note as missing and blank the editor.
  if (fileContent === null) {
    logger.warn('getNoteById: file missing on disk, returning null (watcher handles cleanup)', {
      id,
      path: cached.path
    })
    // Index/file divergence ("my note is empty") must be countable on dashboards.
    trackMainLog('warn', {
      scope: 'Notes',
      action: 'note_file_missing',
      errorCode: 'NOTE_FILE_MISSING'
    })
    return null
  }

  // Under the byte ceiling the file is cheap to read, so the block bound is
  // measured exactly. This is the case a byte ceiling alone gets wrong: a
  // sub-ceiling log dump is one enormous block and parses quadratically.
  const byContent = classifyMarkdownContent(fileContent)
  if (byContent.sizeClass === 'large-file') {
    logger.info('Note is large-file class by block size; not opening as a note', {
      id,
      path: cached.path,
      fileBytes: byContent.fileBytes,
      largestBlockBytes: byContent.largestBlockBytes
    })
    return {
      ...largeFileNote(db, id, cached),
      sizeClass: byContent.sizeClass,
      largeFile: {
        reason: byContent.reason,
        fileBytes: byContent.fileBytes,
        largestBlockBytes: byContent.largestBlockBytes
      },
      contentOmitted: true
    }
  }

  const parsed = parseNote(fileContent, cached.path)

  // Markdown wins for task checkbox state. The watcher covers edits made while
  // the app is running; this covers the rest — a note edited (or imported)
  // while Memry was closed, which the initial scan deliberately skips.
  //
  // Skipped while a writeback is queued or mid-write: the file is then a stale
  // copy of the live doc, and reconciling from it would revert a task the user
  // just ticked in the app.
  //
  // Skipped too when the bytes match the cache's hash: the app wrote or indexed
  // them itself, so nothing was edited outside it. Such a file's checkbox trails
  // a task completed away from this note (Tasks view, a synced peer, the CLI),
  // and reconciling from it reopened the done task on every open.
  //
  // Otherwise only the lines edited since the acknowledged state follow the
  // file, and these bytes become that state, so the next open does not apply
  // the same edit over a later change made in the app.
  //
  // Fire and forget — the note must render immediately, and the task events
  // that follow refresh the affected rows.
  if (!hasPendingWriteback(id) && generateContentHash(fileContent) !== cached.contentHash) {
    reconcileTaskCheckboxesLazily(id, {
      markdown: parsed.content,
      acknowledged: cached.taskChecks,
      fileModifiedAt: stats?.mtime ?? new Date(0)
    })
    updateNoteCache(db, id, {
      taskChecks: Object.fromEntries(scanTaskCheckboxStates(parsed.content)),
      indexedAt: cached.indexedAt
    })
  }

  return {
    id,
    path: cached.path,
    title: cached.title,
    content: parsed.content,
    frontmatter: parsed.frontmatter,
    created: new Date(cached.createdAt),
    modified: new Date(cached.modifiedAt),
    tags: getNoteTags(db, id),
    headerTags: extractTags(parsed.frontmatter),
    aliases: parsed.frontmatter.aliases ?? [],
    wordCount: cached.wordCount ?? 0,
    properties: getNotePropertiesAsRecord(db, id),
    emoji: cached.emoji ?? null,
    iconColor: cached.iconColor ?? null
  }
}

export async function getFileById(id: string): Promise<FileMetadata | null> {
  const db = getIndexDatabase()

  const cached = getNoteCacheById(db, id)
  if (!cached) {
    return null
  }

  const fileType = cached.fileType ?? 'markdown'
  if (fileType === 'markdown') {
    return null
  }

  const absolutePath = toAbsolutePath(cached.path)
  try {
    await fs.access(absolutePath)
  } catch {
    // A synced file whose bytes have not downloaded yet (auto-download off,
    // #5616) is not stale: the file page fetches it. Its attachment id lives
    // on the canonical row; the index row never carries one.
    if (!getNoteMetadataById(getDatabase(), id)?.attachmentId) {
      deleteNoteFromCache(db, id)
      return null
    }
  }

  const filedVoice =
    fileType === 'audio'
      ? getDatabase()
          .select({
            transcription: inboxItems.transcription,
            transcriptionStatus: inboxItems.transcriptionStatus
          })
          .from(inboxItems)
          .where(and(eq(inboxItems.type, 'voice'), eq(inboxItems.filedTo, cached.path)))
          .orderBy(desc(inboxItems.filedAt))
          .get()
      : null

  return {
    id: cached.id,
    path: cached.path,
    absolutePath,
    title: cached.title,
    fileType: fileType,
    mimeType: cached.mimeType ?? null,
    fileSize: cached.fileSize ?? null,
    created: new Date(cached.createdAt),
    modified: new Date(cached.modifiedAt),
    transcription: filedVoice?.transcription ?? null,
    transcriptionStatus:
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- value from an untyped boundary (database, parser or runtime); the asserted shape is what its producer writes
      (filedVoice?.transcriptionStatus as FileMetadata['transcriptionStatus'] | undefined) ?? null
  }
}

export async function getNoteByPath(notePath: string): Promise<Note | null> {
  const db = getIndexDatabase()

  const cached = getNoteCacheByPath(db, notePath)
  if (cached) {
    return getNoteById(cached.id)
  }

  // Below, a path with no row is read and indexed as markdown, so only a file
  // the indexer would index as markdown gets there. The attachment store holds
  // no note, and the watcher gives a binary file its binary row and its sync;
  // read here, a pasted image became a markdown note (#5607).
  if (getFileType(getExtension(notePath)) !== 'markdown' || isInAttachmentStore(notePath)) {
    return null
  }

  const file = await openVaultFile(getVaultRoot(), notePath)
  // `null` = truly missing (ENOENT); an empty string is a valid empty note.
  if (file === null) return null
  let fileContent: string
  let stats: Stats
  try {
    fileContent = await file.readFile('utf-8')
    stats = await file.stat()
  } finally {
    await file.close()
  }
  const parsed = parseNote(fileContent, notePath, stats)

  const syncResult = syncNoteToCache(
    db,
    {
      id: parsed.id,
      path: notePath,
      fileContent,
      frontmatter: parsed.frontmatter,
      parsedContent: parsed.content,
      title: parsed.title,
      createdAt: parsed.created,
      modifiedAt: parsed.modified
    },
    { isNew: true }
  )

  return {
    id: parsed.id,
    path: notePath,
    title: parsed.title,
    content: parsed.content,
    frontmatter: parsed.frontmatter,
    created: new Date(parsed.created),
    modified: new Date(parsed.modified),
    tags: syncResult.tags,
    headerTags: syncResult.headerTags,
    aliases: parsed.frontmatter.aliases ?? [],
    wordCount: syncResult.wordCount,
    properties: syncResult.properties,
    emoji: syncResult.emoji,
    iconColor: syncResult.iconColor ?? null
  }
}

// ============================================================================
// Update
// ============================================================================

/**
 * The file is written in the note's write-back turn, so a pass never writes
 * back the frontmatter it read before it (#5472, #5479), and a folder rename
 * that holds the turn moves the file before the write reads its path (#5690).
 * A body update feeds the doc first (`feedBodyEdit`) outside the turn, since
 * the feed can wait on the store (#5475). The re-arm after a pass restores
 * the body but not the frontmatter written beside it, and a remote patch can
 * land between the turns, so the frontmatter edit is written again in a later
 * turn (#5479). A rewrite with identical bytes writes nothing.
 */
export function updateNote(input: NoteUpdateInput): Promise<NoteUpdateOutcome> {
  return writeNoteInOrder(input.id, async () => {
    const content = input.content
    if (content === undefined) return takeWritebackTurn(input.id, () => writeNote(input))
    const { path: notePath } = editableNoteRow(input.id)
    if (isCaseTwinOffFile(getVaultRoot(), notePath, input.id)) throw offFileBodyEdit(input.id)
    const fed = await feedBodyEdit(input.id, notePath, () =>
      feedExternalEditToCrdt(input.id, content)
    )
    const outcome = await takeWritebackTurn(input.id, () => writeNote(input, fed))
    const { frontmatter, properties, propertyPatch, aliases } = input
    const tagChange = outcome.headerTagChange
    if (!tagChange && !frontmatter && !properties && !propertyPatch && !aliases) return outcome
    await takeWritebackTurn(input.id, () =>
      writeNote({
        id: input.id,
        headerTags: tagChange ? { add: tagChange.added, remove: tagChange.removed } : undefined,
        frontmatter,
        properties,
        propertyPatch,
        aliases
      })
    )
    return outcome
  })
}

/**
 * A body edit of a case twin whose shared file holds the other twin's bytes
 * (#5742) has no file to land on: it is refused before the doc takes it.
 */
function offFileBodyEdit(id: string): NoteError {
  return new NoteError(
    'This note shares its file with a note whose name differs only in case. Rename one of them, then edit the body again; nothing was changed',
    NoteErrorCode.WRITE_FAILED,
    id
  )
}

function editableNoteRow(id: string): NoteCache {
  // #2073: a PDF/image/audio/video row is binary content. Everything below
  // reads the file as UTF-8, parses it as markdown and writes a serialized
  // string back — on a PDF that replaces every non-ASCII byte with U+FFFD and
  // prepends a YAML block, destroying the file. There is no durable home for a
  // binary file's tags (`note_tags` is a rebuildable cache that `rebuildIndex`
  // drops, and only markdown can restore itself from frontmatter), so the
  // honest answer is to refuse rather than to accept and lose the bytes.
  const row = getNoteCacheById(getIndexDatabase(), id)
  if (!row) throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  if (isBinaryNoteRow(row)) {
    throw new NoteError(
      `Cannot edit note metadata on a binary file: ${row.path}`,
      NoteErrorCode.NOT_MARKDOWN,
      id
    )
  }
  return row
}

/** `fed`: what `feedBodyEdit` resolved for `input.content`. */
async function writeNote(input: NoteUpdateInput, fed?: boolean): Promise<NoteUpdateOutcome> {
  const db = getIndexDatabase()
  const dataDb = getDatabase()
  editableNoteRow(input.id)

  const read = await getNoteById(input.id)
  if (!read) {
    throw new NoteError(`Note not found: ${input.id}`, NoteErrorCode.NOT_FOUND, input.id)
  }
  assertNoteWritable(input.id, read.path)
  // A case twin whose shared file holds the other twin's bytes is edited on
  // its own header and body, and the shared file stays as it is (#5742).
  const own = await caseTwinOwnFile(getVaultRoot(), read.path, input.id)
  if (own && input.content !== undefined) throw offFileBodyEdit(input.id)
  const existing: Note = own
    ? {
        ...read,
        content: own.markdown,
        frontmatter: own.frontmatter,
        headerTags: extractTags(own.frontmatter),
        aliases: own.frontmatter.aliases ?? []
      }
    : read

  const newTitle = input.title ?? existing.title
  const newContent = input.content ?? existing.content
  const headerTags = nextHeaderTags(dataDb, existing, input)
  const headerTagChange = compareHeaderTags(existing.headerTags, headerTags)
  const newEmoji = input.emoji === undefined ? existing.emoji : input.emoji
  const newIconColor =
    input.iconColor !== undefined
      ? input.iconColor
      : input.emoji === null
        ? null
        : (existing.iconColor ?? null)

  const absolutePath = toAbsolutePath(existing.path)
  const currentRaw = await readVaultFile(getVaultRoot(), existing.path)
  if (currentRaw !== null && input.content !== undefined && input.content !== existing.content) {
    const snap = maybeCreateSignificantSnapshot(
      input.id,
      currentRaw,
      existing.content,
      newContent,
      existing.title
    )
    logger.info('updateNote: body changed', { noteId: input.id, snapshotId: snap?.id ?? null })
  }

  const {
    frontmatter: newFrontmatter,
    properties: newProperties,
    edited: frontmatterEdited
  } = nextNoteFrontmatter(existing, input, headerTags, headerTagChange)
  if (own) assertOwnHeaderCoverUnchanged(input.id, own.frontmatter, newFrontmatter)

  let fileContent: string
  if (own) {
    fileContent = serializeUpdatedNote(parseNote(own.content), newFrontmatter, own.markdown, {
      frontmatterEdited
    })
  } else if (currentRaw === null) {
    fileContent = serializeNote(newFrontmatter, newContent)
  } else {
    const parsedCurrent = parseNote(currentRaw, existing.path)
    const nextBody = input.content === undefined ? parsedCurrent.content : newContent
    fileContent = serializeUpdatedNote(parsedCurrent, newFrontmatter, nextBody, {
      frontmatterEdited
    })
  }

  const wrote = !own && (currentRaw === null || fileContent !== currentRaw)
  const write = async (): Promise<void> => {
    if (wrote) await atomicWrite(absolutePath, fileContent)
  }
  const cached = getNoteCacheById(db, input.id)
  // A new body went to the doc before the file (`feedBodyEdit`): the watcher
  // ignores Memry's own write, so the next write-back would otherwise put the
  // doc's older body back over it (#2646). No `writing`: the doc keeps its own
  // alternatives. A metadata edit keeps the body the doc holds.
  // An own file that is not on disk keeps the baseline of the note's own bytes.
  const contentHash = own
    ? (cached?.contentHash ?? undefined)
    : fed !== undefined
      ? await writeFedBodyEdit(db, input.id, fileContent, fed, { write })
      : (await write(), baselineAfterWrite(db, input.id, currentRaw, fileContent))

  // Identical bytes = no watcher echo, no sync item, no mtime bump. Sidecar
  // state (title/emoji/iconColor) still updates the DBs without touching the file.
  const sidecarChanged =
    newTitle !== existing.title ||
    newEmoji !== existing.emoji ||
    newIconColor !== (existing.iconColor ?? null)
  const changed = (own ? frontmatterEdited : wrote) || sidecarChanged
  const newModified = changed
    ? new Date().toISOString()
    : (cached?.modifiedAt ?? existing.modified.toISOString())

  // The in-place edit can write a value differently from the record it was
  // given (a timestamp string for a date key is written as the date), so the
  // index reads what the file holds.
  const writtenFrontmatter = parseNote(fileContent, existing.path).frontmatter
  const syncResult = changed
    ? syncNoteToCache(
        db,
        {
          id: input.id,
          path: existing.path,
          fileContent,
          contentHash,
          frontmatter: writtenFrontmatter,
          parsedContent: newContent,
          title: newTitle,
          createdAt: cached?.createdAt ?? existing.created.toISOString(),
          modifiedAt: newModified,
          localOnly: cached?.localOnly ?? false,
          emoji: newEmoji,
          iconColor: newIconColor
        },
        { isNew: false }
      )
    : null

  const tags = syncResult?.tags ?? existing.tags
  const tagsChanged =
    headerTagChange !== null ||
    tags.length !== existing.tags.length ||
    tags.some((t) => !existing.tags.includes(t))
  if (tagsChanged) {
    ensureTagDefinitions(dataDb, tags)
  }

  const note: Note = {
    id: input.id,
    path: existing.path,
    title: newTitle,
    content: newContent,
    frontmatter: writtenFrontmatter,
    created: existing.created,
    modified: new Date(newModified),
    tags,
    headerTags,
    aliases: newFrontmatter.aliases ?? [],
    wordCount: syncResult?.wordCount ?? cached?.wordCount ?? existing.wordCount,
    properties: newProperties,
    emoji: newEmoji,
    iconColor: newIconColor
  }

  if (changed) {
    emitNoteEvent(NotesChannels.events.UPDATED, {
      id: input.id,
      changes: {
        title: newTitle,
        content: newContent,
        tags,
        headerTags,
        properties: newProperties,
        emoji: newEmoji,
        iconColor: newIconColor
      },
      source: 'internal'
    })
  }

  if (wrote) {
    try {
      await syncNoteDateReminders(
        input.id,
        newContent,
        createRemindersService(dataDb, reminderSyncHooks)
      )
    } catch (err) {
      logger.warn('Failed to sync note_date reminders on update', { noteId: input.id, err })
    }
  }

  if (tagsChanged) {
    emitNoteEvent('notes:tags-changed', undefined)
  }

  return { note, headerTagChange }
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Queues the note's sync delete (`syncNoteDelete`). `inStep` is the delete's
 * own step: it queues the tombstone with `enqueueTombstone`, and a throw there
 * queues none.
 */
export type SyncNoteDelete = (inStep?: (enqueueTombstone: () => void) => void) => Promise<void>

export async function deleteNote(id: string, syncDelete: SyncNoteDelete): Promise<void> {
  const db = getIndexDatabase()

  const cached = getNoteCacheById(db, id)
  if (!cached) {
    throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  }
  assertNoteWritable(id, cached.path)

  const vaultPath = getVaultRoot()
  const dropRows = (): void => {
    deleteNoteFromCache(db, id)
    deleteNotePosition(getDatabase(), cached.path)
  }
  if (sharesCaseTwinFile(vaultPath, cached.path)) {
    // A case twin's file is the other twin's too (#5495): only this row goes,
    // and the file becomes the survivor's own in the step that drops it and
    // queues the tombstone. Nothing before the step changes anything.
    await deleteCaseTwin(vaultPath, cached.path, id, syncDelete, dropRows)
  } else {
    // A twin that arrived while the delete awaited has its body in this file.
    await syncDelete((enqueueTombstone) => {
      if (sharesCaseTwinFile(vaultPath, cached.path)) {
        throw new NoteError(
          'Another note now shares this file; try the delete again',
          NoteErrorCode.DELETE_FAILED,
          id
        )
      }
      enqueueTombstone()
    })
    const twinArrived = (): boolean => sharesCaseTwinFile(vaultPath, cached.path)
    // A stray row's file is the attachment store's, not this row's (#5607).
    if (!isAttachmentStoreRow(cached)) {
      await deleteFile(toAbsolutePath(cached.path), () => !twinArrived())
    }
    if (twinArrived()) {
      logger.warn('A case twin arrived on a deleted note’s file; the file stays the twin’s', { id })
    }
    dropRows()
  }

  emitNoteEvent(NotesChannels.events.DELETED, {
    id,
    path: cached.path,
    source: 'internal'
  })

  try {
    await clearNoteDateReminders(id, createRemindersService(getDatabase(), reminderSyncHooks))
  } catch (err) {
    logger.warn('Failed to clear note_date reminders on delete', { noteId: id, err })
  }
}

// ============================================================================
// Folders
// ============================================================================

export async function getFolders(): Promise<FolderInfo[]> {
  const notesDir = getVaultRoot()
  const paths = (await listDirectories(notesDir, notesDir)).filter(
    createTreeFolderFilter(getConfig())
  )
  const db = getDatabase()

  return Promise.all(
    paths.map(async (folderPath) => {
      if (db) {
        const dbRow = db
          .select({ icon: folderConfigs.icon, iconColor: folderConfigs.iconColor })
          .from(folderConfigs)
          .where(eq(folderConfigs.path, folderPath))
          .get()
        if (dbRow) {
          return {
            path: folderPath,
            icon: dbRow.icon ?? null,
            iconColor: dbRow.iconColor ?? null
          }
        }
      }

      const config = await readFolderConfig(folderPath)
      return {
        path: folderPath,
        icon: config?.icon ?? null,
        iconColor: config?.iconColor ?? null
      }
    })
  )
}

export async function createFolder(folderPath: string): Promise<void> {
  assertParentFolderWritable(folderPath)
  const notesDir = getVaultRoot()
  const absolutePath = path.join(notesDir, folderPath)
  await ensureDirectory(absolutePath)

  placeNewItemAtTop(getDatabase(), folderPath, path.posix.dirname(folderPath).replace(/^\.$/, ''))
}

/** No write-back of a note under the folder runs beside the move (#5643, #5671). */
export async function renameFolder(oldPath: string, newPath: string): Promise<FolderMovedNote[]> {
  const moved = await moveFolderHoldingWritebacks(oldPath, () => moveFolder(oldPath, newPath))
  await announceFolderMove(moved)
  return moved
}

async function moveFolder(oldPath: string, newPath: string): Promise<FolderMovedNote[]> {
  assertFolderTreeWritable(oldPath)
  assertParentFolderWritable(newPath)
  assertFolderRenameKeepsCaseTwins(oldPath)
  const notesDir = getVaultRoot()
  const oldAbsPath = path.join(notesDir, oldPath)

  try {
    await moveDirectory(notesDir, oldPath, newPath)
  } catch (error) {
    // The folder was already moved or deleted on disk (another window, sync, a
    // file manager) before the sidebar caught up. The rename still fails for the
    // user, but it is a stale view, not a defect (#2531). ENOENT with the source
    // still present means the destination's parent is missing: keep that an error.
    if (
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caught fs error; only .code is read and a non-errno value yields undefined
      (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' &&
      !(await fs.access(oldAbsPath).then(
        () => true,
        () => false
      ))
    ) {
      throw markExpectedWarning(error)
    }
    throw error
  }

  followJournalFolderMove(oldPath, newPath)
  carryFolderPositions(getDatabase(), oldPath, newPath)
  return moveIndexedNotesWithFolder(oldPath, newPath)
}

/**
 * The folder a delete of `requestedPath` removes, as rows name it. Throws the
 * refusal the delete would meet, with nothing changed: the guards and the
 * delete must see one path, or `./Supernotes` passes the case-twin guard and
 * the delete removes `SuperNotes` (#5642).
 */
export function checkFolderDelete(requestedPath: string): string {
  const folderPath = vaultFolderPath(requestedPath)
  if (folderPath === null) {
    throw new NoteError('Not a vault folder that can be deleted', NoteErrorCode.INVALID_PATH)
  }
  // Windows reads `Work.` as `Work`, so the rm would remove that folder.
  if (windowsTrimsFolderName(folderPath)) throw new Error('errors:folder.deleteWindowsName')
  assertFolderTreeWritable(folderPath)
  assertFolderDeleteKeepsCaseTwins(folderPath)
  return folderPath
}

export async function deleteFolder(requestedPath: string): Promise<void> {
  const { rm } = await import('fs/promises')
  // Right before the delete, so a row filed in another spelling meanwhile is seen.
  const folderPath = checkFolderDelete(requestedPath)
  await rm(path.join(getVaultRoot(), folderPath), { recursive: true, force: true })

  dropFolderPositions(getDatabase(), folderPath)
}

// ============================================================================
// Utilities
// ============================================================================

export function noteExists(titleOrPath: string): boolean {
  const db = getIndexDatabase()
  if (titleOrPath.endsWith('.md')) return getNoteCacheByPath(db, titleOrPath) !== undefined
  return resolveLinkTarget(db, titleOrPath) !== undefined
}

export async function openExternal(id: string): Promise<void> {
  const db = getIndexDatabase()
  const cached = getNoteCacheById(db, id)

  if (!cached) {
    throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  }

  const absolutePath = toAbsolutePath(cached.path)
  await shell.openPath(absolutePath)
}

export function revealInFinder(id: string): void {
  const db = getIndexDatabase()
  const cached = getNoteCacheById(db, id)

  if (!cached) {
    throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  }

  const absolutePath = toAbsolutePath(cached.path)
  shell.showItemInFolder(absolutePath)
}

// ============================================================================
// File Import
// ============================================================================

export async function importFiles(input: ImportFilesInput): Promise<ImportFilesResult> {
  const { sourcePaths, targetFolder = '' } = input
  const status = getStatus()

  if (!status.isOpen || !status.path) {
    throw new Error('No vault is open')
  }

  // `targetFolder` is vault-relative, the same contract `createNote` and the
  // folder APIs have used since #1204. Joining a literal `notes/` here
  // re-prefixed a path that already carried its own folders, so the import
  // landed in a folder that did not exist, and the misplaced file's own
  // vault-relative path fed the next drop — one extra `notes/` per drop.
  const targetDir = targetFolder ? path.join(status.path, targetFolder) : getDefaultNoteDir()
  assertFolderWritable(path.relative(status.path, targetDir))

  await ensureDirectory(targetDir)

  const errors: string[] = []
  const importedFiles: ImportedFileInfo[] = []
  let imported = 0
  let failed = 0

  for (const sourcePath of sourcePaths) {
    try {
      await fs.access(sourcePath)

      const filename = path.basename(sourcePath)

      let destFilename = filename
      let destPath = path.join(targetDir, destFilename)
      let counter = 1

      while (true) {
        try {
          await fs.access(destPath)
          const ext = path.extname(filename)
          const base = path.basename(filename, ext)
          destFilename = `${base} (${counter})${ext}`
          destPath = path.join(targetDir, destFilename)
          counter++
        } catch {
          break
        }
      }

      await copyImportedFile(sourcePath, destPath, input.options?.plainChecklists === true)
      imported++

      const fileType = getFileType(getExtension(destPath)) ?? 'markdown'
      importedFiles.push({ destPath, filename, fileType })
    } catch (error) {
      failed++
      const message = error instanceof Error ? error.message : 'Unknown error'
      errors.push(`Failed to import ${path.basename(sourcePath)}: ${message}`)
      logger.warn('Failed to import file', { sourcePath, error })
      recordDropCopyFailure(path.basename(sourcePath), message)
    }
  }

  if (failed > 0) {
    trackMainLog('warn', {
      scope: 'Notes',
      action: 'import_files_failed',
      metrics: { itemCount: failed }
    })
  }

  return {
    success: failed === 0,
    imported,
    failed,
    errors,
    importedFiles
  }
}

/**
 * The indexed id of a file `importFiles` just copied, or null until the watcher
 * has indexed it. `importedFiles[].destPath` is absolute while the index keys
 * vault-relative paths, so the path must be relativized before the lookup.
 * Cache-only on purpose: the copied file's row is the watcher's to make, and
 * `getNoteByPath` would index a copied markdown file itself.
 */
export function getIndexedIdByImportedPath(destPath: string): string | null {
  return getNoteCacheByPath(getIndexDatabase(), toRelativePath(destPath))?.id ?? null
}
