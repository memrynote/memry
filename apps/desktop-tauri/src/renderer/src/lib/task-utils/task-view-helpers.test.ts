import { afterEach, describe, expect, it, vi } from 'vitest'
import { getI18n } from 'react-i18next'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import { getDayHeaderText } from './task-view-helpers'

const fmt = (locale: string, date: Date, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(locale, options).format(date)

describe('getDayHeaderText follows the chosen language', () => {
  afterEach(async () => {
    vi.useRealTimers()
    setActiveLocale(FALLBACK_LOCALE)
    await getI18n().changeLanguage(FALLBACK_LOCALE)
  })

  it('names today and tomorrow in Turkish, upper-cased', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 14, 9, 0))
    setActiveLocale('tr')
    await getI18n().changeLanguage('tr')

    expect(getDayHeaderText(new Date(2026, 0, 14)).primary).toBe('BUGÜN')
    expect(getDayHeaderText(new Date(2026, 0, 15)).primary).toBe('YARIN')
  })

  it('names a later day and its short date in Turkish, upper-cased with Turkish rules', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 14, 9, 0))
    setActiveLocale('tr')
    const monday = new Date(2026, 0, 19)

    const result = getDayHeaderText(monday)

    // Turkish upper-cases dotted i to İ; plain toUpperCase() gives PAZARTESI.
    expect(result.primary).toBe('PAZARTESİ')
    expect(result.secondary).toBe('19 Oca')
  })

  it('formats the today subtitle in Arabic', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 14, 9, 0))
    setActiveLocale('ar')
    const today = new Date(2026, 0, 14)

    const result = getDayHeaderText(today)

    expect(result.secondary).toBe(
      fmt('ar', today, { weekday: 'long', month: 'short', day: 'numeric' })
    )
    expect(result.secondary).not.toContain('Wednesday')
  })
})
