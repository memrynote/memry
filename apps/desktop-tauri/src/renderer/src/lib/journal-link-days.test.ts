import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isJournalDay, isJournalDayPrefix, journalDayOf } from './journal-link-days'
import { runInTz } from './test-support/run-in-tz'

describe('isJournalDay', () => {
  it('accepts a real calendar day, leap days included', () => {
    expect(isJournalDay('2026-11-05')).toBe(true)
    expect(isJournalDay('2024-02-29')).toBe(true)
  })

  it('refuses a date the calendar would roll over into the next month', () => {
    expect(isJournalDay('2026-02-31')).toBe(false)
    expect(isJournalDay('2025-02-29')).toBe(false)
    expect(isJournalDay('2026-04-31')).toBe(false)
  })

  it('refuses text that is not an ISO day', () => {
    expect(isJournalDay('2026-13-01')).toBe(false)
    expect(isJournalDay('2026-11-5')).toBe(false)
    expect(isJournalDay('today')).toBe(false)
    expect(isJournalDay('Meeting notes')).toBe(false)
  })
})

describe('journalDayOf', () => {
  const now = new Date(2026, 0, 31, 12, 0)

  it('maps today, yesterday, tomorrow and journal to local days around now', () => {
    expect(journalDayOf('today', now)).toBe('2026-01-31')
    expect(journalDayOf('journal', now)).toBe('2026-01-31')
    expect(journalDayOf('yesterday', now)).toBe('2026-01-30')
    expect(journalDayOf('tomorrow', now)).toBe('2026-02-01')
  })

  it('crosses month and year boundaries', () => {
    expect(journalDayOf('yesterday', new Date(2026, 2, 1, 12, 0))).toBe('2026-02-28')
    expect(journalDayOf('yesterday', new Date(2024, 2, 1, 12, 0))).toBe('2024-02-29')
    expect(journalDayOf('tomorrow', new Date(2026, 11, 31, 23, 30))).toBe('2027-01-01')
  })

  it('trims and lowercases the query', () => {
    expect(journalDayOf('Today ', now)).toBe('2026-01-31')
    expect(journalDayOf('  TOMORROW', now)).toBe('2026-02-01')
    expect(journalDayOf(' 2026-11-05 ', now)).toBe('2026-11-05')
  })

  it('returns an ISO day as itself, whatever now is', () => {
    expect(journalDayOf('2024-02-29', now)).toBe('2024-02-29')
  })

  it('is null for other words and for days off the calendar', () => {
    expect(journalDayOf('todays', now)).toBeNull()
    expect(journalDayOf('next week', now)).toBeNull()
    expect(journalDayOf('', now)).toBeNull()
    expect(journalDayOf('2026-02-31', now)).toBeNull()
  })
})

/**
 * The renderer project runs on vitest's `threads` pool, where assigning `process.env.TZ` never
 * reaches `tzset`, and CI sits at UTC, which has no DST. So the DST cases run in a child `node`
 * with a real `TZ` via `runInTz`. The module imports through path aliases that bare `node` does
 * not resolve, so the child maps them with a resolve hook. Each case also computes the naive
 * 24-hour step to prove the instant is one where wall-clock arithmetic picks the wrong day.
 */
const LIB_DIR = dirname(expect.getState().testPath!)
const fileUrl = (path: string): string => pathToFileURL(resolve(LIB_DIR, path)).href
const MODULE_URL = fileUrl('journal-link-days.ts')
const ALIASES = {
  '@memry/contracts/journal-api': fileUrl(
    '../../../../../../packages/contracts/src/journal-api.ts'
  ),
  '@/components/calendar/date-utils': fileUrl('../components/calendar/date-utils.ts')
}

function dayIn(
  tz: string,
  query: string,
  now: [number, number, number, number, number]
): { day: string | null; naive: string } {
  const source = `
    import { registerHooks } from 'node:module'
    const aliases = ${JSON.stringify(ALIASES)}
    registerHooks({ resolve: (specifier, context, next) => next(aliases[specifier] ?? specifier, context) })
    const { journalDayOf } = await import(${JSON.stringify(MODULE_URL)})
    const { toLocalDateString } = await import(aliases['@/components/calendar/date-utils'])
    const now = new Date(...${JSON.stringify(now)})
    const offset = { yesterday: -1, tomorrow: 1 }[${JSON.stringify(query)}]
    const naive = toLocalDateString(new Date(now.getTime() + offset * 86400000))
    process.stdout.write(JSON.stringify({ day: journalDayOf(${JSON.stringify(query)}, now), naive }))
  `
  return runInTz(tz, source)
}

describe('journalDayOf across a DST change', () => {
  it('names the next calendar day the night before clocks spring forward', () => {
    // 2026-03-08 02:00 in New York jumps to 03:00, so that day has 23 hours.
    const { day, naive } = dayIn('America/New_York', 'tomorrow', [2026, 2, 7, 23, 30])
    expect(day).toBe('2026-03-08')
    expect(naive).toBe('2026-03-09')
  })

  it('names the next calendar day on the morning clocks fall back', () => {
    // 2026-11-01 02:00 in New York falls back to 01:00, so that day has 25 hours.
    const { day, naive } = dayIn('America/New_York', 'tomorrow', [2026, 10, 1, 0, 30])
    expect(day).toBe('2026-11-02')
    expect(naive).toBe('2026-11-01')
  })
})

describe('isJournalDayPrefix', () => {
  it('accepts a date being typed', () => {
    expect(isJournalDayPrefix('2026')).toBe(true)
    expect(isJournalDayPrefix('2026-')).toBe(true)
    expect(isJournalDayPrefix('2026-11')).toBe(true)
    expect(isJournalDayPrefix('2026-11-0')).toBe(true)
    expect(isJournalDayPrefix('2026-11-05')).toBe(true)
    expect(isJournalDayPrefix(' 2026-11 ')).toBe(true)
  })

  it('refuses anything that cannot grow into an ISO day', () => {
    expect(isJournalDayPrefix('26-11')).toBe(false)
    expect(isJournalDayPrefix('202')).toBe(false)
    expect(isJournalDayPrefix('2026-111')).toBe(false)
    expect(isJournalDayPrefix('2026-11-055')).toBe(false)
    expect(isJournalDayPrefix('today')).toBe(false)
    expect(isJournalDayPrefix('')).toBe(false)
  })
})
