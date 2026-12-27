/**
 * Backlinks (`Used in`) list for a canonical PDF highlight (Paper C4, #1726, #8042).
 *
 * Shared by both `PdfHighlightPopover` and `PdfHighlightCard` (Highlights inspector)
 * so every note and canvas referencing `memry://pdf-highlight/<id>` is one click away.
 */

import { useCallback, useEffect, useState } from 'react'
import { FileText, Link2, PenTool } from '@/lib/icons'
import { useTabActionsOptional } from '@/contexts/tabs'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { onNoteLinksChanged } from '@/services/notes-service'
import { onCanvasUpdated } from '@/services/canvas-service'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlightUsageView
} from '@/services/pdf-highlights-service'

interface PdfUsedInSectionProps {
  highlightId: string
  /** `popover` renders a compact menu section; `card` renders a quiet collapsible footer. */
  variant: 'popover' | 'card'
  /** Optional callback invoked after navigating to a referencing note or canvas. */
  onNavigate?: () => void
}

export function usePdfHighlightUsage(
  highlightId: string | null,
  enabled = true
): {
  readonly usage: PdfHighlightUsageView | null
  readonly loading: boolean
} {
  const [state, setState] = useState<{
    id: string | null
    usage: PdfHighlightUsageView | null
  }>({ id: null, usage: null })

  const load = useCallback((id: string) => {
    void pdfHighlightsService
      .usedIn(id)
      .then((usage) => {
        setState({ id, usage })
      })
      .catch(() => {
        setState({
          id,
          usage: { notes: [], canvases: [], totalCount: 0, redacted: false }
        })
      })
  }, [])

  useEffect(() => {
    if (!highlightId || !enabled) return undefined
    load(highlightId)
    const reload = () => load(highlightId)
    const offs = [
      onNoteLinksChanged(reload),
      onCanvasUpdated(reload),
      onPdfHighlightChanged((event) => {
        if (!event.highlightId || event.highlightId === highlightId) reload()
      })
    ]
    return () => {
      for (const off of offs) off()
    }
  }, [highlightId, enabled, load])

  if (!highlightId || state.id !== highlightId) {
    return { usage: null, loading: enabled && highlightId !== null }
  }
  return { usage: state.usage, loading: false }
}

export function PdfUsedInSection({
  highlightId,
  variant,
  onNavigate
}: PdfUsedInSectionProps): React.JSX.Element | null {
  const { t } = useT('notes')
  const tabActions = useTabActionsOptional()
  const { usage, loading } = usePdfHighlightUsage(highlightId, true)
  const [expanded, setExpanded] = useState(variant === 'popover')

  const openNote = (noteId: string, title: string) => {
    tabActions?.openTab({
      type: 'note',
      title: title || 'Note',
      icon: 'file-text',
      path: `/notes/${noteId}`,
      entityId: noteId,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
    onNavigate?.()
  }

  const openCanvas = (canvasId: string, title: string | null) => {
    tabActions?.openTab({
      type: 'canvas',
      title: title || t('pdfAnnotations.usedIn.untitledCanvas'),
      icon: 'pen-tool',
      path: `/canvas/${canvasId}`,
      entityId: canvasId,
      isPinned: false,
      isModified: false,
      isPreview: false,
      isDeleted: false
    })
    onNavigate?.()
  }

  if (usage?.redacted) return null
  if (!loading && (!usage || usage.totalCount === 0)) {
    if (variant === 'card') return null
    return (
      <div data-testid="pdf-used-in-empty" className="px-2.5 py-1.5 text-xs text-muted-foreground">
        {t('pdfAnnotations.usedIn.empty')}
      </div>
    )
  }

  if (variant === 'card') {
    const total = usage?.totalCount ?? 0
    if (total === 0) return null
    return (
      <div data-testid="pdf-card-used-in" className="mt-2 border-t border-border/70 pt-2">
        <button
          type="button"
          data-testid="pdf-card-used-in-toggle"
          aria-expanded={expanded}
          onClick={(event) => {
            event.stopPropagation()
            setExpanded((prev) => !prev)
          }}
          className="flex w-full items-center gap-1.5 rounded text-start text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <Link2 className="h-3 w-3 shrink-0" />
          <span>{t('pdfAnnotations.usedIn.countLabel', { count: total })}</span>
        </button>

        {expanded && usage && (
          <ul data-testid="pdf-used-in-list" className="mt-1.5 flex flex-col gap-0.5">
            {usage.notes.map((note) => (
              <li key={`note:${note.noteId}`}>
                <button
                  type="button"
                  data-testid="pdf-used-in-item"
                  data-ref-kind="note"
                  data-ref-id={note.noteId}
                  onClick={(event) => {
                    event.stopPropagation()
                    openNote(note.noteId, note.title)
                  }}
                  className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-start text-xs text-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                >
                  <FileText className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{note.title}</span>
                </button>
              </li>
            ))}
            {usage.canvases.map((canvas) => (
              <li key={`canvas:${canvas.canvasId}`}>
                <button
                  type="button"
                  data-testid="pdf-used-in-item"
                  data-ref-kind="canvas"
                  data-ref-id={canvas.canvasId}
                  onClick={(event) => {
                    event.stopPropagation()
                    openCanvas(canvas.canvasId, canvas.title)
                  }}
                  className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-start text-xs text-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
                >
                  <PenTool className="h-3 w-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {canvas.title || t('pdfAnnotations.usedIn.untitledCanvas')}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <div data-testid="pdf-popover-used-in" className="px-2 py-1.5">
      <div className="mb-1 flex items-center justify-between px-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        <span>{t('pdfAnnotations.usedIn.heading')}</span>
        {usage && <span className="tabular-nums">{usage.totalCount}</span>}
      </div>
      {loading && !usage ? (
        <p className="px-0.5 py-1 text-xs text-muted-foreground">
          {t('pdfAnnotations.usedIn.loading')}
        </p>
      ) : (
        <ul
          data-testid="pdf-used-in-list"
          className={cn('flex max-h-32 flex-col gap-0.5 overflow-y-auto')}
        >
          {usage?.notes.map((note) => (
            <li key={`note:${note.noteId}`}>
              <button
                type="button"
                data-testid="pdf-used-in-item"
                data-ref-kind="note"
                data-ref-id={note.noteId}
                onClick={() => openNote(note.noteId, note.title)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-[12px] text-popover-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{note.title}</span>
              </button>
            </li>
          ))}
          {usage?.canvases.map((canvas) => (
            <li key={`canvas:${canvas.canvasId}`}>
              <button
                type="button"
                data-testid="pdf-used-in-item"
                data-ref-kind="canvas"
                data-ref-id={canvas.canvasId}
                onClick={() => openCanvas(canvas.canvasId, canvas.title)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-[12px] text-popover-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
              >
                <PenTool className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">
                  {canvas.title || t('pdfAnnotations.usedIn.untitledCanvas')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
