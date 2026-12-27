/**
 * Individual highlight card rendered inside the Highlights inspector
 * (Paper B4, B5, D3, H1, #1726, #8041).
 *
 * Keeps quoted PDF text (or cropped area thumbnail) visually separate from the
 * user's comment and exposes quiet quick actions (`Go to passage`, `Add to note`,
 * and `...` overflow with recolor, comment edit, copy, and delete).
 */

import type { PDFDocumentProxy as PdfDocumentProxy } from 'pdfjs-dist'
import { pdfHighlightUri } from '@memry/contracts/pdf-highlights-api'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  Crop,
  FilePlus,
  Link2,
  MessageCircle,
  MoreHorizontal,
  PenTool,
  Trash2
} from '@/lib/icons'
import { setPdfHighlightDragData } from '@/lib/drag-mime'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlight, PdfHighlightSourcePrivacyView } from '@/services/pdf-highlights-service'
import { PDF_HIGHLIGHT_COLORS, PDF_HIGHLIGHT_PALETTE, type PdfHighlightColor } from './palette'
import { PdfAreaThumbnail } from './pdf-area-thumbnail'
import { PdfUsedInSection } from './pdf-used-in-section'
import type { FloatingAnchorRect } from './selection-geometry'

interface PdfHighlightCardProps {
  highlight: PdfHighlight
  isSelected: boolean
  pdfDocument: PdfDocumentProxy | null
  sourceKey: string
  adaptToTheme?: boolean
  isDarkTheme?: boolean
  sourcePrivacy?: PdfHighlightSourcePrivacyView | null
  onJumpToPassage: (highlight: PdfHighlight) => void
  onAddToNote: (highlight: PdfHighlight) => void
  onAddToCanvas?: (highlight: PdfHighlight) => void
  onRecoverAnchor?: (highlight: PdfHighlight) => void
  onRecolor: (highlightId: string, color: PdfHighlightColor) => void
  onEditComment: (highlightId: string, anchor: FloatingAnchorRect) => void
  onCopyQuote: (highlightId: string) => void
  onCopyLink: (highlightId: string) => void
  onDelete: (highlightId: string) => void
}

function toAnchor(rect: DOMRect): FloatingAnchorRect {
  return {
    left: rect.left,
    top: rect.top,
    width: Math.max(1, rect.width),
    height: Math.max(1, rect.height)
  }
}

export function PdfHighlightCard({
  highlight,
  isSelected,
  pdfDocument,
  sourceKey,
  adaptToTheme = false,
  isDarkTheme = false,
  sourcePrivacy = null,
  onJumpToPassage,
  onAddToNote,
  onAddToCanvas,
  onRecoverAnchor,
  onRecolor,
  onEditComment,
  onCopyQuote,
  onCopyLink,
  onDelete
}: PdfHighlightCardProps): React.JSX.Element {
  const { t } = useT('notes')
  const tokens = PDF_HIGHLIGHT_PALETTE[highlight.color]
  const colorName = t(tokens.labelKey)
  const hasComment = Boolean(highlight.comment && highlight.comment.trim().length > 0)
  const isArea = highlight.kind === 'area'
  const needsRecovery = highlight.anchorState !== 'anchored'
  const isExcluded = sourcePrivacy === 'excluded'

  const handleDragStart = (event: React.DragEvent<HTMLDivElement>) => {
    if (isExcluded) {
      event.preventDefault()
      return
    }
    setPdfHighlightDragData(event.dataTransfer, {
      id: highlight.id,
      kind: highlight.kind,
      color: highlight.color,
      sourceKind: highlight.sourceKind,
      sourceId: highlight.sourceId,
      ownerNoteId: highlight.ownerNoteId,
      sourceFilename: highlight.sourceFilename,
      page: highlight.page,
      quote: highlight.quote,
      privacy: sourcePrivacy ?? 'syncable'
    })
    event.dataTransfer.setData('text/plain', pdfHighlightUri(highlight.id))
    event.dataTransfer.effectAllowed = 'copy'
  }

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.shiftKey && event.key === 'Enter') {
      event.preventDefault()
      onAddToNote(highlight)
    }
  }

  return (
    /* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- draggable card forwards Shift+Enter shortcut to Add-to-note while inner buttons remain focusable */
    <div
      draggable={!isExcluded}
      onDragStart={isExcluded ? undefined : handleDragStart}
      onKeyDown={handleCardKeyDown}
      data-testid="pdf-inspector-card"
      data-highlight-id={highlight.id}
      data-highlight-kind={highlight.kind}
      data-selected={isSelected ? 'true' : 'false'}
      className={cn(
        'group rounded-lg border p-3 transition-colors',
        !isExcluded && 'cursor-grab active:cursor-grabbing',
        isSelected
          ? 'border-foreground/50 bg-surface-active/70'
          : 'border-border bg-card hover:bg-surface-active/40'
      )}
    >
      {/* Card header: color swatch, page label, kind tag, and quick actions */}
      <div className="mb-2 flex items-center gap-1.5">
        <span
          aria-hidden="true"
          style={{ backgroundColor: tokens.swatch }}
          className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
        />
        <span className="text-xs font-medium tabular-nums text-muted-foreground">
          {t('pdfAnnotations.popover.pageNumber', { page: highlight.page })}
        </span>
        {isArea && (
          <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            <Crop className="h-2.5 w-2.5" />
            {t('pdfAnnotations.area.badge')}
          </span>
        )}
        {needsRecovery && onRecoverAnchor && (
          <button
            type="button"
            data-testid="pdf-card-recover-anchor-btn"
            onClick={(event) => {
              event.stopPropagation()
              onRecoverAnchor(highlight)
            }}
            className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
          >
            <AlertTriangle className="h-2.5 w-2.5" />
            <span>{t('pdfAnnotations.recovery.findPassage')}</span>
          </button>
        )}
        <span className="sr-only">{colorName}</span>
        <div className="flex-1" />

        {/* Quick actions: Go to passage, Add to note, ... */}
        <div className="flex items-center gap-0.5 opacity-80 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          <button
            type="button"
            data-testid="pdf-card-jump-btn"
            aria-label={t('pdfAnnotations.inspector.goToPassage')}
            title={t('pdfAnnotations.inspector.goToPassage')}
            onClick={(event) => {
              event.stopPropagation()
              onJumpToPassage(highlight)
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="pdf-card-add-to-note-btn"
            aria-label={t('pdfAnnotations.inspector.addToNote')}
            title={t('pdfAnnotations.inspector.addToNote')}
            onClick={(event) => {
              event.stopPropagation()
              onAddToNote(highlight)
            }}
            className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
          >
            <FilePlus className="h-3.5 w-3.5" />
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-testid="pdf-card-menu-btn"
                aria-label={t('pdfAnnotations.inspector.moreActions')}
                title={t('pdfAnnotations.inspector.moreActions')}
                onClick={(event) => event.stopPropagation()}
                className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-active hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-pdf-annotation-ui="true"
              className="w-48"
              onClick={(event) => event.stopPropagation()}
            >
              {/* Inline color recolor row */}
              <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                {PDF_HIGHLIGHT_COLORS.map((color) => {
                  const swatchTokens = PDF_HIGHLIGHT_PALETTE[color]
                  const swatchLabel = t(swatchTokens.labelKey)
                  const active = highlight.color === color
                  return (
                    <button
                      key={color}
                      type="button"
                      data-testid={`pdf-card-recolor-${color}`}
                      aria-label={t('pdfAnnotations.popover.changeColorTo', { color: swatchLabel })}
                      title={swatchLabel}
                      onClick={() => onRecolor(highlight.id, color)}
                      style={{ backgroundColor: swatchTokens.swatch }}
                      className={cn(
                        'flex h-5 w-5 items-center justify-center rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground',
                        active ? 'border-foreground/70' : 'border-black/15'
                      )}
                    >
                      {active && <Check className="h-3 w-3 text-[#37352F]" strokeWidth={2.5} />}
                    </button>
                  )
                })}
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="pdf-card-edit-comment-item"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect()
                  onEditComment(highlight.id, toAnchor(rect))
                }}
              >
                <MessageCircle className="me-2 h-4 w-4" />
                {hasComment
                  ? t('pdfAnnotations.popover.editComment')
                  : t('pdfAnnotations.popover.addComment')}
              </DropdownMenuItem>
              {highlight.quote && (
                <DropdownMenuItem onClick={() => onCopyQuote(highlight.id)}>
                  <Copy className="me-2 h-4 w-4" />
                  {t('pdfAnnotations.popover.copyText')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => onCopyLink(highlight.id)}>
                <Link2 className="me-2 h-4 w-4" />
                {t('pdfAnnotations.popover.copyLink')}
              </DropdownMenuItem>
              {onAddToCanvas && (
                <DropdownMenuItem
                  data-testid="pdf-card-add-to-canvas-item"
                  onClick={() => onAddToCanvas(highlight)}
                >
                  <PenTool className="me-2 h-4 w-4" />
                  {t('pdfAnnotations.addToCanvas.menuAction')}
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid="pdf-card-delete-item"
                onClick={() => onDelete(highlight.id)}
                className="text-destructive focus:text-destructive"
              >
                <Trash2 className="me-2 h-4 w-4" />
                {t('pdfAnnotations.popover.deleteHighlight')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* Main passage body — clicking jumps to and flashes the highlight */}
      <button
        type="button"
        data-testid="pdf-card-body-btn"
        onClick={() => onJumpToPassage(highlight)}
        className="block w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground focus-visible:rounded"
      >
        {isArea ? (
          <PdfAreaThumbnail
            pdfDocument={pdfDocument}
            sourceKey={sourceKey}
            page={highlight.page}
            rect={highlight.rects[0]}
            color={highlight.color}
            adaptToTheme={adaptToTheme}
            isDarkTheme={isDarkTheme}
          />
        ) : (
          <blockquote
            style={{ borderInlineStartColor: isDarkTheme ? tokens.nightAccent : tokens.lightRing }}
            className="border-s-[3px] ps-2.5 text-[13px] leading-relaxed text-foreground line-clamp-4"
          >
            {highlight.quote}
          </blockquote>
        )}
      </button>

      {/* Separated user comment block — never blended into the quoted excerpt */}
      {hasComment && (
        <div
          data-testid="pdf-card-comment"
          className="mt-2.5 rounded-md border border-border/70 bg-muted/45 px-2.5 py-2"
        >
          <div className="mb-1 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <MessageCircle className="h-3 w-3" />
            <span>{t('pdfAnnotations.popover.commentLabel')}</span>
          </div>
          <p className="whitespace-pre-wrap text-[13px] leading-snug text-foreground">
            {highlight.comment}
          </p>
        </div>
      )}

      {/* Backlinks (`Used in`, Paper C4) */}
      <PdfUsedInSection highlightId={highlight.id} variant="card" />
    </div>
  )
}
