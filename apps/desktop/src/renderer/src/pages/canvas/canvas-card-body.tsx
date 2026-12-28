/**
 * CanvasCardBody — the one body an item card renders, in both states.
 *
 * Tasks and calendar events mount the same component tree in both states with
 * `interactive` toggling editability. Notes render a lightweight static React
 * preview (`CanvasNoteBody`) while idle so cards never instantiate BlockNote or
 * `TaskPrefetchProvider` until activated, then lazy-load `<EmbeddedNoteEditor>`
 * (`<ContentArea>`) on activation with `<CanvasNoteBody>` as both the Suspense
 * and error fallback.
 */

import React, { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react'
import { NoteIconDisplay } from '@/lib/render-note-icon'
import { createLogger } from '@/lib/logger'
import { useT } from '@memry/i18n/renderer'
import type { CanvasEntityState } from './use-canvas-entities'
import { CanvasNoteBody } from './canvas-note-body'
import { CanvasTaskEditor } from './canvas-task-editor'
import { CanvasEventEditor } from './canvas-event-editor'
import { ReferenceCardBody } from './canvas-reference-card'
import { isEditableInPlace, type CanvasCardRef } from './canvas-cards'

const log = createLogger('CanvasCardBody')

// Lazy-loaded so opening a canvas with idle note cards never pulls BlockNote,
// ContentArea, Mermaid, or PDF chunks until the user actually activates a card.
const LazyEmbeddedNoteEditor = lazy(async () => {
  const mod = await import('./embedded-note-editor')
  return { default: mod.EmbeddedNoteEditor }
})

interface NoteEditorErrorBoundaryProps {
  resetKey: string
  fallback: ReactNode
  children: ReactNode
}

interface NoteEditorErrorBoundaryState {
  hasError: boolean
  failedKey: string | null
}

class NoteEditorErrorBoundary extends Component<
  NoteEditorErrorBoundaryProps,
  NoteEditorErrorBoundaryState
> {
  state: NoteEditorErrorBoundaryState = { hasError: false, failedKey: null }

  static getDerivedStateFromError(): Partial<NoteEditorErrorBoundaryState> {
    return { hasError: true }
  }

  static getDerivedStateFromProps(
    props: NoteEditorErrorBoundaryProps,
    state: NoteEditorErrorBoundaryState
  ): Partial<NoteEditorErrorBoundaryState> | null {
    if (state.hasError && state.failedKey !== null && state.failedKey !== props.resetKey) {
      return { hasError: false, failedKey: null }
    }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    log.error('Failed to mount embedded canvas note editor', {
      noteId: this.props.resetKey,
      error,
      componentStack: info.componentStack
    })
    this.setState({ failedKey: this.props.resetKey })
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return this.props.fallback
    }
    return this.props.children
  }
}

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
  const preview = <CanvasNoteBody markdown={note?.body ?? ''} noteId={noteId} />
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
          <NoteEditorErrorBoundary resetKey={noteId} fallback={preview}>
            <Suspense fallback={preview}>
              <LazyEmbeddedNoteEditor noteId={noteId} />
            </Suspense>
          </NoteEditorErrorBoundary>
        ) : (
          preview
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
