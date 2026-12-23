import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { DateBreadcrumb } from './date-breadcrumb'
import { JournalBreadcrumb } from './journal-breadcrumb'
import { JournalNavigationRow } from './journal-navigation-row'

vi.mock('@memry/i18n/renderer', () => ({
  useT: () => ({
    t: (key: string, params?: { year?: string }) => (params?.year ? `${key}:${params.year}` : key)
  })
}))

vi.mock('./journal-reminder-button', () => ({
  JournalReminderButton: () => null
}))

function renderRtl(ui: ReactElement): void {
  render(<div dir="rtl">{ui}</div>)
}

function expectMirrored(buttonName: string): void {
  const icon = screen.getByRole('button', { name: buttonName }).querySelector('svg')
  expect(icon).not.toBeNull()
  expect(icon).toHaveClass('rtl:rotate-180')
}

const noop = vi.fn()

describe('journal navigation chevrons in RTL', () => {
  it('mirrors the navigation row prev and next arrows', () => {
    renderRtl(
      <JournalNavigationRow
        viewState={{ type: 'day', date: '2026-04-14' }}
        isToday={false}
        isBookmarked={false}
        hasEntry={false}
        journalDate="2026-04-14"
        onPrevious={noop}
        onNext={noop}
        onToday={noop}
        onFocusToggle={noop}
        onBookmarkToggle={noop}
        onVersionHistory={noop}
        onExport={noop}
      />
    )

    expectMirrored('nav.previousDay')
    expectMirrored('nav.nextDay')
  })

  it('mirrors the journal breadcrumb day and year chevrons', () => {
    renderRtl(
      <JournalBreadcrumb
        viewState={{ type: 'day', date: '2026-11-10' }}
        isToday
        today="2026-11-10"
        onPreviousDay={noop}
        onNextDay={noop}
        previousYearDate="2024-11-10"
        nextYearDate="2027-11-10"
        onPreviousYear={noop}
        onNextYear={noop}
        onMonthClick={noop}
        onYearClick={noop}
        onTodayClick={noop}
      />
    )

    expectMirrored('nav.previousDay')
    expectMirrored('nav.nextDay')
    expectMirrored('pastYears.goToYear:2024')
    expectMirrored('pastYears.goToYear:2027')
  })

  it('mirrors the journal breadcrumb back chevron in month view', () => {
    renderRtl(
      <JournalBreadcrumb
        viewState={{ type: 'month', year: 2026, month: 3 }}
        isToday={false}
        today="2026-11-10"
        onPreviousDay={noop}
        onNextDay={noop}
        previousYearDate={null}
        nextYearDate={null}
        onPreviousYear={noop}
        onNextYear={noop}
        onMonthClick={noop}
        onYearClick={noop}
        onTodayClick={noop}
      />
    )

    expectMirrored('nav.goToYearView')
  })

  it('mirrors the date breadcrumb day arrows and back chevron', () => {
    const { unmount } = render(
      <div dir="rtl">
        <DateBreadcrumb
          viewState={{ type: 'day', date: '2026-04-14' }}
          onMonthClick={noop}
          onYearClick={noop}
          onBackClick={noop}
          onPreviousDay={noop}
          onNextDay={noop}
        />
      </div>
    )

    expectMirrored('nav.previousDay')
    expectMirrored('nav.nextDay')
    unmount()

    renderRtl(
      <DateBreadcrumb
        viewState={{ type: 'year', year: 2026 }}
        onMonthClick={noop}
        onYearClick={noop}
        onBackClick={noop}
      />
    )

    expectMirrored('nav.journalBack')
  })
})
