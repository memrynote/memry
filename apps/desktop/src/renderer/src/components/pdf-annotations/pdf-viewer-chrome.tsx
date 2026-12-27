/**
 * Windowed thumbnail rail, editable page readout, and reading-desk toolbar
 * extracted from `PdfViewer` to keep every TypeScript file well under 800 lines.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Page } from 'react-pdf'
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Columns2,
  Crop,
  EyeOff,
  FileText,
  Lock,
  Maximize2,
  Moon,
  MoveVertical,
  PanelLeft,
  PanelLeftClose,
  RotateCw,
  Search,
  Settings2,
  ZoomIn,
  ZoomOut
} from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import type { PdfFitMode, PdfPageMode } from '@/pages/file-view-state'
import type { PdfHighlightSourcePrivacyView } from '@/services/pdf-highlights-service'

/** Rendered width of a thumbnail canvas, in CSS pixels. */
const THUMBNAIL_WIDTH = 120
/** Fixed preview box height: a Letter/A4 portrait page at {@link THUMBNAIL_WIDTH}. */
const THUMBNAIL_MEDIA_HEIGHT = 156
/** Height of one rail row: preview box + page label + gap. */
const THUMBNAIL_ROW_HEIGHT = THUMBNAIL_MEDIA_HEIGHT + 26

interface PdfThumbnailRailProps {
  numPages: number
  /** Every page the main pane is showing — two of them in a spread. */
  activePages: number[]
  onSelectPage: (page: number) => void
  /** Inverted in dark themes alongside the page, so the rail matches it. */
  adaptToTheme: boolean
}

export function PdfThumbnailRail({
  numPages,
  activePages,
  onSelectPage,
  adaptToTheme
}: PdfThumbnailRailProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null)
  const leadPage = activePages[0] ?? 1

  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: numPages,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => THUMBNAIL_ROW_HEIGHT,
    overscan: 2
  })

  useEffect(() => {
    if (numPages > 0) {
      // oxlint-disable-next-line react-you-might-not-need-an-effect/no-pass-ref-to-parent
      virtualizer.scrollToIndex(leadPage - 1, { align: 'auto' })
    }
  }, [leadPage, numPages, virtualizer])

  return (
    <div
      ref={scrollRef}
      data-testid="pdf-thumbnail-rail"
      className="hidden w-[140px] flex-shrink-0 overflow-y-auto border-e border-border bg-muted/30 px-2 sm:block"
    >
      <div
        data-testid="pdf-thumbnail-sizer"
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map((row) => {
          const page = row.index + 1
          const isActive = activePages.includes(page)

          return (
            <button
              key={row.key}
              type="button"
              data-testid="pdf-thumbnail"
              data-page={page}
              aria-current={page === leadPage ? 'page' : undefined}
              onClick={() => onSelectPage(page)}
              style={{
                position: 'absolute',
                top: 0,
                insetInlineStart: 0,
                width: '100%',
                height: `${row.size}px`,
                transform: `translateY(${row.start}px)`
              }}
              className={cn(
                'overflow-hidden rounded border-2 transition-all hover:border-primary/50',
                isActive ? 'border-primary ring-2 ring-primary/20' : 'border-transparent'
              )}
            >
              <div
                className={cn(
                  'flex items-center justify-center overflow-hidden',
                  adaptToTheme && 'dark:[filter:invert(1)_hue-rotate(180deg)]'
                )}
                style={{ height: `${THUMBNAIL_MEDIA_HEIGHT}px` }}
              >
                <Page
                  pageNumber={page}
                  width={THUMBNAIL_WIDTH}
                  renderTextLayer={false}
                  renderAnnotationLayer={false}
                />
              </div>
              <div className="bg-background/80 py-1 text-center text-[10px] text-muted-foreground">
                {page}
              </div>
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface PdfPageFieldProps {
  currentPage: number
  numPages: number
  onGoToPage: (page: number) => void
  label: string
}

export function PdfPageField({
  currentPage,
  numPages,
  onGoToPage,
  label
}: PdfPageFieldProps): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)

  const commit = useCallback(() => {
    const raw = draft
    setDraft(null)
    if (raw === null) return
    const parsed = Number.parseInt(raw.trim(), 10)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > numPages) return
    onGoToPage(parsed)
  }, [draft, numPages, onGoToPage])

  return (
    <span className="flex items-center gap-1 text-sm text-muted-foreground">
      <input
        type="text"
        inputMode="numeric"
        data-testid="pdf-page-input"
        aria-label={label}
        title={label}
        style={{ width: `${Math.max(2, String(numPages).length) + 1.5}ch` }}
        className="h-7 rounded border border-transparent bg-transparent px-1 text-center tabular-nums text-foreground hover:border-border focus:border-border focus:outline-none focus:ring-1 focus:ring-ring"
        value={draft ?? String(currentPage)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            setDraft(null)
            e.currentTarget.blur()
          }
        }}
      />
      <span className="tabular-nums">/ {numPages}</span>
    </span>
  )
}

export interface PdfViewerToolbarProps {
  title?: string
  chips?: React.ReactNode
  actions?: React.ReactNode
  sidebarOpen: boolean
  onToggleSidebar: () => void
  spreadStart: number
  numPages: number
  isFirstSpread: boolean
  isLastSpread: boolean
  onStepSpread: (direction: 1 | -1) => void
  onGoToPage: (page: number) => void
  onZoomOut: () => void
  onZoomIn: () => void
  onRotate: () => void
  findOpen: boolean
  onToggleFind: () => void
  hasAnnotationSource: boolean
  annotationsReady: boolean
  areaMode: boolean
  onToggleAreaMode: () => void
  inspectorOpen: boolean
  highlightCount: number
  onToggleInspector: () => void
  fitMode: PdfFitMode
  onChooseFit: (mode: 'width' | 'height') => void
  pageMode: PdfPageMode
  onChoosePageMode: (mode: PdfPageMode) => void
  adaptToTheme: boolean
  onToggleAdaptToTheme: (checked: boolean) => void
  /** Back-to-origin title when arrived via a `memry://pdf-highlight/<id>` jump (`C3`, `G3`). */
  backOriginTitle?: string | null
  backOriginKind?: 'note' | 'canvas' | null
  onBackToOrigin?: () => void
  /** Effective PDF source privacy boundary (`H6`). */
  sourcePrivacy?: PdfHighlightSourcePrivacyView
  onKeepLocal?: () => void
  onEnableSync?: () => void
  onReviewExclusions?: () => void
}

export function PdfViewerToolbar({
  title,
  chips,
  actions,
  sidebarOpen,
  onToggleSidebar,
  spreadStart,
  numPages,
  isFirstSpread,
  isLastSpread,
  onStepSpread,
  onGoToPage,
  onZoomOut,
  onZoomIn,
  onRotate,
  findOpen,
  onToggleFind,
  hasAnnotationSource,
  annotationsReady,
  areaMode,
  onToggleAreaMode,
  inspectorOpen,
  highlightCount,
  onToggleInspector,
  fitMode,
  onChooseFit,
  pageMode,
  onChoosePageMode,
  adaptToTheme,
  onToggleAdaptToTheme,
  backOriginTitle = null,
  backOriginKind = 'note',
  onBackToOrigin,
  sourcePrivacy,
  onKeepLocal,
  onEnableSync,
  onReviewExclusions
}: PdfViewerToolbarProps): React.JSX.Element {
  const { t } = useT('notes')

  return (
    <div className="flex items-center gap-1 sm:gap-2 px-2 sm:px-3 py-1.5 border-b border-border bg-background/80 backdrop-blur-sm flex-shrink-0">
      {/* Start: thumbnails + optional back-to-note + title */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={onToggleSidebar}
          className="h-8 w-8 shrink-0 p-0"
          title={
            sidebarOpen
              ? t('phaseF.componentsViewersPdfViewer.hideThumbnails')
              : t('phaseF.componentsViewersPdfViewer.showThumbnails')
          }
        >
          {sidebarOpen ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeft className="h-4 w-4" />}
        </Button>
        {backOriginTitle && onBackToOrigin && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid={
              backOriginKind === 'canvas' ? 'pdf-back-to-canvas-btn' : 'pdf-back-to-note-btn'
            }
            data-origin-kind={backOriginKind ?? 'note'}
            onClick={onBackToOrigin}
            className="h-7 shrink-0 gap-1.5 px-2 text-xs"
            title={t('pdfAnnotations.navigation.backToNote', { title: backOriginTitle })}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span className="max-w-[140px] truncate">
              {t('pdfAnnotations.navigation.backToNote', { title: backOriginTitle })}
            </span>
          </Button>
        )}
        {title && (
          <span className="hidden truncate text-sm font-medium md:inline" title={title}>
            {title}
          </span>
        )}
        {chips && <div className="hidden min-w-0 shrink lg:flex">{chips}</div>}
      </div>

      {/* Centre: page navigation, zoom, rotate, find, select area, view options */}
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onStepSpread(-1)}
          disabled={isFirstSpread}
          className="h-8 w-8 p-0"
          title={t('phaseF.componentsViewersPdfViewer.previousPage')}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <PdfPageField
          currentPage={spreadStart}
          numPages={numPages}
          onGoToPage={onGoToPage}
          label={t('phaseF.componentsViewersPdfViewer.goToPage')}
        />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onStepSpread(1)}
          disabled={isLastSpread}
          className="h-8 w-8 p-0"
          title={t('phaseF.componentsViewersPdfViewer.nextPage')}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>

        <div className="mx-1 hidden h-5 w-px bg-border sm:block" />

        <Button
          variant="ghost"
          size="sm"
          onClick={onZoomOut}
          className="hidden h-8 w-8 p-0 md:inline-flex"
          title={t('phaseF.componentsViewersPdfViewer.zoomOut')}
        >
          <ZoomOut className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onZoomIn}
          className="hidden h-8 w-8 p-0 md:inline-flex"
          title={t('phaseF.componentsViewersPdfViewer.zoomIn')}
        >
          <ZoomIn className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onRotate}
          className="h-8 w-8 p-0"
          title={t('phaseF.componentsViewersPdfViewer.rotate')}
        >
          <RotateCw className="h-4 w-4" />
        </Button>

        <Button
          variant={findOpen ? 'secondary' : 'ghost'}
          size="sm"
          data-testid="pdf-find-toggle-btn"
          aria-pressed={findOpen}
          onClick={onToggleFind}
          className="h-8 w-8 p-0"
          title={t('pdfAnnotations.find.toggleButton')}
        >
          <Search className="h-4 w-4" />
        </Button>

        {hasAnnotationSource && (
          <Button
            variant={areaMode ? 'secondary' : 'ghost'}
            size="sm"
            data-testid="pdf-select-area-btn"
            aria-pressed={areaMode}
            disabled={!annotationsReady}
            onClick={onToggleAreaMode}
            className={cn(
              'h-8 gap-1.5 px-2 text-xs',
              areaMode &&
                'bg-[var(--tint)] text-[var(--tint-foreground)] hover:bg-[var(--tint-hover)]'
            )}
            title={t('pdfAnnotations.area.selectArea')}
          >
            <Crop className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{t('pdfAnnotations.area.selectArea')}</span>
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0"
              title={t('phaseF.componentsViewersPdfViewer.viewOptions')}
            >
              <Settings2 className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel>{t('phaseF.componentsViewersPdfViewer.fit')}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={fitMode ?? ''}
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the control only offers members of this union, so its string value is always one of them
              onValueChange={(value) => onChooseFit(value as 'width' | 'height')}
            >
              <DropdownMenuRadioItem value="width">
                <Maximize2 className="me-2 h-4 w-4" />
                {t('phaseF.componentsViewersPdfViewer.fitToWidth')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="height">
                <MoveVertical className="me-2 h-4 w-4" />
                {t('phaseF.componentsViewersPdfViewer.fitToHeight')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {t('phaseF.componentsViewersPdfViewer.pageLayout')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={pageMode}
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the control only offers members of this union, so its string value is always one of them
              onValueChange={(value) => onChoosePageMode(value as PdfPageMode)}
            >
              <DropdownMenuRadioItem value="single">
                <FileText className="me-2 h-4 w-4" />
                {t('phaseF.componentsViewersPdfViewer.singlePage')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="two-odd">
                <Columns2 className="me-2 h-4 w-4" />
                {t('phaseF.componentsViewersPdfViewer.twoPageOdd')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="two-even">
                <BookOpen className="me-2 h-4 w-4" />
                {t('phaseF.componentsViewersPdfViewer.twoPageEven')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={adaptToTheme}
              onCheckedChange={(checked) => onToggleAdaptToTheme(checked === true)}
            >
              <Moon className="me-2 h-4 w-4" />
              {t('phaseF.componentsViewersPdfViewer.adaptToTheme')}
            </DropdownMenuCheckboxItem>
            {hasAnnotationSource && annotationsReady && sourcePrivacy && (
              <>
                <DropdownMenuSeparator />
                {sourcePrivacy === 'syncable' && onKeepLocal && (
                  <DropdownMenuItem data-testid="pdf-privacy-keep-local-item" onClick={onKeepLocal}>
                    <Lock className="me-2 h-4 w-4" />
                    {t('pdfAnnotations.privacy.keepLocalMenuAction')}
                  </DropdownMenuItem>
                )}
                {sourcePrivacy === 'local_only' && onEnableSync && (
                  <DropdownMenuItem
                    data-testid="pdf-privacy-enable-sync-item"
                    onClick={onEnableSync}
                  >
                    <Cloud className="me-2 h-4 w-4" />
                    {t('pdfAnnotations.privacy.syncSourceMenuAction')}
                  </DropdownMenuItem>
                )}
                {sourcePrivacy === 'excluded' && onReviewExclusions && (
                  <DropdownMenuItem
                    data-testid="pdf-privacy-review-exclusions-item"
                    onClick={onReviewExclusions}
                  >
                    <EyeOff className="me-2 h-4 w-4" />
                    {t('pdfAnnotations.privacy.reviewExclusions')}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* End: Privacy badge (when local/excluded) + Highlights inspector toggle (Paper B4) + file actions */}
      <div className="flex flex-1 items-center justify-end gap-1.5">
        {hasAnnotationSource &&
          annotationsReady &&
          sourcePrivacy === 'local_only' &&
          onEnableSync && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="pdf-privacy-local-pill"
              onClick={onEnableSync}
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
              title={t('pdfAnnotations.privacy.syncSourceMenuAction')}
            >
              <Lock className="h-3 w-3" />
              <span className="hidden md:inline">{t('pdfAnnotations.privacy.localOnlyBadge')}</span>
            </Button>
          )}
        {hasAnnotationSource &&
          annotationsReady &&
          sourcePrivacy === 'excluded' &&
          onReviewExclusions && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="pdf-privacy-excluded-pill"
              onClick={onReviewExclusions}
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <EyeOff className="h-3 w-3" />
              <span className="hidden md:inline">{t('pdfAnnotations.privacy.excludedBadge')}</span>
            </Button>
          )}
        {hasAnnotationSource && (
          <Button
            type="button"
            variant={inspectorOpen ? 'secondary' : 'outline'}
            size="sm"
            data-testid="pdf-highlights-toggle-btn"
            aria-pressed={inspectorOpen}
            onClick={onToggleInspector}
            className="h-8 gap-1.5 px-2.5 text-xs tabular-nums"
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full border border-black/15"
              style={{ backgroundColor: '#FBE79A' }}
            />
            <span>{t('pdfAnnotations.toolbar.highlightsBadge')}</span>
            <span data-testid="pdf-viewer-highlight-count" className="text-muted-foreground">
              {highlightCount}
            </span>
          </Button>
        )}
        {actions}
      </div>
    </div>
  )
}
