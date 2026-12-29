/**
 * JournalYearView Component
 * Displays all months in a year as a 3x4 grid of cards
 */

import { cn } from '@/lib/utils'
import { createJournalDateLabels, type MonthStat } from '@/lib/journal-utils'
import { useT } from '@memry/i18n/renderer'
import { useMemo } from 'react'
import { useToday } from '@/hooks/use-today'

// =============================================================================
// TYPES
// =============================================================================

export interface JournalYearViewProps {
  /** Year to display */
  year: number
  /** Month statistics for the year */
  monthStats: MonthStat[]
  /** Current month (0-11) for highlighting */
  currentMonth?: number
  /** Callback when a month is clicked */
  onMonthClick: (month: number) => void
  /** Additional CSS classes */
  className?: string
}

// =============================================================================
// HEATMAP COLORS
// =============================================================================

const HEATMAP_COLORS = {
  0: 'bg-border',
  1: 'bg-[#9be9a8]',
  2: 'bg-[#40c463]',
  3: 'bg-[#30a14e]',
  4: 'bg-[#216e39]'
} as const

// =============================================================================
// MONTH CARD COMPONENT
// =============================================================================

interface MonthCardProps {
  stat: MonthStat
  isCurrent: boolean
  onClick: () => void
  monthShort: string
  dayLabel: string
}

function MonthCard({ stat, isCurrent, onClick, monthShort, dayLabel }: MonthCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        // Base styling
        'flex min-w-0 flex-col items-start gap-1 rounded-lg p-4 text-start transition-colors duration-150',
        'hover:bg-surface-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
        'motion-safe:active:scale-[0.98]',
        isCurrent ? 'bg-accent-purple/5 ring-1 ring-inset ring-accent-purple/30' : 'bg-muted/50'
      )}
    >
      {/* Month Name */}
      <span
        className={cn(
          'text-base font-medium',
          isCurrent ? 'text-accent-purple' : 'text-foreground'
        )}
      >
        {monthShort}
      </span>

      {/* Entry Count */}
      <span className="text-xs text-muted-foreground">
        {stat.entryCount} {dayLabel}
      </span>

      {/* Activity Dots */}
      <div className="mt-2 flex items-center gap-1">
        {stat.activityDots.map((level, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- fixed-size dot strip, positional
          <span key={index} className={cn('size-2 rounded-full', HEATMAP_COLORS[level])} />
        ))}
        {/* Fill remaining dots if less than 5 */}
        {Array.from({ length: Math.max(0, 5 - stat.activityDots.length) }).map((_, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- fixed-size dot strip, positional
          <span key={`empty-${index}`} className="size-2 rounded-full bg-border" />
        ))}
      </div>
    </button>
  )
}

// =============================================================================
// MAIN COMPONENT
// =============================================================================

export function JournalYearView({
  year,
  monthStats,
  currentMonth,
  onMonthClick,
  className
}: JournalYearViewProps): React.JSX.Element {
  const { t: tPhaseF } = useT('journal')
  const { t, i18n: _i18n } = useT('journal')
  const dateLabels = useMemo(() => createJournalDateLabels(t), [t])
  // Get current month from date if not provided
  const today = useToday()
  const currentMonthIndex = currentMonth ?? Number(today.slice(5, 7)) - 1
  const currentYear = Number(today.slice(0, 4))
  const isCurrentYear = year === currentYear

  return (
    <div className={cn('@container flex flex-col gap-6', className)}>
      {/* Month Grid - 3x4 */}
      <div className="grid grid-cols-2 gap-3 @sm:grid-cols-3 @2xl:grid-cols-4">
        {monthStats.map((stat) => (
          <MonthCard
            key={stat.month}
            stat={stat}
            isCurrent={isCurrentYear && stat.month === currentMonthIndex}
            onClick={() => onMonthClick(stat.month)}
            monthShort={dateLabels.monthsShort[stat.month]}
            dayLabel={stat.entryCount === 1 ? t('count.day') : t('count.days')}
          />
        ))}
      </div>

      {/* Year Summary */}
      <div className="flex items-center justify-center gap-6 border-t border-border pt-5">
        <div className="text-center">
          <p className="text-2xl font-medium text-foreground">
            {monthStats.reduce((sum, s) => sum + s.entryCount, 0)}
          </p>
          <p className="text-xs text-muted-foreground">{t('count.daysWithEntries')}</p>
        </div>
        <div className="w-px h-8 bg-border" />
        <div className="text-center">
          <p className="text-2xl font-medium text-foreground">
            {Math.round(monthStats.reduce((sum, s) => sum + s.totalChars, 0) / 1000)}
            {tPhaseF('phaseF.componentsJournalJournalYearView.k')}
          </p>
          <p className="text-xs text-muted-foreground">{t('count.charactersWritten')}</p>
        </div>
      </div>
    </div>
  )
}

export default JournalYearView
