import { getI18n } from 'react-i18next'
/**
 * PDF Viewer Component
 *
 * Full-page PDF reading desk with navigation, zoom, thumbnail rail, in-PDF find
 * (`B2`), bidirectional Highlights & Comments inspector (`B4`, `B5`, `H1`),
 * Source Note bulk reading view (`B6`), and area highlights (`D1`-`D3`).
 *
 * @module components/viewers/pdf-viewer
 */

import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { extractErrorMessage } from '@/lib/ipc-error'
import { Document } from 'react-pdf'
import '@/lib/pdfjs-worker'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import { Loader2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useSettingsModalOptional } from '@/contexts/settings-modal-context'
import { useEditorSettings } from '@/hooks/use-editor-settings'
import { useTabEntityViewState } from '@/hooks/use-tab-entity-view-state'
import { useTabScrollRestore } from '@/hooks/use-tab-scroll-restore'
import {
  FILE_VIEW_STATE_KEYS,
  parseNullableScale,
  parseStoredPdfFitMode,
  parsePdfPage,
  parsePdfPageMode,
  parseRotation,
  parseViewerBoolean,
  pdfPageScrollKey,
  pdfSpreadPages,
  pdfSpreadStart,
  resolveLegacyFitMode,
  type StoredPdfFitMode,
  type PdfPageMode
} from '@/pages/file-view-state'
import { pdfHighlightsService, type PdfHighlight } from '@/services/pdf-highlights-service'
import { useT } from '@memry/i18n/renderer'
import { toMediaUrl } from '@/lib/memry-file-url'
import {
  needsAnchorRecovery,
  PdfAnnotatedPage,
  PdfAnnotationDialogs,
  PdfAnnotationPortals,
  PdfFindBar,
  PdfHighlightsInspector,
  PdfSourceNoteView,
  PdfThumbnailRail,
  PdfViewerToolbar,
  useDarkTheme,
  useOpenPdfHighlight,
  usePdfAnnotationControls,
  usePdfAnnotations,
  usePdfFind,
  usePdfHighlightBackOrigin,
  type PdfAnnotationSourceInput
} from '@/components/pdf-annotations'

// ============================================================================
// Types & Constants
// ============================================================================

interface PdfViewerProps {
  /** File path or URL to the PDF */
  src: string
  /** Canonical PDF annotation source identity when backed by a vault file or attachment. */
  annotationSource?: PdfAnnotationSourceInput | null
  /** Optional hook for #8042's Add-to-note target picker. */
  onAddHighlightToNote?: (highlight: PdfHighlight) => void
  /** CSS classes */
  className?: string
  /** Name shown at the start of the toolbar. Omitted outside the file page. */
  title?: string
  /** Badges rendered next to the title — the file's project chips. */
  chips?: React.ReactNode
  /** File-level actions for the end of the toolbar (the `...` menu). */
  actions?: React.ReactNode
}

const PDF_LOADING = (
  <div className="flex h-[600px] items-center justify-center">
    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
  </div>
)

const MIN_SCALE = 0.5
const MAX_SCALE = 3
const ZOOM_STEP = 0.25
const PAGE_VIEW_PADDING = 32
const SPREAD_GAP = 16

const clampScale = (value: number): number => Math.min(Math.max(value, MIN_SCALE), MAX_SCALE)
const columnsFor = (mode: PdfPageMode): number => (mode === 'single' ? 1 : 2)

// ============================================================================
// PDF Viewer Component
// ============================================================================

export function PdfViewer({
  src,
  annotationSource = null,
  onAddHighlightToNote,
  className,
  title,
  chips,
  actions
}: PdfViewerProps) {
  const { t: tPhaseF } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const settingsModal = useSettingsModalOptional()
  const openSettings = settingsModal?.open ?? (() => {})
  const annotations = usePdfAnnotations(annotationSource)
  const controls = usePdfAnnotationControls(annotations)
  const backOrigin = usePdfHighlightBackOrigin()
  const { returnToBackOrigin } = useOpenPdfHighlight()
  const pageScrollRef = useRef<HTMLDivElement>(null)
  const [numPages, setNumPages] = useState<number>(0)
  const [pdfDocument, setPdfDocument] = useState<PdfDocumentProxy | null>(null)
  const pdfRef = useRef<PdfDocumentProxy | null>(null)

  const [currentPage, setCurrentPage] = useTabEntityViewState<number>({
    key: FILE_VIEW_STATE_KEYS.pdfPage,
    defaultValue: 1,
    parse: parsePdfPage
  })
  const [focusHighlightId] = useTabEntityViewState<string | null>({
    key: FILE_VIEW_STATE_KEYS.pdfFocusHighlightId,
    defaultValue: null,
    parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined)
  })
  const [focusToken] = useTabEntityViewState<number>({
    key: FILE_VIEW_STATE_KEYS.pdfFocusToken,
    defaultValue: 0,
    parse: (raw) => (typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined)
  })
  const lastHandledFocusRef = useRef<string | null>(null)
  const [storedScale, setStoredScale] = useTabEntityViewState<number | null>({
    key: FILE_VIEW_STATE_KEYS.pdfScale,
    defaultValue: null,
    parse: parseNullableScale
  })
  const [storedFitMode, setStoredFitMode] = useTabEntityViewState<StoredPdfFitMode>({
    key: FILE_VIEW_STATE_KEYS.pdfFitMode,
    defaultValue: 'unset',
    parse: parseStoredPdfFitMode
  })
  const fitMode = resolveLegacyFitMode(storedFitMode, storedScale)
  const [pageMode, setPageMode] = useTabEntityViewState<PdfPageMode>({
    key: FILE_VIEW_STATE_KEYS.pdfPageMode,
    defaultValue: 'single',
    parse: parsePdfPageMode
  })
  const [scale, setScale] = useState(storedScale ?? 1)
  const fitModeRef = useRef(fitMode)
  const scaleRef = useRef(scale)
  useLayoutEffect(() => {
    fitModeRef.current = fitMode
    scaleRef.current = scale
  })

  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null)
  const [rotation, setRotation] = useTabEntityViewState<number>({
    key: FILE_VIEW_STATE_KEYS.pdfRotation,
    defaultValue: 0,
    parse: parseRotation
  })
  const [sidebarOpen, setSidebarOpen] = useTabEntityViewState<boolean>({
    key: FILE_VIEW_STATE_KEYS.pdfSidebarOpen,
    defaultValue: true,
    parse: parseViewerBoolean
  })
  const [error, setError] = useState<string | null>(null)
  const { settings: editorSettings, updateSettings: updateEditorSettings } = useEditorSettings()
  const adaptToTheme = editorSettings.pdfAdaptToTheme

  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [sourceNoteOpen, setSourceNoteOpen] = useState(false)
  const scrollSnapshotRef = useRef<{
    targetInspectorOpen: boolean
    scrollTop: number
    ratio: number
  } | null>(null)

  const spreadStart = pdfSpreadStart(currentPage, pageMode)
  const visiblePages = useMemo(
    () => (numPages > 0 ? pdfSpreadPages(spreadStart, pageMode, numPages) : [spreadStart]),
    [spreadStart, pageMode, numPages]
  )

  const getPageScrollEl = useCallback(() => pageScrollRef.current, [])
  useTabScrollRestore({
    getScrollElement: getPageScrollEl,
    key: pdfPageScrollKey(spreadStart)
  })

  const handleLoadSuccess = useCallback((pdf: PdfDocumentProxy) => {
    setNumPages(pdf.numPages)
    pdfRef.current = pdf
    setPdfDocument(pdf)
  }, [])

  const handleLoadError = useCallback((err: Error) => {
    setError(
      extractErrorMessage(
        err,
        getI18n().getFixedT(null, 'notes')('phaseF.componentsViewersPdfViewer.failedToLoadPdf')
      )
    )
  }, [])

  const goToPage = useCallback(
    (page: number) => {
      if (page >= 1 && page <= numPages) {
        setCurrentPage(pdfSpreadStart(page, pageMode))
      }
    },
    [numPages, pageMode, setCurrentPage]
  )

  const closeSourceNote = useCallback(() => setSourceNoteOpen(false), [])
  const pdfFind = usePdfFind({
    pdfDocument,
    numPages,
    onNavigateToPage: goToPage,
    onOpenFind: closeSourceNote
  })

  const stepSpread = useCallback(
    (direction: 1 | -1) => {
      const width = pdfSpreadPages(spreadStart, pageMode, numPages).length
      const target =
        direction === 1 ? spreadStart + width : pdfSpreadStart(spreadStart - 1, pageMode)
      if (target >= 1 && target <= numPages) setCurrentPage(target)
    },
    [spreadStart, pageMode, numPages, setCurrentPage]
  )

  const choosePageMode = useCallback(
    (mode: PdfPageMode) => {
      setPageMode(mode)
      setCurrentPage(pdfSpreadStart(spreadStart, mode))
    },
    [setPageMode, setCurrentPage, spreadStart]
  )

  useEffect(() => {
    const pdf = pdfRef.current
    if (!pdf || typeof pdf.getPage !== 'function') return undefined
    let cancelled = false
    void pdf
      .getPage(spreadStart)
      .then((page) => {
        if (cancelled) return
        const viewport = page.getViewport({ scale: 1 })
        setPageSize({ width: viewport.width, height: viewport.height })
      })
      .catch(() => {
        // Unmeasurable page keeps the current zoom.
      })
    return () => {
      cancelled = true
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- numPages re-measures once the document finishes loading into pdfRef
  }, [spreadStart, numPages])

  const applyScale = useCallback(
    (raw: number, options?: { persist?: boolean }) => {
      const next = clampScale(raw)
      scaleRef.current = next
      setScale(next)
      if (options?.persist !== false) setStoredScale(next)
    },
    [setStoredScale]
  )

  const computeFitScale = useCallback((): number | null => {
    const el = pageScrollRef.current
    if (!el || !pageSize || !fitMode) return null
    const quarterTurned = rotation % 180 !== 0
    const across = quarterTurned ? pageSize.height : pageSize.width
    const down = quarterTurned ? pageSize.width : pageSize.height

    if (fitMode === 'height') {
      const available = el.clientHeight - PAGE_VIEW_PADDING
      if (available <= 0 || down <= 0) return null
      return clampScale(available / down)
    }

    const columns = columnsFor(pageMode)
    const available = el.clientWidth - PAGE_VIEW_PADDING - SPREAD_GAP * (columns - 1)
    if (available <= 0 || across <= 0) return null
    return clampScale(available / (across * columns))
  }, [pageSize, rotation, fitMode, pageMode])

  useEffect(() => {
    const el = pageScrollRef.current
    if (!el) return undefined
    const fit = () => {
      if (!fitModeRef.current) return
      const fitted = computeFitScale()
      if (fitted !== null) applyScale(fitted, { persist: false })
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    return () => observer.disconnect()
  }, [computeFitScale, applyScale])

  const restorePreservedScroll = useCallback((expectedInspectorOpen: boolean) => {
    const snapshot = scrollSnapshotRef.current
    const el = pageScrollRef.current
    if (!snapshot || snapshot.targetInspectorOpen !== expectedInspectorOpen || !el) return
    scrollSnapshotRef.current = null
    if (el.scrollHeight > 0 && snapshot.ratio > 0) {
      el.scrollTop = Math.round(snapshot.ratio * el.scrollHeight)
    } else {
      el.scrollTop = snapshot.scrollTop
    }
  }, [])

  useLayoutEffect(() => {
    if (!scrollSnapshotRef.current) return undefined
    restorePreservedScroll(inspectorOpen)
    const frame = window.requestAnimationFrame(() => restorePreservedScroll(inspectorOpen))
    return () => window.cancelAnimationFrame(frame)
  }, [inspectorOpen, restorePreservedScroll])

  const snapshotScroll = useCallback((nextInspectorOpen: boolean) => {
    const el = pageScrollRef.current
    if (!el) return
    scrollSnapshotRef.current = {
      targetInspectorOpen: nextInspectorOpen,
      scrollTop: el.scrollTop,
      ratio: el.scrollHeight > 0 ? el.scrollTop / el.scrollHeight : 0
    }
  }, [])

  const toggleInspector = useCallback(() => {
    setInspectorOpen((open) => {
      snapshotScroll(!open)
      return !open
    })
  }, [snapshotScroll])

  const closeInspector = useCallback(() => {
    snapshotScroll(false)
    setInspectorOpen(false)
  }, [snapshotScroll])

  const handleJumpToHighlight = useCallback(
    (highlight: PdfHighlight) => {
      setSourceNoteOpen(false)
      if (needsAnchorRecovery(highlight, annotations.resolvedSource?.sourceHash)) {
        void controls.openAnchorRecovery(highlight, pdfDocument).then((result) => {
          if (result?.state === 'anchored' && result.best) {
            void pdfHighlightsService
              .relocate({
                id: highlight.id,
                sourceHash: annotations.resolvedSource?.sourceHash ?? undefined,
                page: result.best.page,
                rects: result.best.rects.length > 0 ? [...result.best.rects] : [...highlight.rects],
                anchorState: 'anchored'
              })
              .then((relocated) => {
                controls.closeAnchorRecovery()
                annotations.focusHighlight(relocated.id)
                goToPage(relocated.page)
                annotations.flashHighlight(relocated.id)
              })
              .catch(() => null)
          }
        })
        return
      }
      annotations.focusHighlight(highlight.id)
      goToPage(highlight.page)
      annotations.flashHighlight(highlight.id)
    },
    [annotations, controls, goToPage, pdfDocument]
  )

  const jumpToHighlightRef = useRef(handleJumpToHighlight)
  useEffect(() => {
    jumpToHighlightRef.current = handleJumpToHighlight
  }, [handleJumpToHighlight])

  // Deep-link / citation jump arrival (`C3`): navigate to exact page and flash
  // (or open anchor recovery if the PDF changed and passage is ambiguous/unplaced).
  useEffect(() => {
    if (!focusHighlightId || numPages <= 0) return undefined
    const target = annotations.highlights.find((item) => item.id === focusHighlightId)
    if (!target) return undefined
    const handleKey = `${focusHighlightId}:${focusToken}`
    if (lastHandledFocusRef.current === handleKey) return undefined
    lastHandledFocusRef.current = handleKey
    const rafId = window.requestAnimationFrame(() => {
      jumpToHighlightRef.current(target)
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [focusHighlightId, focusToken, numPages, annotations.highlights])

  const handleAddHighlightToNote = useCallback(
    (highlight: PdfHighlight) => {
      if (onAddHighlightToNote) {
        onAddHighlightToNote(highlight)
        return
      }
      controls.openAddToNote(highlight)
    },
    [onAddHighlightToNote, controls]
  )

  const handleFindPassageFromRecovery = useCallback(
    (query: string) => {
      setSourceNoteOpen(false)
      pdfFind.openFind()
      pdfFind.setFindQuery(query)
    },
    [pdfFind]
  )

  const matchingBackOrigin =
    backOrigin &&
    annotations.resolvedSource &&
    backOrigin.targetSourceKind === annotations.resolvedSource.sourceKind &&
    backOrigin.targetSourceId === annotations.resolvedSource.sourceId
      ? backOrigin
      : null

  const handleSelectAreaFromInspector = useCallback(() => {
    setSourceNoteOpen(false)
    annotations.setAreaMode(true)
  }, [annotations])

  const zoomBy = useCallback(
    (delta: number) => {
      setStoredFitMode(null)
      applyScale(scaleRef.current + delta)
    },
    [applyScale, setStoredFitMode]
  )

  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy])
  const zoomOut = useCallback(() => zoomBy(-ZOOM_STEP), [zoomBy])
  const rotate = useCallback(() => setRotation((r) => (r + 90) % 360), [setRotation])

  const chooseFit = useCallback(
    (mode: 'width' | 'height') => {
      setStoredScale(null)
      setStoredFitMode(mode)
    },
    [setStoredScale, setStoredFitMode]
  )

  // Escape precedence: floating menus/popovers -> Find bar -> Area mode -> Source Note -> Inspector.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        const active = document.activeElement
        const viewerEl = pageScrollRef.current?.closest('[data-testid="pdf-viewer-root"]')
        if (viewerEl && (!active || viewerEl.contains(active) || active === document.body)) {
          event.preventDefault()
          pdfFind.openFind()
        }
        return
      }

      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (annotations.interaction.kind !== 'idle') return
      if (document.querySelector('[role="menu"][data-state="open"]')) return

      if (pdfFind.findOpen) {
        event.preventDefault()
        pdfFind.closeFind()
      } else if (annotations.areaMode) {
        event.preventDefault()
        annotations.setAreaMode(false)
      } else if (sourceNoteOpen) {
        event.preventDefault()
        setSourceNoteOpen(false)
      } else if (inspectorOpen) {
        event.preventDefault()
        closeInspector()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [annotations, pdfFind, sourceNoteOpen, inspectorOpen, closeInspector])

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return
      }
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        stepSpread(1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        stepSpread(-1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        goToPage(1)
      } else if (event.key === 'End') {
        event.preventDefault()
        goToPage(numPages)
      }
    },
    [stepSpread, goToPage, numPages]
  )

  if (error) {
    return (
      <div
        className={cn('flex h-full items-center justify-center bg-muted/30 rounded-md', className)}
      >
        <div className="text-center p-8">
          <p className="text-destructive font-medium mb-2">
            {tPhaseF('phaseF.componentsViewersPdfViewer.failedToLoadPdf')}
          </p>
          <p className="text-sm text-muted-foreground">{error}</p>
        </div>
      </div>
    )
  }

  const isFirstSpread = spreadStart <= 1
  const isLastSpread = spreadStart + visiblePages.length > numPages
  const sourceKey = annotations.resolvedSource?.sourceId ?? src

  return (
    <div
      data-testid="pdf-viewer-root"
      className={cn('flex h-full flex-col bg-muted/20 min-h-0 overflow-hidden', className)}
    >
      <PdfViewerToolbar
        title={title}
        chips={chips}
        actions={actions}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
        spreadStart={spreadStart}
        numPages={numPages}
        isFirstSpread={isFirstSpread}
        isLastSpread={isLastSpread}
        onStepSpread={stepSpread}
        onGoToPage={goToPage}
        onZoomOut={zoomOut}
        onZoomIn={zoomIn}
        onRotate={rotate}
        findOpen={pdfFind.findOpen}
        onToggleFind={pdfFind.toggleFind}
        hasAnnotationSource={annotationSource !== null}
        annotationsReady={annotations.resolvedSource !== null}
        areaMode={annotations.areaMode}
        onToggleAreaMode={() => {
          setSourceNoteOpen(false)
          annotations.toggleAreaMode()
        }}
        inspectorOpen={inspectorOpen}
        highlightCount={annotations.highlights.length}
        onToggleInspector={toggleInspector}
        fitMode={fitMode}
        onChooseFit={chooseFit}
        pageMode={pageMode}
        onChoosePageMode={choosePageMode}
        adaptToTheme={adaptToTheme}
        onToggleAdaptToTheme={(checked) => {
          void updateEditorSettings({ pdfAdaptToTheme: checked })
        }}
        backOriginTitle={
          matchingBackOrigin
            ? matchingBackOrigin.kind === 'canvas'
              ? matchingBackOrigin.canvasTitle
              : matchingBackOrigin.noteTitle
            : null
        }
        backOriginKind={matchingBackOrigin?.kind ?? null}
        onBackToOrigin={matchingBackOrigin ? returnToBackOrigin : undefined}
        sourcePrivacy={controls.sourcePrivacy}
        onKeepLocal={controls.openKeepLocalDialog}
        onEnableSync={controls.openEnableSyncDialog}
        onReviewExclusions={() => openSettings('vault')}
      />

      {pdfFind.findOpen && (
        <PdfFindBar
          query={pdfFind.findQuery}
          onQueryChange={pdfFind.setFindQuery}
          matchCount={pdfFind.matchCount}
          activeMatchIndex={pdfFind.activeMatchIndex}
          indexing={pdfFind.indexing}
          onNext={pdfFind.nextMatch}
          onPrevious={pdfFind.previousMatch}
          onClose={pdfFind.closeFind}
        />
      )}

      <Document
        file={toMediaUrl(src)}
        onLoadSuccess={handleLoadSuccess}
        onLoadError={handleLoadError}
        loading={PDF_LOADING}
        className="flex flex-1 min-h-0 flex-col overflow-hidden"
      >
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {sidebarOpen && !sourceNoteOpen && (
            <PdfThumbnailRail
              numPages={numPages}
              activePages={visiblePages}
              onSelectPage={goToPage}
              adaptToTheme={adaptToTheme}
            />
          )}

          {sourceNoteOpen ? (
            <PdfSourceNoteView
              title={title ?? annotations.resolvedSource?.sourceFilename ?? ''}
              highlights={annotations.highlights}
              pdfDocument={pdfDocument}
              sourceKey={sourceKey}
              adaptToTheme={adaptToTheme}
              isDarkTheme={isDarkTheme}
              onBackToPdf={() => setSourceNoteOpen(false)}
              onJumpToPassage={handleJumpToHighlight}
              onAddToNote={handleAddHighlightToNote}
              onAddToCanvas={controls.openAddToCanvas}
            />
          ) : (
            /* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- pointer-only wrapper; keyboard access is provided by the inner controls */
            <div
              ref={pageScrollRef}
              data-testid="pdf-page-view"
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scroll container must be keyboard focusable to scroll with arrow keys
              tabIndex={0}
              onKeyDown={handleKeyDown}
              className="flex-1 overflow-auto min-h-0 focus:outline-none"
            >
              <div
                className="inline-flex min-w-full justify-center p-4"
                style={{ gap: `${SPREAD_GAP}px` }}
              >
                {visiblePages.map((page) => (
                  <PdfAnnotatedPage
                    key={page}
                    pageNumber={page}
                    scale={scale}
                    rotate={rotation}
                    adaptToTheme={adaptToTheme}
                    isDarkTheme={isDarkTheme}
                    findQuery={pdfFind.findOpen ? pdfFind.findQuery : ''}
                    activeFindMatchIndex={
                      pdfFind.activeMatch && pdfFind.activeMatch.page === page
                        ? pdfFind.activeMatch.matchIndexInPage
                        : null
                    }
                    knownHasText={pdfFind.textIndex?.pageHasText.get(page) ?? null}
                    annotations={annotations}
                    pageClassName="shadow-lg"
                  />
                ))}
              </div>
            </div>
          )}

          {inspectorOpen && annotationSource && (
            <PdfHighlightsInspector
              highlights={annotations.highlights}
              selectedHighlightId={annotations.selectedHighlightId}
              pdfDocument={pdfDocument}
              sourceKey={sourceKey}
              adaptToTheme={adaptToTheme}
              isDarkTheme={isDarkTheme}
              sourcePrivacy={controls.sourcePrivacy}
              onJumpToPassage={handleJumpToHighlight}
              onAddToNote={handleAddHighlightToNote}
              onAddToCanvas={controls.openAddToCanvas}
              onRecoverAnchor={(highlight) =>
                void controls.openAnchorRecovery(highlight, pdfDocument)
              }
              onSelectArea={handleSelectAreaFromInspector}
              onOpenSourceNote={() => setSourceNoteOpen(true)}
              onRecolor={(id, color) => void annotations.recolorHighlightById(id, color)}
              onEditComment={annotations.openCommentEditorById}
              onCopyQuote={(id) => void annotations.copyHighlightQuoteById(id)}
              onCopyLink={(id) => void annotations.copyHighlightLinkById(id)}
              onDelete={(id) => void controls.requestDeleteHighlight(id)}
              onClose={closeInspector}
            />
          )}
        </div>
      </Document>
      <PdfAnnotationPortals
        annotations={annotations}
        onAddToNote={handleAddHighlightToNote}
        onAddToCanvas={controls.openAddToCanvas}
        onDeleteHighlight={(id) => void controls.requestDeleteHighlight(id)}
      />
      <PdfAnnotationDialogs
        resolvedSource={annotations.resolvedSource}
        controls={controls}
        onHighlightRelocated={(updated) => {
          annotations.focusHighlight(updated.id)
          if (updated.anchorState === 'anchored') {
            goToPage(updated.page)
            annotations.flashHighlight(updated.id)
          }
        }}
        onFindPassage={handleFindPassageFromRecovery}
      />
    </div>
  )
}
