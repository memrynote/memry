/**
 * Click-highlight popover for recoloring, inspecting/editing the independent
 * comment, copying quote/link, or soft-deleting a highlight (Paper B3, H2, H3).
 */

import { useEffect, useRef } from 'react'
import { Check, Copy, FilePlus, Link2, MessageCircle, PenTool, Trash2 } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import { PdfUsedInSection } from './pdf-used-in-section'
import { placeFloatingPanel, type FloatingAnchorRect } from './selection-geometry'

export interface PdfHighlightPopoverTarget {
  readonly id: string
  readonly color: PdfHighlightColor
  readonly page: number
  readonly quote: string | null
  readonly comment: string | null
}

interface PdfHighlightPopoverProps {
  highlight: PdfHighlightPopoverTarget
  anchor: FloatingAnchorRect
  onRecolor: (color: PdfHighlightColor) => void
  onEditComment: () => void
  onAddToNote?: () => void
  onAddToCanvas?: () => void
  onCopyText: () => void
  onCopyLink: () => void
  onDeleteHighlight: () => void
  onDismiss: () => void
}

const POPOVER_WIDTH = 280
const POPOVER_HEIGHT = 360

export function PdfHighlightPopover({
  highlight,
  anchor,
  onRecolor,
  onEditComment,
  onAddToNote,
  onAddToCanvas,
  onCopyText,
  onCopyLink,
  onDeleteHighlight,
  onDismiss
}: PdfHighlightPopoverProps): React.JSX.Element {
  const { t } = useT('notes')
  const swatchRefs = useRef<Array<HTMLButtonElement | null>>([])
  const position = placeFloatingPanel(anchor, POPOVER_WIDTH, POPOVER_HEIGHT, 'below')

  useEffect(() => {
    const activeIndex = PDF_HIGHLIGHT_COLORS.indexOf(highlight.color)
    swatchRefs.current[activeIndex >= 0 ? activeIndex : 0]?.focus()
  }, [highlight.color])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onDismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onDismiss])

  const handleSwatchKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      const next = (index + 1) % PDF_HIGHLIGHT_COLORS.length
      swatchRefs.current[next]?.focus()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      const prev = (index - 1 + PDF_HIGHLIGHT_COLORS.length) % PDF_HIGHLIGHT_COLORS.length
      swatchRefs.current[prev]?.focus()
    }
  }

  const activeColorLabel = t(PDF_HIGHLIGHT_PALETTE[highlight.color].labelKey)
  const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)

  return (
    <div
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- floating non-modal popover uses role="dialog" instead of native <dialog>
      role="dialog"
      aria-label={t('pdfAnnotations.overlay.highlightAria', {
        color: activeColorLabel,
        page: highlight.page
      })}
      data-testid="pdf-highlight-popover"
      data-pdf-annotation-ui="true"
      style={{ left: `${position.left}px`, top: `${position.top}px`, width: `${POPOVER_WIDTH}px` }}
      className="fixed z-50 flex flex-col gap-1 rounded-[10px] border border-border bg-popover p-1.5 text-popover-foreground shadow-lg"
    >
      {/* Top row: 5 color swatches with active checkmark + accessible label (Paper B3 / H2) */}
      <div className="flex items-center justify-between gap-2 px-2 py-1.5">
        <div className="flex items-center gap-1.5" role="radiogroup">
          {PDF_HIGHLIGHT_COLORS.map((color, index) => {
            const tokens = PDF_HIGHLIGHT_PALETTE[color]
            const colorName = t(tokens.labelKey)
            const isSelected = highlight.color === color
            return (
              <button
                key={color}
                ref={(el) => {
                  swatchRefs.current[index] = el
                }}
                type="button"
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom swatch radio button avoids native radio chrome
                role="radio"
                aria-checked={isSelected}
                data-testid={`pdf-popover-color-${color}`}
                aria-label={t('pdfAnnotations.popover.changeColorTo', { color: colorName })}
                title={colorName}
                onClick={() => onRecolor(color)}
                onKeyDown={(event) => handleSwatchKeyDown(event, index)}
                style={{ backgroundColor: tokens.swatch }}
                className={cn(
                  'flex h-[22px] w-[22px] items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-popover',
                  isSelected ? 'border-foreground/70' : 'border-black/15'
                )}
              >
                {isSelected && <Check className="h-3 w-3 text-[#37352F]" strokeWidth={2.5} />}
              </button>
            )
          })}
        </div>
        <span className="text-xs text-muted-foreground">{activeColorLabel}</span>
      </div>

      {/* Separated comment preview (Paper H3: comment is distinct from quote) */}
      {hasComment && (
        <>
          <div className="h-px bg-border" />
          <div className="px-2.5 py-2">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              {t('pdfAnnotations.popover.commentLabel')}
            </div>
            <p
              data-testid="pdf-popover-comment-preview"
              className="line-clamp-3 whitespace-pre-wrap text-[13px] leading-snug text-foreground"
            >
              {highlight.comment}
            </p>
          </div>
        </>
      )}

      <div className="h-px bg-border" />

      {/* Action rows */}
      <button
        type="button"
        data-testid="pdf-popover-comment-btn"
        onClick={onEditComment}
        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <MessageCircle className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span>
          {hasComment
            ? t('pdfAnnotations.popover.editComment')
            : t('pdfAnnotations.popover.addComment')}
        </span>
      </button>

      {highlight.quote && (
        <button
          type="button"
          data-testid="pdf-popover-copy-text-btn"
          onClick={onCopyText}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <Copy className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="flex-1">{t('pdfAnnotations.popover.copyText')}</span>
        </button>
      )}

      {onAddToNote && (
        <button
          type="button"
          data-testid="pdf-popover-add-to-note-btn"
          onClick={onAddToNote}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <FilePlus className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span>{t('pdfAnnotations.inspector.addToNote')}</span>
        </button>
      )}

      {onAddToCanvas && (
        <button
          type="button"
          data-testid="pdf-popover-add-to-canvas-btn"
          onClick={onAddToCanvas}
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <PenTool className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span>{t('pdfAnnotations.addToCanvas.menuAction')}</span>
        </button>
      )}

      <button
        type="button"
        data-testid="pdf-popover-copy-link-btn"
        onClick={onCopyLink}
        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <Link2 className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span>{t('pdfAnnotations.popover.copyLink')}</span>
      </button>

      <div className="h-px bg-border" />

      <PdfUsedInSection highlightId={highlight.id} variant="popover" onNavigate={onDismiss} />

      <div className="h-px bg-border" />

      <button
        type="button"
        data-testid="pdf-popover-delete-btn"
        onClick={onDeleteHighlight}
        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-[13px] text-destructive transition-[background-color] hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <Trash2 className="h-4 w-4 shrink-0" />
        <span>{t('pdfAnnotations.popover.deleteHighlight')}</span>
      </button>
    </div>
  )
}
