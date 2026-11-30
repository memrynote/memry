/**
 * Append a block slice to a journal day: the target half of the block menu's
 * "Move to journal day". The renderer removes the block from the source editor
 * only after this resolves, so a failed append leaves the block where it was.
 *
 * The write goes through the journal owner (`appendToJournalEntry`), which
 * flushes an open editor's doc first, feeds the day's CRDT body before the
 * file, creates the day when it has no entry, and queues the change for sync.
 * The iOS core appends a snapshot to the end of the day the same way
 * (`crates/memry-core/src/domain/journal_ops/body.rs`, `append_snapshot_to_day`).
 *
 * @module journal/append-blocks
 */

import { rewriteNoteRefsForMove } from '@memry/editor-schema/note-refs'
import { getNoteCacheById } from '@main/database/queries/notes'
import { getIndexDatabase } from '../database'
import { getJournalRelativePath } from '../vault/journal'
import { resolveJournalEntryId } from './create-entry'
import { appendToJournalEntry } from './update-entry'

export interface AppendBlocksToJournalInput {
  sourceNoteId: string
  /** ISO `YYYY-MM-DD`. */
  date: string
  markdown: string
}

/**
 * Appends `markdown` to the end of `date`'s entry and returns the entry id.
 * Throws, writing nothing, for an empty slice, an unknown source, or a move
 * onto the day the block already lives on.
 */
export async function appendBlocksToJournalDay(
  input: AppendBlocksToJournalInput
): Promise<{ entryId: string }> {
  const { sourceNoteId, date, markdown } = input
  if (!markdown.trim()) throw new Error('Nothing to append')

  const targetPath = getJournalRelativePath(date)
  const source = getNoteCacheById(getIndexDatabase(), sourceNoteId)
  if (!source) throw new Error(`Source note not found: ${sourceNoteId}`)
  if (resolveJournalEntryId(date) === sourceNoteId || source.path === targetPath) {
    throw new Error('errors:note.appendToSameJournalDay')
  }

  // Refs in the slice resolve against the source note's folder; the day file
  // may live in another one.
  const rewritten =
    rewriteNoteRefsForMove(markdown, source.path, targetPath, { sourceNoteId }) ?? markdown
  const entry = await appendToJournalEntry(date, rewritten)
  return { entryId: entry.id }
}
