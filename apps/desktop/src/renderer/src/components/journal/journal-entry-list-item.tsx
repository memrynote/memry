/**
 * JournalEntryListItem Component
 * Displays a single journal entry in the month list view
 */

import { cn } from '@/lib/utils'
import { createJournalDateLabels, parseISODate } from '@/lib/journal-utils'
import { useT } from '@memry/i18n/renderer'
import { useMemo } from 'react'

// =============================================================================
// TYPES
// =============================================================================

export interface JournalEntryListItemProps {
  /** Day number (1-31) */
  day: number
  /** Day name (Monday, Tuesday, etc.) */
  dayName: string
  /** ISO date string for the entry */
  date: string
  /** Preview text (truncated content) */
  preview?: string
  /** Heatmap activity level (0-4) */
  heatmapLevel: 0 | 1 | 2 | 3 | 4
  /** Whether this is today */
  isToday?: boolean
  /** Whether this is in the future */
  isFuture?: boolean
  /** Click handler */
  onClick: () => void
  /** Additional CSS classes */
  className?: string
}

// =============================================================================
// HEATMAP COLORS (from calendar-heatmap.tsx)
// =============================================================================

const HEATMAP_COLORS = {
  0: 'transparent',
  1: '#9be9a8', // Very light green
  2: '#40c463', // Light green
  3: '#30a14e', // Medium green
  4: '#216e39' // Dark green
} as const

// =============================================================================
// COMPONENT
// =============================================================================

export function JournalEntryListItem({
  day,
  dayName: _dayName,
  date,
  preview,
  heatmapLevel,
  isToday = false,
  isFuture = false,
  onClick,
  className
}: JournalEntryListItemProps): React.JSX.Element {
  const { t, i18n: _i18n } = useT('journal')
  const dateLabels = useMemo(() => createJournalDateLabels(t), [t])
  const hasEntry = heatmapLevel > 0
  const weekdayShort = dateLabels.weekdaysShort[parseISODate(date).getDay()]

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-md px-3 py-2 text-start transition-colors hover:bg-muted',
        'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground',
        isToday && 'bg-accent-purple/5 ring-1 ring-inset ring-accent-purple/30',
        className
      )}
    >
      {/* Activity Dot */}
      <div className="flex-shrink-0 w-3 flex items-center justify-center">
        {hasEntry ? (
          <span
            className="size-2.5 rounded-full"
            style={{ backgroundColor: HEATMAP_COLORS[heatmapLevel] }}
          />
        ) : (
          <span className="size-2 rounded-full border border-border" />
        )}
      </div>

      {/* Day Number + Name */}
      <div className="flex w-20 shrink-0 items-baseline gap-2">
        <span
          className={cn(
            'w-6 shrink-0 text-end text-lg font-medium tabular-nums',
            isToday ? 'text-accent-purple' : hasEntry ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {day}
        </span>
        <span className="text-sm text-muted-foreground truncate">{weekdayShort}</span>
      </div>

      {/* Preview Text */}
      <div className="flex-1 min-w-0">
        {hasEntry ? (
          preview && <p className="text-sm text-foreground/90 truncate">{preview}</p>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            {isFuture ? t('date.relative.future') : t('empty.noEntry')}
          </p>
        )}
      </div>

      {/* Today Badge */}
      {isToday && (
        <span className="flex-shrink-0 text-xs font-medium text-accent-purple px-2 py-0.5 rounded-full bg-accent-purple/10">
          {t('date.relative.today')}
        </span>
      )}
    </button>
  )
}

export default JournalEntryListItem
