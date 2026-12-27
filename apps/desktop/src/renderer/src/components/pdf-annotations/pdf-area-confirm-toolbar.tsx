/**
 * Floating confirmation toolbar for an adjustable PDF area highlight draft
 * (Paper D1, #1726, #8041). Lets the user choose a color, optionally attach a
 * comment, save the area highlight, or cancel cleanly.
 */

import { useEffect } from 'react'
import { Check, MessageCircle, X } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import { placeFloatingPanel, type FloatingAnchorRect } from './selection-geometry'

interface PdfAreaConfirmToolbarProps {
  color: PdfHighlightColor
  anchor: FloatingAnchorRect
  onSelectColor: (color: PdfHighlightColor) => void
  onStartComment: () => void
  onConfirm: () => void
  onCancel: () => void
}

const TOOLBAR_WIDTH = 368
const TOOLBAR_HEIGHT = 48

export function PdfAreaConfirmToolbar({
  color,
  anchor,
  onSelectColor,
  onStartComment,
  onConfirm,
  onCancel
}: PdfAreaConfirmToolbarProps): React.JSX.Element {
  const { t } = useT('notes')
  const position = placeFloatingPanel(anchor, TOOLBAR_WIDTH, TOOLBAR_HEIGHT, 'below')

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      } else if (event.key === 'Enter') {
        if (
          event.target instanceof HTMLElement &&
          event.target.closest(
            'button, a, input, textarea, select, [role="button"], [role="radio"]'
          )
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onConfirm()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onCancel, onConfirm])

  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label={t('pdfAnnotations.area.confirmToolbarAria')}
      data-testid="pdf-area-confirm-toolbar"
      data-pdf-annotation-ui="true"
      onMouseDown={(event) => event.preventDefault()}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className="fixed z-50 flex h-12 items-center gap-2 rounded-[10px] border border-border bg-popover px-3 text-popover-foreground shadow-lg"
    >
      <div className="flex items-center gap-1.5" role="radiogroup">
        {PDF_HIGHLIGHT_COLORS.map((swatchColor) => {
          const tokens = PDF_HIGHLIGHT_PALETTE[swatchColor]
          const colorName = t(tokens.labelKey)
          const isSelected = color === swatchColor
          return (
            <button
              key={swatchColor}
              type="button"
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- custom swatch radio button avoids native radio chrome
              role="radio"
              aria-checked={isSelected}
              data-testid={`pdf-area-swatch-${swatchColor}`}
              aria-label={t('pdfAnnotations.toolbar.highlightWithColor', { color: colorName })}
              title={colorName}
              onClick={() => onSelectColor(swatchColor)}
              style={{ backgroundColor: tokens.swatch }}
              className={cn(
                'flex h-[21px] w-[21px] items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-popover',
                isSelected ? 'border-foreground/70' : 'border-black/15'
              )}
            >
              {isSelected && <Check className="h-3 w-3 text-[#37352F]" strokeWidth={2.5} />}
            </button>
          )
        })}
      </div>

      <div className="h-[22px] w-px bg-border" />

      <button
        type="button"
        data-testid="pdf-area-comment-btn"
        onClick={onStartComment}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-popover-foreground transition-colors hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <MessageCircle className="h-3.5 w-3.5 text-muted-foreground" />
        <span>{t('pdfAnnotations.toolbar.comment')}</span>
      </button>

      <Button
        type="button"
        size="sm"
        data-testid="pdf-area-save-btn"
        onClick={onConfirm}
        className="h-7 bg-[var(--tint)] px-2.5 text-xs font-medium text-[var(--tint-foreground)] hover:bg-[var(--tint-hover)]"
      >
        {t('pdfAnnotations.area.save')}
      </Button>

      <button
        type="button"
        data-testid="pdf-area-cancel-btn"
        aria-label={t('pdfAnnotations.composer.cancel')}
        title={t('pdfAnnotations.composer.cancel')}
        onClick={onCancel}
        className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
