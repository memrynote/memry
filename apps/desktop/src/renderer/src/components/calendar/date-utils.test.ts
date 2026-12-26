import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { runInTz } from '@/lib/test-support/run-in-tz'
import {
  addLocalMonths,
  addLocalYears,
  dateFromDayIndex,
  dayIndexFromDate,
  getWeekViewStart,
  isMultiDaySpan,
  localInputToIso,
  spanCoversDate,
  spanDateKeys,
  spanEndDateKey
} from './date-utils'

// Local instants keep these tests timezone-independent: the projection writes
// local midnights, so the helpers must read them back as local days.
function localIso(year: number, month: number, day: number, hour = 0, minute = 0): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString()
}

describe('multi-day span helpers', () => {
  it('treats a single-day all-day item as one day', () => {
    // #given an all-day item whose end is the next local midnight (exclusive)
    const item = { startAt: localIso(2026, 5, 10), endAt: localIso(2026, 5, 11), isAllDay: true }
    // #then
    expect(spanEndDateKey(item)).toBe('2026-05-10')
    expect(isMultiDaySpan(item)).toBe(false)
    expect(spanDateKeys(item)).toEqual(['2026-05-10'])
  })

  it('covers every day of an all-day span, start and end inclusive', () => {
    // #given May 10 through May 12, stored as an exclusive May 13 midnight
    const item = { startAt: localIso(2026, 5, 10), endAt: localIso(2026, 5, 13), isAllDay: true }
    // #then
    expect(isMultiDaySpan(item)).toBe(true)
    expect(spanDateKeys(item)).toEqual(['2026-05-10', '2026-05-11', '2026-05-12'])
    expect(spanCoversDate(item, '2026-05-11')).toBe(true)
    expect(spanCoversDate(item, '2026-05-13')).toBe(false)
  })

  it('includes the end day of a timed span that finishes mid-day', () => {
    // #given a timed event running from May 10 09:00 to May 12 11:00
    const item = {
      startAt: localIso(2026, 5, 10, 9),
      endAt: localIso(2026, 5, 12, 11),
      isAllDay: false
    }
    // #then
    expect(spanEndDateKey(item)).toBe('2026-05-12')
    expect(spanDateKeys(item)).toHaveLength(3)
  })

  it('excludes a timed span that ends exactly at midnight from the next day', () => {
    // #given an event ending on the stroke of May 11
    const item = {
      startAt: localIso(2026, 5, 10, 22),
      endAt: localIso(2026, 5, 11),
      isAllDay: false
    }
    // #then
    expect(spanEndDateKey(item)).toBe('2026-05-10')
    expect(isMultiDaySpan(item)).toBe(false)
  })

  it('falls back to the start day for a missing or inverted end', () => {
    // #given items with no end, and with an end before the start
    const open = { startAt: localIso(2026, 5, 10, 9), endAt: null }
    const inverted = { startAt: localIso(2026, 5, 10, 9), endAt: localIso(2026, 5, 8, 9) }
    // #then
    expect(spanEndDateKey(open)).toBe('2026-05-10')
    expect(spanEndDateKey(inverted)).toBe('2026-05-10')
  })
})

describe('localInputToIso', () => {
  it('converts a timed local input into an ISO 8601 UTC string ending in Z', () => {
    const result = localInputToIso('2026-04-17T09:30', false)
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('prepends midnight for all-day inputs and returns a valid ISO string', () => {
    const result = localInputToIso('2026-04-17', true)
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('throws when the input cannot be parsed as a date', () => {
    expect(() => localInputToIso('not-a-date', false)).toThrow(/invalid/i)
  })
})

describe('dayIndexFromDate / dateFromDayIndex', () => {
  it('returns 0 for the epoch date', () => {
    // #given / #when
    const index = dayIndexFromDate('2020-01-01')
    // #then
    expect(index).toBe(0)
  })

  it('maps dateFromDayIndex(0) back to epoch', () => {
    // #given / #when
    const date = dateFromDayIndex(0)
    // #then
    expect(date).toBe('2020-01-01')
  })

  it('round-trips arbitrary local dates stably', () => {
    // #given
    const samples = ['2020-01-01', '2021-03-01', '2024-02-29', '2026-04-17', '2030-12-31']
    // #when / #then
    for (const value of samples) {
      expect(dateFromDayIndex(dayIndexFromDate(value))).toBe(value)
    }
  })

  it('increments by one per calendar day across a DST boundary', () => {
    // #given — spring forward in US: 2026-03-08
    const before = dayIndexFromDate('2026-03-07')
    const after = dayIndexFromDate('2026-03-08')
    // #then
    expect(after - before).toBe(1)
  })

  it('supports negative indices (dates before the epoch)', () => {
    // #given / #when
    const index = dayIndexFromDate('2019-12-31')
    // #then
    expect(index).toBe(-1)
    expect(dateFromDayIndex(-1)).toBe('2019-12-31')
  })

  it('returns 7 days between two dates one week apart', () => {
    // #given / #when
    const diff = dayIndexFromDate('2026-04-24') - dayIndexFromDate('2026-04-17')
    // #then
    expect(diff).toBe(7)
  })
})

describe('addLocalMonths / addLocalYears', () => {
  it('clamps to the last day of a shorter target month instead of overflowing', () => {
    expect(addLocalMonths('2026-10-31', 1)).toBe('2026-11-30')
    expect(addLocalMonths('2026-10-31', -1)).toBe('2026-09-30')
    expect(addLocalMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(addLocalMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addLocalMonths('2026-03-31', -1)).toBe('2026-02-28')
    expect(addLocalMonths('2026-03-31', 3)).toBe('2026-06-30')
    expect(addLocalMonths('2026-12-31', 2)).toBe('2027-02-28')
  })

  it('keeps the day when the target month has it', () => {
    expect(addLocalMonths('2028-02-29', 1)).toBe('2028-03-29')
    expect(addLocalMonths('2026-01-15', -13)).toBe('2024-12-15')
  })

  it('moves Feb 29 to Feb 28 in a non-leap year', () => {
    expect(addLocalYears('2028-02-29', 1)).toBe('2029-02-28')
    expect(addLocalYears('2028-02-29', -4)).toBe('2024-02-29')
  })
})

describe('getWeekViewStart', () => {
  // 2026-05-13 is a Wednesday; 2026-05-10 the Sunday and 2026-05-11 the Monday before it.
  const farToday = '2026-09-01'

  it('starts the week on the configured day of the anchor week', () => {
    expect(getWeekViewStart('2026-05-13', 1, farToday)).toBe('2026-05-11')
    expect(getWeekViewStart('2026-05-13', 0, farToday)).toBe('2026-05-10')
  })

  it('keeps an anchor that already sits on the week start', () => {
    expect(getWeekViewStart('2026-05-11', 1, farToday)).toBe('2026-05-11')
    expect(getWeekViewStart('2026-05-10', 0, farToday)).toBe('2026-05-10')
  })

  it("moves a Sunday anchor into the previous Monday's week", () => {
    expect(getWeekViewStart('2026-05-17', 1, farToday)).toBe('2026-05-11')
  })

  it('keeps today on screen when the days shown hold it but its week starts later', () => {
    // Monday-first week May 11-17 holds Sunday May 17; flipped to Sunday-first, May 11's own
    // week (May 10-16) would drop today, so the week of today (May 17-23) is shown.
    expect(getWeekViewStart('2026-05-11', 0, '2026-05-17')).toBe('2026-05-17')
    expect(getWeekViewStart('2026-05-11', 0, '2026-05-16')).toBe('2026-05-10')
  })
})

describe('parseLocalDate weekday', () => {
  // Week view headers read the weekday from parseLocalDate; `new Date('2026-11-04')` is UTC
  // midnight, which is Tuesday evening in UTC-3. Runs in a child node because the threads pool
  // cannot change TZ in-process; date-utils.ts is import-free so node can load it directly.
  const moduleUrl = pathToFileURL(
    resolve(dirname(expect.getState().testPath!), 'date-utils.ts')
  ).href

  it.each(['America/Sao_Paulo', 'America/Los_Angeles', 'Asia/Istanbul', 'Pacific/Kiritimati'])(
    'reports Wednesday for 2026-11-04 in %s',
    (tz) => {
      const source = `
        const { parseLocalDate } = await import(${JSON.stringify(moduleUrl)})
        process.stdout.write(JSON.stringify(parseLocalDate('2026-11-04').getDay()))
      `
      expect(runInTz<number>(tz, source)).toBe(3)
    }
  )

  it('preserves single-day and multi-day span bounds across DST spring-forward and fall-back in America/Los_Angeles', () => {
    const source = `
      const { getSpanBounds, spanDateKeys } = await import(${JSON.stringify(moduleUrl)})
      const localIso = (y, m, d, h = 0) => new Date(y, m - 1, d, h, 0, 0, 0).toISOString()
      const springSingle = { startAt: localIso(2026, 3, 8), endAt: localIso(2026, 3, 9), isAllDay: true }
      const springSpan = { startAt: localIso(2026, 3, 7), endAt: localIso(2026, 3, 10), isAllDay: true }
      const fallSingle = { startAt: localIso(2026, 11, 1), endAt: localIso(2026, 11, 2), isAllDay: true }
      const fallSpan = { startAt: localIso(2026, 10, 31), endAt: localIso(2026, 11, 3), isAllDay: true }
      process.stdout.write(JSON.stringify({
        springSingle: getSpanBounds(springSingle),
        springSpanKeys: spanDateKeys(springSpan),
        fallSingle: getSpanBounds(fallSingle),
        fallSpanKeys: spanDateKeys(fallSpan)
      }))
    `
    expect(runInTz('America/Los_Angeles', source)).toEqual({
      springSingle: { startKey: '2026-03-08', endKey: '2026-03-08', isMultiDay: false },
      springSpanKeys: ['2026-03-07', '2026-03-08', '2026-03-09'],
      fallSingle: { startKey: '2026-11-01', endKey: '2026-11-01', isMultiDay: false },
      fallSpanKeys: ['2026-10-31', '2026-11-01', '2026-11-02']
    })
  })
})
