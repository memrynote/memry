import { afterEach, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@tests/utils/render'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import { DocumentInfoTab } from './document-info-tab'

const stats = {
  wordCount: 12345,
  characterCount: 1234567,
  createdAt: null,
  modifiedAt: null
}

afterEach(() => {
  setActiveLocale(FALLBACK_LOCALE)
})

describe('DocumentInfoTab counts', () => {
  it('#given the app language is Turkish #then word and character counts use Turkish separators, not the OS locale', () => {
    setActiveLocale('tr')
    renderWithProviders(<DocumentInfoTab stats={stats} />)

    expect(screen.getByText('12.345')).toBeInTheDocument()
    expect(screen.getByText('1.234.567')).toBeInTheDocument()
  })

  it('#given the app language is English #then counts use English separators', () => {
    setActiveLocale('en')
    renderWithProviders(<DocumentInfoTab stats={stats} />)

    expect(screen.getByText('12,345')).toBeInTheDocument()
    expect(screen.getByText('1,234,567')).toBeInTheDocument()
  })
})
