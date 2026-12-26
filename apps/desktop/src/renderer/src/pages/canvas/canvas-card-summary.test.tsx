import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FALLBACK_LOCALE } from '@memry/i18n/shared'

import { setActiveLocale } from '@/lib/active-locale'
import { CanvasCardSummary } from './canvas-card-summary'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({ t: (key: string) => key })
}))

describe('CanvasCardSummary', () => {
  afterEach(() => {
    setActiveLocale(FALLBACK_LOCALE)
  })

  it("formats a task's due date in the app language, not the OS locale", () => {
    setActiveLocale('tr')
    const due = new Date('2026-03-05T00:00:00')
    const turkish = due.toLocaleDateString('tr', { month: 'short', day: 'numeric' })
    const osLocale = due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    expect(turkish).not.toBe(osLocale)

    render(
      <CanvasCardSummary
        state={{
          status: 'ready',
          kind: 'task',
          title: 'Pay rent',
          completed: false,
          dueDate: '2026-03-05'
        }}
      />
    )

    expect(screen.getByText(turkish)).toBeInTheDocument()
    expect(screen.queryByText(osLocale)).toBeNull()
  })
})
