/**
 * Source Note consolidated bulk reading view for a PDF's highlights
 * (Paper B6, #1726, #8041).
 *
 * Lists every highlight in page order within a calm reading measure, keeps
 * quoted PDF passages and cropped area thumbnails visually distinct from user
 * comments, and provides one-click jump back to the exact PDF passage.
 */

import { useMemo } from 'react'
import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import { ArrowLeft, ArrowUpRight, Crop, FilePlus, MessageCircle, PenTool } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlight } from '@/services/pdf-highlights-service'
import { groupHighlightsByPage } from './inspector-filter'
import { PDF_HIGHLIGHT_PALETTE } from './palette'
import { PdfAreaThumbnail } from './pdf-area-thumbnail'

interface PdfSourceNoteViewProps {
  title: string
  highlights: readonly PdfHighlight[]
  pdfDocument: PdfDocumentProxy | null
  sourceKey: string
  adaptToTheme?: boolean
  isDarkTheme?: boolean
  onBackToPdf: () => void
  onJumpToPassage: (highlight: PdfHighlight) => void
  onAddToNote: (highlight: PdfHighlight) => void
  onAddToCanvas?: (highlight: PdfHighlight) => void
}

export function PdfSourceNoteView({
  title,
  highlights,
  pdfDocument,
  sourceKey,
  adaptToTheme = false,
  isDarkTheme = false,
  onBackToPdf,
  onJumpToPassage,
  onAddToNote,
  onAddToCanvas
}: PdfSourceNoteViewProps): React.JSX.Element {
  const { t } = useT('notes')
  const pageGroups = useMemo(() => groupHighlightsByPage(highlights), [highlights])

  return (
    <div
      data-testid="pdf-source-note-view"
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-background"
    >
      <div className="mx-auto w-full max-w-[44rem] px-6 py-8 sm:px-10">
        {/* Reading header */}
        <div className="mb-8 flex flex-col gap-3 border-b border-border pb-5">
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="pdf-source-note-back-btn"
              onClick={onBackToPdf}
              className="-ms-2 h-8 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{t('pdfAnnotations.sourceNote.backToPdf')}</span>
            </Button>

            <span className="text-xs tabular-nums text-muted-foreground">
              {t('pdfAnnotations.toolbar.highlightsCount', { count: highlights.length })}
            </span>
          </div>

          <div>
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t('pdfAnnotations.sourceNote.eyebrow')}
            </p>
            <h1 className="mt-1 font-heading text-2xl font-semibold tracking-tight text-foreground">
              {title}
            </h1>
          </div>
        </div>

        {/* Grouped highlights in page order */}
        {pageGroups.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {t('pdfAnnotations.inspector.emptyTitle')}
          </p>
        ) : (
          <div className="flex flex-col gap-8">
            {pageGroups.map((group) => (
              <section
                key={group.page}
                data-testid="pdf-source-note-page-group"
                data-page={group.page}
                className="flex flex-col gap-4"
              >
                <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t('pdfAnnotations.sourceNote.pageHeading', { page: group.page })}
                </h2>

                <div className="flex flex-col gap-5">
                  {group.items.map((highlight) => {
                    const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color]
                    const hasComment = Boolean(
                      highlight.comment && highlight.comment.trim().length > 0
                    )
                    const isArea = highlight.kind === 'area'
                    const borderAccent = isDarkTheme ? tokens.nightAccent : tokens.lightRing

                    return (
                      <article
                        key={highlight.id}
                        data-testid="pdf-source-note-item"
                        data-highlight-id={highlight.id}
                        className="flex flex-col gap-2.5"
                      >
                        {/* Quoted passage or cropped area preview */}
                        {isArea ? (
                          <div className="max-w-md">
                            <PdfAreaThumbnail
                              pdfDocument={pdfDocument}
                              sourceKey={sourceKey}
                              page={highlight.page}
                              rect={highlight.rects[0]}
                              color={highlight.color}
                              adaptToTheme={adaptToTheme}
                              isDarkTheme={isDarkTheme}
                            />
                          </div>
                        ) : (
                          <blockquote
                            data-testid="pdf-source-note-quote"
                            style={{ borderInlineStartColor: borderAccent }}
                            className="border-s-[3px] ps-4 text-[15px] leading-relaxed text-foreground"
                          >
                            {highlight.quote}
                          </blockquote>
                        )}

                        {/* Separate user commentary block */}
                        {hasComment && (
                          <div
                            data-testid="pdf-source-note-comment"
                            className="ms-4 rounded-lg border border-border bg-surface px-3.5 py-2.5"
                          >
                            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                              <MessageCircle className="h-3 w-3" />
                              <span>{t('pdfAnnotations.popover.commentLabel')}</span>
                            </div>
                            <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                              {highlight.comment}
                            </p>
                          </div>
                        )}

                        {/* Passage provenance & jump action */}
                        <div className="ms-4 flex items-center gap-3 text-xs text-muted-foreground">
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: tokens.swatch }}
                            className="h-2 w-2 rounded-full border border-black/15"
                          />
                          {isArea && (
                            <span className="inline-flex items-center gap-1">
                              <Crop className="h-3 w-3" />
                              {t('pdfAnnotations.area.badge')}
                            </span>
                          )}
                          <button
                            type="button"
                            data-testid="pdf-source-note-jump-btn"
                            onClick={() => onJumpToPassage(highlight)}
                            className="inline-flex items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:rounded"
                          >
                            <span>
                              {t('pdfAnnotations.sourceNote.jumpToPage', { page: highlight.page })}
                            </span>
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            data-testid="pdf-source-note-add-to-note-btn"
                            onClick={() => onAddToNote(highlight)}
                            className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:rounded"
                          >
                            <FilePlus className="h-3.5 w-3.5" />
                            <span>{t('pdfAnnotations.inspector.addToNote')}</span>
                          </button>

                          {onAddToCanvas && (
                            <button
                              type="button"
                              data-testid="pdf-source-note-add-to-canvas-btn"
                              onClick={() => onAddToCanvas(highlight)}
                              className="inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:rounded"
                            >
                              <PenTool className="h-3.5 w-3.5" />
                              <span>{t('pdfAnnotations.addToCanvas.menuAction')}</span>
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
