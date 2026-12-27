/**
 * Global search (`Cmd+K`) result group and right-pane preview for canonical
 * PDF highlights (Paper C6, #1726, #8042).
 */

import { Command } from 'cmdk'
import { Crop, MessageCircle } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'
import type { PdfHighlightSearchHitView } from '@/services/pdf-highlights-service'
import { PDF_HIGHLIGHT_PALETTE } from '@/components/pdf-annotations/palette'
import { shortCitationTitle } from '@/components/pdf-annotations/pdf-highlight-block-codec'
import { useDarkTheme } from '@/components/pdf-annotations/use-dark-theme'
import { HighlightedText, SearchCount, SearchGroupHeading } from './search-row'

export function pdfHighlightResultValue(id: string): string {
  return `pdf-highlight:${id}`
}

interface PdfHighlightSearchGroupProps {
  hits: readonly PdfHighlightSearchHitView[]
  query: string
  onSelect: (hit: PdfHighlightSearchHitView) => void
}

export function PdfHighlightSearchGroup({
  hits,
  query,
  onSelect
}: PdfHighlightSearchGroupProps): React.JSX.Element | null {
  const { t } = useT('notes')
  if (hits.length === 0) return null

  return (
    <Command.Group
      data-testid="search-pdf-highlights-group"
      heading={
        <SearchGroupHeading
          label={t('pdfAnnotations.search.groupHeading')}
          trailing={<SearchCount value={hits.length} />}
        />
      }
      className="pt-1"
    >
      {hits.map((hit) => {
        const tokens = PDF_HIGHLIGHT_PALETTE[hit.color] ?? PDF_HIGHLIGHT_PALETTE.yellow
        const title = hit.quote?.trim() || t('pdfAnnotations.area.regionOnPage', { page: hit.page })
        const sourceLabel = `${shortCitationTitle(hit.sourceFilename)} · ${t(
          'pdfAnnotations.popover.pageNumber',
          { page: hit.page }
        )}`

        return (
          <Command.Item
            key={hit.id}
            value={pdfHighlightResultValue(hit.id)}
            data-testid="search-pdf-highlight-item"
            data-highlight-id={hit.id}
            onSelect={() => onSelect(hit)}
            className="flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm aria-selected:bg-surface-active"
          >
            <span
              aria-hidden="true"
              style={{ backgroundColor: tokens.swatch }}
              className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[13px] font-medium leading-[18px] text-foreground">
                {hit.kind === 'area' && <Crop className="h-3 w-3 shrink-0 text-text-tertiary" />}
                <span className="truncate">
                  <HighlightedText text={title} query={query} />
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs leading-4 text-text-tertiary">
                <span className="truncate">
                  <HighlightedText text={sourceLabel} query={query} />
                </span>
                {hit.comment && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex min-w-0 items-center gap-1 truncate">
                      <MessageCircle className="h-3 w-3 shrink-0" />
                      <HighlightedText text={hit.comment} query={query} className="truncate" />
                    </span>
                  </>
                )}
              </div>
            </div>
          </Command.Item>
        )
      })}
    </Command.Group>
  )
}

export function PdfHighlightSearchPreview({
  hit,
  query
}: {
  hit: PdfHighlightSearchHitView
  query: string
}): React.JSX.Element {
  const { t } = useT('notes')
  const isDarkTheme = useDarkTheme()
  const tokens = PDF_HIGHLIGHT_PALETTE[hit.color]
  const accent = isDarkTheme ? tokens.nightAccent : tokens.lightRing
  const hasComment = Boolean(hit.comment && hit.comment.trim().length > 0)

  return (
    <div
      data-testid="search-pdf-highlight-preview"
      className="flex min-w-0 flex-1 flex-col gap-5 overflow-y-auto px-8 py-7"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2 text-xs leading-4 text-text-tertiary">
          <span
            aria-hidden="true"
            style={{ backgroundColor: tokens.swatch }}
            className="h-2.5 w-2.5 rounded-full border border-black/15"
          />
          <span>{t('pdfAnnotations.search.groupHeading')}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {t('pdfAnnotations.sourceNote.pageHeading', { page: hit.page })}
          </span>
        </div>
        <h2 className="text-lg font-semibold leading-6 tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]">
          <HighlightedText text={shortCitationTitle(hit.sourceFilename)} query={query} />
        </h2>
      </div>

      <div className="h-px shrink-0 bg-border" />

      <div style={{ borderInlineStartColor: accent }} className="border-s-[3px] ps-4">
        {hit.kind === 'area' ? (
          <div className="flex items-center gap-2 text-sm text-foreground">
            <Crop className="h-4 w-4 text-muted-foreground" />
            <span>{t('pdfAnnotations.area.regionOnPage', { page: hit.page })}</span>
          </div>
        ) : (
          <blockquote className="text-[14px] leading-relaxed text-foreground">
            <HighlightedText text={hit.quote ?? ''} query={query} />
          </blockquote>
        )}
      </div>

      {hasComment && (
        <div className="rounded-lg border border-border bg-surface px-3.5 py-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <MessageCircle className="h-3 w-3" />
            <span>{t('pdfAnnotations.popover.commentLabel')}</span>
          </div>
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground">
            <HighlightedText text={hit.comment ?? ''} query={query} />
          </p>
        </div>
      )}
    </div>
  )
}
