import { memo, useCallback } from 'react'
import { Archive } from '@/lib/icons'
import { useT } from '@memry/i18n/renderer'

import { cn } from '@/lib/utils'
import { QuickSnoozeButton } from '@/components/snooze'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

interface QuickActionsProps {
  itemId: string
  onArchive: (id: string) => void
  onSnooze?: (id: string, snoozeUntil: string) => void
  onSnoozeOpenChange?: (open: boolean) => void
  variant?: 'row' | 'card'
  className?: string
}

const QuickActions = memo(function QuickActions({
  itemId,
  onArchive,
  onSnooze,
  onSnoozeOpenChange,
  variant = 'row',
  className
}: QuickActionsProps): React.JSX.Element {
  const { t } = useT('inbox')

  const handleArchive = useCallback(
    (e: React.MouseEvent): void => {
      e.stopPropagation()
      onArchive(itemId)
    },
    [itemId, onArchive]
  )

  const handleSnooze = useCallback(
    (snoozeUntil: string): void => {
      onSnooze?.(itemId, snoozeUntil)
    },
    [itemId, onSnooze]
  )

  const isRow = variant === 'row'

  return (
    <div
      className={cn('flex items-center', isRow ? 'gap-1' : 'gap-2', className)}
      // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- ARIA widget pattern; native tag would change styling or behavior
      role="group"
      aria-label={t('quickActions.groupAria')}
    >
      {/* Snooze button - with dropdown picker */}
      {onSnooze && (
        <QuickSnoozeButton
          onSnooze={handleSnooze}
          showLabel={false}
          onOpenChange={onSnoozeOpenChange}
        />
      )}

      {/* Archive button */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={handleArchive}
            className={cn(
              'rounded-md',
              'transition-[background-color,color,transform] duration-[var(--duration-instant)] ease-[var(--ease-out)]',
              'focus-visible:outline-none',
              'hover:scale-110 active:scale-95',
              isRow
                ? 'p-1.5 text-muted-foreground hover:text-foreground hover:bg-accent'
                : 'p-2 text-muted-foreground hover:text-foreground hover:bg-accent'
            )}
            aria-label={t('quickActions.archiveItem')}
          >
            <Archive className="size-4" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{t('quickActions.archive')}</TooltipContent>
      </Tooltip>
    </div>
  )
})

export { QuickActions, type QuickActionsProps }
