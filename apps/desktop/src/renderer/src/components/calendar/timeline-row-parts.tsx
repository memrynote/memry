import { useCallback } from 'react'
import { useT } from '@memry/i18n/renderer'
import { ChevronDown } from '@/lib/icons'
import { getCachedDateTimeFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import { parseLocalDate } from './date-utils'
import { inclusiveDays, type TimelineShape } from './timeline-model'

/** `YYYY-MM-DD` to a short label; the year is added only when it is not this one. */
export type DayFormatter = (date: string) => string

export function useDayFormatter(today: string): DayFormatter {
  const { i18n } = useT('calendar')
  const thisYear = today.slice(0, 4)
  const { language } = i18n
  return useCallback(
    (date: string) => {
      const formatter = date.startsWith(thisYear)
        ? getCachedDateTimeFormat(
            language,
            { month: 'short', day: 'numeric' },
            'day=numeric&month=short'
          )
        : getCachedDateTimeFormat(
            language,
            { month: 'short', day: 'numeric', year: 'numeric' },
            'day=numeric&month=short&year=numeric'
          )
      return formatter.format(parseLocalDate(date))
    },
    [language, thisYear]
  )
}

export function useDescribeShape(
  formatDay: DayFormatter
): (shape: TimelineShape, isOverdue?: boolean) => string {
  const { t } = useT('calendar')
  return useCallback(
    (shape: TimelineShape, isOverdue = false) => {
      const base = (() => {
        switch (shape.kind) {
          case 'span':
            return t('timeline.span', {
              start: formatDay(shape.start),
              end: formatDay(shape.end),
              count: inclusiveDays(shape.start, shape.end)
            })
          case 'due':
            return t('timeline.due', { date: formatDay(shape.date) })
          case 'start':
            return t('timeline.starts', { date: formatDay(shape.date) })
          default:
            return t('timeline.no-date')
        }
      })()
      return isOverdue ? `${base}, ${t('timeline.overdue')}` : base
    },
    [t, formatDay]
  )
}

export function ResizeHandle({
  side,
  visible,
  onPointerDown
}: {
  side: 'start' | 'end'
  visible: boolean
  onPointerDown: (event: React.PointerEvent) => void
}): React.JSX.Element {
  return (
    <div
      data-testid={`timeline-resize-${side}`}
      onPointerDown={onPointerDown}
      className={cn(
        'absolute inset-y-0 z-10 flex w-2.5 cursor-ew-resize items-center justify-center',
        side === 'start' ? 'start-0' : 'end-0'
      )}
    >
      <span
        className={cn(
          'h-3 w-1 rounded-full bg-background shadow-[0_0_0_1px_var(--chip-rail)] transition-opacity duration-100',
          visible ? 'opacity-100' : 'opacity-0 group-hover/bar:opacity-100'
        )}
      />
    </div>
  )
}

/**
 * Chevron slot at the start of a parent task's list cell. The slot is always
 * 16px wide (20px in from the edge), so parents with and without subtasks
 * keep their status checkboxes aligned.
 */
export function SubtaskToggle({
  title,
  count,
  open,
  onToggle
}: {
  title: string
  count: number
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  const { t } = useT('calendar')
  return (
    <span
      className="relative flex size-4 shrink-0 items-center justify-center"
      style={{ marginInlineStart: 20 }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {count > 0 && (
        <button
          type="button"
          data-testid="timeline-subtask-toggle"
          aria-expanded={open}
          aria-label={t(open ? 'timeline.subtasks.collapse' : 'timeline.subtasks.expand', {
            title,
            count
          })}
          onClick={onToggle}
          className="flex size-4 items-center justify-center rounded text-text-tertiary hover:bg-surface-active/60 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-3 transition-transform duration-150 ease-out',
              !open && '-rotate-90 rtl:rotate-90'
            )}
          />
        </button>
      )}
    </span>
  )
}
