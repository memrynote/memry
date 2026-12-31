import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useT } from '@memry/i18n/renderer'
import { Search, X } from '@/lib/icons'
import { calendarService, type CalendarProjectionItem } from '@/services/calendar-service'
import { calendarRangeKeys } from '@/hooks/use-calendar-range'
import { VISUAL_TYPE_META } from './visual-type-meta'
import { useActiveCalendarScope, allItems } from './calendar-scope'
import { filterCalendarItems } from './calendar-search-filter'
import { useGeneralSettings } from '@/hooks/use-general-settings'
import { isHour12 } from '@/lib/time-format'

const SEARCH_WINDOW_YEARS_PAST = 2
const SEARCH_WINDOW_YEARS_FUTURE = 3

interface CalendarSearchProps {
  onJump: (item: CalendarProjectionItem) => void
}

export function CalendarSearch({ onJump }: CalendarSearchProps): React.JSX.Element {
  const { t, i18n } = useT('calendar')
  const {
    settings: { clockFormat }
  } = useGeneralSettings()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // Captured when search opens so proximity sorting stays stable across renders.
  const [nowMs, setNowMs] = useState(0)

  // ponytail: search scans a fixed ±-year window of the same projection the
  // calendar renders. Widen the window or add a dedicated calendar FTS index if
  // events ever fall outside it.
  const [range] = useState(() => {
    const now = new Date()
    return {
      startAt: new Date(now.getFullYear() - SEARCH_WINDOW_YEARS_PAST, 0, 1).toISOString(),
      endAt: new Date(now.getFullYear() + SEARCH_WINDOW_YEARS_FUTURE, 0, 1).toISOString(),
      includeUnselectedSources: true
    }
  })

  const { data: rangeData, isLoading: rangeIsLoading } = useQuery({
    queryKey: calendarRangeKeys.range(range),
    queryFn: () => calendarService.getRange(range),
    enabled: open
  })

  const scope = useActiveCalendarScope()
  const matches = scope?.matches
  const results = useMemo(
    () =>
      filterCalendarItems(
        matches ? (rangeData?.items.filter(matches) ?? []) : (rangeData?.items ?? []),
        query,
        nowMs
      ),
    [rangeData, query, nowMs, matches]
  )

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      }),
    [i18n.language]
  )

  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: isHour12(clockFormat)
      }),
    [i18n.language, clockFormat]
  )

  const close = (): void => {
    setOpen(false)
    setQuery('')
  }

  const jump = (item: CalendarProjectionItem): void => {
    onJump(item)
    close()
  }

  const formatWhen = (item: CalendarProjectionItem): string => {
    const start = new Date(item.startAt)
    if (item.isAllDay) return dateFormatter.format(start)
    return `${dateFormatter.format(start)} · ${timeFormatter.format(start)}`
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setNowMs(Date.now())
          setOpen(true)
        }}
        className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
        aria-label={t('search.open')}
      >
        <Search className="size-4" />
      </button>
    )
  }

  return (
    <div className="relative size-9">
      <div className="absolute end-0 top-0 flex h-9 items-center gap-1.5 rounded-full border border-border bg-background ps-3 pe-1.5">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- deliberate focus on open of a just-opened popover/inline editor
          autoFocus
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              close()
            } else if (event.key === 'Enter' && results[0]) {
              // ponytail: Enter jumps to the top match; arrow-key row navigation
              // can be added if users ask for it.
              jump(results[0])
            }
          }}
          placeholder={t('search.placeholder')}
          aria-label={t('search.open')}
          className="w-44 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          onClick={close}
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
          aria-label={t('search.close')}
        >
          <X className="size-4" />
        </button>
      </div>

      {query.trim() && (
        <div className="absolute end-0 top-full z-50 mt-2 max-h-80 w-80 overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg">
          {scope && !scope.isAll && (
            <div className="flex items-center justify-between p-2 text-xs">
              <span>
                {scope.label} · {results.length}
              </span>
              <button type="button" className="text-tint" onClick={() => scope.apply(allItems)}>
                {t('scope.searchAll')}
              </button>
            </div>
          )}
          {results.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              {rangeIsLoading ? t('state.preparing') : t('search.no-results')}
            </p>
          ) : (
            results.map((item) => (
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- button name comes from the title and time text rendered inside it
              <button
                key={item.projectionId}
                type="button"
                onClick={() => jump(item)}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-start transition-colors hover:bg-accent"
              >
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full ring-1 ring-border"
                  style={{
                    backgroundColor: item.displayColor ?? VISUAL_TYPE_META[item.visualType].dotColor
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">
                    {item.title || t('time.new-event')}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {formatWhen(item)}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

export default CalendarSearch
