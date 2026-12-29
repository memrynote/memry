import { ChevronRight } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useT } from '@memry/i18n/renderer'

interface InfoHeaderProps {
  isExpanded: boolean
  onToggle: () => void
  variant?: 'default' | 'embedded'
  propertyCount?: number
}

export function InfoHeader({ isExpanded, onToggle, propertyCount = 0 }: InfoHeaderProps) {
  const { t } = useT('notes')

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isExpanded}
      className={cn(
        'group/info-header flex w-fit items-center gap-1.5 rounded-md py-1 pe-2',
        'cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-foreground',
        'transition-opacity duration-150'
      )}
    >
      <ChevronRight
        className={cn(
          'h-3 w-3 shrink-0 transition-transform duration-150',
          isExpanded ? 'rotate-90 text-sidebar-terracotta' : 'text-text-tertiary',
          'group-hover/info-header:text-sidebar-terracotta'
        )}
      />
      <span className="text-[11px] tracking-[0.09em] leading-4 text-muted-foreground transition-colors duration-150 group-hover/info-header:text-foreground">
        {t('properties.title')}
      </span>
      {propertyCount > 0 && (
        <span className="text-[11px] font-medium leading-4 text-muted-foreground tabular-nums">
          · {propertyCount}
        </span>
      )}
    </button>
  )
}
