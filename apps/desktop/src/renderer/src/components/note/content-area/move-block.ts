/**
 * Moves a block, with its nested children, out of this editor: the block
 * menu's "Move to" (another note) and "Move to journal day".
 *
 * The block's markdown is appended to the target BEFORE the block is removed
 * here. A failed append throws and leaves the block where it was, so a move
 * never loses content.
 *
 * @module note/content-area/move-block
 */

import { createLogger } from '@/lib/logger'
import { seedJournalDayFromTemplate } from '@/lib/journal-template-seed'
import { serializeBlocksPreservingBlanks } from './markdown-utils'
import { markTaskRemovalsHandled, relinkTaskNotes, taskIdsInBlocks } from './task-removal'

const log = createLogger('MoveBlock')

/**
 * Appends the block's markdown through `append`, which resolves to the id of
 * the note the block landed in, then removes the block and relinks its task
 * lines to that note. Returns false, touching nothing, for a missing or empty
 * block; rethrows `append`'s error with the block still in place.
 */
export async function moveBlockOut(
  // oxlint-disable-next-line typescript/no-explicit-any -- the note editor's BlockNote schema generics; every caller holds it any-typed
  editor: any,
  blockId: string,
  sourceNoteId: string,
  append: (markdown: string) => Promise<string>
): Promise<boolean> {
  const block = editor.getBlock(blockId)
  if (!block) return false

  // The canonical renderer serializer, so Memry's block markers (callout,
  // bookmark, colors, `{check}`, `{canceled}`, `{task:<id>}`) survive the trip.
  const markdown = await serializeBlocksPreservingBlanks(editor, [block])
  if (!markdown.trim()) return false

  const targetNoteId = await append(markdown)

  // The tasks moved with their lines: they belong to the target note now, so
  // the removal here must neither delete them nor ask about them.
  const movedTaskIds = taskIdsInBlocks([block])
  markTaskRemovalsHandled(editor, movedTaskIds)
  editor.removeBlocks([block])
  for (const taskId of movedTaskIds) {
    relinkTaskNotes(taskId, { unlink: sourceNoteId, link: targetNoteId }).catch((err: unknown) =>
      log.warn('Failed to relink a moved task', { taskId, err })
    )
  }
  return true
}

/** "Move to": the block goes to the end of another note. */
export function moveBlockToNote(
  // oxlint-disable-next-line typescript/no-explicit-any -- see `moveBlockOut`
  editor: any,
  blockId: string,
  sourceNoteId: string,
  targetNoteId: string
): Promise<boolean> {
  return moveBlockOut(editor, blockId, sourceNoteId, async (markdown) => {
    const result = await window.api.notes.appendBlocks({ sourceNoteId, targetNoteId, markdown })
    if (!result?.success) throw new Error(result?.error ?? 'append failed')
    return targetNoteId
  })
}

/**
 * "Move to journal day": the block goes to the end of `date`'s entry, through
 * the main-process journal owner, which creates the day when it has none. An
 * empty day is seeded from its template first, so the block lands below the
 * template as on iOS (`JournalStore+Move.swift`).
 */
export function moveBlockToJournalDay(
  // oxlint-disable-next-line typescript/no-explicit-any -- see `moveBlockOut`
  editor: any,
  blockId: string,
  sourceNoteId: string,
  date: string
): Promise<boolean> {
  return moveBlockOut(editor, blockId, sourceNoteId, async (markdown) => {
    // A template that fails to apply costs the template, not the move.
    await seedJournalDayFromTemplate(date).catch((err: unknown) =>
      log.warn('Failed to seed the target journal day from its template', { date, err })
    )
    const result = await window.api.notes.appendBlocksToJournal({ sourceNoteId, date, markdown })
    if (!result?.success || !result.entryId) throw new Error(result?.error ?? 'append failed')
    return result.entryId
  })
}
