import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TFunction } from 'i18next'
import { getActiveLocale, setActiveLocale } from '@/lib/active-locale'
import { getClockFormatPref, setClockFormatPref, type ClockFormat } from '@/lib/time-format'
import { formatRelativePast } from '@/lib/format-relative-past'
import { formatRelativeFuture } from '@/lib/format-relative-future'
import { formatRelativeTime, formatValue } from '@/components/tasks/task-activity-row'
import { dayLabel } from '@/components/search/search-format'
import { formatEventTime } from '@/pages/canvas/canvas-cards'
import { formatShortDate, formatDueDate } from '@/pages/canvas/canvas-add-card'
import { formatTimestamp } from '@/lib/inbox-utils'
import { formatDateShort, formatDayName } from '@/lib/task-utils/task-formatting'
import { formatSummaryValue } from '@/lib/summary-evaluator'
import { buildUpcomingDays, buildWeekDays, relativeDayLabel } from '@/lib/home/journal-widget-data'
import { datePresetSpan } from '@/components/search/search-date-presets'
import { formatSocialTimestamp } from '@/components/social-card'

const REGIONAL_LOCALES = ['en-US', 'tr-TR', 'de-DE', 'ja-JP', 'ar-SA'] as const
const ACTIVE_LOCALES = ['en', 'tr', 'de', 'ja', 'ar'] as const
const CLOCK_FORMATS: readonly ClockFormat[] = ['12h', '24h']

// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- test stub translator matching task-activity-row's passthrough fallback
const passthroughT = ((key: string) => key) as unknown as TFunction<'tasks'>

describe('refactored Intl formatters parity and cache reuse', () => {
  const originalLocale = getActiveLocale()
  const originalClock = getClockFormatPref()

  afterEach(() => {
    setActiveLocale(originalLocale)
    setClockFormatPref(originalClock)
    vi.restoreAllMocks()
  })

  it('matches uncached Intl across locales and clock formats with zero repeat constructions', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    const OriginalRelativeTimeFormat = Intl.RelativeTimeFormat
    const OriginalNumberFormat = Intl.NumberFormat

    const dtfSpy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })
    const rtfSpy = vi.spyOn(Intl, 'RelativeTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.RelativeTimeFormat>
    ) {
      return new OriginalRelativeTimeFormat(...args)
    })
    const nfSpy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.NumberFormat>
    ) {
      return new OriginalNumberFormat(...args)
    })

    const nowDate = new Date(2026, 6, 15, 14, 30, 0)
    const nowMs = nowDate.getTime()
    const pastIso = new Date(nowMs - 5 * 3600_000).toISOString()
    const futureIso = new Date(nowMs + 3 * 86_400_000).toISOString()
    const eventIso = new Date(2026, 6, 20, 15, 45, 0).toISOString()
    const sampleDate = new Date(2026, 6, 20, 15, 45, 0)

    for (let idx = 0; idx < REGIONAL_LOCALES.length; idx++) {
      const locale = REGIONAL_LOCALES[idx]
      const activeLocale = ACTIVE_LOCALES[idx]
      setActiveLocale(activeLocale)
      for (const clockFormat of CLOCK_FORMATS) {
        setClockFormatPref(clockFormat)
        const hour12 = clockFormat === '12h'

        // 1. TaskActivityRow formatRelativeTime & formatValue (temporal)
        const expectedRelPast = new OriginalRelativeTimeFormat(locale, { numeric: 'auto' }).format(
          -5,
          'hour'
        )
        const expectedRelFuture = new OriginalRelativeTimeFormat(locale, {
          numeric: 'auto'
        }).format(3, 'day')
        expect(formatRelativeTime(pastIso, locale, nowMs)).toBe(expectedRelPast)
        expect(formatRelativeTime(futureIso, locale, nowMs)).toBe(expectedRelFuture)
        expect(formatRelativeTime('not-a-date', locale, nowMs)).toBe('')

        const expectedDateTime = new OriginalDateTimeFormat(locale, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12
        }).format(new Date(eventIso))
        expect(formatValue(JSON.stringify(eventIso), 'completedAt', locale, passthroughT)).toBe(
          expectedDateTime
        )
        expect(formatValue(JSON.stringify('not-a-date'), 'dueDate', locale, passthroughT)).toBe(
          'not-a-date'
        )

        // 2. formatRelativePast & formatRelativeFuture
        expect(formatRelativePast(pastIso, locale, nowMs)).toBe(expectedRelPast)
        expect(formatRelativeFuture(futureIso, locale, nowMs)).toBe(expectedRelFuture)
        expect(formatRelativePast(futureIso, locale, nowMs)).toBe(
          new OriginalRelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second')
        )
        expect(formatRelativeFuture(pastIso, locale, nowMs)).toBe(
          new OriginalRelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'second')
        )

        // 3. search-format dayLabel
        const expectedToday = new OriginalRelativeTimeFormat(locale, { numeric: 'auto' }).format(
          0,
          'day'
        )
        expect(dayLabel('2026-07-15', locale, nowDate)).toBe(
          expectedToday.charAt(0).toLocaleUpperCase() + expectedToday.slice(1)
        )
        expect(dayLabel('2026-07-18', locale, nowDate)).toBe(
          new OriginalDateTimeFormat(locale, { weekday: 'short' }).format(new Date(2026, 6, 18))
        )
        expect(dayLabel('2026-08-25', locale, nowDate)).toBe(
          new OriginalDateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
            new Date(2026, 7, 25)
          )
        )
        expect(dayLabel('2024-08-25', locale, nowDate)).toBe(
          new OriginalDateTimeFormat(locale, {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
          }).format(new Date(2024, 7, 25))
        )
        expect(dayLabel('bad-iso', locale, nowDate)).toBe('bad-iso')

        // 4. canvas-cards formatEventTime (uses activeLocale)
        const expectedEventDate = new OriginalDateTimeFormat(activeLocale, {
          month: 'short',
          day: 'numeric'
        }).format(new Date(eventIso))
        const expectedEventTime = new OriginalDateTimeFormat(activeLocale, {
          hour: 'numeric',
          minute: '2-digit',
          hour12
        }).format(new Date(eventIso))
        expect(formatEventTime(eventIso, false, 'All day')).toBe(
          `${expectedEventDate} · ${expectedEventTime}`
        )
        expect(formatEventTime(eventIso, true, 'All day')).toBe(`${expectedEventDate} · All day`)
        expect(formatEventTime('invalid', false, 'All day')).toBe('invalid')

        // 5. inbox-utils & task-formatting & summary-evaluator (use activeLocale)
        expect(formatTimestamp(sampleDate, 'OLDER', clockFormat)).toBe(expectedEventDate)
        expect(formatDateShort(sampleDate)).toBe(expectedEventDate)
        expect(formatDayName(sampleDate)).toBe(
          new OriginalDateTimeFormat(activeLocale, { weekday: 'long' }).format(sampleDate)
        )
        expect(formatSummaryValue(12345.678, { type: 'average' })).toBe(
          new OriginalNumberFormat(activeLocale, {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
          }).format(12345.678)
        )
        expect(formatSummaryValue(4200, { type: 'count' })).toBe(
          new OriginalNumberFormat(activeLocale).format(4200)
        )

        // 6. journal-widget-data & search-date-presets (explicit locale)
        const week = buildWeekDays('2026-07-15', new Set(['2026-07-15']), locale)
        expect(week[6].weekdayNarrow).toBe(
          new OriginalDateTimeFormat(locale, { weekday: 'narrow' }).format(new Date(2026, 6, 15))
        )
        const upcoming = buildUpcomingDays('2026-07-15', locale, 3)
        expect(upcoming[1].weekdayShort).toBe(
          new OriginalDateTimeFormat(locale, { weekday: 'short' }).format(new Date(2026, 6, 16))
        )
        expect(relativeDayLabel('2026-07-01', '2026-07-15', locale)).toEqual({
          kind: 'date',
          text: new OriginalDateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
            new Date(2026, 6, 1)
          )
        })
        expect(datePresetSpan('today', locale, nowDate)).toBe(
          new OriginalDateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(nowDate)
        )

        // 7. canvas-add-card formatShortDate / formatDueDate (default runtime locale)
        expect(formatShortDate('2026-07-20T12:00:00Z', nowDate)).toBe(
          new OriginalDateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
            new Date('2026-07-20T12:00:00Z')
          )
        )
        expect(formatDueDate('2024-07-20', nowDate)).toBe(
          new OriginalDateTimeFormat(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
          }).format(new Date(2024, 6, 20))
        )
        expect(formatShortDate('invalid', nowDate)).toBeNull()
      }
    }

    // Warm-cache invariant: repeating 200 iterations in an already-seen locale/clock
    // performs ZERO additional Intl constructor calls.
    setActiveLocale('en')
    setClockFormatPref('12h')
    // Ensure all shapes are warmed for en-US / 12h
    formatRelativeTime(pastIso, 'en-US', nowMs)
    formatValue(JSON.stringify(eventIso), 'completedAt', 'en-US', passthroughT)
    formatRelativePast(pastIso, 'en-US', nowMs)
    formatRelativeFuture(futureIso, 'en-US', nowMs)
    dayLabel('2026-07-15', 'en-US', nowDate)
    dayLabel('2026-07-18', 'en-US', nowDate)
    dayLabel('2026-08-25', 'en-US', nowDate)
    dayLabel('2024-08-25', 'en-US', nowDate)
    formatEventTime(eventIso, false, 'All day')
    formatTimestamp(sampleDate, 'OLDER', '12h')
    formatDateShort(sampleDate)
    formatDayName(sampleDate)
    formatSummaryValue(12345.678, { type: 'average' })
    formatSummaryValue(4200, { type: 'count' })

    const dtfBefore = dtfSpy.mock.calls.length
    const rtfBefore = rtfSpy.mock.calls.length
    const nfBefore = nfSpy.mock.calls.length

    for (let i = 0; i < 200; i++) {
      formatRelativeTime(pastIso, 'en-US', nowMs)
      formatValue(JSON.stringify(eventIso), 'completedAt', 'en-US', passthroughT)
      formatRelativePast(pastIso, 'en-US', nowMs)
      formatRelativeFuture(futureIso, 'en-US', nowMs)
      dayLabel('2026-07-15', 'en-US', nowDate)
      dayLabel('2026-07-18', 'en-US', nowDate)
      dayLabel('2026-08-25', 'en-US', nowDate)
      dayLabel('2024-08-25', 'en-US', nowDate)
      formatEventTime(eventIso, false, 'All day')
      formatTimestamp(sampleDate, 'OLDER', '12h')
      formatDateShort(sampleDate)
      formatDayName(sampleDate)
      formatSummaryValue(12345.678, { type: 'average' })
      formatSummaryValue(4200, { type: 'count' })
    }

    expect(dtfSpy.mock.calls.length).toBe(dtfBefore)
    expect(rtfSpy.mock.calls.length).toBe(rtfBefore)
    expect(nfSpy.mock.calls.length).toBe(nfBefore)
  })

  it('matches Date.prototype.toLocaleString for SocialCard timestamps across locales and 12h/24h', () => {
    const locales = ['en-US', 'en-GB', 'tr-TR', 'de-DE', 'ja', 'ko-KR', 'fr-FR', 'ar-SA'] as const
    const timestamps = [
      new Date(2026, 0, 5, 4, 5, 6),
      new Date(2026, 6, 15, 14, 35, 9),
      new Date(2026, 11, 31, 0, 0, 0)
    ]

    for (const locale of locales) {
      for (const clockFormat of CLOCK_FORMATS) {
        setClockFormatPref(clockFormat)
        const hour12 = clockFormat === '12h'
        for (const date of timestamps) {
          expect(formatSocialTimestamp(date.toISOString(), locale)).toBe(
            date.toLocaleString(locale, { hour12 })
          )
        }
      }
    }

    expect(formatSocialTimestamp('not-a-date', 'en-US')).toBe('Invalid Date')
  })
})
