/**
 * Note rename and move operations — a filesystem rename plus cache resync.
 *
 * A rename leaves the bytes alone: the title lives in the DBs, not in the file.
 * A move to a different folder cannot, because the note's body carries refs that
 * are relative to the folder the note was in — see `rewriteNoteRefsForMove` in
 * `@memry/editor-schema/note-refs` (shared with the CLI's `notes move`).
 *
 * Pulled from notes.ts during the Phase 3.1 split
 * (.claude/plans/tech-debt-remediation.md).
 *
 * @module vault/notes-rename
 */

import path from 'path'
import fs from 'fs/promises'
import { generateContentHash, parseNote } from './frontmatter'
import { writingFrontmatterOf } from '@memry/shared/writing-tools/markdown'
import { persistNoteToCache, syncNoteToCache, syncFileToCache } from './note-sync'
import { planCaseTwinMove, prepareCaseTwinLeave } from './case-twin-file'
import { sharesCaseTwinFile } from './case-twin-shared-file'
import {
  ensureDirectory,
  sanitizeFilename,
  generateUniquePath,
  safeRead,
  atomicWrite
} from './file-ops'
import { rewriteNoteRefsForMove } from '@memry/editor-schema/note-refs'
import { rewriteInboundWikiLinks } from './rename-link-rewrite'
import { noteLinkStem } from '@memry/shared/wiki-target'
import { feedExternalEditToCrdt } from '../sync/crdt-external-feed'
import { recordAppWrite } from './app-writes'
import { baselineAfterWrite, landBodyEdit } from '../sync/writeback-baseline'
import { extractDateFromPath, getNoteCacheById } from '@main/database/queries/notes'
import {
  carryPositionToPath,
  deleteNotePosition,
  placeNewItemAtTop
} from '@main/database/queries/note-positions'
import { getDatabase, getIndexDatabase } from '../database'
import { NoteError, NoteErrorCode } from '../lib/errors'
import { NotesChannels } from '@memry/contracts/notes-api'
import { binaryRecordFields } from '@memry/shared/file-types'
import { updateNoteMetadata } from '@memry/storage-data'
import { emitNoteEvent, getVaultRoot, toAbsolutePath, toRelativePath } from './notes-io'
import { getNoteById } from './notes-crud'
import type { Note } from './notes-crud'
import { assertFolderWritable, assertNoteWritable } from '../vault-locks/registry'

// ============================================================================
// Rename
// ============================================================================

/**
 * True when the new path turns a journal into a note, a date-named note into a
 * journal, or a journal into another day's. Notes and journals are separate
 * sync types keyed by id, so that is not a rename: only the file moves here,
 * and the watcher, seeing the unlink + add, finishes the old item's delete and
 * lists the file as a new item with a fresh id (see `renameKeepsJournalDate`).
 * The sidebar asks the user to confirm before it gets here.
 */
function changesJournalDate(oldDate: string | null, newRelativePath: string): boolean {
  return oldDate !== extractDateFromPath(newRelativePath)
}

/**
 * A case twin's rename or move (#5498): the file it shares stays with the
 * other twin, as that twin's own file, and this twin's own file goes to the
 * new path. Both files and this row's move are one synchronous step
 * (`planCaseTwinMove`); a throw before it changes nothing.
 */
async function leaveCaseTwinFile(
  existing: Note,
  newRelativePath: string,
  title: string,
  now: string
): Promise<void> {
  const vaultPath = getVaultRoot()
  await prepareCaseTwinLeave(vaultPath, existing.path, existing.id, true)
  const cached = getNoteCacheById(getIndexDatabase(), existing.id)
  const move = planCaseTwinMove(vaultPath, existing.path, existing.id, newRelativePath)
  let publish: (() => void) | undefined
  move((moved) => {
    publish = persistNoteToCache(
      {
        id: existing.id,
        path: newRelativePath,
        fileContent: moved.content,
        contentHash: generateContentHash(moved.content),
        frontmatter: moved.frontmatter,
        parsedContent: moved.markdown,
        title,
        createdAt: cached?.createdAt ?? existing.created.toISOString(),
        modifiedAt: now,
        localOnly: cached?.localOnly ?? false,
        emoji: cached?.emoji ?? null,
        iconColor: cached?.iconColor ?? null
      },
      { isNew: false }
    ).publish
  })
  // After the step's transaction commits: the index never takes a row move it rolled back.
  publish?.()
}

export async function renameNote(id: string, newTitle: string): Promise<Note> {
  const db = getIndexDatabase()

  const existing = await getNoteById(id)
  if (!existing) {
    throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  }
  assertNoteWritable(id, existing.path)

  const cached = getNoteCacheById(db, id)
  const binary = cached ? binaryRecordFields(cached) : null

  const oldPath = toAbsolutePath(existing.path)
  const dir = path.dirname(oldPath)
  const ext = path.extname(oldPath) || '.md'
  let newPath = path.join(dir, sanitizeFilename(newTitle) + ext)
  newPath = await generateUniquePath(newPath)
  const newRelativePath = toRelativePath(newPath)

  const now = new Date().toISOString()

  // Pure filesystem rename — file bytes untouched; title/dates live in the DBs.
  // A case twin's file is the other twin's too (#5498).
  if (sharesCaseTwinFile(getVaultRoot(), existing.path)) {
    if (binary || changesJournalDate(cached?.date ?? null, newRelativePath)) {
      throw new Error('errors:note.caseTwinMoveRefused')
    }
    await leaveCaseTwinFile(existing, newRelativePath, newTitle, now)
  } else await fs.rename(oldPath, newPath)

  if (!binary && changesJournalDate(cached?.date ?? null, newRelativePath)) {
    return { ...existing, path: newRelativePath, title: newTitle, modified: new Date(now) }
  }

  if (binary) {
    syncFileToCache(db, {
      id,
      path: newRelativePath,
      title: newTitle,
      fileType: binary.fileType,
      mimeType: binary.mimeType,
      fileSize: cached?.fileSize ?? 0,
      createdAt: existing.created,
      modifiedAt: new Date(now)
    })
    updateNoteMetadata(getDatabase(), id, {
      path: newRelativePath,
      title: newTitle,
      modifiedAt: now
    })
  } else {
    const fileContent = (await safeRead(newPath)) ?? ''
    const parsed = parseNote(fileContent, newRelativePath)
    syncNoteToCache(
      db,
      {
        id,
        path: newRelativePath,
        fileContent,
        // A rename leaves the bytes alone, so the baseline stays.
        contentHash: baselineAfterWrite(db, id, fileContent, fileContent),
        frontmatter: parsed.frontmatter,
        parsedContent: parsed.content,
        title: newTitle,
        createdAt: cached?.createdAt ?? existing.created.toISOString(),
        modifiedAt: now,
        localOnly: cached?.localOnly ?? false,
        emoji: cached?.emoji ?? null,
        iconColor: cached?.iconColor ?? null
      },
      { isNew: false }
    )
  }

  // Position rows are keyed by path, so the rename that follows every "new
  // note" would otherwise drop the row this note was just given and send it
  // back to the bottom of a hand-ordered folder (#1646).
  carryPositionToPath(getDatabase(), existing.path, newRelativePath)

  // Wiki-links address this note by its old title or path; every inbound
  // `[[Old]]` and `[[Folder/Old]]` in the vault is re-pointed now, or it rots
  // into a duplicate-creating link (#1711). Applies to binary vault items too —
  // `[[some-pdf]]` is title-based the same way. Runs after the cache sync above
  // so the rewrite reads this note's new identity.
  await rewriteInboundWikiLinks({
    noteId: id,
    from: { title: existing.title, pathStem: noteLinkStem(existing.path) },
    to: { title: newTitle, pathStem: noteLinkStem(newRelativePath) },
    oldPath: existing.path,
    newPath: newRelativePath
  })

  const note: Note = {
    ...existing,
    path: newRelativePath,
    title: newTitle,
    modified: new Date(now)
  }

  emitNoteEvent(NotesChannels.events.RENAMED, {
    id,
    oldPath: existing.path,
    newPath: newRelativePath,
    oldTitle: existing.title,
    newTitle
  })

  return note
}

// ============================================================================
// Move
// ============================================================================

export async function moveNote(id: string, newFolder: string): Promise<Note> {
  const db = getIndexDatabase()
  // `newFolder` comes from the sidebar tree / folder view, which are
  // vault-relative — never re-root it through `defaultNoteFolder`.
  const notesDir = getVaultRoot()

  const existing = await getNoteById(id)
  if (!existing) {
    throw new NoteError(`Note not found: ${id}`, NoteErrorCode.NOT_FOUND, id)
  }
  assertNoteWritable(id, existing.path)
  assertFolderWritable(newFolder)

  const cached = getNoteCacheById(db, id)
  const binary = cached ? binaryRecordFields(cached) : null

  const oldPath = toAbsolutePath(existing.path)
  const filename = path.basename(oldPath)
  const newDir = path.join(notesDir, newFolder)
  await ensureDirectory(newDir)
  let newPath = path.join(newDir, filename)
  newPath = await generateUniquePath(newPath)
  const newRelativePath = toRelativePath(newPath)

  const now = new Date().toISOString()

  // Filesystem rename first; the body, if it needs re-pointing, is rewritten in
  // place below rather than during the move, so a failed write cannot strand the
  // file between two folders. A case twin leaves the file it shares (#5498).
  if (sharesCaseTwinFile(notesDir, existing.path)) {
    if (binary || changesJournalDate(cached?.date ?? null, newRelativePath)) {
      throw new Error('errors:note.caseTwinMoveRefused')
    }
    await leaveCaseTwinFile(existing, newRelativePath, existing.title, now)
  } else await fs.rename(oldPath, newPath)

  if (!binary && changesJournalDate(cached?.date ?? null, newRelativePath)) {
    return { ...existing, path: newRelativePath, modified: new Date(now) }
  }

  if (binary) {
    syncFileToCache(db, {
      id,
      path: newRelativePath,
      title: existing.title,
      fileType: binary.fileType,
      mimeType: binary.mimeType,
      fileSize: cached?.fileSize ?? 0,
      createdAt: existing.created,
      modifiedAt: new Date(now)
    })
    updateNoteMetadata(getDatabase(), id, {
      path: newRelativePath,
      modifiedAt: now
    })
  } else {
    const original = (await safeRead(newPath)) ?? ''
    // Null means every ref still resolves from the new folder, which is the
    // common case (same depth, or a note with no relative refs at all): nothing
    // is written, so the file keeps its mtime and its sync state.
    const rewritten = rewriteNoteRefsForMove(original, existing.path, newRelativePath, {
      sourceNoteId: id,
      preserveRootRelativeAttachments: true
    })
    const fileContent = rewritten ?? original
    const parsed = parseNote(fileContent, newRelativePath)
    // Mandatory, not bookkeeping. Main owns the Y.Doc and it is keyed by note
    // id, so a move never invalidates it; the doc still holds the pre-move body
    // and the next write-back would serialize that straight back over the
    // corrected file. The doc takes the rewrite first, then the file
    // (`landBodyEdit`). The watcher's external-edit feed must not race it, so
    // the bytes the move put here and the rewrite's are recorded as the app's;
    // the sync note handler records its own writes the same way.
    if (rewritten !== null) recordAppWrite(newPath, original)()
    const contentHash =
      rewritten === null
        ? baselineAfterWrite(db, id, original, original)
        : await landBodyEdit(db, id, rewritten, {
            notePath: newRelativePath,
            feed: () =>
              feedExternalEditToCrdt(id, parsed.content, writingFrontmatterOf(parsed.frontmatter)),
            write: async () => {
              const landed = recordAppWrite(newPath, rewritten)
              await atomicWrite(newPath, rewritten)
              landed()
            }
          })
    syncNoteToCache(
      db,
      {
        id,
        path: newRelativePath,
        fileContent,
        contentHash,
        frontmatter: parsed.frontmatter,
        parsedContent: parsed.content,
        title: existing.title,
        createdAt: cached?.createdAt ?? existing.created.toISOString(),
        modifiedAt: now,
        localOnly: cached?.localOnly ?? false,
        emoji: cached?.emoji ?? null,
        iconColor: cached?.iconColor ?? null
      },
      { isNew: false }
    )
  }

  // Path links (`[[Old/Folder/Note]]`) name the old folder; re-point them.
  await rewriteInboundWikiLinks({
    noteId: id,
    from: { title: existing.title, pathStem: noteLinkStem(existing.path) },
    to: { title: existing.title, pathStem: noteLinkStem(newRelativePath) },
    oldPath: existing.path,
    newPath: newRelativePath
  })

  // The old row can never be reached again — it is keyed by a path nothing
  // holds now — and leaving it would hand its slot to the next note created
  // there. The note takes the top of its new folder, same as a fresh one.
  const dataDb = getDatabase()
  deleteNotePosition(dataDb, existing.path)
  placeNewItemAtTop(
    dataDb,
    newRelativePath,
    path.posix.dirname(newRelativePath).replace(/^\.$/, '')
  )

  const note: Note = {
    ...existing,
    path: newRelativePath,
    modified: new Date(now)
  }

  emitNoteEvent(NotesChannels.events.MOVED, {
    id,
    oldPath: existing.path,
    newPath: newRelativePath
  })

  return note
}
