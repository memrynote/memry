/**
 * Append markdown to the end of a note that the renderer may not have open —
 * the target half of the block side menu's "Move to".
 *
 * The renderer can only write a note body through a mounted editor (Yjs →
 * `crdt:apply-update` → debounced writeback). "Move to" needs to write a note
 * that is usually closed, so the write happens here, in the order every
 * Memry body writer uses (`landBodyEdit`, sync/writeback-baseline.ts):
 *
 *  1. feed the note's CRDT body and wait for the store to hold it,
 *  2. write the file through the outside-edit baseline, its bytes recorded
 *     with `recordAppWrite`, so a crash at any point leaves the doc or the
 *     pending hash naming the appended text,
 *  3. `syncNoteToCache` to re-project the index rows,
 *  4. `notes:updated` with `source: 'external'` for the renderer.
 *
 * The feed is not optional. The watcher drops this write's echo, so when the
 * target note IS open, its Y.Doc would keep the pre-append body and the next
 * write-back would overwrite the appended text.
 *
 * @module vault/append-blocks
 */

import { NotesChannels } from '@memry/contracts/ipc-channels'
import type { NoteUpdatedEvent } from '@memry/contracts/notes-api'
import { rewriteNoteRefsForMove } from '@memry/editor-schema/note-refs'
import { getNoteCacheById } from '@main/database/queries/notes'
import { getIndexDatabase } from '../database'
import { feedExternalEditToCrdt } from '../sync/crdt-external-feed'
import { landBodyEdit } from '../sync/writeback-baseline'
import { recordAppWrite } from './app-writes'
import { parseNote, serializeParsedNote } from './frontmatter'
import { writingFrontmatterOf } from '@memry/shared/writing-tools/markdown'
import { isBinaryNoteRow } from '@memry/shared/file-types'
import { refusesCaseTwinFile, syncNoteToCache } from './note-sync'
import { atomicWrite } from './file-ops'
import { emitNoteEvent, getVaultRoot, toAbsolutePath } from './notes-io'
import { readVaultFile } from '../lib/paths'
import { createLogger } from '../lib/logger'
import { NoteError, NoteErrorCode } from '../lib/errors'

const log = createLogger('AppendBlocks')

export interface AppendBlocksInput {
  sourceNoteId: string
  targetNoteId: string
  markdown: string
}

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value
}

/**
 * Append `markdown` to the end of the target note's body.
 *
 * Throws on a missing/unreadable note so the renderer keeps the block in the
 * source note — a failed move must never lose content.
 */
export async function appendBlocksToNote(
  input: AppendBlocksInput
): Promise<{ targetPath: string }> {
  const { sourceNoteId, targetNoteId, markdown } = input

  if (!markdown.trim()) throw new Error('Nothing to append')
  if (sourceNoteId === targetNoteId) throw new Error('Source and target note are the same')

  const db = getIndexDatabase()
  const target = getNoteCacheById(db, targetNoteId)
  if (!target) throw new Error(`Target note not found: ${targetNoteId}`)
  const source = getNoteCacheById(db, sourceNoteId)
  if (!source) throw new Error(`Source note not found: ${sourceNoteId}`)

  // An image, PDF, audio or video file is its own bytes: markdown appended to
  // it would overwrite the file. The block stays in the source.
  if (isBinaryNoteRow(target)) {
    throw new NoteError('errors:note.appendIntoBinary', NoteErrorCode.NOT_MARKDOWN, targetNoteId)
  }

  // The file may hold a case twin's body (#5297); the block stays in the source.
  if (refusesCaseTwinFile(getVaultRoot(), target.path, targetNoteId)) {
    throw new Error('errors:note.appendIntoCaseTwin')
  }

  const absolutePath = toAbsolutePath(target.path)
  const original = await readVaultFile(getVaultRoot(), target.path)
  if (original === null) throw new Error(`Target note is unreadable: ${target.path}`)

  // Attachment/image refs in the moved slice are resolved against the SOURCE
  // note, whether they are note-relative or mobile's root-relative shape. Same
  // folder is a no-op (returns null); across folders this is the same surgical
  // `../` arithmetic `moveNote` uses.
  const rewritten =
    rewriteNoteRefsForMove(markdown, source.path, target.path, { sourceNoteId }) ?? markdown

  const parsedOriginal = parseNote(original, target.path)
  const head = parsedOriginal.content.replace(/\s+$/, '')
  const nextContent = head ? `${head}\n\n${rewritten.trim()}` : rewritten.trim()
  // `serializeParsedNote` re-applies the file's dominant EOL and final-newline
  // presence, and leaves the raw frontmatter block byte-identical.
  const nextFile = serializeParsedNote(parsedOriginal, nextContent, { frontmatterEdited: false })

  const parsed = parseNote(nextFile, target.path)
  // A caller's retry would append twice: a failed file write resolves.
  const contentHash = await landBodyEdit(db, targetNoteId, nextFile, {
    notePath: target.path,
    appends: true,
    feed: () =>
      feedExternalEditToCrdt(
        targetNoteId,
        parsed.content,
        writingFrontmatterOf(parsed.frontmatter)
      ),
    write: async () => {
      const landed = recordAppWrite(absolutePath, nextFile)
      await atomicWrite(absolutePath, nextFile)
      landed()
    }
  })

  const now = new Date().toISOString()
  const syncResult = syncNoteToCache(
    db,
    {
      id: targetNoteId,
      path: target.path,
      fileContent: nextFile,
      contentHash,
      frontmatter: parsed.frontmatter,
      parsedContent: parsed.content,
      title: target.title,
      createdAt: toIso(target.createdAt),
      modifiedAt: now,
      localOnly: target.localOnly ?? false,
      emoji: target.emoji ?? null,
      iconColor: target.iconColor ?? null
    },
    { isNew: false }
  )

  const event: NoteUpdatedEvent = {
    id: targetNoteId,
    changes: {
      content: parsed.content,
      modified: new Date(now),
      wordCount: syncResult.wordCount
    },
    source: 'external'
  }
  emitNoteEvent(NotesChannels.events.UPDATED, event)

  log.info('Appended blocks to note', { targetNoteId, sourceNoteId, chars: rewritten.length })

  return { targetPath: target.path }
}
