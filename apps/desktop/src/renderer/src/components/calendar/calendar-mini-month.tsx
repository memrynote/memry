import { useMemo } from 'react'
import { useT } from '@memry/i18n/renderer'
import { getCachedDateTimeFormat } from '@/lib/time-format'
import { cn } from '@/lib/utils'
import { ChevronLeft, ChevronRight } from '@/lib/icons'
import {
  addLocalMonths,
  getMonthGridDays,
  getTodayDateKey,
  getWeekdayLabels,
  isSameMonth,
  parseLocalDate,
  spanDateKeys
} from './date-utils'
import { useWeekStartsOn } from '@/hooks/use-calendar-preferences'
import type { CalendarProjectionItem } from '@/services/calendar-service'

interface CalendarMiniMonthProps {
  anchorDate: string
  items: CalendarProjectionItem[]
  onDateSelect: (date: string) => void
  onMonthChange: (newAnchor: string) => void
}

export function CalendarMiniMonth({
  anchorDate,
  items,
  onDateSelect,
  onMonthChange
}: CalendarMiniMonthProps): React.JSX.Element {
  const { t, i18n } = useT('calendar')
  const weekStartsOn = useWeekStartsOn()
  const date = parseLocalDate(anchorDate)
  const monthLabel = getCachedDateTimeFormat(
    i18n.language,
    { month: 'long', year: 'numeric' },
    'month=long&year=numeric'
  ).format(date)
  const dayHeaders = useMemo(
    () => getWeekdayLabels(i18n.language, weekStartsOn),
    [i18n.language, weekStartsOn]
  )

  const gridDays = useMemo(
    () => getMonthGridDays(anchorDate, weekStartsOn),
    [anchorDate, weekStartsOn]
  )
  const daysWithEvents = useMemo(() => {
    const set = new Set<string>()
    for (const item of items) {
      for (const key of spanDateKeys(item)) {
        set.add(key)
      }
    }
    return set
  }, [items])
  const todayKey = getTodayDateKey()

  return (
    <div className="px-6 py-5">
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-active"
          onClick={() => onMonthChange(addLocalMonths(anchorDate, -1))}
          aria-label={t('toolbar.previous-month')}
        >
          <ChevronLeft className="size-5 rtl:rotate-180" />
        </button>
        <span className="text-sm font-semibold text-foreground">{monthLabel}</span>
        <button
          type="button"
          className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-active"
          onClick={() => onMonthChange(addLocalMonths(anchorDate, 1))}
          aria-label={t('toolbar.next-month')}
        >
          <ChevronRight className="size-5 rtl:rotate-180" />
        </button>
      </div>

      <div className="mb-0.5 grid grid-cols-7">
        {dayHeaders.map((header) => (
          <div key={header} className="py-1 text-center text-sm font-medium text-muted-foreground">
            {header}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7">
        {gridDays.map((day) => {
          const inMonth = isSameMonth(day, anchorDate)
          const today = day === todayKey
          const hasEvent = daysWithEvents.has(day)
          const dayNum = parseInt(day.slice(-2), 10)

          return (
            <button
              key={day}
              type="button"
              className="relative flex flex-col items-center py-0.5"
              onClick={() => onDateSelect(day)}
            >
              <span
                className={cn(
                  'flex size-10 items-center justify-center rounded-full text-sm',
                  today && 'bg-tint font-medium text-tint-foreground',
                  !today && inMonth && 'text-foreground hover:bg-surface-active',
                  !today && !inMonth && 'text-muted-foreground'
                )}
              >
                {dayNum}
              </span>
              {hasEvent && <span className="absolute bottom-0.5 size-[5px] rounded-full bg-tint" />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export default CalendarMiniMonth
