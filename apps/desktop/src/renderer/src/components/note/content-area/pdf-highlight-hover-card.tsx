/**
 * Hover preview card for short inline PDF highlight citations (`C2`, #1726, #8042).
 *
 * Shows live quote (or area label), source title + page, jump action, and
 * one-click conversion from short citation to a full linked highlight quote
 * block (`A6`). Respects `H6` State 2 excluded-source redaction (zero title,
 * quote, or preview leak) and `H4` State 2 deleted-highlight state.
 */

import { memo } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Crop, EyeOff, FileWarning, MessageCircle, Quote, Shield } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { useSettingsModalOptional } from '@/contexts/settings-modal-context'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlight, PdfHighlightReference } from '@/services/pdf-highlights-service'
import { PDF_HIGHLIGHT_PALETTE } from '@/components/pdf-annotations/palette'
import { shortCitationTitle } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { useDarkTheme } from '@/components/pdf-annotations/use-dark-theme'

interface PdfHighlightHoverCardProps {
  highlightId: string
  reference: PdfHighlightReference
  position: { readonly top: number; readonly left: number; readonly placement: 'above' | 'below' }
  editable: boolean
  onMouseEnter: () => void
  onMouseLeave: () => void
  onJump: (highlightId: string) => void
  onExpandToBlock?: (highlight: PdfHighlight) => void
}

export const PdfHighlightHoverCard = memo(function PdfHighlightHoverCard({
  highlightId,
  reference,
  position,
  editable,
  onMouseEnter,
  onMouseLeave,
  onJump,
  onExpandToBlock
}: PdfHighlightHoverCardProps): React.JSX.Element {
  const { t } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const settingsModal = useSettingsModalOptional()
  const openSettings = settingsModal?.open ?? (() => {})

  return createPortal(
    <div
      data-testid="pdf-citation-hover-card"
      data-pdf-citation-preview=""
      data-highlight-id={highlightId}
      style={{
        top: position.top,
        left: position.left,
        transformOrigin: position.placement === 'below' ? 'top left' : 'bottom left'
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-50 w-[320px] rounded-[10px] border border-border bg-popover p-3.5 text-popover-foreground shadow-[var(--shadow-dropdown)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 duration-150"
    >
      {/* H6 State 2: Redacted excluded source */}
      {reference.status === 'excluded' && (
        <div data-testid="pdf-citation-hover-excluded" className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <EyeOff className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('pdfAnnotations.privacy.sourceExcludedTitle')}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('pdfAnnotations.privacy.sourceExcludedDescription')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openSettings('vault')}
            className="h-7 w-fit gap-1.5 px-2.5 text-xs"
          >
            <Shield className="h-3 w-3" />
            <span>{t('pdfAnnotations.privacy.reviewExclusions')}</span>
          </Button>
        </div>
      )}

      {/* H4 State 2: Deleted highlight */}
      {reference.status === 'deleted' && (
        <div data-testid="pdf-citation-hover-deleted" className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <FileWarning className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('pdfAnnotations.broken.highlightDeletedTitle')}</span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('pdfAnnotations.broken.highlightDeletedDescription')}
          </p>
        </div>
      )}

      {/* Not found */}
      {reference.status === 'notFound' && (
        <div data-testid="pdf-citation-hover-not-found" className="text-xs text-muted-foreground">
          {t('pdfAnnotations.broken.highlightNotFound')}
        </div>
      )}

      {/* Active highlight preview (C2) */}
      {reference.status === 'active' &&
        (() => {
          const { highlight } = reference
          const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color]
          const accent = isDarkTheme ? tokens.nightAccent : tokens.lightRing
          const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)

          return (
            <div data-testid="pdf-citation-hover-active" className="flex flex-col gap-2.5">
              <div style={{ borderInlineStartColor: accent }} className="border-s-[3px] ps-2.5">
                {highlight.kind === 'area' ? (
                  <div className="flex items-center gap-1.5 text-xs text-foreground">
                    <Crop className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>{t('pdfAnnotations.area.regionOnPage', { page: highlight.page })}</span>
                  </div>
                ) : (
                  <p className="line-clamp-4 text-[13px] leading-relaxed text-foreground">
                    {highlight.quote}
                  </p>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full border border-black/15"
                  style={{ backgroundColor: tokens.swatch }}
                />
                <span className="truncate font-medium text-foreground">
                  {shortCitationTitle(highlight.sourceFilename)}
                </span>
                <span>·</span>
                <span className="tabular-nums">
                  {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
                </span>
                {hasComment && (
                  <span className="ms-auto inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px]">
                    <MessageCircle className="h-2.5 w-2.5" />1
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 border-t border-border pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="pdf-citation-hover-jump-btn"
                  onClick={() => onJump(highlight.id)}
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <span>{t('pdfAnnotations.inspector.goToPassage')}</span>
                  <ArrowUpRight className="h-3 w-3" />
                </Button>
                {editable && onExpandToBlock && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="pdf-citation-hover-expand-btn"
                    onClick={() => onExpandToBlock(highlight)}
                    className="ms-auto h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Quote className="h-3 w-3" />
                    <span>{t('pdfAnnotations.citation.expandToBlock')}</span>
                  </Button>
                )}
              </div>
            </div>
          )
        })()}
    </div>,
    document.body
  )
})
