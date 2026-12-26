/**
 * Moves a block, with its nested children, out of this editor: the block
 * menu's "Move to" (another note) and "Move to journal day".
 *
 * The block's markdown is appended to the target BEFORE the block is removed
 * here. A failed append throws and leaves the block where it was, so a move
 * never loses content. The target half runs in Rust (`notes_append_blocks`,
 * `journal_append_blocks`), which feeds the target's document before its file,
 * so the target never gets a write from this renderer.
 *
 * @module note/content-area/move-block
 */

import { getI18n } from 'react-i18next'
import { commands, type Value } from '../../../../../generated/bindings'
import { commandErrorCode } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import { journalDaySeed } from '@/lib/journal-template-seed'
import { notesService } from '@/services/notes-service'
import { serializeBlocksPreservingBlanks } from './markdown-utils'
import { beginBlockMove } from './moving-blocks'
import { markTaskRemovalsHandled, relinkTaskNotes, taskIdsInBlocks } from './task-removal'

const log = createLogger('MoveBlock')

/**
 * `moved`: the block is in the target and gone from here. `copied`: it reached
 * the target, but changed or lost its editor while the append ran, so it stays
 * here too. `nothing`: no block, an empty one, or one already moving.
 */
export type MoveOutcome = 'moved' | 'copied' | 'nothing'

/**
 * Appends the block's markdown through `append`, which resolves to the id of
 * the note the block landed in, then removes the block and relinks its task
 * lines to that note. Rethrows `append`'s error with the block still in place.
 * The block is removed only as the append saw it: an edit made while the
 * append ran is not in the target, and removing the block would lose it.
 */
export async function moveBlockOut(
  // oxlint-disable-next-line typescript/no-explicit-any -- the note editor's BlockNote schema generics; every caller holds it any-typed
  editor: any,
  blockId: string,
  sourceNoteId: string,
  append: (markdown: string) => Promise<string>
): Promise<MoveOutcome> {
  const block = editor.getBlock(blockId)
  if (!block) return 'nothing'
  const endMove = beginBlockMove(editor, blockId)
  if (!endMove) return 'nothing'
  // A mounted editor that unmounts during the append can no longer save the
  // removal; a headless one (no view) never had a view to lose.
  const closed = (): boolean => editor._tiptapEditor?.isDestroyed === true
  const wasOpen = !closed()
  try {
    const snapshot = JSON.stringify(block)
    // The canonical renderer serializer, so Memry's block markers (callout,
    // bookmark, colors, `{check}`, `{canceled}`, `{task:<id>}`) survive the trip.
    const markdown = await serializeBlocksPreservingBlanks(editor, [block])
    if (!markdown.trim()) return 'nothing'

    const targetNoteId = await append(markdown)

    const current = wasOpen && closed() ? null : editor.getBlock(blockId)
    if (!current || JSON.stringify(current) !== snapshot) return 'copied'

    // The tasks moved with their lines: they belong to the target note now, so
    // the removal here must neither delete them nor ask about them.
    const movedTaskIds = taskIdsInBlocks([current])
    markTaskRemovalsHandled(editor, movedTaskIds)
    editor.removeBlocks([current])
    for (const taskId of movedTaskIds) {
      relinkTaskNotes(taskId, { unlink: sourceNoteId, link: targetNoteId }).catch((err: unknown) =>
        log.warn('Failed to relink a moved task', { taskId, err })
      )
    }
    return 'moved'
  } finally {
    endMove()
  }
}

/** "Move to": the block goes to the end of another note. */
export function moveBlockToNote(
  // oxlint-disable-next-line typescript/no-explicit-any -- see `moveBlockOut`
  editor: any,
  blockId: string,
  sourceNoteId: string,
  targetNoteId: string
): Promise<MoveOutcome> {
  return moveBlockOut(editor, blockId, sourceNoteId, async (markdown) => {
    const result = await notesService.appendBlocks({ sourceNoteId, targetNoteId, markdown })
    if (!result?.success) {
      throw new Error(
        result?.errorCode === 'target_not_taken'
          ? getI18n().getFixedT(null, 'notes')('editor.blockMenu.moveDialog.targetNotTaken')
          : (result?.error ?? 'append failed')
      )
    }
    return targetNoteId
  })
}

/**
 * "Move to journal day": the block goes to the end of `date`'s entry, through
 * the Rust journal owner, which creates the day when it has none. A day with
 * no entry gets its template's text above the block, as on iOS
 * (`JournalStore+Move.swift`); Rust writes that seed only if the day still has
 * no entry when it appends, so a write that lands meanwhile is never replaced.
 */
export function moveBlockToJournalDay(
  // oxlint-disable-next-line typescript/no-explicit-any -- see `moveBlockOut`
  editor: any,
  blockId: string,
  sourceNoteId: string,
  date: string
): Promise<MoveOutcome> {
  return moveBlockOut(editor, blockId, sourceNoteId, async (markdown) => {
    // A template that fails to resolve costs the template, not the move.
    const seed = await journalDaySeed(date).catch((err: unknown) => {
      log.warn('Failed to resolve the target journal day template', { date, err })
      return undefined
    })
    const entry = await commands
      .journalAppendBlocks({
        sourceNoteId,
        date,
        markdown,
        seed: seed && {
          content: seed.content,
          tags: seed.tags,
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- property values are the JSON the command carries as is
          properties: seed.properties as Record<string, Value>
        }
      })
      .catch((err: unknown) => {
        // The refusal's text is English, for the log; the toast shows the app's own text, as
        // Electron's `notes:append-blocks-to-journal` handler answers it.
        log.warn('The journal day refused the moved block', { date, err })
        throw new Error(
          commandErrorCode(err) === 'invalid_append'
            ? 'errors:note.appendToSameJournalDay'
            : 'errors:note.appendToJournalFailed'
        )
      })
    return entry.id
  })
}
