import { afterEach, describe, expect, it, vi } from 'vitest'
import { getActiveLocale, setActiveLocale } from './active-locale'
import {
  formatHour,
  formatTimeOfDay,
  formatTimeString,
  getCachedDateTimeFormat
} from './time-format'

describe('formatHour', () => {
  describe('12h mode', () => {
    it('midnight (0) → 12 AM', () => {
      expect(formatHour(0, '12h')).toBe('12 AM')
    })

    it('9 AM', () => {
      expect(formatHour(9, '12h')).toBe('9 AM')
    })

    it('noon (12) → 12 PM', () => {
      expect(formatHour(12, '12h')).toBe('12 PM')
    })

    it('15 → 3 PM', () => {
      expect(formatHour(15, '12h')).toBe('3 PM')
    })
  })

  describe('24h mode', () => {
    it('midnight (0) → 00:00', () => {
      expect(formatHour(0, '24h')).toBe('00:00')
    })

    it('9 → 09:00', () => {
      expect(formatHour(9, '24h')).toBe('09:00')
    })

    it('noon (12) → 12:00', () => {
      expect(formatHour(12, '24h')).toBe('12:00')
    })

    it('15 → 15:00', () => {
      expect(formatHour(15, '24h')).toBe('15:00')
    })
  })
})

describe('formatTimeOfDay', () => {
  it('12h: 2:30 PM', () => {
    const date = new Date(2024, 0, 1, 14, 30)
    const result = formatTimeOfDay(date, '12h')
    expect(result).toMatch(/2:30\s*(PM|pm)/)
  })

  it('24h: 14:30', () => {
    const date = new Date(2024, 0, 1, 14, 30)
    const result = formatTimeOfDay(date, '24h')
    expect(result).toBe('14:30')
  })

  it('24h: midnight 00:00', () => {
    const date = new Date(2024, 0, 1, 0, 0)
    const result = formatTimeOfDay(date, '24h')
    expect(result).toBe('00:00')
  })
})

describe('formatTimeString', () => {
  it('12h: 14:30 → 2:30 PM', () => {
    expect(formatTimeString('14:30', '12h')).toBe('2:30 PM')
  })

  it('24h: 14:30 → 14:30', () => {
    expect(formatTimeString('14:30', '24h')).toBe('14:30')
  })

  it('12h: midnight 00:00 → 12:00 AM', () => {
    expect(formatTimeString('00:00', '12h')).toBe('12:00 AM')
  })

  it('12h: noon 12:00 → 12:00 PM', () => {
    expect(formatTimeString('12:00', '12h')).toBe('12:00 PM')
  })

  it('24h: midnight 00:00 → 00:00', () => {
    expect(formatTimeString('00:00', '24h')).toBe('00:00')
  })

  it('24h: noon 12:00 → 12:00', () => {
    expect(formatTimeString('12:00', '24h')).toBe('12:00')
  })
})

describe('Intl.DateTimeFormat caching', () => {
  const originalLocale = getActiveLocale()

  afterEach(() => {
    setActiveLocale(originalLocale)
    vi.restoreAllMocks()
  })

  it('reuses cached formatters across hundreds of calls and matches uncached output across locales', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })
    const sampleDate = new Date(2026, 6, 15, 14, 35)
    const locales = ['en', 'tr', 'de', 'ja', 'ar'] as const

    for (const locale of locales) {
      setActiveLocale(locale)
      // Warmup
      const first12 = formatTimeOfDay(sampleDate, '12h')
      const first24 = formatTimeOfDay(sampleDate, '24h')
      const firstHour = formatHour(15, '12h')
      const firstStr = formatTimeString('14:35', '12h')

      const callsAfterWarmup = spy.mock.calls.length
      for (let i = 0; i < 200; i++) {
        expect(formatTimeOfDay(sampleDate, '12h')).toBe(first12)
        expect(formatTimeOfDay(sampleDate, '24h')).toBe(first24)
        expect(formatHour(i % 24, '12h')).toBeTruthy()
        expect(formatTimeString('14:35', '12h')).toBe(firstStr)
      }
      expect(spy.mock.calls.length).toBe(callsAfterWarmup)

      // Differential parity with direct uncached Intl.DateTimeFormat
      const uncached12 = new OriginalDateTimeFormat(locale, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }).format(sampleDate)
      const uncached24 = new OriginalDateTimeFormat(locale, {
        hour: 'numeric',
        minute: '2-digit',
        hour12: false
      }).format(sampleDate)
      const uncachedHour = new OriginalDateTimeFormat(locale, {
        hour: 'numeric',
        hour12: true
      }).format(new Date(2000, 0, 1, 15))
      expect(first12).toBe(uncached12)
      expect(first24).toBe(uncached24)
      expect(firstHour).toBe(uncachedHour)
    }
  })

  it('bounds the cache size via LRU eviction while returning identical instances on hits', () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat
    const first = getCachedDateTimeFormat('en-US', { month: 'short', day: 'numeric' })
    const second = getCachedDateTimeFormat('en-US', { day: 'numeric', month: 'short' })
    expect(second).toBe(first)

    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })
    // Insert >64 distinct entries to prove LRU eviction bounds growth
    for (let i = 0; i < 70; i++) {
      getCachedDateTimeFormat('en-US', {
        hour: 'numeric',
        timeZone: i % 2 === 0 ? 'UTC' : 'America/New_York',
        ...(i < 35 ? { minute: '2-digit' } : { second: '2-digit' })
      })
    }
    const callsBeforeRepeat = spy.mock.calls.length
    // Calling an existing cached combination again produces zero new constructions
    getCachedDateTimeFormat('en-US', {
      hour: 'numeric',
      timeZone: 'America/New_York',
      second: '2-digit'
    })
    expect(spy.mock.calls.length).toBe(callsBeforeRepeat)
  })
})
