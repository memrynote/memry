import { useMemo } from 'react'
import { ChevronLeft, ChevronRight } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { createJournalDateLabels, formatDateParts, getMonthName } from '@/lib/journal-utils'
import type { JournalViewState } from './date-breadcrumb'
import { useT } from '@memry/i18n/renderer'
import { isSameDayInOtherYear } from '@memry/domain-notes/journal'

interface JournalBreadcrumbProps {
  viewState: JournalViewState
  isToday: boolean
  today: string
  onPreviousDay: () => void
  onNextDay: () => void
  /** The nearest earlier and later years with an entry on this day, as dates, or null. */
  previousYearDate: string | null
  nextYearDate: string | null
  onPreviousYear: () => void
  onNextYear: () => void
  onMonthClick: (year: number, month: number) => void
  onYearClick: (year: number) => void
  onTodayClick: () => void
  className?: string
}

const CRUMB_CLASS =
  'text-xs text-muted-foreground hover:bg-muted active:bg-muted/70 active:text-foreground rounded-sm px-1 py-0.5 transition-colors duration-150 cursor-pointer bg-transparent border-none'

const BACK_BTN_CLASS =
  'flex items-center justify-center shrink-0 text-muted-foreground hover:text-foreground transition-all duration-150 ease-out active:scale-90 bg-transparent border-none cursor-pointer p-0'

export function JournalBreadcrumb({
  viewState,
  isToday,
  today,
  onPreviousDay,
  onNextDay,
  previousYearDate,
  nextYearDate,
  onPreviousYear,
  onNextYear,
  onMonthClick,
  onYearClick,
  onTodayClick: _onTodayClick,
  className
}: JournalBreadcrumbProps) {
  const { t, i18n: _i18n } = useT('journal')
  const dateLabels = useMemo(() => createJournalDateLabels(t), [t])

  const dateParts = useMemo(() => {
    if (viewState.type === 'day') return formatDateParts(viewState.date, dateLabels)
    return null
  }, [viewState, dateLabels])

  if (viewState.type === 'day' && dateParts) {
    return (
      <nav
        aria-label={t('nav.dateNavigation')}
        className={cn('flex items-center gap-1.5 text-xs leading-4 select-none', className)}
      >
        <button
          type="button"
          onClick={onPreviousDay}
          className={BACK_BTN_CLASS}
          aria-label={t('nav.previousDay')}
        >
          <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
        </button>
        <button
          type="button"
          onClick={onNextDay}
          className={BACK_BTN_CLASS}
          aria-label={t('nav.nextDay')}
        >
          <ChevronRight className="h-3.5 w-3.5 rtl:rotate-180" />
        </button>
        <button type="button" onClick={() => onYearClick(dateParts.year)} className={CRUMB_CLASS}>
          {dateParts.year}
        </button>
        <span className="text-xs text-text-secondary px-0.5">/</span>
        <button
          type="button"
          onClick={() => onMonthClick(dateParts.year, dateParts.monthIndex)}
          className={CRUMB_CLASS}
        >
          {dateParts.month}
        </button>
        <span className="text-xs text-text-secondary px-0.5">/</span>
        <span className="text-xs text-foreground font-medium">{dateParts.day}</span>
        {isToday && (
          <span className="ms-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-amber-700 dark:text-amber-400 bg-amber-500/10 rounded-full px-2 py-0.5 border border-amber-500/20">
            {t('date.relative.today')}
          </span>
        )}
        {viewState.date < today && isSameDayInOtherYear(today, viewState.date) && (
          <span className="ms-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-text-secondary bg-surface rounded-full px-2 py-0.5 border border-border">
            {t('pastYears.yearsAgo', { count: Number(today.slice(0, 4)) - dateParts.year })}
          </span>
        )}
        {(previousYearDate || nextYearDate) && (
          <span className="ms-1.5 flex h-5 items-center divide-x divide-border rounded-md border border-border">
            {previousYearDate && (
              <button
                type="button"
                onClick={onPreviousYear}
                className={cn(BACK_BTN_CLASS, 'h-full gap-0.5 ps-1 pe-1.5 text-[11px] leading-5')}
                aria-label={t('pastYears.goToYear', { year: previousYearDate.slice(0, 4) })}
              >
                <ChevronLeft className="h-3 w-3 rtl:rotate-180" />
                {previousYearDate.slice(0, 4)}
              </button>
            )}
            {nextYearDate && (
              <button
                type="button"
                onClick={onNextYear}
                className={cn(BACK_BTN_CLASS, 'h-full gap-0.5 ps-1.5 pe-1 text-[11px] leading-5')}
                aria-label={t('pastYears.goToYear', { year: nextYearDate.slice(0, 4) })}
              >
                {nextYearDate.slice(0, 4)}
                <ChevronRight className="h-3 w-3 rtl:rotate-180" />
              </button>
            )}
          </span>
        )}
      </nav>
    )
  }

  if (viewState.type === 'month') {
    const monthName = getMonthName(viewState.month, dateLabels)
    return (
      <nav
        aria-label={t('nav.dateNavigation')}
        className={cn('flex items-center gap-1.5 text-xs leading-4 select-none', className)}
      >
        <button
          type="button"
          onClick={() => onYearClick(viewState.year)}
          className={BACK_BTN_CLASS}
          aria-label={t('nav.goToYearView')}
        >
          <ChevronLeft className="h-3.5 w-3.5 rtl:rotate-180" />
        </button>
        <button type="button" onClick={() => onYearClick(viewState.year)} className={CRUMB_CLASS}>
          {viewState.year}
        </button>
        <span className="text-xs text-text-secondary px-0.5">/</span>
        <span className="text-xs text-foreground font-medium">{monthName}</span>
      </nav>
    )
  }

  if (viewState.type === 'year') {
    return (
      <nav
        aria-label={t('nav.dateNavigation')}
        className={cn('flex items-center gap-1.5 text-xs leading-4 select-none', className)}
      >
        <span className="text-xs text-foreground font-medium">{viewState.year}</span>
      </nav>
    )
  }

  return null
}
