import { describe, it, expect, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'
import { setActiveLocale } from '@/lib/active-locale'
import { isHour12 } from '@/lib/time-format'
import type { SocialMetadata } from '@/types'

import { SocialPreview } from './social-card'

const TIMESTAMP = '2026-03-16T14:30:00.000Z'

const metadata: SocialMetadata = {
  platform: 'twitter',
  postUrl: 'https://x.com/memry/status/1',
  authorName: 'Memry',
  authorHandle: '@memry',
  postContent: 'hello',
  timestamp: TIMESTAMP,
  mediaUrls: []
}

describe('SocialPreview', () => {
  afterEach(() => {
    setActiveLocale(FALLBACK_LOCALE)
  })

  it('formats the post timestamp in the app language, not the OS locale', () => {
    const date = new Date(TIMESTAMP)
    const turkish = date.toLocaleString('tr', { hour12: isHour12() })
    // The test runtime's OS locale is not Turkish, so the old `undefined`
    // locale would render a different string.
    expect(date.toLocaleString(undefined, { hour12: isHour12() })).not.toBe(turkish)

    setActiveLocale('tr')
    render(
      <SocialPreview
        title="Memry"
        content={null}
        sourceUrl="https://x.com/memry/status/1"
        processingStatus="complete"
        metadata={metadata}
      />
    )

    expect(screen.getByText(turkish)).toBeInTheDocument()
  })
})
