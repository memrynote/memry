import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { CalendarMiniMonth } from './calendar-mini-month'
import { CalendarToolbar } from './calendar-toolbar'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string) => key,
    i18n: { language: 'ar' }
  })
}))

vi.mock('@/hooks/use-calendar-preferences', () => ({
  useWeekStartsOn: () => 0
}))

// CalendarSearch self-fetches via react-query; stub it so the toolbar needs no QueryClient.
vi.mock('./calendar-search', () => ({
  CalendarSearch: () => <button type="button">search</button>
}))

function chevronOf(label: string): SVGElement {
  const icon = screen.getByRole('button', { name: label }).querySelector('svg')
  if (!icon) throw new Error(`no icon in ${label}`)
  return icon
}

describe('calendar prev/next chevrons in RTL', () => {
  it('mirrors the toolbar chevrons so previous points to the inline start', () => {
    render(
      <div dir="rtl">
        <CalendarToolbar
          view="month"
          anchorDate="2026-05-10"
          onViewChange={vi.fn()}
          onPrevious={vi.fn()}
          onNext={vi.fn()}
          onToday={vi.fn()}
          onCreateEvent={vi.fn()}
          onSearchJump={vi.fn()}
        />
      </div>
    )

    expect(chevronOf('toolbar.previous-period').getAttribute('class')).toContain('rtl:rotate-180')
    expect(chevronOf('toolbar.next-period').getAttribute('class')).toContain('rtl:rotate-180')
  })

  it('mirrors the mini-month chevrons so previous points to the inline start', () => {
    render(
      <div dir="rtl">
        <CalendarMiniMonth
          anchorDate="2026-05-10"
          items={[]}
          onDateSelect={vi.fn()}
          onMonthChange={vi.fn()}
        />
      </div>
    )

    expect(chevronOf('toolbar.previous-month').getAttribute('class')).toContain('rtl:rotate-180')
    expect(chevronOf('toolbar.next-month').getAttribute('class')).toContain('rtl:rotate-180')
  })
})
