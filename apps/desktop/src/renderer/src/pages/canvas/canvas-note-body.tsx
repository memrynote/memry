/**
 * CanvasNoteBody — read-only static preview of a note's markdown body for idle
 * canvas cards (and journal past-years cards).
 *
 * Idle cards never mount BlockNote or `TaskPrefetchProvider`, avoiding per-card
 * ProseMirror/TipTap instantiation and N+1 task/settings IPCs. Activating a
 * canvas card mounts `<EmbeddedNoteEditor>` (`<ContentArea>`) for live editing.
 */

import React, { memo, useMemo } from 'react'
import { renderCanvasNotePreview } from './canvas-note-preview'

interface CanvasNoteBodyProps {
  /** The note's markdown content. */
  markdown: string
  /** Note id, retained for surface callers and DOM diagnostics. */
  noteId: string
}

export const CanvasNoteBody = memo(function CanvasNoteBody({
  markdown,
  noteId
}: CanvasNoteBodyProps): React.JSX.Element {
  const nodes = useMemo(() => renderCanvasNotePreview(markdown), [markdown])

  return (
    <div
      data-canvas-note-preview=""
      data-note-id={noteId}
      className="content-area relative flex w-full flex-col gap-1 text-start text-[13px] leading-[1.45] text-foreground"
    >
      {nodes}
    </div>
  )
})
