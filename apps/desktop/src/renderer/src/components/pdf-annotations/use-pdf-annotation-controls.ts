/**
 * Companion hook to `usePdfAnnotations` owning the #8042 modal workflows so
 * `use-pdf-annotations.ts` stays well under the 800-line ceiling:
 * - Add-to-note target picker (`G1`)
 * - Deletion impact confirmation with referencing notes & canvases (`E2`, `E3`)
 * - Local-only / sync-enable confirmation dialogs (`H6` States 1 & 3)
 * - Changed-PDF / ambiguous / unplaced passage anchor recovery (`E4`, `E5`, `H4` State 3)
 */

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import type { PdfAnchorMatchResult } from '@memry/contracts/pdf-highlight-anchor'
import { extractErrorMessage } from '@/lib/ipc-error'
import { useT } from '@memry/i18n/renderer'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlight,
  type PdfHighlightResolvedSourceView,
  type PdfHighlightSourcePrivacyView,
  type PdfHighlightUsageView
} from '@/services/pdf-highlights-service'
import { matchHighlightInPdfDocument } from './pdf-anchor-recovery'
import type { UsePdfAnnotationsResult } from './use-pdf-annotations'

export interface PendingDeleteImpact {
  readonly highlight: PdfHighlight
  readonly usage: PdfHighlightUsageView
}

export interface PendingAnchorRecovery {
  readonly highlight: PdfHighlight
  readonly matchResult: PdfAnchorMatchResult | null
}

export interface UsePdfAnnotationControlsResult {
  readonly sourcePrivacy: PdfHighlightSourcePrivacyView
  readonly addToNoteTarget: PdfHighlight | null
  readonly addToCanvasTarget: PdfHighlight | null
  readonly pendingDeleteImpact: PendingDeleteImpact | null
  readonly deletingImpact: boolean
  readonly privacyDialog: 'keep-local' | 'enable-sync' | null
  readonly privacySubmitting: boolean
  readonly pendingRecovery: PendingAnchorRecovery | null
  readonly openAddToNote: (highlight: PdfHighlight) => void
  readonly closeAddToNote: () => void
  readonly openAddToCanvas: (highlight: PdfHighlight) => void
  readonly closeAddToCanvas: () => void
  readonly requestDeleteHighlight: (highlightId: string) => Promise<void>
  readonly confirmDeleteImpact: () => Promise<void>
  readonly cancelDeleteImpact: () => void
  readonly openKeepLocalDialog: () => void
  readonly openEnableSyncDialog: () => void
  readonly closePrivacyDialog: () => void
  readonly confirmKeepLocal: () => Promise<void>
  readonly confirmEnableSync: () => Promise<void>
  readonly openAnchorRecovery: (
    highlight: PdfHighlight,
    pdfDocument: PdfDocumentProxy | null
  ) => Promise<PdfAnchorMatchResult | null>
  readonly closeAnchorRecovery: () => void
}

export function usePdfAnnotationControls(
  annotations: UsePdfAnnotationsResult
): UsePdfAnnotationControlsResult {
  const { t } = useT('notes')
  const resolvedSource: PdfHighlightResolvedSourceView | null = annotations.resolvedSource

  const [privacyOverride, setPrivacyOverride] = useState<{
    sourceKey: string
    privacy: PdfHighlightSourcePrivacyView
  } | null>(null)
  const [addToNoteTarget, setAddToNoteTarget] = useState<PdfHighlight | null>(null)
  const [addToCanvasTarget, setAddToCanvasTarget] = useState<PdfHighlight | null>(null)
  const [pendingDeleteImpact, setPendingDeleteImpact] = useState<PendingDeleteImpact | null>(null)
  const [deletingImpact, setDeletingImpact] = useState(false)
  const [privacyDialog, setPrivacyDialog] = useState<'keep-local' | 'enable-sync' | null>(null)
  const [privacySubmitting, setPrivacySubmitting] = useState(false)
  const [pendingRecovery, setPendingRecovery] = useState<PendingAnchorRecovery | null>(null)

  const sourceKey = resolvedSource
    ? `${resolvedSource.sourceKind}:${resolvedSource.sourceId}`
    : null

  const sourcePrivacy: PdfHighlightSourcePrivacyView =
    sourceKey && privacyOverride?.sourceKey === sourceKey
      ? privacyOverride.privacy
      : (resolvedSource?.privacy ?? 'syncable')

  // Refresh source privacy when another tab or settings changes it.
  useEffect(() => {
    if (!resolvedSource || !sourceKey) return undefined
    let cancelled = false
    const unsubscribe = onPdfHighlightChanged((event) => {
      if (event.reason !== 'privacy_changed') return
      if (
        event.sourceId &&
        (event.sourceKind !== resolvedSource.sourceKind ||
          event.sourceId !== resolvedSource.sourceId)
      ) {
        return
      }
      void pdfHighlightsService
        .sourcePrivacy({
          sourceKind: resolvedSource.sourceKind,
          sourceId: resolvedSource.sourceId,
          ownerNoteId: resolvedSource.ownerNoteId
        })
        .then((nextPrivacy) => {
          if (!cancelled) setPrivacyOverride({ sourceKey, privacy: nextPrivacy })
        })
        .catch(() => null)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [resolvedSource, sourceKey])

  const openAddToNote = useCallback((highlight: PdfHighlight) => {
    setAddToNoteTarget(highlight)
  }, [])

  const closeAddToNote = useCallback(() => {
    setAddToNoteTarget(null)
  }, [])

  const openAddToCanvas = useCallback((highlight: PdfHighlight) => {
    setAddToCanvasTarget(highlight)
  }, [])

  const closeAddToCanvas = useCallback(() => {
    setAddToCanvasTarget(null)
  }, [])

  const requestDeleteHighlight = useCallback(
    async (highlightId: string) => {
      const highlight = annotations.highlights.find((item) => item.id === highlightId)
      if (!highlight) {
        await annotations.deleteHighlightById(highlightId)
        return
      }
      try {
        const usage = await pdfHighlightsService.usedIn(highlightId)
        if (usage && usage.totalCount > 0) {
          annotations.dismiss()
          setPendingDeleteImpact({ highlight, usage })
          return
        }
      } catch {
        // Fall through to normal delete when usage query is unavailable.
      }
      await annotations.deleteHighlightById(highlightId)
    },
    [annotations]
  )

  const { deleteHighlightById } = annotations
  const confirmDeleteImpact = useCallback(async () => {
    if (!pendingDeleteImpact || deletingImpact) return
    setDeletingImpact(true)
    const id = pendingDeleteImpact.highlight.id
    await deleteHighlightById(id).then(
      () => {
        setPendingDeleteImpact(null)
        setDeletingImpact(false)
      },
      (err: unknown) => {
        setDeletingImpact(false)
        throw err
      }
    )
  }, [pendingDeleteImpact, deletingImpact, deleteHighlightById])

  const cancelDeleteImpact = useCallback(() => {
    setPendingDeleteImpact(null)
  }, [])

  const openKeepLocalDialog = useCallback(() => {
    setPrivacyDialog('keep-local')
  }, [])

  const openEnableSyncDialog = useCallback(() => {
    setPrivacyDialog('enable-sync')
  }, [])

  const closePrivacyDialog = useCallback(() => {
    setPrivacyDialog(null)
  }, [])

  const confirmKeepLocal = useCallback(async () => {
    if (!resolvedSource || !sourceKey || privacySubmitting) return
    setPrivacySubmitting(true)
    try {
      const result = await pdfHighlightsService.setSourceLocalOnly({
        sourceKind: resolvedSource.sourceKind,
        sourceId: resolvedSource.sourceId,
        ownerNoteId: resolvedSource.ownerNoteId,
        localOnly: true
      })
      setPrivacyOverride({ sourceKey, privacy: 'local_only' })
      setPrivacyDialog(null)
      toast.success(
        result.cancelledTotalCount > 0
          ? t('pdfAnnotations.privacy.keptLocalWithCancelledToast', {
              count: result.cancelledTotalCount
            })
          : t('pdfAnnotations.privacy.keptLocalToast')
      )
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.privacy.updateFailed')))
    } finally {
      setPrivacySubmitting(false)
    }
  }, [resolvedSource, sourceKey, privacySubmitting, t])

  const confirmEnableSync = useCallback(async () => {
    if (!resolvedSource || !sourceKey || privacySubmitting) return
    setPrivacySubmitting(true)
    try {
      const result = await pdfHighlightsService.setSourceLocalOnly({
        sourceKind: resolvedSource.sourceKind,
        sourceId: resolvedSource.sourceId,
        ownerNoteId: resolvedSource.ownerNoteId,
        localOnly: false
      })
      setPrivacyOverride({ sourceKey, privacy: 'syncable' })
      setPrivacyDialog(null)
      toast.success(
        t('pdfAnnotations.privacy.syncEnabledToast', {
          count: result.queuedHighlightCount
        })
      )
    } catch (error) {
      toast.error(extractErrorMessage(error, t('pdfAnnotations.privacy.updateFailed')))
    } finally {
      setPrivacySubmitting(false)
    }
  }, [resolvedSource, sourceKey, privacySubmitting, t])

  const openAnchorRecovery = useCallback(
    async (
      highlight: PdfHighlight,
      pdfDocument: PdfDocumentProxy | null
    ): Promise<PdfAnchorMatchResult | null> => {
      if (!pdfDocument) {
        setPendingRecovery({ highlight, matchResult: null })
        return null
      }
      const matchResult = await matchHighlightInPdfDocument(highlight, pdfDocument)
      setPendingRecovery({ highlight, matchResult })
      return matchResult
    },
    []
  )

  const closeAnchorRecovery = useCallback(() => {
    setPendingRecovery(null)
  }, [])

  return {
    sourcePrivacy,
    addToNoteTarget,
    addToCanvasTarget,
    pendingDeleteImpact,
    deletingImpact,
    privacyDialog,
    privacySubmitting,
    pendingRecovery,
    openAddToNote,
    closeAddToNote,
    openAddToCanvas,
    closeAddToCanvas,
    requestDeleteHighlight,
    confirmDeleteImpact,
    cancelDeleteImpact,
    openKeepLocalDialog,
    openEnableSyncDialog,
    closePrivacyDialog,
    confirmKeepLocal,
    confirmEnableSync,
    openAnchorRecovery,
    closeAnchorRecovery
  }
}
