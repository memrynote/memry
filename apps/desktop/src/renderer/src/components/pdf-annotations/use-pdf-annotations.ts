/**
 * Shared hook owning canonical PDF highlight state, persistence, undo toasts,
 * and floating interaction transitions for both embedded `/pdf` blocks and the
 * standalone `PdfViewer` (#1726, #6322).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { pdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import { useT } from '@memry/i18n/renderer'
import { extractErrorMessage } from '@/lib/ipc-error'
import { createLogger } from '@/lib/logger'
import {
  onPdfHighlightChanged,
  pdfHighlightsService,
  type PdfHighlight,
  type PdfHighlightResolvedSourceView
} from '@/services/pdf-highlights-service'
import type { PdfHighlightColor } from './palette'
import { extractSelectionFromPage, type FloatingAnchorRect } from './selection-geometry'
import {
  beginEditComment,
  beginInspect,
  beginNewComment,
  beginSelection,
  IDLE_INTERACTION,
  markSaveError,
  markSaving,
  updateDraft,
  type PdfAnnotationInteraction
} from './state'

const log = createLogger('PdfAnnotations')

export type PdfAnnotationSourceInput =
  | { readonly kind: 'file_note'; readonly fileId: string; readonly filename?: string }
  | {
      readonly kind: 'attachment'
      readonly noteId: string
      readonly url: string
      readonly filename?: string
    }

function sourceInputKey(source: PdfAnnotationSourceInput | null | undefined): string | null {
  if (!source) return null
  if (source.kind === 'file_note') return `file_note:${source.fileId}`
  return `attachment:${source.noteId}:${source.url}`
}

function upsertHighlight(list: readonly PdfHighlight[], item: PdfHighlight): PdfHighlight[] {
  const index = list.findIndex((existing) => existing.id === item.id)
  if (index === -1) {
    return [...list, item].toSorted((a, b) =>
      a.page !== b.page ? a.page - b.page : a.createdAt - b.createdAt
    )
  }
  const next = list.slice()
  next[index] = item
  return next
}

function clearBrowserSelection(): void {
  try {
    window.getSelection()?.removeAllRanges()
  } catch {
    // Ignore selection clearing errors in headless/jsdom contexts.
  }
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch (error) {
    log.warn('clipboard write failed', error)
    return false
  }
}

export interface UsePdfAnnotationsResult {
  readonly resolvedSource: PdfHighlightResolvedSourceView | null
  readonly highlights: readonly PdfHighlight[]
  readonly highlightsByPage: ReadonlyMap<number, readonly PdfHighlight[]>
  readonly interaction: PdfAnnotationInteraction
  readonly selectedHighlight: PdfHighlight | null
  readonly selectedHighlightId: string | null
  readonly captureSelection: (
    pageElement: HTMLElement,
    pageNumber: number,
    viewerRotation?: number
  ) => void
  readonly selectColor: (color: PdfHighlightColor) => Promise<void>
  readonly startCommentFromSelection: () => void
  readonly copySelectedText: () => Promise<void>
  readonly openHighlightPopover: (
    highlightId: string,
    page: number,
    anchor: FloatingAnchorRect
  ) => void
  readonly recolorHighlight: (color: PdfHighlightColor) => Promise<void>
  readonly openCommentEditor: () => void
  readonly setComposerDraft: (value: string) => void
  readonly submitComposer: () => Promise<void>
  readonly deleteComment: () => Promise<void>
  readonly copyComposerDraft: () => Promise<void>
  readonly copyHighlightQuote: () => Promise<void>
  readonly copyHighlightLink: () => Promise<void>
  readonly deleteHighlight: () => Promise<void>
  readonly dismiss: () => void
}

export function usePdfAnnotations(
  source: PdfAnnotationSourceInput | null | undefined
): UsePdfAnnotationsResult {
  const { t } = useT('notes')
  const key = sourceInputKey(source)

  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [resolvedSourceState, setResolvedSourceState] =
    useState<PdfHighlightResolvedSourceView | null>(null)
  const [highlightsState, setHighlightsState] = useState<PdfHighlight[]>([])
  const [lastColor, setLastColor] = useState<PdfHighlightColor>('yellow')
  const [interactionState, setInteractionState] = useState<{
    key: string | null
    value: PdfAnnotationInteraction
  }>({ key: null, value: IDLE_INTERACTION })

  const isCurrent = key !== null && loadedKey === key
  const resolvedSource = isCurrent ? resolvedSourceState : null
  const highlights = useMemo(() => (isCurrent ? highlightsState : []), [isCurrent, highlightsState])
  const interaction = interactionState.key === key ? interactionState.value : IDLE_INTERACTION

  const setInteraction = useCallback(
    (
      next:
        | PdfAnnotationInteraction
        | ((prev: PdfAnnotationInteraction) => PdfAnnotationInteraction)
    ) => {
      setInteractionState((prev) => {
        const current = prev.key === key ? prev.value : IDLE_INTERACTION
        const value = typeof next === 'function' ? next(current) : next
        return { key, value }
      })
    },
    [key]
  )

  const resolvedRef = useRef<PdfHighlightResolvedSourceView | null>(null)
  const sourceRef = useRef<PdfAnnotationSourceInput | null | undefined>(source)
  const highlightsRef = useRef<PdfHighlight[]>(highlights)
  const interactionRef = useRef<PdfAnnotationInteraction>(interaction)
  useLayoutEffect(() => {
    resolvedRef.current = resolvedSource
    sourceRef.current = source
    highlightsRef.current = highlights
    interactionRef.current = interaction
  })

  // Resolve canonical source identity + load highlights whenever the PDF source changes.
  useEffect(() => {
    const activeSource = sourceRef.current
    if (!key || !activeSource) {
      return undefined
    }

    let cancelled = false

    const resolveInput =
      activeSource.kind === 'file_note'
        ? { kind: 'file_note' as const, fileId: activeSource.fileId }
        : { kind: 'attachment' as const, noteId: activeSource.noteId, url: activeSource.url }

    void pdfHighlightsService
      .resolveSource(resolveInput)
      .then(async (resolved) => {
        if (cancelled) return
        const list = await pdfHighlightsService.list({
          sourceKind: resolved.sourceKind,
          sourceId: resolved.sourceId
        })
        if (!cancelled) {
          setLoadedKey(key)
          setResolvedSourceState(resolved)
          setHighlightsState(list)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          log.warn('failed to resolve PDF highlight source', error)
          setLoadedKey(key)
          setResolvedSourceState(null)
          setHighlightsState([])
        }
      })

    return () => {
      cancelled = true
    }
  }, [key])

  // Stay in sync with highlights changed from another tab, embedded block, or inbound sync.
  useEffect(() => {
    if (!resolvedSource) return undefined
    const targetKind = resolvedSource.sourceKind
    const targetId = resolvedSource.sourceId
    let cancelled = false

    const reload = () => {
      void pdfHighlightsService
        .list({ sourceKind: targetKind, sourceId: targetId })
        .then((list) => {
          if (!cancelled) setHighlightsState(list)
        })
        .catch((error: unknown) => {
          if (!cancelled) log.warn('failed to refresh PDF highlights', error)
        })
    }

    const unsubscribe = onPdfHighlightChanged((event) => {
      const affectsAll = event.reason === 'synced' || event.reason === 'reconciled'
      const matchesSource = event.sourceKind === targetKind && event.sourceId === targetId
      if (affectsAll || matchesSource) {
        reload()
      }
    })

    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [resolvedSource])

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, PdfHighlight[]>()
    for (const item of highlights) {
      const bucket = map.get(item.page)
      if (bucket) {
        bucket.push(item)
      } else {
        map.set(item.page, [item])
      }
    }
    return map
  }, [highlights])

  const selectedHighlight = useMemo(() => {
    if (interaction.kind === 'inspecting' || interaction.kind === 'editing-comment') {
      return highlights.find((item) => item.id === interaction.highlightId) ?? null
    }
    return null
  }, [highlights, interaction])

  const dismiss = useCallback(() => {
    setInteraction(IDLE_INTERACTION)
  }, [setInteraction])

  const captureSelection = useCallback(
    (pageElement: HTMLElement, pageNumber: number, viewerRotation = 0) => {
      if (!resolvedRef.current) return
      const extracted = extractSelectionFromPage(
        window.getSelection(),
        pageElement,
        pageNumber,
        viewerRotation
      )
      if (!extracted) return
      setInteraction(beginSelection(extracted))
    },
    [setInteraction]
  )

  const selectColor = useCallback(
    async (color: PdfHighlightColor) => {
      const current = interactionRef.current
      const target = resolvedRef.current
      if (current.kind !== 'selecting' || !target) return

      setLastColor(color)
      clearBrowserSelection()
      setInteraction(IDLE_INTERACTION)

      try {
        const created = await pdfHighlightsService.create({
          kind: 'text',
          color,
          sourceKind: target.sourceKind,
          sourceId: target.sourceId,
          ownerNoteId: target.ownerNoteId,
          sourceHash: target.sourceHash,
          sourceFilename: target.sourceFilename,
          page: current.selection.page,
          quote: current.selection.quote,
          prefix: current.selection.prefix,
          suffix: current.selection.suffix,
          rects: [...current.selection.rects]
        })
        setHighlightsState((prev) => upsertHighlight(prev, created))
      } catch (error) {
        log.error('failed to create PDF highlight', error)
        toast.error(extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedTitle')))
      }
    },
    [t, setInteraction]
  )

  const startCommentFromSelection = useCallback(() => {
    const current = interactionRef.current
    if (current.kind !== 'selecting') return
    clearBrowserSelection()
    setInteraction(beginNewComment(current.selection, lastColor))
  }, [lastColor, setInteraction])

  const copySelectedText = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'selecting') return
    const copied = await writeClipboard(current.selection.quote)
    clearBrowserSelection()
    setInteraction(IDLE_INTERACTION)
    if (copied) {
      toast.success(t('pdfAnnotations.toast.textCopied'))
    }
  }, [t, setInteraction])

  const openHighlightPopover = useCallback(
    (highlightId: string, page: number, anchor: FloatingAnchorRect) => {
      clearBrowserSelection()
      setInteraction(beginInspect(highlightId, page, anchor))
    },
    [setInteraction]
  )

  const recolorHighlight = useCallback(
    async (color: PdfHighlightColor) => {
      const current = interactionRef.current
      if (current.kind !== 'inspecting') return
      setLastColor(color)
      try {
        const updated = await pdfHighlightsService.recolor({
          id: current.highlightId,
          color
        })
        setHighlightsState((prev) => upsertHighlight(prev, updated))
      } catch (error) {
        log.error('failed to recolor PDF highlight', error)
        toast.error(extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedTitle')))
      }
    },
    [t]
  )

  const openCommentEditor = useCallback(() => {
    const current = interactionRef.current
    if (current.kind !== 'inspecting') return
    const existing = highlightsRef.current.find((item) => item.id === current.highlightId)
    if (!existing) return
    setInteraction(
      beginEditComment(existing.id, current.page, current.anchor, existing.comment ?? null)
    )
  }, [setInteraction])

  const setComposerDraft = useCallback(
    (value: string) => {
      setInteraction((prev) => updateDraft(prev, value))
    },
    [setInteraction]
  )

  const submitComposer = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind === 'composing-new') {
      const target = resolvedRef.current
      const trimmed = current.draft.trim()
      if (!target || !trimmed) return
      setInteraction((prev) => markSaving(prev))
      try {
        const created = await pdfHighlightsService.create({
          kind: 'text',
          color: current.color,
          sourceKind: target.sourceKind,
          sourceId: target.sourceId,
          ownerNoteId: target.ownerNoteId,
          sourceHash: target.sourceHash,
          sourceFilename: target.sourceFilename,
          page: current.selection.page,
          quote: current.selection.quote,
          prefix: current.selection.prefix,
          suffix: current.selection.suffix,
          rects: [...current.selection.rects],
          comment: trimmed
        })
        setHighlightsState((prev) => upsertHighlight(prev, created))
        setInteraction(IDLE_INTERACTION)
      } catch (error) {
        log.error('failed to save highlight with comment', error)
        const message = extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedHint'))
        setInteraction((prev) => markSaveError(prev, message))
      }
      return
    }

    if (current.kind === 'editing-comment') {
      const trimmed = current.draft.trim()
      const nextComment = trimmed.length > 0 ? trimmed : null
      setInteraction((prev) => markSaving(prev))
      try {
        const updated = await pdfHighlightsService.setComment({
          id: current.highlightId,
          comment: nextComment
        })
        setHighlightsState((prev) => upsertHighlight(prev, updated))
        setInteraction(IDLE_INTERACTION)
      } catch (error) {
        log.error('failed to update PDF highlight comment', error)
        const message = extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedHint'))
        setInteraction((prev) => markSaveError(prev, message))
      }
    }
  }, [t, setInteraction])

  const deleteComment = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'editing-comment') return
    const existing = highlightsRef.current.find((item) => item.id === current.highlightId)
    const previousComment = existing?.comment ?? null
    setInteraction((prev) => markSaving(prev))
    try {
      const updated = await pdfHighlightsService.setComment({
        id: current.highlightId,
        comment: null
      })
      setHighlightsState((prev) => upsertHighlight(prev, updated))
      setInteraction(IDLE_INTERACTION)
      if (previousComment) {
        toast(t('pdfAnnotations.toast.commentDeleted'), {
          action: {
            label: t('pdfAnnotations.toast.undo'),
            onClick: () => {
              void pdfHighlightsService
                .setComment({ id: current.highlightId, comment: previousComment })
                .then((restored) => {
                  setHighlightsState((prev) => upsertHighlight(prev, restored))
                })
                .catch((error: unknown) => {
                  log.error('failed to undo PDF comment delete', error)
                  toast.error(
                    extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedTitle'))
                  )
                })
            }
          }
        })
      }
    } catch (error) {
      log.error('failed to delete PDF comment', error)
      const message = extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedHint'))
      setInteraction((prev) => markSaveError(prev, message))
    }
  }, [t, setInteraction])

  const copyComposerDraft = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'composing-new' && current.kind !== 'editing-comment') return
    if (await writeClipboard(current.draft)) {
      toast.success(t('pdfAnnotations.toast.draftCopied'))
    }
  }, [t])

  const copyHighlightQuote = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'inspecting') return
    const existing = highlightsRef.current.find((item) => item.id === current.highlightId)
    if (!existing?.quote) return
    if (await writeClipboard(existing.quote)) {
      toast.success(t('pdfAnnotations.toast.textCopied'))
    }
    setInteraction(IDLE_INTERACTION)
  }, [t, setInteraction])

  const copyHighlightLink = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'inspecting') return
    if (await writeClipboard(pdfHighlightUri(current.highlightId))) {
      toast.success(t('pdfAnnotations.toast.linkCopied'))
    }
    setInteraction(IDLE_INTERACTION)
  }, [t, setInteraction])

  const deleteHighlight = useCallback(async () => {
    const current = interactionRef.current
    if (current.kind !== 'inspecting') return
    const id = current.highlightId
    setInteraction(IDLE_INTERACTION)
    try {
      await pdfHighlightsService.softDelete(id)
      setHighlightsState((prev) => prev.filter((item) => item.id !== id))
      toast(t('pdfAnnotations.toast.highlightDeleted'), {
        action: {
          label: t('pdfAnnotations.toast.undo'),
          onClick: () => {
            void pdfHighlightsService
              .undoDelete(id)
              .then((restored) => {
                setHighlightsState((prev) => upsertHighlight(prev, restored))
              })
              .catch((error: unknown) => {
                log.error('failed to undo PDF highlight delete', error)
                toast.error(
                  extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedTitle'))
                )
              })
          }
        }
      })
    } catch (error) {
      log.error('failed to delete PDF highlight', error)
      toast.error(extractErrorMessage(error, t('pdfAnnotations.composer.saveFailedTitle')))
    }
  }, [t, setInteraction])

  const selectedHighlightId =
    interaction.kind === 'inspecting' || interaction.kind === 'editing-comment'
      ? interaction.highlightId
      : null

  return {
    resolvedSource,
    highlights,
    highlightsByPage,
    interaction,
    selectedHighlight,
    selectedHighlightId,
    captureSelection,
    selectColor,
    startCommentFromSelection,
    copySelectedText,
    openHighlightPopover,
    recolorHighlight,
    openCommentEditor,
    setComposerDraft,
    submitComposer,
    deleteComment,
    copyComposerDraft,
    copyHighlightQuote,
    copyHighlightLink,
    deleteHighlight,
    dismiss
  }
}
