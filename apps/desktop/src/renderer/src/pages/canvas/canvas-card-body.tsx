/**
 * CanvasCardBody — the one body an item card renders, in both states.
 *
 * The idle card and the active card mount the SAME component tree; `interactive`
 * only decides whether the leaves are writable. That is what makes the
 * double-click a no-op visually: there is no "preview" layout to swap out, so
 * nothing can shift, resize, or re-typeset when a card becomes editable.
 *
 * Notes are the one asymmetry: editing needs <ContentArea> (Yjs binding, task
 * auto-conversion, upload handling), while an idle card only needs to paint, so
 * it mounts the light read-only editor in canvas-note-body.tsx. Both render
 * through `editorSchema`, so the output matches.
 */

import React, { Suspense, lazy } from 'react'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { useT } from '@memry/i18n/renderer'
import type { CanvasEntityState } from './use-canvas-entities'
import { CanvasNoteBody } from './canvas-note-body'
import { CanvasTaskEditor } from './canvas-task-editor'
import { CanvasEventEditor } from './canvas-event-editor'
import { ReferenceCardBody } from './canvas-reference-card'
import { isEditableInPlace, type CanvasCardRef } from './canvas-cards'

// Lazy-loaded so opening a canvas with idle note cards never pulls BlockNote,
// ContentArea, Mermaid, or PDF chunks until the user actually activates a card.
const LazyEmbeddedNoteEditor = lazy(async () => {
  const mod = await import('./embedded-note-editor')
  return { default: mod.EmbeddedNoteEditor }
})

interface NoteCardHeaderProps {
  emoji: string | null
  iconColor?: string | null
  title: string
}

/**
 * The note's icon + title. ContentArea renders only the body, so the header is
 * drawn here for BOTH states — otherwise the title would vanish on activation,
 * which is exactly the mode-switch this design removes.
 */
const NoteCardHeader = ({ emoji, iconColor, title }: NoteCardHeaderProps): React.JSX.Element => {
  const { t } = useT('common')
  return (
    <div className="flex shrink-0 items-center gap-1.5 px-3 pt-3">
      {emoji ? (
        <NoteIconDisplay
          value={emoji}
          badge
          iconColor={iconColor}
          badgeClassName="size-5 rounded-[6px] text-[12px]"
        />
      ) : null}
      <h3 className="truncate text-[13px] font-semibold text-foreground">
        {title || t('canvas.card.untitled')}
      </h3>
    </div>
  )
}

interface CanvasCardBodyProps {
  cardRef: CanvasCardRef
  state: CanvasEntityState | undefined
  /** False on an idle card: same tree, read-only leaves. */
  interactive: boolean
  /** Active event cards close themselves after save/dismiss. */
  onDone?: () => void
}

const NoteCardBody = ({
  noteId,
  state,
  interactive
}: {
  noteId: string
  state: CanvasEntityState | undefined
  interactive: boolean
}): React.JSX.Element => {
  const note = state?.status === 'ready' && state.kind === 'note' ? state : null
  return (
    <>
      <NoteCardHeader
        emoji={note?.emoji ?? null}
        iconColor={note?.iconColor ?? null}
        title={note?.title ?? ''}
      />
      {/*
          The inset lives here, on the wrapper both states share, so activation
          cannot reflow a single line. It cannot live inside the editors: the app
          zeroes `.bn-editor` padding-inline globally, which left note prose flush
          against the card's rounded border on every side. px-3 also lines the
          body up with the header title above it.
        */}
      <div data-canvas-note-content="" className="flex min-h-0 flex-1 flex-col px-3 pb-3">
        {interactive ? (
          <Suspense fallback={<CanvasNoteBody markdown={note?.body ?? ''} noteId={noteId} />}>
            <LazyEmbeddedNoteEditor noteId={noteId} />
          </Suspense>
        ) : (
          <CanvasNoteBody markdown={note?.body ?? ''} noteId={noteId} />
        )}
      </div>
    </>
  )
}

export const CanvasCardBody = ({
  cardRef,
  state,
  interactive,
  onDone
}: CanvasCardBodyProps): React.JSX.Element | null => {
  if (cardRef.entityType === 'note') {
    return <NoteCardBody noteId={cardRef.entityId} state={state} interactive={interactive} />
  }

  if (cardRef.entityType === 'task') {
    return <CanvasTaskEditor taskId={cardRef.entityId} interactive={interactive} />
  }

  // Projects and files are never edited in the card, so `interactive` does not
  // apply: the body is the same read-only view in every state.
  if (!isEditableInPlace(cardRef.entityType)) {
    return <ReferenceCardBody state={state} />
  }

  return (
    <CanvasEventEditor
      eventId={cardRef.entityId}
      interactive={interactive}
      onDone={onDone ?? ((): void => {})}
    />
  )
}
