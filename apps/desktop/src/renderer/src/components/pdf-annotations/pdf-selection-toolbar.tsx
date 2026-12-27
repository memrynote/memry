/**
 * Floating selection toolbar for creating PDF highlights or starting a comment
 * directly from selected text (Paper A4, H2).
 *
 * Copying text never creates a highlight; dismissing or pressing Escape leaves
 * no empty highlight behind.
 */

import { useEffect, useRef } from 'react'
import { Copy, MessageCircle } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import { placeFloatingPanel, type FloatingAnchorRect } from './selection-geometry'

interface PdfSelectionToolbarProps {
  anchor: FloatingAnchorRect
  onSelectColor: (color: PdfHighlightColor) => void
  onStartComment: () => void
  onCopyText: () => void
  onDismiss: () => void
}

const TOOLBAR_WIDTH = 296
const TOOLBAR_HEIGHT = 48

export function PdfSelectionToolbar({
  anchor,
  onSelectColor,
  onStartComment,
  onCopyText,
  onDismiss
}: PdfSelectionToolbarProps): React.JSX.Element {
  const { t } = useT('notes')
  const toolbarRef = useRef<HTMLDivElement>(null)
  const swatchRefs = useRef<Array<HTMLButtonElement | null>>([])

  const position = placeFloatingPanel(anchor, TOOLBAR_WIDTH, TOOLBAR_HEIGHT, 'above')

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

  return (
    <div
      ref={toolbarRef}
      role="toolbar"
      tabIndex={-1}
      aria-label={t('pdfAnnotations.toolbar.highlightsBadge')}
      data-testid="pdf-selection-toolbar"
      data-pdf-annotation-ui="true"
      onMouseDown={(event) => event.preventDefault()}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className={cn(
        'fixed z-50 flex h-12 items-center gap-2.5 rounded-[10px] border border-border bg-popover px-3 text-popover-foreground shadow-lg'
      )}
    >
      <div className="flex items-center gap-1.5">
        {PDF_HIGHLIGHT_COLORS.map((color, index) => {
          const tokens = PDF_HIGHLIGHT_PALETTE[color]
          const colorName = t(tokens.labelKey)
          return (
            <button
              key={color}
              ref={(el) => {
                swatchRefs.current[index] = el
              }}
              type="button"
              data-testid={`pdf-swatch-${color}`}
              aria-label={t('pdfAnnotations.toolbar.highlightWithColor', { color: colorName })}
              title={colorName}
              onClick={() => onSelectColor(color)}
              onKeyDown={(event) => handleSwatchKeyDown(event, index)}
              style={{ backgroundColor: tokens.swatch }}
              className="flex h-[21px] w-[21px] items-center justify-center rounded-full border border-black/15 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-popover"
            />
          )
        })}
      </div>

      <div className="h-[22px] w-px bg-border" />

      <button
        type="button"
        data-testid="pdf-selection-comment-btn"
        onClick={onStartComment}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <MessageCircle className="h-3.5 w-3.5 text-muted-foreground" />
        <span>{t('pdfAnnotations.toolbar.comment')}</span>
      </button>

      <div className="h-[22px] w-px bg-border" />

      <button
        type="button"
        data-testid="pdf-selection-copy-btn"
        aria-label={t('pdfAnnotations.toolbar.copyText')}
        title={t('pdfAnnotations.toolbar.copyText')}
        onClick={onCopyText}
        className="flex h-7 w-7 items-center justify-center rounded-md text-popover-foreground transition-[background-color] hover:bg-surface-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
      >
        <Copy className="h-4 w-4" />
      </button>
    </div>
  )
}
