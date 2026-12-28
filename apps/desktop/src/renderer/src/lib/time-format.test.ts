import { afterEach, describe, expect, it, vi } from 'vitest'
import { getActiveLocale, setActiveLocale } from './active-locale'
import {
  formatDateWithCache,
  formatHour,
  formatTimeOfDay,
  formatTimeString,
  getCachedDateTimeFormat,
  getCachedNumberFormat,
  getCachedRelativeTimeFormat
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
    const third = getCachedDateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: undefined
    })
    const fourth = getCachedDateTimeFormat(
      'en-US',
      { month: 'short', day: 'numeric' },
      'day=numeric&month=short'
    )
    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(fourth).toBe(first)

    // Distinct locale (undefined vs explicit), timeZone, and hour12 never alias
    const defaultLocaleFmt = getCachedDateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric'
    })
    expect(defaultLocaleFmt).not.toBe(first)

    const utcFmt = getCachedDateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: true
    })
    const nyFmt = getCachedDateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'America/New_York',
      hour12: true
    })
    const utc24Fmt = getCachedDateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      hour12: false
    })
    expect(nyFmt).not.toBe(utcFmt)
    expect(utc24Fmt).not.toBe(utcFmt)

    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.DateTimeFormat>
    ) {
      return new OriginalDateTimeFormat(...args)
    })

    // Fill >128 genuinely distinct entries (using distinct timeZones × styles) to force LRU eviction
    const timeZones = [
      'UTC',
      'America/New_York',
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'Europe/London',
      'Europe/Berlin',
      'Europe/Istanbul',
      'Asia/Tokyo',
      'Asia/Shanghai',
      'Asia/Kolkata',
      'Australia/Sydney',
      'Pacific/Auckland',
      'America/Sao_Paulo',
      'Africa/Cairo',
      'Asia/Dubai',
      'Asia/Singapore',
      'Europe/Paris'
    ] as const
    const locales = [
      'en-US',
      'tr-TR',
      'de-DE',
      'ja-JP',
      'ar-SA',
      'fr-FR',
      'es-ES',
      'ko-KR'
    ] as const

    // Insert 18 * 8 = 144 distinct entries (cap is 128)
    for (const locale of locales) {
      for (const timeZone of timeZones) {
        getCachedDateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone })
      }
    }

    const callsAfterFill = spy.mock.calls.length
    // Most recent entry is still hot in cache -> 0 new constructions
    getCachedDateTimeFormat('ko-KR', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'Europe/Paris'
    })
    expect(spy.mock.calls.length).toBe(callsAfterFill)

    // Oldest entry ('en-US' + 'UTC') was evicted -> 1 new construction
    getCachedDateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
    expect(spy.mock.calls.length).toBe(callsAfterFill + 1)
  })
})

describe('formatDateWithCache', () => {
  it('handles Date, finite number timestamps, and non-finite invalid dates cleanly', () => {
    const sample = new Date(2026, 6, 15, 14, 35)
    const opts: Intl.DateTimeFormatOptions = {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    }

    for (const locale of ['en-US', 'tr-TR', 'de-DE', 'ja-JP', 'ar-SA'] as const) {
      const expected = sample.toLocaleDateString(locale, opts)
      expect(formatDateWithCache(sample, locale, opts)).toBe(expected)
      expect(formatDateWithCache(sample.getTime(), locale, opts)).toBe(expected)
    }

    expect(formatDateWithCache(new Date(NaN), 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(Number.NaN, 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(Number.POSITIVE_INFINITY, 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(Number.NEGATIVE_INFINITY, 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(8.64e15 + 1, 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(-8.64e15 - 1, 'en-US', opts)).toBe('Invalid Date')
    expect(formatDateWithCache(8.64e15, 'en-US', opts)).toBe(
      new Date(8.64e15).toLocaleDateString('en-US', opts)
    )
  })
})

describe('Intl.RelativeTimeFormat and Intl.NumberFormat caching', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('caches RelativeTimeFormat by locale and options with bounded LRU eviction', () => {
    const OriginalRtf = Intl.RelativeTimeFormat
    const first = getCachedRelativeTimeFormat('en-US', { numeric: 'auto' })
    const second = getCachedRelativeTimeFormat('en-US', { numeric: 'auto' }, 'numeric=auto')
    const always = getCachedRelativeTimeFormat('en-US', { numeric: 'always' })
    const defaultLocale = getCachedRelativeTimeFormat(undefined, { numeric: 'auto' })

    expect(second).toBe(first)
    expect(always).not.toBe(first)
    expect(defaultLocale).not.toBe(first)

    const spy = vi.spyOn(Intl, 'RelativeTimeFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.RelativeTimeFormat>
    ) {
      return new OriginalRtf(...args)
    })

    // 14 locales * 3 styles * 2 numeric modes = 84 distinct entries (> 64 cap)
    const locales = [
      'en-US',
      'en-GB',
      'tr-TR',
      'de-DE',
      'ja-JP',
      'ar-SA',
      'fr-FR',
      'es-ES',
      'it-IT',
      'pt-BR',
      'ko-KR',
      'nl-NL',
      'pl-PL',
      'sv-SE'
    ] as const
    const styles = ['long', 'short', 'narrow'] as const
    const numerics = ['auto', 'always'] as const

    for (const locale of locales) {
      for (const style of styles) {
        for (const numeric of numerics) {
          getCachedRelativeTimeFormat(locale, { style, numeric })
        }
      }
    }

    const callsAfterFill = spy.mock.calls.length
    // Most recent stays cached
    getCachedRelativeTimeFormat('sv-SE', { style: 'narrow', numeric: 'always' })
    expect(spy.mock.calls.length).toBe(callsAfterFill)

    // Oldest was evicted
    getCachedRelativeTimeFormat('en-US', { style: 'long', numeric: 'auto' })
    expect(spy.mock.calls.length).toBe(callsAfterFill + 1)
  })

  it('caches NumberFormat by locale and options with bounded LRU eviction', () => {
    const OriginalNf = Intl.NumberFormat
    const first = getCachedNumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })
    const second = getCachedNumberFormat(
      'en-US',
      { maximumFractionDigits: 2, minimumFractionDigits: 0 },
      'maximumFractionDigits=2&minimumFractionDigits=0'
    )
    const plain = getCachedNumberFormat('en-US', {}, '')

    expect(second).toBe(first)
    expect(plain).not.toBe(first)

    const spy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (
      ...args: ConstructorParameters<typeof Intl.NumberFormat>
    ) {
      return new OriginalNf(...args)
    })

    // 14 locales * 5 maxFractionDigits = 70 distinct entries (> 64 cap)
    const locales = [
      'en-US',
      'en-GB',
      'tr-TR',
      'de-DE',
      'ja-JP',
      'ar-SA',
      'fr-FR',
      'es-ES',
      'it-IT',
      'pt-BR',
      'ko-KR',
      'nl-NL',
      'pl-PL',
      'sv-SE'
    ] as const
    for (const locale of locales) {
      for (let max = 0; max < 5; max++) {
        getCachedNumberFormat(locale, { maximumFractionDigits: max })
      }
    }

    const callsAfterFill = spy.mock.calls.length
    getCachedNumberFormat('sv-SE', { maximumFractionDigits: 4 })
    expect(spy.mock.calls.length).toBe(callsAfterFill)

    getCachedNumberFormat('en-US', { maximumFractionDigits: 0 })
    expect(spy.mock.calls.length).toBe(callsAfterFill + 1)
  })
})
