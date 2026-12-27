/**
 * Shared dialog host for PDF annotation citation, deletion-impact, privacy,
 * and anchor-recovery workflows (`G1`, `E2`, `E4`, `E5`, `E6`, `H4`, `H6`).
 *
 * Mounted once by both `PdfViewer` and `EmbeddedPdfPreview`.
 */

import type {
  PdfHighlight,
  PdfHighlightResolvedSourceView
} from '@/services/pdf-highlights-service'
import { PdfAddToCanvasDialog } from './pdf-add-to-canvas-dialog'
import { PdfAddToNoteDialog } from './pdf-add-to-note-dialog'
import {
  PdfEnableSyncDialog,
  PdfHighlightDeleteDialog,
  PdfKeepLocalDialog
} from './pdf-privacy-dialogs'
import { PdfAnchorRecoveryDialog } from './pdf-recovery-dialogs'
import type { UsePdfAnnotationControlsResult } from './use-pdf-annotation-controls'

interface PdfAnnotationDialogsProps {
  resolvedSource: PdfHighlightResolvedSourceView | null
  controls: UsePdfAnnotationControlsResult
  onHighlightRelocated?: (updated: PdfHighlight) => void
  onFindPassage?: (query: string) => void
}

export function PdfAnnotationDialogs({
  resolvedSource,
  controls,
  onHighlightRelocated,
  onFindPassage
}: PdfAnnotationDialogsProps): React.JSX.Element {
  const sourceFilename = resolvedSource?.sourceFilename ?? 'PDF'
  const sourceInput = resolvedSource
    ? {
        sourceKind: resolvedSource.sourceKind,
        sourceId: resolvedSource.sourceId,
        ownerNoteId: resolvedSource.ownerNoteId
      }
    : null

  return (
    <>
      <PdfAddToNoteDialog
        highlight={controls.addToNoteTarget}
        sourcePrivacy={controls.sourcePrivacy}
        sourceNoteId={resolvedSource?.ownerNoteId ?? resolvedSource?.sourceId ?? null}
        onClose={controls.closeAddToNote}
      />

      <PdfAddToCanvasDialog
        highlight={controls.addToCanvasTarget}
        sourcePrivacy={controls.sourcePrivacy}
        onClose={controls.closeAddToCanvas}
      />

      <PdfHighlightDeleteDialog
        target={controls.pendingDeleteImpact}
        deleting={controls.deletingImpact}
        onConfirm={() => void controls.confirmDeleteImpact()}
        onCancel={controls.cancelDeleteImpact}
      />

      <PdfKeepLocalDialog
        open={controls.privacyDialog === 'keep-local'}
        sourceFilename={sourceFilename}
        submitting={controls.privacySubmitting}
        onConfirm={() => void controls.confirmKeepLocal()}
        onCancel={controls.closePrivacyDialog}
      />

      <PdfEnableSyncDialog
        open={controls.privacyDialog === 'enable-sync'}
        source={sourceInput}
        sourceFilename={sourceFilename}
        submitting={controls.privacySubmitting}
        onConfirm={() => void controls.confirmEnableSync()}
        onCancel={controls.closePrivacyDialog}
      />

      <PdfAnchorRecoveryDialog
        highlight={controls.pendingRecovery?.highlight ?? null}
        matchResult={controls.pendingRecovery?.matchResult ?? null}
        currentSourceHash={resolvedSource?.sourceHash ?? null}
        onRelocated={(updated) => onHighlightRelocated?.(updated)}
        onFindPassage={onFindPassage}
        onClose={controls.closeAnchorRecovery}
      />
    </>
  )
}
