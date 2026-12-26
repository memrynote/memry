import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { getI18n } from 'react-i18next'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'

import { CaptureDuplicate } from './quick-capture-states'

describe('CaptureDuplicate', () => {
  afterEach(async () => {
    setActiveLocale(FALLBACK_LOCALE)
    await getI18n().changeLanguage(FALLBACK_LOCALE)
  })

  it('formats the earlier capture date in the app language, not the OS locale', async () => {
    // The OS locale stays English; only the app language is Turkish.
    await getI18n().changeLanguage('tr')
    setActiveLocale('tr')

    render(
      <CaptureDuplicate
        title="Reading list"
        createdAt={new Date(2026, 5, 5, 12).toISOString()}
        onForce={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByText('Zaten eklendi')).toBeInTheDocument()
    expect(screen.getByText('“Reading list” · 5 Haz')).toBeInTheDocument()
  })
})
