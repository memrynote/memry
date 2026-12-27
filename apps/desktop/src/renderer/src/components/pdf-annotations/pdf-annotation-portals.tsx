/**
 * Portal host for the active PDF annotation floating surface (selection toolbar,
 * area-draft confirm toolbar, independent comment composer, or click-highlight popover).
 *
 * Mounted on `document.body` so embedded `/pdf` scrollers (`overflow-y-auto
 * overflow-x-hidden`) and standalone panes never clip floating controls.
 */

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { PdfAreaConfirmToolbar } from './pdf-area-confirm-toolbar'
import { PdfCommentComposer } from './pdf-comment-composer'
import { PdfHighlightPopover } from './pdf-highlight-popover'
import { PdfSelectionToolbar } from './pdf-selection-toolbar'
import type { PdfHighlight } from '@/services/pdf-highlights-service'
import type { UsePdfAnnotationsResult } from './use-pdf-annotations'

interface PdfAnnotationPortalsProps {
  annotations: UsePdfAnnotationsResult
  onAddToNote?: (highlight: PdfHighlight) => void
  onAddToCanvas?: (highlight: PdfHighlight) => void
  onDeleteHighlight?: (highlightId: string) => void
}

export function PdfAnnotationPortals({
  annotations,
  onAddToNote,
  onAddToCanvas,
  onDeleteHighlight
}: PdfAnnotationPortalsProps): React.JSX.Element | null {
  const { interaction, selectedHighlight, dismiss } = annotations

  useEffect(() => {
    if (interaction.kind === 'idle') return undefined
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('[data-pdf-annotation-ui="true"]')) return
      if (target.closest('[data-testid="pdf-highlight-rect"]')) return
      if (target.closest('[data-testid="pdf-area-highlight-rect"]')) return
      if (target.closest('[data-testid="pdf-highlight-comment-badge"]')) return
      dismiss()
    }
    window.addEventListener('pointerdown', handlePointerDown, true)
    return () => window.removeEventListener('pointerdown', handlePointerDown, true)
  }, [interaction.kind, dismiss])

  if (interaction.kind === 'idle' || typeof document === 'undefined') {
    return null
  }

  let content: React.JSX.Element | null = null

  if (interaction.kind === 'selecting') {
    content = (
      <PdfSelectionToolbar
        anchor={interaction.selection.viewportAnchor}
        onSelectColor={(color) => void annotations.selectColor(color)}
        onStartComment={annotations.startCommentFromSelection}
        onCopyText={() => void annotations.copySelectedText()}
        onDismiss={dismiss}
      />
    )
  } else if (interaction.kind === 'area-draft') {
    content = (
      <PdfAreaConfirmToolbar
        color={interaction.color}
        anchor={interaction.viewportAnchor}
        onSelectColor={annotations.setAreaDraftColor}
        onStartComment={annotations.startCommentFromAreaDraft}
        onConfirm={() => void annotations.confirmAreaDraft()}
        onCancel={dismiss}
      />
    )
  } else if (interaction.kind === 'composing-new') {
    content = (
      <PdfCommentComposer
        mode="new"
        page={interaction.payload.page}
        anchor={interaction.payload.viewportAnchor}
        draft={interaction.draft}
        hasSavedComment={false}
        saving={interaction.saving}
        error={interaction.error}
        onDraftChange={annotations.setComposerDraft}
        onSubmit={() => void annotations.submitComposer()}
        onCancel={dismiss}
        onCopyDraft={() => void annotations.copyComposerDraft()}
      />
    )
  } else if (interaction.kind === 'inspecting' && selectedHighlight) {
    content = (
      <PdfHighlightPopover
        highlight={{
          id: selectedHighlight.id,
          color: selectedHighlight.color,
          page: selectedHighlight.page,
          quote: selectedHighlight.quote,
          comment: selectedHighlight.comment
        }}
        anchor={interaction.anchor}
        onRecolor={(color) => void annotations.recolorHighlight(color)}
        onEditComment={annotations.openCommentEditor}
        onAddToNote={
          onAddToNote
            ? () => {
                dismiss()
                onAddToNote(selectedHighlight)
              }
            : undefined
        }
        onAddToCanvas={
          onAddToCanvas
            ? () => {
                dismiss()
                onAddToCanvas(selectedHighlight)
              }
            : undefined
        }
        onCopyText={() => void annotations.copyHighlightQuote()}
        onCopyLink={() => void annotations.copyHighlightLink()}
        onDeleteHighlight={() => {
          if (onDeleteHighlight) {
            onDeleteHighlight(selectedHighlight.id)
          } else {
            void annotations.deleteHighlight()
          }
        }}
        onDismiss={dismiss}
      />
    )
  } else if (interaction.kind === 'editing-comment') {
    content = (
      <PdfCommentComposer
        mode="edit"
        page={interaction.page}
        anchor={interaction.anchor}
        draft={interaction.draft}
        hasSavedComment={interaction.hasSavedComment}
        saving={interaction.saving}
        error={interaction.error}
        onDraftChange={annotations.setComposerDraft}
        onSubmit={() => void annotations.submitComposer()}
        onCancel={dismiss}
        onDeleteComment={() => void annotations.deleteComment()}
        onCopyDraft={() => void annotations.copyComposerDraft()}
      />
    )
  }

  if (!content) return null
  return createPortal(content, document.body)
}
