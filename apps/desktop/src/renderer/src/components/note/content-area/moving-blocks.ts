/**
 * The blocks each editor is moving out (`move-block.ts`). A second move of a
 * block already on its way is refused, and the side menu hides its move
 * items. Its own module so the side menu reads it without the serializer.
 *
 * @module note/content-area/moving-blocks
 */

import type { BlockNoteEditor } from '@blocknote/core'

// oxlint-disable-next-line typescript/no-explicit-any -- the note editor's BlockNote schema generics; every caller holds it any-typed
type NoteEditor = BlockNoteEditor<any, any, any>

const moving = new WeakMap<NoteEditor, Set<string>>()

export function isBlockMoving(editor: NoteEditor, blockId: string): boolean {
  return moving.get(editor)?.has(blockId) ?? false
}

/** Marks the block moving; returns the call that ends it, or null when it already is. */
export function beginBlockMove(editor: NoteEditor, blockId: string): (() => void) | null {
  const ids = moving.get(editor) ?? new Set<string>()
  if (ids.has(blockId)) return null
  moving.set(editor, ids.add(blockId))
  return () => ids.delete(blockId)
}
