import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from './active-locale'
import { localeDateNames, predictDateCompletion, toParserInput } from './date-phrase-completion'
import { parseNaturalDate } from './natural-date-parser'

// The `@` mention ghost and task quick-add both resolve a typed phrase through
// toParserInput before parseNaturalDate, which knows only English day and month
// words. These tests drive the real active-locale owner (the one main.tsx sets
// on languageChanged) and the real Intl names.
const NOW = new Date(2026, 0, 15, 9, 0)

beforeEach(() => {
  // The names cache holds one locale; reading English first evicts whatever an
  // earlier test cached, so every test starts from the locale it sets.
  setActiveLocale(FALLBACK_LOCALE)
  localeDateNames()
})

afterEach(() => {
  vi.restoreAllMocks()
  setActiveLocale(FALLBACK_LOCALE)
})

describe('toParserInput', () => {
  it('maps French weekday and month names to English so the phrase resolves to a date', () => {
    setActiveLocale('fr')
    expect(toParserInput('lundi 3 mars')).toBe('Monday 3 March')
    expect(toParserInput('Lundi 3 MARS')).toBe('Monday 3 March')

    expect(parseNaturalDate('3 mars', NOW).success).toBe(false)
    const parsed = parseNaturalDate(toParserInput('3 mars'), NOW)
    expect(parsed.success && [parsed.result.date.getMonth(), parsed.result.date.getDate()]).toEqual(
      [2, 3]
    )
  })

  it('maps Turkish names, including one that is a prefix of another', () => {
    setActiveLocale('tr')
    expect(toParserInput('Pazartesi 5 Mayıs')).toBe('Monday 5 May')
    expect(toParserInput('Cuma ve Cumartesi')).toBe('Friday ve Saturday')
  })

  it('replaces whole words only', () => {
    setActiveLocale('fr')
    expect(toParserInput('les lundis de mars')).toBe('les lundis de March')
    expect(toParserInput('xlundi marsy')).toBe('xlundi marsy')
  })

  it('maps multi-word Vietnamese names and keeps "Tháng 11" from reading as "Tháng 1"', () => {
    setActiveLocale('vi')
    expect(toParserInput('Thứ Hai 3 Tháng 3')).toBe('Monday 3 March')
    expect(toParserInput('Thứ Ba')).toBe('Tuesday')
    expect(toParserInput('Tháng 11')).toBe('November')
    expect(toParserInput('Tháng 1')).toBe('January')
  })

  // No supported locale has a name that contains another as a whole word under
  // this ICU, but the names come from each webview's own ICU (WKWebView,
  // WebView2, WebKitGTK), so the longest-first order is pinned with a stub.
  it('replaces the longest name first when one name contains another', () => {
    const weekdays = ['Thứ', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy']
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      _locale?: string | string[],
      options?: Intl.DateTimeFormatOptions
    ) {
      return {
        format: (date: Date) =>
          options?.weekday ? weekdays[date.getUTCDay()] : `Tháng ${date.getUTCMonth() + 1}`
      }
    } as unknown as typeof Intl.DateTimeFormat)
    setActiveLocale('vi')

    expect(toParserInput('Thứ Hai')).toBe('Monday')
    expect(toParserInput('Thứ')).toBe('Sunday')
  })

  it('passes English input through byte-identical', () => {
    const english = 'monday 3 march at 5pm, Next FRIDAY'
    expect(toParserInput(english)).toBe(english)

    setActiveLocale('fr')
    expect(toParserInput(english)).toBe(english)
  })
})

describe('localeDateNames', () => {
  it('follows a locale change instead of serving the cached names', () => {
    setActiveLocale('fr')
    expect(localeDateNames().weekdays[1]).toBe('lundi')
    expect(toParserInput('lundi')).toBe('Monday')

    setActiveLocale('tr')
    expect(localeDateNames().weekdays[1]).toBe('Pazartesi')
    expect(toParserInput('lundi')).toBe('lundi')
    expect(toParserInput('Pazartesi')).toBe('Monday')
  })
})

describe('predictDateCompletion', () => {
  it('completes a partial weekday in the active locale', () => {
    setActiveLocale('fr')
    expect(predictDateCompletion('lun', NOW)).toBe('lundi')

    setActiveLocale(FALLBACK_LOCALE)
    expect(predictDateCompletion('lun', NOW)).toBeNull()
  })

  it('still completes English names in a non-English locale', () => {
    setActiveLocale('fr')
    expect(predictDateCompletion('mon', NOW)).toBe('Monday')
  })
})
