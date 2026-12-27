/**
 * Quiet highlight count pill shared between the embedded `/pdf` block and the
 * standalone `PdfViewer` toolbar (Paper A3 / A5 / B1).
 */

import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

interface PdfHighlightCountBadgeProps {
  count: number
  testId: string
  className?: string
}

export function PdfHighlightCountBadge({
  count,
  testId,
  className
}: PdfHighlightCountBadgeProps): React.JSX.Element | null {
  const { t } = useT('notes')
  if (count <= 0) return null

  return (
    <div
      data-testid={testId}
      className={cn(
        'items-center gap-1.5 rounded-md border border-border text-xs tabular-nums text-muted-foreground',
        className
      )}
    >
      <span
        className="h-2 w-2 rounded-full border border-black/15"
        style={{ backgroundColor: '#FBE79A' }}
      />
      <span>{t('pdfAnnotations.toolbar.highlightsCount', { count })}</span>
    </div>
  )
}
